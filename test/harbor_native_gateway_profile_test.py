"""Offline regression against the real, pinned Hermes/Harbor interpreters."""
import asyncio
import json
import shutil
import subprocess
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace

from scripts.harbor_hermes_codex_oauth import HermesCodexOAuth


def test_remote_workspace_root_uses_task_pod_mount():
    remote_root = "/workspace/trpc"
    runner = object.__new__(HermesCodexOAuth)
    runner.options = SimpleNamespace(ace_workspace_root=remote_root)
    harbor_environment = SimpleNamespace(
        task_env_config=SimpleNamespace(workdir="/work/tasks/D1")
    )
    assert runner._resolve_remote_workspace_root(
        harbor_environment, {"workspace_root": remote_root}
    ) == remote_root


def test_native_session_counters_feed_harbor_metrics():
    runner = object.__new__(HermesCodexOAuth)
    runner.model_name = "openai-codex/gpt-6-luna"
    runner._version = "v0.22.3"
    session = {
        "id": "fixture-session", "messages": [
            {"role": "user", "content": "fixture"},
            {"role": "assistant", "content": "answer"},
        ],
        "input_tokens": 23, "output_tokens": 5,
        "cache_read_tokens": 28, "cache_write_tokens": 2,
    }
    trajectory = runner._convert_hermes_session_to_atif(json.dumps(session), "fixture")
    assert trajectory.final_metrics.total_prompt_tokens == 53
    assert trajectory.final_metrics.total_completion_tokens == 5
    assert trajectory.final_metrics.total_cached_tokens == 28


async def test_large_stdin_uses_native_harbor_upload():
    from unittest.mock import patch
    runner = object.__new__(HermesCodexOAuth)
    uid = "01234567-89ab-cdef-0123-456789abcdef"
    identity = {"api": SimpleNamespace(read_namespaced_pod=lambda **_: SimpleNamespace(
        metadata=SimpleNamespace(uid=uid))), "namespace": "fixture", "pod": "fixture", "uid": uid}
    payload = b"x" * 150_000
    calls = []

    async def execute(*, command, cwd, timeout_sec):
        calls.append(command)
        return SimpleNamespace(return_code=0, stdout="", stderr="")

    async def upload(source, target):
        assert Path(source).read_bytes() == payload
        assert "/tmp/ace-hermes-stdin-" in target and target.endswith("/input")
        calls.append("native upload")

    with patch("scripts.harbor_kubernetes_exec_proxy._validate_pod"):
        result = await runner._execute_task_command(
            SimpleNamespace(exec=execute, upload_file=upload), identity,
            "cat", "/workspace/trpc", 30, payload,
        )
    assert result["return_code"] == 0
    assert len(calls) == 4 and calls[1] == "native upload"
    assert calls[2].startswith("/bin/sh -c cat < /tmp/ace-hermes-stdin-")
    assert calls[3].startswith("rm -f -- /tmp/ace-hermes-stdin-")


