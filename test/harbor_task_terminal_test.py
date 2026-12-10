from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from integrations.hermes.harbor_task_terminal.transport import (
    HarborTaskExecBroker,
    request_once,
    validate_request,
)


class HarborTaskTerminalTransportTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.socket = Path(self.temp.name) / "task.sock"
        self.calls = []

        async def execute(command, cwd, timeout_sec, stdin_data):
            self.calls.append((command, cwd, timeout_sec, stdin_data))
            return {"stdout": "remote output\n", "stderr": "", "return_code": 0}

        self.broker = HarborTaskExecBroker(self.socket, execute)
        await self.broker.start()

    async def asyncTearDown(self):
        await self.broker.close()
        self.temp.cleanup()

    async def test_native_terminal_contract_through_bound_broker(self):
        from integrations.hermes.harbor_task_terminal import HarborTaskEnvironment
        await self.broker.close()

        async def execute(command, cwd, timeout_sec, stdin_data):
            self.calls.append((command, cwd, timeout_sec, stdin_data))
            return {"stdout": "remote output", "stderr": " failure", "return_code": 7}

        self.broker = HarborTaskExecBroker(self.socket, execute)
        await self.broker.start()
        with patch.dict(os.environ, {"ACE_HARBOR_TASK_SOCKET": str(self.socket)}):
            env = HarborTaskEnvironment("/workspace", 20)
        result = await asyncio.to_thread(env.execute, "false", bounded_capture=True,
                                         rewrite_compound_background=False)
        self.assertEqual(result, {"output": "remote output failure", "returncode": 7})
        self.assertEqual(self.calls, [("false", "/workspace", 20, None)])
        with self.assertRaises(ValueError):
            await asyncio.to_thread(env.execute, "false", env={"TOKEN": "fixture"})

    async def test_v1_request_executes_only_through_bound_harbor_environment(self):
        response = await asyncio.to_thread(request_once, self.socket, {
            "version": 1, "command": "pwd", "cwd": "/workspace",
            "timeoutSec": 20, "stdinData": None,
        }, 5)
        self.assertEqual(response, {"version": 1, "stdout": "remote output\n", "stderr": "", "returnCode": 0})
        self.assertEqual(self.calls, [("pwd", "/workspace", 20, None)])
        self.assertEqual(self.socket.stat().st_mode & 0o777, 0o600)

    async def test_rejects_environment_injection_and_path_escape(self):
        for extra in [
            {"env": {"HERMES_AUTH_JSON_PATH": "/tmp/auth.json"}},
            {"cwd": "/workspace/../tmp"},
        ]:
            request = {"version": 1, "command": "pwd", "cwd": "/workspace", "timeoutSec": 20, "stdinData": None, **extra}
            with self.subTest(extra=extra), self.assertRaises((ValueError, RuntimeError)):
                await asyncio.to_thread(request_once, self.socket, request, 5)
        self.assertEqual(self.calls, [])

    async def test_rejects_oversized_request_without_dispatch(self):
        request = {"version": 1, "command": "x" * (2 * 1024 * 1024), "cwd": "/workspace", "timeoutSec": 20, "stdinData": None}
        with self.assertRaises((ValueError, RuntimeError)):
            await asyncio.to_thread(request_once, self.socket, request, 5)
        self.assertEqual(self.calls, [])

    async def test_client_rejects_an_unavailable_socket_without_local_fallback(self):
        missing = Path(self.temp.name) / "missing.sock"
        with self.assertRaises((FileNotFoundError, ConnectionError, OSError)):
            await asyncio.to_thread(request_once, missing, {
                "version": 1, "command": "touch /tmp/should-not-run",
                "cwd": "/workspace", "timeoutSec": 20, "stdinData": None,
            }, 1)
        self.assertEqual(self.calls, [])


    async def test_timeout_cancels_the_bound_harbor_exec(self):
        started = asyncio.Event()
        cancelled = asyncio.Event()

        async def execute(command, cwd, timeout_sec, stdin_data):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()

        await self.broker.close()
        self.broker = HarborTaskExecBroker(self.socket, execute)
        await self.broker.start()
        response = await asyncio.to_thread(request_once, self.socket, {
            "version": 1, "command": "sleep 10", "cwd": "/workspace",
            "timeoutSec": 0.05, "stdinData": None,
        }, 2)
        await asyncio.wait_for(started.wait(), 1)
        await asyncio.wait_for(cancelled.wait(), 1)
        self.assertEqual(response["returnCode"], 124)

    async def test_broker_shutdown_cancels_active_request_without_returning_success(self):
        started = asyncio.Event()
        cancelled = asyncio.Event()

        async def execute(command, cwd, timeout_sec, stdin_data):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()

        await self.broker.close()
        self.broker = HarborTaskExecBroker(self.socket, execute)
        await self.broker.start()
        request = {
            "version": 1, "command": "long-running", "cwd": "/workspace",
            "timeoutSec": 30, "stdinData": None,
        }
        client = asyncio.create_task(asyncio.to_thread(request_once, self.socket, request, 5))
        await asyncio.wait_for(started.wait(), 2)
        await asyncio.wait_for(self.broker.close(), 2)
        await asyncio.wait_for(cancelled.wait(), 2)
        with self.assertRaises((ConnectionError, OSError)):
            await asyncio.wait_for(client, 2)
        self.assertEqual(self.broker.active_requests, 0)
        self.assertFalse(self.socket.exists())

    async def test_output_is_capped_before_crossing_the_socket(self):
        await self.broker.close()

        async def execute(command, cwd, timeout_sec, stdin_data):
            return {"stdout": "x" * (5 * 1024 * 1024), "stderr": "", "return_code": 0}

        self.broker = HarborTaskExecBroker(self.socket, execute)
        await self.broker.start()
        response = await asyncio.to_thread(request_once, self.socket, {
            "version": 1, "command": "large-output", "cwd": "/workspace",
            "timeoutSec": 5, "stdinData": None,
        }, 10)
        self.assertEqual(response, {"version": 1, "stdout": "", "stderr": "task output exceeds limit", "returnCode": 125})

    async def test_json_escaping_cannot_exceed_the_client_frame_limit(self):
        await self.broker.close()

        async def execute(command, cwd, timeout_sec, stdin_data):
            # Each raw field fits, but JSON escape expansion doubles newline bytes.
            return {"stdout": "\n" * (3 * 1024 * 1024), "stderr": "\n" * (3 * 1024 * 1024), "return_code": 0}

        self.broker = HarborTaskExecBroker(self.socket, execute)
        await self.broker.start()
        response = await asyncio.to_thread(request_once, self.socket, {
            "version": 1, "command": "large-escaped-output", "cwd": "/workspace",
            "timeoutSec": 5, "stdinData": None,
        }, 12)
        self.assertEqual(response, {"version": 1, "stdout": "", "stderr": "task output exceeds limit", "returnCode": 125})

    async def test_nul_bytes_are_rejected_before_task_dispatch(self):
        for modification in ({"command": "echo\x00secret"}, {"cwd": "/workspace/path\x00private"}):
            request = {
                "version": 1, "command": "pwd", "cwd": "/workspace",
                "timeoutSec": 5, "stdinData": None, **modification,
            }
            with self.subTest(modification=modification), self.assertRaises(ValueError):
                await asyncio.to_thread(request_once, self.socket, request, 2)
        self.assertEqual(self.calls, [])

    async def test_bound_workspace_root_can_use_a_non_default_absolute_task_path(self):
        request = {
            "version": 1, "command": "pwd", "cwd": "/tmp/repo", "timeoutSec": 5,
            "stdinData": None,
        }
        command, cwd, _, _ = validate_request(request, "/tmp/repo")
        self.assertEqual((command, cwd), ("pwd", "/tmp/repo"))
        with self.assertRaises(ValueError):
            validate_request({**request, "cwd": "/tmp/repo/../secrets"}, "/tmp/repo")

if __name__ == "__main__":
    unittest.main()
