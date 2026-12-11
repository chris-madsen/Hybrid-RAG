from __future__ import annotations

import asyncio
import json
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

    async def test_dispatch_program_passes_argv_and_stdin_through_bound_broker(self):
        import subprocess
        program = str(Path(__file__).resolve().parents[1] / "integrations/hermes/harbor_task_terminal/transport.py")
        env = {**os.environ, "ACE_HARBOR_TASK_SOCKET": str(self.socket),
               "ACE_HARBOR_TASK_WORKSPACE_ROOT": "/workspace"}
        async def run(*args, payload=b""):
            return await asyncio.to_thread(subprocess.run, [sys.executable, program, *args],
                                           input=payload, capture_output=True, env=env, check=False)
        sandbox = "hermes-" + "a" * 16
        result = await run("exec", sandbox, "bash", "-c", "cat", payload=b"fixture")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b"remote output\n")
        self.assertEqual(self.calls, [("bash -c cat", "/workspace", 300, b"fixture")])
        self.assertEqual((await run("delete", sandbox)).returncode, 0)
        self.assertEqual(len(self.calls), 1, "Dispatch must not delete Harbor's pod")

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

class HarborRoundProfileTests(unittest.TestCase):
    def test_native_hooks_report_metadata_without_request_content(self):
        from integrations.hermes.harbor_task_terminal import (
            ROUND_PROFILE_ENV, _compact, _digest, _register_round_profile,
        )

        class Context:
            def __init__(self):
                self.hooks = {}

            def register_hook(self, name, callback):
                self.hooks[name] = callback

        ctx = Context()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "profile.jsonl"
            path.touch(mode=0o600)
            with patch.dict(os.environ, {ROUND_PROFILE_ENV: str(path)}):
                _register_round_profile(ctx)
            self.assertEqual(len(ctx.hooks), 5)
            first = [{"type": "message", "role": "user", "content": "private-user"}]
            extra = {"type": "function_call_output", "call_id": "private-call", "output": "private-source"}
            schema = {"bytes": 234, "count": 4, "sha256": "a" * 64}
            base = {"session_id": "private-session", "turn_id": "private-turn",
                    "api_request_id": "request-1", "api_call_count": 1,
                    "retry_count": 0, "started_at": 1.0,
                    "system_prompt": 'with the "codebase-memory" skill preloaded private-prompt',
                    "request_tool_profile": schema, "approx_input_tokens": 500}
            ctx.hooks["pre_api_request"](**base, request_messages=first, request={"secret": "private-header"})
            self.assertEqual(first, [{"type": "message", "role": "user", "content": "private-user"}])
            usage = {"input_tokens": 100, "cache_read_tokens": 400, "cache_write_tokens": 0,
                     "output_tokens": 30, "reasoning_tokens": 0, "prompt_tokens": 500,
                     "total_tokens": 530, "request_count": 1}
            ctx.hooks["post_api_request"](**base, usage=usage, assistant_tool_call_count=2, ended_at=2)
            ctx.hooks["post_tool_call"](**base, result="private-source", tool_call_id="private-call",
                                         args={"path": "private-path"}, duration_ms=10)
            ctx.hooks["pre_api_request"](**{**base, "api_request_id": "request-2", "api_call_count": 2},
                                          request_messages=first + [extra])
            ctx.hooks["api_request_error"](**base, status_code=429, retryable=True,
                                           error={"message": "private-error"})
            ctx.hooks["post_auxiliary_call"](**base, usage=None)
            raw = path.read_text()
            self.assertNotIn("private-", raw)
            rows = [json.loads(line) for line in raw.splitlines()]
            self.assertEqual([r["event"] for r in rows], ["pre", "post", "tool", "pre", "error", "auxiliary"])
            self.assertEqual(rows[0]["toolSchema"], schema)
            self.assertEqual(rows[0]["inputBytes"], len(_compact(first)))
            self.assertEqual(rows[0]["repeatedItemBytesByKind"], {})
            self.assertTrue(rows[0]["cbmSkillPreloadMarker"])
            self.assertEqual(rows[0]["requestSha256"], rows[1]["requestSha256"])
            self.assertEqual(rows[1]["usage"], usage)
            self.assertEqual(rows[2]["resultBytes"], len("private-source"))
            self.assertEqual(rows[2]["toolCallSha256"], _digest(b"private-call"))
            self.assertEqual(rows[3]["repeatedItemBytesByKind"], {"user": len(_compact(first[0]))})
            self.assertEqual(rows[3]["inputItemBytesByKind"]["tool_output"], len(_compact(extra)))
            self.assertEqual(rows[4]["statusCode"], 429)
            self.assertIsNone(rows[5]["usage"])
            # Missing/invalid telemetry does not manufacture zero usage or fail the agent.
            ctx.hooks["pre_api_request"](**{**base, "request_tool_profile": None}, request_messages=None)
            self.assertIsNone(json.loads(path.read_text().splitlines()[-1])["toolSchema"])
            # Never follow a replaced path into a different artifact.
            original = Path(directory) / "original"
            path.rename(original)
            path.symlink_to(original)
            ctx.hooks["post_api_request"](**base, usage=usage)
            self.assertEqual(len(original.read_text().splitlines()), 7)

    def test_disabled_profile_does_not_register_hooks(self):
        from integrations.hermes.harbor_task_terminal import ROUND_PROFILE_ENV, _register_round_profile
        with patch.dict(os.environ, {ROUND_PROFILE_ENV: ""}):
            _register_round_profile(None)


if __name__ == "__main__":
    unittest.main()