async def main():
    await test_large_stdin_uses_native_harbor_upload()
    endpoint = "http://bifrost.ace-local.svc.cluster.local:8080/chatgpt_passthrough/backend-api/codex"
    remote_root = "/workspace/trpc"
    pod_uid = "01234567-89ab-cdef-0123-456789abcdef"
    runner = object.__new__(HermesCodexOAuth)
    test_remote_workspace_root_uses_task_pod_mount()
    test_native_session_counters_feed_harbor_metrics()
    with tempfile.TemporaryDirectory() as directory:
        home = Path(directory) / "hermes"
        routing = home / "plugins/ace-workspace-routing"
        terminal = home / "plugins/ace_harbor_task"
        routing.mkdir(parents=True)
        home.chmod(0o700)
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
        approved = runner._provider_config(runner._build_config_yaml("gpt-6-luna", None), "medium", False, endpoint, remote_root)
        import yaml
        requested = runner._provider_config(
            runner._build_config_yaml("gpt-6-luna", None), "medium", False, endpoint, remote_root,
            context_length=500_000, compression_threshold_tokens=400_000,
        )
        parsed = yaml.safe_load(requested)
        assert parsed["model"]["context_length"] == 500_000
        assert parsed["compression"]["threshold_tokens"] == 400_000
        assert parsed["compression"]["threshold"] == 0.95
        assert parsed["compression"]["abort_on_summary_failure"] is True
        assert parsed["tool_budget"]["mcp_result_size_chars"] == 100_000

        config.write_text(requested, encoding="utf-8")
        # Exercise Hermes's actual lazy provider lifecycle and lossless spill
        # storage before the first terminal tool call. No model or real task pod.
        subprocess.run(runner._native_runtime_program("""
import importlib.util, os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from agent.terminal_env_registry import register_provider
from tools.terminal_tool_lifecycle import get_active_env
from tools.tool_result_storage import maybe_persist_tool_result, extract_persisted_path
from tools.budget_config import budget_for_context_window
from agent.context_compressor import ContextCompressor
for reservation in (None, 32768, 65536):
    compressor = ContextCompressor(
        model="gpt-6-luna", provider="openai-codex", config_context_length=500000,
        threshold_percent=0.95, threshold_tokens_cap=400000,
        max_tokens=reservation, quiet_mode=True,
    )
    assert compressor.context_length == 500000 and compressor.threshold_tokens == 400000
spec = importlib.util.spec_from_file_location("harbor_fixture", os.environ["ACE_FIXTURE_TERMINAL_PLUGIN"])
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)
hooks = {}
plugin.register(SimpleNamespace(register_terminal_environment_provider=register_provider,
    register_hook=lambda name, callback: hooks.update({name: callback})))
assert get_active_env("fixture") is None
with patch("tools.terminal_tool._start_cleanup_thread"):
    hooks["pre_llm_call"](task_id="fixture", session_id="fixture")
active = get_active_env("fixture")
assert isinstance(active, plugin.HarborTaskEnvironment)
payload = "graph row\\n" * 15000
stored = {}
def remote(socket, request, **kwargs):
    command = request["command"]
    if command.startswith("test -r "):
        return {"stdout": "", "stderr": "", "returnCode": 1}
    if "cat > " in command:
        stored["payload"] = request["stdinData"]
        return {"stdout": "", "stderr": "", "returnCode": 0}
    if command.startswith("wc -c < "):
        return {"stdout": str(len(stored["payload"].encode())), "stderr": "", "returnCode": 0}
    raise AssertionError(command)
plugin.request_once = remote
budget = budget_for_context_window(500000)
assert budget.resolve_threshold("mcp__codebase_memory_mcp__search_code") == 100000
result = maybe_persist_tool_result(payload, "mcp__codebase_memory_mcp__search_code", "fixture", env=active, config=budget)
assert extract_persisted_path(result) == "/tmp/hermes-results/fixture.txt", result[:400]
assert stored["payload"] == payload
print("Native eager environment + lossless 150K spill: PASS")
"""), env=runner._runtime_environment({
            "HOME": directory, "HERMES_HOME": str(home),
            "ACE_HARBOR_TASK_WORKSPACE_ROOT": remote_root,
            "TERMINAL_ENV": "ace_harbor_task", "TERMINAL_CWD": remote_root,
            "ACE_HARBOR_TASK_SOCKET": str(Path(directory) / "fixture.sock"),
            "ACE_FIXTURE_TERMINAL_PLUGIN": str(next(path for path in (Path(__file__).resolve().parents[1] / "integrations/hermes/harbor_task_terminal/__init__.py", Path("/opt/ace/integrations/hermes/harbor_task_terminal/__init__.py")) if path.is_file())),
        }), check=True, timeout=30)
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
        # Load the actual routing plugin with the same cluster DNS endpoint and
        # prederived binding as the trusted Runner; verify registration, not just config.
        shutil.copyfile("/opt/ace/integrations/hermes/ace-workspace-routing/__init__.py",
                        routing / "__init__.py")
        subprocess.run(runner._native_runtime_program("""
import importlib.util, os
from pathlib import Path
from agent import conversation_loop, turn_api_call
path = Path(os.environ["HERMES_HOME"]) / "plugins/ace-workspace-routing/__init__.py"
spec = importlib.util.spec_from_file_location("routing_fixture", path)
routing = importlib.util.module_from_spec(spec)
spec.loader.exec_module(routing)
routing.register(None)
assert getattr(conversation_loop.run_conversation, "_ace_workspace_binding", None)
assert conversation_loop.perform_api_call is turn_api_call.perform_api_call
"""), env=runner._runtime_environment(env), check=True, timeout=30)
        # Use the pinned Hermes stdio client and CBM server. Only the Kubernetes
        # transport is replaced by a local subprocess in this offline fixture.
        proxy = Path(directory) / "cbm-proxy.py"
        proxy.write_text("""
import os, sys
assert sys.argv[1:] == ["mcp"]
assert os.environ["ACE_HARBOR_TASK_NAMESPACE"] == "fixture-namespace"
assert os.environ["ACE_HARBOR_TASK_POD"] == "fixture-pod"
assert os.environ["ACE_HARBOR_TASK_POD_UID"] == "01234567-89ab-cdef-0123-456789abcdef"
assert os.environ["ACE_HARBOR_REMOTE_CBM_CACHE_DIR"] == "/root/.cache/ace-harbor/cbm-cache"
assert os.environ["KUBERNETES_SERVICE_HOST"] == "127.0.0.1"
assert os.environ["KUBERNETES_SERVICE_PORT"] == "443"
assert os.environ["HERMES_HOME"].endswith("/hermes")
assert "ACE_FIXTURE_PRIVATE_TOKEN" not in os.environ
binary = "/opt/ace/runtime/native/codebase-memory-mcp"
os.execv(binary, [binary])
""", encoding="utf-8")
        cache, runtime = Path(directory) / "cbm-cache", Path(directory) / "cbm-run"
        cache.mkdir(mode=0o700)
        runtime.mkdir(mode=0o700)
        subprocess.run(runner._native_runtime_program("""
import importlib.util, os
from pathlib import Path
spec = importlib.util.spec_from_file_location('bootstrap', '/opt/ace/integrations/hermes/ace-workspace-routing/native_bootstrap.py')
bootstrap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bootstrap)
binary = Path('/opt/ace/runtime/native/codebase-memory-mcp')
home = Path(os.environ['HERMES_HOME'])
bootstrap.install_original(binary, home, Path.cwd())
bootstrap.configure_native_profile(binary, home, Path(os.environ['CBM_ALLOWED_ROOT']),
    Path(os.environ['CBM_CACHE_DIR']), Path(os.environ['CBM_RUNTIME_DIR']), diagnostics=True)
bootstrap.approve_original_hook(binary)
from hermes_cli.oneshot import _validate_explicit_toolsets
selected, error = _validate_explicit_toolsets("terminal,file,codebase-memory-mcp")
assert error is None and set(selected) == {"terminal", "file", "codebase-memory-mcp"}
from tools.mcp_tool_discovery import discover_mcp_tools
from tools.mcp_tool_lifecycle import shutdown_mcp_servers
from model_tools import _select_tool_names, get_tool_definitions
from tools.tool_search import load_config_readonly as tool_search_config
try:
    expected = {"mcp__codebase_memory_mcp__" + name for name in bootstrap.READ_TOOLS}
    names = set(discover_mcp_tools(allowed_mcp_names=["codebase-memory-mcp"]))
    assert names == expected, (names, expected - names)
    assert expected <= _select_tool_names(selected, None, quiet_mode=True)
    assert tool_search_config().enabled == "off"
    visible = {tool["function"]["name"] for tool in get_tool_definitions(selected, quiet_mode=True)}
    assert expected <= visible, (expected - visible, visible)
    assert not visible.intersection({"tool_search", "tool_describe", "tool_call"})
finally:
    shutdown_mcp_servers(names={"codebase-memory-mcp"})
"""), env=runner._runtime_environment({
            **env, "ACE_HARBOR_CBM_CLI_PROXY": str(proxy),
            "ACE_HARBOR_CBM_PROXY_PYTHON": "/opt/harbor/bin/python",
            "CBM_ALLOWED_ROOT": remote_root, "CBM_CACHE_DIR": str(cache), "CBM_RUNTIME_DIR": str(runtime),
            "ACE_HARBOR_TASK_NAMESPACE": "fixture-namespace",
            "ACE_HARBOR_TASK_POD": "fixture-pod",
            "ACE_HARBOR_REMOTE_CBM_CACHE_DIR": "/root/.cache/ace-harbor/cbm-cache",
            "KUBERNETES_SERVICE_HOST": "127.0.0.1", "KUBERNETES_SERVICE_PORT": "443",
            "ACE_FIXTURE_PRIVATE_TOKEN": "fixture-only",
        }), check=True, timeout=120)
        approved = config.read_text(encoding="utf-8")
        await runner._verify_native_gateway_profile(env)
        assert auth.read_bytes() == original, "read-only verifier mutated fixture credentials"

        async def reject(reason, *, recover_quota=False):
            try:
                await runner._verify_native_gateway_profile(env, recover_quota=recover_quota)
            except RuntimeError as error:
                prefix = f"Hermes native Bifrost route verification failed: {reason}"
                assert str(error) == prefix, str(error)
            else:
                raise AssertionError(f"Native profile accepted invalid route: {reason}")

        # A persisted provider cooldown is not a route drift or a missing credential.
        # Preserve native quota semantics and never refresh from the read-only guard.
        blocked = json.loads(original)
        blocked["credential_pool"]["openai-codex"][0].update({
            "last_status": "exhausted", "last_error_code": 429,
            "last_error_reset_at": time.time() + 3600,
            "last_error_message": "private fixture diagnostic",
        })
        auth.write_text(json.dumps(blocked), encoding="utf-8")
        blocked_bytes = auth.read_bytes()
        await reject("oauth-native-cooldown-unverified")
        assert auth.read_bytes() == blocked_bytes, "read-only verifier cleared the native cooldown"
        # Exercise the original resolver, not a local replacement for its
        # cooldown logic. Stub only the native network probe in the child;
        # the offline fixture has no real credential or external network.
        native_program = runner._native_runtime_program
        marker = Path(directory) / "quota-probe-observed"

        def with_probe(program, args=None, *, restored):
            fixture = """
from pathlib import Path
from hermes_cli import auth_codex
def fixture_probe(entry):
    assert auth_codex._codex_usage_probe_url(auth_codex._codex_pool_route_base_url(entry.get("base_url"))) == EXPECTED_USAGE
    Path(MARKER).write_text("observed")
    return RESTORED
auth_codex._probe_codex_pool_entry_quota_restored = fixture_probe
""".replace("EXPECTED_USAGE", repr(endpoint.removesuffix("/codex") + "/wham/usage")).replace("MARKER", repr(str(marker))).replace("RESTORED", repr(restored))
            return native_program(fixture + program, args)

        runner._native_runtime_program = lambda program, args=None: with_probe(program, args, restored=False)
        await reject("oauth-native-cooldown-unverified", recover_quota=True)
        assert marker.is_file(), "native quota recovery was not attempted"
        assert auth.read_bytes() == blocked_bytes, "negative quota result cleared the native cooldown"
        marker.unlink()
        runner._native_runtime_program = lambda program, args=None: with_probe(program, args, restored=True)
        await runner._verify_native_gateway_profile(env, recover_quota=True)
        assert marker.is_file(), "native quota restoration was not observed"
        await runner._verify_native_gateway_profile(env)
        assert auth.read_bytes() != blocked_bytes, "native positive recovery did not update cooldown"
        marker.unlink()
        auth.write_bytes(blocked_bytes)
        multiple = json.loads(blocked_bytes)
        second = dict(multiple["credential_pool"]["openai-codex"][0], id="second-fixture")
        multiple["credential_pool"]["openai-codex"].append(second)
        auth.write_text(json.dumps(multiple), encoding="utf-8")
        multiple_bytes = auth.read_bytes()
        await reject("oauth-native-cooldown-unverified", recover_quota=True)
        assert not marker.exists() and auth.read_bytes() == multiple_bytes
        auth.write_bytes(blocked_bytes)
        config.write_text(approved.replace(endpoint, "https://chatgpt.com/backend-api/codex"), encoding="utf-8")
        await reject("model-profile", recover_quota=True)
        assert not marker.exists() and auth.read_bytes() == blocked_bytes
        config.write_text(approved, encoding="utf-8")
        runner._native_runtime_program = native_program
        # Native expiry, including milliseconds, is not a permanent local ban.
        for scale in (1, 1000):
            elapsed = json.loads(blocked_bytes)
            elapsed["credential_pool"]["openai-codex"][0]["last_error_reset_at"] = (time.time() - 60) * scale
            auth.write_text(json.dumps(elapsed), encoding="utf-8")
            elapsed_bytes = auth.read_bytes()
            await runner._verify_native_gateway_profile(env)
            assert auth.read_bytes() == elapsed_bytes, "read-only expiry check altered the profile"
        unavailable = json.loads(blocked_bytes)
        entry = unavailable["credential_pool"]["openai-codex"][0]
        for field in ("last_error_code", "last_error_message", "last_status"):
            entry.pop(field)
        auth.write_text(json.dumps(unavailable), encoding="utf-8")
        unavailable_bytes = auth.read_bytes()
        await reject("oauth-unavailable")
        assert auth.read_bytes() == unavailable_bytes
        auth.write_text("malformed fixture profile", encoding="utf-8")
        await reject("unexpected-auth-store")
        auth.write_bytes(original)

        legacy = {"version": 1, "active_provider": "openai-codex", "providers": {
            "openai-codex": {"auth_mode": "chatgpt", "tokens": {
                "access_token": "fixture-legacy-access", "refresh_token": "fixture-legacy-refresh",
            }},
        }}
        auth.write_text(json.dumps(legacy), encoding="utf-8")
        oauth = SimpleNamespace(initial_auth=auth.read_bytes())
        runner._stage_gateway_credentials(auth, oauth, endpoint)
        staged = auth.read_bytes()
        assert oauth.initial_auth == staged
        await runner._verify_native_gateway_profile(env)
        assert auth.read_bytes() == staged
        auth.write_bytes(original)

        legacy_env = home / ".env"
        legacy_env.write_text(f"HERMES_CODEX_BASE_URL={endpoint}\n", encoding="utf-8")
        await reject("legacy-override")
        legacy_env.unlink()
        config.write_text(approved.replace(endpoint, "https://chatgpt.com/backend-api/codex"), encoding="utf-8")
        await reject("model-profile")
        assert auth.read_bytes() == original, "negative verifier mutated fixture credentials"
    print("PASS: pinned Hermes and original CBM profile; read-only OAuth cooldown, unavailable and route drift fail closed")


if __name__ == "__main__":
    asyncio.run(main())
