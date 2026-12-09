"""Offline regression against the real, pinned Hermes/Harbor interpreters."""
import asyncio
import json
from pathlib import Path
import tempfile

from scripts.harbor_hermes_codex_oauth import HermesCodexOAuth


async def main():
    endpoint = "http://bifrost.ace-local.svc.cluster.local:8080/chatgpt_passthrough/backend-api/codex"
    remote_root = "/workspace/trpc"
    pod_uid = "01234567-89ab-cdef-0123-456789abcdef"
    runner = object.__new__(HermesCodexOAuth)
    with tempfile.TemporaryDirectory() as directory:
        home = Path(directory) / "hermes"
        routing = home / "plugins/ace-workspace-routing"
        terminal = home / "plugins/ace_harbor_task"
        routing.mkdir(parents=True)
        terminal.mkdir(parents=True)
        key = home / "gateway-workspace-key"
        key.write_text("a" * 64, encoding="ascii")
        key.chmod(0o600)
        (routing / "binding.json").write_text(json.dumps({
            "root": "/workspace", "endpoint": endpoint, "routingKeyFile": str(key),
        }), encoding="utf-8")
        (terminal / "task-binding.json").write_text(json.dumps({
            "hostRoot": "/workspace", "remoteRoot": remote_root,
            "sourceCommit": "a" * 40, "sourceTree": "b" * 40, "taskPodUid": pod_uid,
        }), encoding="utf-8")
        config = home / "config.yaml"
        approved = runner._provider_config("model: fixture-model\n", "high", False, endpoint, remote_root)
        config.write_text(approved, encoding="utf-8")
        auth = home / "auth.json"
        auth.write_text(json.dumps({
            "version": 1, "active_provider": "openai-codex",
            "credential_pool": {"openai-codex": [{
                "id": "fixture-pool", "label": "fixture", "auth_type": "oauth",
                "priority": 0, "source": "manual:device_code",
                "access_token": "fixture-access", "refresh_token": "fixture-refresh",
                "base_url": endpoint,
            }]},
        }), encoding="utf-8")
        auth.chmod(0o600)
        original = auth.read_bytes()
        env = {
            "HOME": directory, "HERMES_HOME": str(home),
            "ACE_AGENT_GATEWAY_BASE_URL": endpoint,
            "ACE_HARBOR_TASK_WORKSPACE_ROOT": remote_root,
            "ACE_HARBOR_TASK_POD_UID": pod_uid,
        }
        await runner._verify_native_gateway_profile(env)
        assert auth.read_bytes() == original, "read-only verifier mutated fixture credentials"

        async def reject(reason):
            try:
                await runner._verify_native_gateway_profile(env)
            except RuntimeError as error:
                assert str(error) == f"Hermes native Bifrost route verification failed: {reason}", str(error)
            else:
                raise AssertionError(f"Native profile accepted invalid route: {reason}")

        legacy_env = home / ".env"
        legacy_env.write_text(f"HERMES_CODEX_BASE_URL={endpoint}\n", encoding="utf-8")
        await reject("legacy-override")
        legacy_env.unlink()
        config.write_text(approved.replace(endpoint, "https://chatgpt.com/backend-api/codex"), encoding="utf-8")
        await reject("model-profile")
        assert auth.read_bytes() == original, "negative verifier mutated fixture credentials"
    print("PASS: actual pinned native Hermes profile, absent legacy override, fail-closed route drift")


if __name__ == "__main__":
    asyncio.run(main())
