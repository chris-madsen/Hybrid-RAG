from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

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
            "ACE_HARBOR_REMOTE_CBM_CACHE_DIR": "/tmp/cbm-cache",
            "ACE_HARBOR_REMOTE_CBM_RUNTIME_DIR": "/tmp/cbm-run",
            "HERMES_HOME": "/run/ace/hermes",
            "BAO_TOKEN": "synthetic-must-not-cross-boundary",
            "HERMES_AUTH_JSON_PATH": "/dev/shm/hermes/auth.json",
        }

    def test_native_mcp_runs_the_original_binary_in_the_workspace_with_only_cbm_environment(self):
        command = remote_command("mcp", self.environment)
        shell = command[-1]
        self.assertIn("cd -- /workspace && exec env", shell)
        self.assertIn("/tmp/hermes/native/codebase-memory-mcp", shell)
        self.assertIn("CBM_ALLOWED_ROOT=/workspace", shell)
        self.assertNotIn("synthetic-must-not-cross-boundary", shell)
        self.assertNotIn("HERMES_AUTH_JSON_PATH", shell)

    def test_cli_mode_only_allows_the_native_activation_queries(self):
        shell = remote_command("cli", self.environment, "index_repository")[-1]
        self.assertIn("codebase-memory-mcp cli --quiet index_repository", shell)
        with self.assertRaises(ValueError):
            remote_command("cli", self.environment, "arbitrary-tool")

    def test_hook_mode_uses_the_bound_task_interpreter_and_fixed_hook_bridge(self):
        shell = remote_command("hook", self.environment)[-1]
        self.assertIn("codebase-memory-mcp hook-augment --dialect hermes", shell)
        self.assertIn("read -r ACE_CBM_REQUEST", shell)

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
                containers=[SimpleNamespace(image="registry/task@sha256:" + "a" * 64, image_pull_policy="Never")],
                volumes=[],
            ),
        )
        _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                      "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")
        pod.spec.automount_service_account_token = True
        with self.assertRaises(RuntimeError):
            _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                          "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")
        pod.spec.automount_service_account_token = False
        pod.metadata.uid = "ffffffff-ffff-ffff-ffff-ffffffffffff"
        with self.assertRaises(RuntimeError):
            _validate_pod(SimpleNamespace(read_namespaced_pod=lambda **_: pod),
                          "ace-harbor-abc123", "harbor-run-abc123", "01234567-89ab-cdef-0123-456789abcdef")


if __name__ == "__main__":
    unittest.main()
