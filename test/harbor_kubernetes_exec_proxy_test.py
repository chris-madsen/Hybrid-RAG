from __future__ import annotations

import io
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.harbor_kubernetes_exec_proxy import remote_command, _validate_pod


class HarborKubernetesExecProxyTests(unittest.TestCase):
    def setUp(self):
        self.environment = {
            "ACE_HARBOR_TASK_NAMESPACE": "ace-harbor-abc123",
            "ACE_HARBOR_TASK_POD": "harbor-run-abc123",
            "ACE_HARBOR_TASK_POD_UID": "01234567-89ab-cdef-0123-456789abcdef",
            "ACE_HARBOR_TASK_PYTHON": "/tmp/hermes/venv/bin/python",
            "CBM_ALLOWED_ROOT": "/workspace",
            "CBM_CACHE_DIR": "/tmp/cbm-cache",
            "CBM_RUNTIME_DIR": "/tmp/cbm-runtime",
            "CBM_DIAGNOSTICS": "1",
            "ACE_HARBOR_REMOTE_CBM_CACHE_DIR": "/root/.cache/ace-harbor/cbm-cache",
            "ACE_HARBOR_REMOTE_CBM_RUNTIME_DIR": "/untrusted/custom-runtime",
            "HERMES_HOME": "/run/ace/hermes",
            "BAO_TOKEN": "synthetic-must-not-cross-boundary",
            "HERMES_AUTH_JSON_PATH": "/dev/shm/hermes/auth.json",
        }

    def test_native_mcp_runs_the_original_binary_in_the_workspace_with_only_cbm_environment(self):
        command = remote_command("mcp", self.environment)
        shell = command[-1]
        self.assertIn("cd -- /workspace && exec env", shell)
        self.assertIn("/usr/local/bin/codebase-memory-mcp", shell)
        self.assertIn("CBM_ALLOWED_ROOT=/workspace", shell)
        self.assertNotIn("synthetic-must-not-cross-boundary", shell)
        self.assertNotIn("HERMES_AUTH_JSON_PATH", shell)

    def test_cli_mode_only_allows_the_native_activation_queries(self):
        shell = remote_command("cli", self.environment, "index_repository")[-1]
        self.assertIn("codebase-memory-mcp cli --quiet index_repository", shell)
        self.assertIn("CBM_CACHE_DIR=/root/.cache/ace-harbor/cbm-cache", shell)
        self.assertIn("CBM_RUNTIME_DIR=/tmp", shell)
        self.assertNotIn("ACE_HARBOR_REMOTE_CBM_RUNTIME_DIR", shell)
        self.assertIn("HERMES_HOME=/root/.cache/ace-harbor/hermes", shell)
        self.assertNotIn("/tmp/", shell)
        with self.assertRaises(ValueError):
            remote_command("cli", self.environment, "arbitrary-tool")

    def test_hook_mode_uses_the_bound_task_interpreter_and_fixed_hook_bridge(self):
        shell = remote_command("hook", self.environment)[-1]
        self.assertIn("codebase-memory-mcp hook-augment --dialect hermes", shell)
        self.assertIn("read -r ACE_CBM_REQUEST", shell)
        self.assertIn("CBM_HOOK_DEADLINE_MS=15000", shell)
        # Task environment cannot extend the trusted bound.
        hostile = {**self.environment, "CBM_HOOK_DEADLINE_MS": "600000"}
        self.assertIn("CBM_HOOK_DEADLINE_MS=15000", remote_command("hook", hostile)[-1])
        for mode, tool in (("mcp", None), ("cli", "index_status")):
            self.assertNotIn("CBM_HOOK_DEADLINE_MS", remote_command(mode, hostile, tool)[-1])

    def test_invalid_mode_identity_and_workspace_escape_are_rejected(self):
        for mutation in [
            {"ACE_HARBOR_TASK_NAMESPACE": "other/namespace"},
            {"ACE_HARBOR_TASK_POD": "Foreign_Pod"},
            {"CBM_ALLOWED_ROOT": "/workspace/../secrets"},
            {"HERMES_HOME": "/tmp/foreign-profile"},
        ]:
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                remote_command("mcp", {**self.environment, **mutation})
        with self.assertRaises(ValueError):
            remote_command("shell", self.environment)
        with self.assertRaisesRegex(ValueError, "cache"):
            remote_command(
                "cli",
                {**self.environment, "ACE_HARBOR_REMOTE_CBM_CACHE_DIR": "/tmp/cbm-cache"},
                "index_repository",
            )

    def test_exec_pod_must_be_the_owned_workspace_only_task(self):
        pod = SimpleNamespace(
            metadata=SimpleNamespace(
                namespace="ace-harbor-abc123",
                uid="01234567-89ab-cdef-0123-456789abcdef",
                labels={},
            ),
            spec=SimpleNamespace(
                service_account_name="ace-harbor-task",
                automount_service_account_token=False,
                containers=[SimpleNamespace(
                    image="registry/task@sha256:" + "a" * 64,
                    image_pull_policy="Never",
                    security_context=SimpleNamespace(run_as_user=0),
                )],
                volumes=[],
            ),
        )
        _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                      "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")
        pod.spec.containers[0].image = None
        with self.assertRaisesRegex(RuntimeError, "image_digest"):
            _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                          "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")
        pod.spec.containers[0].image = "registry/task@sha256:" + "a" * 64
        pod.spec.containers[0].image_pull_policy = "IfNotPresent"
        _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                      "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")
        pod.spec.service_account_name = "default"
        with self.assertRaisesRegex(RuntimeError, "service_account_name"):
            _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                          "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")
        pod.spec.service_account_name = "ace-harbor-task"
        pod.spec.containers[0].image_pull_policy = "Always"
        with self.assertRaisesRegex(RuntimeError, "image_pull_policy"):
            _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                          "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")
        pod.spec.containers[0].image_pull_policy = "Never"
        pod.spec.containers[0].security_context.run_as_user = 10001
        with self.assertRaisesRegex(RuntimeError, "run_as_user"):
            _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                          "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")
        pod.spec.containers[0].security_context.run_as_user = 0
        pod.spec.volumes = [object()]
        with self.assertRaisesRegex(RuntimeError, "volumes"):
            _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                          "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")
        pod.spec.volumes = []
        pod.spec.automount_service_account_token = True
        with self.assertRaisesRegex(RuntimeError, "automount_service_account_token"):
            _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                          "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")
        pod.spec.automount_service_account_token = False
        pod.metadata.uid = "ffffffff-ffff-ffff-ffff-ffffffffffff"
        with self.assertRaisesRegex(RuntimeError, "uid"):
            _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                          "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")


    def test_hook_uses_bound_workspace_not_runner_cwd_or_history(self):
        from scripts.harbor_kubernetes_exec_proxy import _stdio
        import json
        import threading
        ready = threading.Event()
        writes = []
        class Remote:
            open = True
            returncode = 0
            def is_open(self): return self.open
            def write_stdin(self, data):
                writes.append(data)
                ready.set()
            def update(self, timeout):
                if ready.wait(timeout):
                    self.open = False
            def read_stdout(self, timeout=None): return b""
            def read_stderr(self, timeout=None): return b""
            def close(self): self.open = False
        payload = json.dumps({"hook_event_name": "pre_llm_call", "cwd": "/work",
                              "extra": {"conversation_history": ["not needed in the task pod"]}}).encode()
        with patch.object(sys, "stdin", SimpleNamespace(buffer=io.BytesIO(payload))):
            self.assertEqual(_stdio(Remote(), "hook", workspace_root="/workspace/trpc"), 0)
        self.assertEqual(json.loads(writes[0]), {"hook_event_name": "pre_llm_call", "cwd": "/workspace/trpc"})

    def test_rejected_hook_input_closes_waiting_remote_stream(self):
        from scripts.harbor_kubernetes_exec_proxy import _stdio

        class CompletedSender:
            # Run the sender before the first receive iteration. No timing
            # assumptions or sleeps are needed to reproduce the deadlock.
            def __init__(self, *, target, **kwargs):
                self.target = target

            def start(self):
                self.target()

        class Remote:
            open = True

            def is_open(self):
                return self.open

            def update(self, timeout):
                raise AssertionError("Rejected input left the remote stream open")

            def read_stdout(self, timeout=None):
                return b""

            def read_stderr(self, timeout=None):
                return b""

            def write_stdin(self, data):
                raise AssertionError("Invalid input must never reach the task")

            def close(self):
                self.open = False

        remote = Remote()
        with patch.object(sys, "stdin", SimpleNamespace(buffer=io.BytesIO(b"not-json"))), \
                patch("scripts.harbor_kubernetes_exec_proxy.threading.Thread", CompletedSender):
            with self.assertRaisesRegex(RuntimeError, "Native CBM task stream failed"):
                _stdio(remote, "hook", workspace_root="/workspace/trpc")
        self.assertFalse(remote.is_open())

    def test_native_mcp_does_not_wait_for_a_full_stdin_buffer(self):
        # BufferedReader.read(65536) can block on a live pipe with a smaller
        # JSON-RPC request and no EOF. read1() must forward available bytes.
        from scripts.harbor_kubernetes_exec_proxy import _stdio

        class LiveInput:
            def __init__(self):
                self.chunks = [b'{"jsonrpc":"2.0","id":1,"method":"initialize"}\n']

            def read(self, count):
                raise AssertionError("MCP must not buffer until EOF or 64 KiB")

            def read1(self, count):
                return self.chunks.pop(0) if self.chunks else b""

        class Remote:
            def __init__(self):
                self.open = True
                self.writes = []

            def is_open(self):
                return self.open

            def update(self, timeout):
                if self.writes:
                    self.open = False

            def read_stdout(self, timeout=None):
                # The Kubernetes SDK's default None blocks on an empty channel.
                if timeout != 0:
                    raise AssertionError("MCP stdout must not block after update")
                return b'{"jsonrpc":"2.0","id":1,"result":{}}\n'

            def read_stderr(self, timeout=None):
                if timeout != 0:
                    raise AssertionError("MCP must not wait for absent stderr before delivering stdout")
                return b""

            def write_stdin(self, data):
                self.writes.append(data)

            def close(self):
                self.open = False

            @property
            def returncode(self):
                return 0

        remote = Remote()
        output, errors = io.BytesIO(), io.BytesIO()
        with patch.object(sys, "stdin", SimpleNamespace(buffer=LiveInput())), \
                patch.object(sys, "stdout", SimpleNamespace(buffer=output)), \
                patch.object(sys, "stderr", SimpleNamespace(buffer=errors)):
            self.assertEqual(_stdio(remote, "mcp"), 0)
        self.assertEqual(remote.writes, [b'{"jsonrpc":"2.0","id":1,"method":"initialize"}\n'])
        self.assertEqual(output.getvalue(), b'{"jsonrpc":"2.0","id":1,"result":{}}\n')
        self.assertEqual(errors.getvalue(), b"")

    def test_tls_buffered_mcp_frames_arrive_without_new_socket_data(self):
        """Use the pinned SDK and real TLS; the peer waits for the full JSON line."""
        import shutil
        import socket
        import ssl
        import subprocess
        import tempfile
        import threading
        from scripts.harbor_kubernetes_exec_proxy import _stdio

        try:
            from kubernetes.stream import ws_client as sdk
            from websocket import ABNF, WebSocket
        except ImportError:
            self.skipTest("Harbor's pinned Kubernetes SDK is required")
        if not shutil.which("openssl"):
            self.skipTest("openssl is required for the ephemeral TLS certificate")

        payload = b'{"jsonrpc":"2.0","id":9,"result":{"content":"' + b"x" * 37700 + b'"}}\n'
        stderr = b"diagnostic\n"
        delivered = threading.Event()
        release_input = threading.Event()
        ready = threading.Event()
        peer_results = []

        def frame(channel, data):
            message = ABNF.create_frame(bytes([channel]) + data, ABNF.OPCODE_BINARY)
            message.mask = 0
            return message.format()

        class LiveInput:
            def read1(self, count):
                release_input.wait(8)
                return b""

        class Output(io.BytesIO):
            def write(self, data):
                count = super().write(data)
                if self.tell() == len(payload):
                    delivered.set()
                return count

        with tempfile.TemporaryDirectory() as directory:
            cert, key = Path(directory) / "cert.pem", Path(directory) / "key.pem"
            subprocess.run(
                ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                 "-subj", "/CN=localhost", "-keyout", str(key), "-out", str(cert)],
                check=True, capture_output=True, timeout=15,
            )
            server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            server.load_cert_chain(cert, key)
            client = ssl.create_default_context(cafile=str(cert))
            left, right = socket.socketpair()
            left.settimeout(5)
            right.settimeout(5)

            def peer():
                try:
                    with server.wrap_socket(left, server_side=True) as tls:
                        frames = [frame(1, payload[i:i + 4096]) for i in range(0, len(payload), 4096)]
                        frames.insert(1, frame(2, stderr))
                        tls.sendall(b"".join(frames))
                        ready.set()
                        # Crucially, do not send the exit status to wake the
                        # reader until the entire response has been forwarded.
                        peer_results.append(delivered.wait(2))
                        close = ABNF.create_frame(b"", ABNF.OPCODE_CLOSE)
                        close.mask = 0
                        tls.sendall(frame(3, b'{"status":"Success"}') + close.format())
                        tls.recv(1024)
                except BaseException as exc:
                    peer_results.append(exc)

            thread = threading.Thread(target=peer, daemon=True)
            thread.start()
            output, errors = Output(), io.BytesIO()
            try:
                with client.wrap_socket(right, server_hostname="localhost") as tls:
                    native = WebSocket()
                    native.sock = tls
                    native.connected = True
                    with patch.object(sdk, "create_websocket", return_value=native):
                        ws = sdk.WSClient(None, "wss://localhost", None, False, binary=True)
                    self.assertTrue(ready.wait(2))
                    with patch.object(sys, "stdin", SimpleNamespace(buffer=LiveInput())), \
                            patch.object(sys, "stdout", SimpleNamespace(buffer=output)), \
                            patch.object(sys, "stderr", SimpleNamespace(buffer=errors)):
                        self.assertEqual(_stdio(ws, "mcp"), 0)
            finally:
                release_input.set()
                thread.join(6)
            self.assertEqual(peer_results, [True], "TLS-buffered tail was not forwarded before peer exit")
            self.assertEqual(output.getvalue(), payload)
            self.assertEqual(errors.getvalue(), stderr)




if __name__ == "__main__":
    unittest.main()
