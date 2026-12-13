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
    runner._version = "v0.22.4"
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


def test_native_session_tree_counters_feed_harbor_metrics():
    import hashlib
    from scripts.harbor_native_usage import FIELDS, SCOPE
    runner = object.__new__(HermesCodexOAuth)
    runner.model_name = "openai-codex/gpt-6-luna"
    runner._version = "v0.22.4"
    tip = dict(zip(FIELDS, (23, 5, 28, 2, 1, 2)))
    root = dict(zip(FIELDS, (100, 10, 20, 0, 3, 4)))
    child = dict(zip(FIELDS, (60, 6, 8, 1, 2, 3)))
    session = {"id": "tip", **tip, "messages": [
        {"role": "user", "content": "fixture"},
        {"role": "assistant", "content": "answer"},
    ]}
    raw = json.dumps(session)
    digest = lambda value: hashlib.sha256(value.encode()).hexdigest()
    report = {"schemaVersion": 1, "scope": SCOPE,
              "sessionSha256": digest(raw), "rootSessionIdSha256": digest("root"),
              "tipSessionIdSha256": digest("tip"), "auxiliaryByTask": {},
              "segments": [{"idSha256": digest(key), "kind": kind, **counts}
                           for key, kind, counts in (("root", "primary", root),
                                                     ("tip", "primary", tip),
                                                     ("child", "delegate", child))]}
    runner._native_usage_scope = report
    trajectory = runner._convert_hermes_session_to_atif(raw, "fixture")
    assert trajectory.final_metrics.total_prompt_tokens == 242
    assert trajectory.final_metrics.total_completion_tokens == 21
    assert trajectory.final_metrics.total_cached_tokens == 56
    assert runner._extract_native_session_id(raw) == digest("root")
    # Never substitute a valid-looking tip total for unavailable tree usage.
    runner._native_usage_scope = None
    trajectory = runner._convert_hermes_session_to_atif(raw, "fixture")
    assert trajectory.final_metrics.total_prompt_tokens is None
    assert trajectory.final_metrics.total_completion_tokens is None


class _FixtureTaskEnvironment:
    """The pinned Harbor backend binds exec and upload to self._api."""
    _compose_mode = False

    def __init__(self, uid):
        self.uid = uid
        self.namespace = "fixture"
        self.pod_name = "fixture"
        self.clients = []
        self.closed = []
        self._core_api = self._new_client()

    def _new_client(self):
        client = SimpleNamespace(read_namespaced_pod=lambda **_: SimpleNamespace(
            metadata=SimpleNamespace(uid=self.uid)))
        self.clients.append(client)
        return client

    @property
    def _api(self):
        return self._core_api

    async def _acquire_client(self):
        return self._new_client()

    async def _release_client(self):
        self.closed.append(self._core_api)


async def test_parallel_task_commands_use_distinct_harbor_clients():
    from unittest.mock import patch
    runner = object.__new__(HermesCodexOAuth)
    uid = "01234567-89ab-cdef-0123-456789abcdef"
    active = set()
    seen = []
    overlap = asyncio.Event()

    class TaskEnvironment(_FixtureTaskEnvironment):
        async def exec(self, *, command, cwd, timeout_sec):
            client_id = id(self._api)
            assert client_id not in active, "concurrent commands share the SDK client"
            active.add(client_id)
            seen.append(self._api)
            try:
                if len(active) == 2:
                    overlap.set()
                await asyncio.wait_for(overlap.wait(), 2)
                return SimpleNamespace(return_code=0, stdout=command, stderr="")
            finally:
                active.remove(client_id)

    environment = TaskEnvironment(uid)
    original = environment._api
    identity = {"api": original, "namespace": "fixture", "pod": "fixture", "uid": uid}
    checked = []

    def validate(api, namespace, pod, expected_uid):
        assert (namespace, pod, expected_uid) == ("fixture", "fixture", uid)
        checked.append(api)

    with patch("scripts.harbor_kubernetes_exec_proxy._validate_pod", side_effect=validate):
        results = await asyncio.gather(*(
            runner._execute_task_command(environment, identity, command, "/workspace/trpc", 30, None)
            for command in ("first", "second")
        ))
    assert [r["stdout"] for r in results] == ["first", "second"]
    assert len(seen) == 2 and seen[0] is not seen[1]
    assert all(client is not original for client in seen)
    assert {id(c) for c in checked} == {id(c) for c in seen}
    assert {id(c) for c in environment.closed} == {id(c) for c in seen}
    assert environment._api is original

    # The per-command UID check must still fail closed after pod replacement.
    environment.uid = "ffffffff-ffff-ffff-ffff-ffffffffffff"
    with patch("scripts.harbor_kubernetes_exec_proxy._validate_pod"):
        try:
            await runner._execute_task_command(environment, identity, "never", "/workspace/trpc", 30, None)
        except RuntimeError as error:
            assert "pod was replaced" in str(error)
        else:
            raise AssertionError("replaced pod was accepted")
    assert len(seen) == 2 and len(environment.closed) == 3


async def test_task_client_released_on_cancellation():
    from unittest.mock import patch
    runner = object.__new__(HermesCodexOAuth)
    uid = "01234567-89ab-cdef-0123-456789abcdef"
    started = asyncio.Event()

    class TaskEnvironment(_FixtureTaskEnvironment):
        async def exec(self, **kwargs):
            started.set()
            await asyncio.Event().wait()

    environment = TaskEnvironment(uid)
    original = environment._api
    identity = {"api": original, "namespace": "fixture", "pod": "fixture", "uid": uid}
    with patch("scripts.harbor_kubernetes_exec_proxy._validate_pod"):
        task = asyncio.create_task(runner._execute_task_command(
            environment, identity, "cancel", "/workspace/trpc", 30, None))
        await asyncio.wait_for(started.wait(), 2)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        else:
            raise AssertionError("command cancellation was swallowed")
    assert len(environment.clients) == 2
    assert environment.closed == [environment.clients[1]]
    assert environment._api is original

    environment._compose_mode = True
    try:
        await runner._execute_task_command(
            environment, identity, "never", "/workspace/trpc", 30, None)
    except RuntimeError as error:
        assert "single-container" in str(error)
    else:
        raise AssertionError("compose task was accepted")
    assert len(environment.clients) == 2
    assert environment._api is original


async def test_large_stdin_uses_native_harbor_upload():
    from unittest.mock import patch
    runner = object.__new__(HermesCodexOAuth)
    uid = "01234567-89ab-cdef-0123-456789abcdef"
    environment = _FixtureTaskEnvironment(uid)
    identity = {"api": environment._api, "namespace": "fixture", "pod": "fixture", "uid": uid}
    payload = b"x" * 150_000
    calls = []

    async def execute(*, command, cwd, timeout_sec):
        calls.append(command)
        return SimpleNamespace(return_code=0, stdout="", stderr="")

    async def upload(source, target):
        assert Path(source).read_bytes() == payload
        assert "/tmp/ace-hermes-stdin-" in target and target.endswith("/input")
        calls.append("native upload")

    environment.exec = execute
    environment.upload_file = upload
    with patch("scripts.harbor_kubernetes_exec_proxy._validate_pod"):
        result = await runner._execute_task_command(
            environment, identity,
            "cat", "/workspace/trpc", 30, payload,
        )
    assert result["return_code"] == 0
    assert len(calls) == 4 and calls[1] == "native upload"
    assert calls[2].startswith("/bin/sh -c cat < /tmp/ace-hermes-stdin-")
    assert calls[3].startswith("rm -f -- /tmp/ace-hermes-stdin-")


async def test_gateway_pre_send_exit_75_retried_once_only():
    from unittest.mock import AsyncMock, patch

    observed = "Hermes couldn't start the model connection: Gateway could not start: the gateway\r\nexited with status 75 before it could serve:. Your message was not sent."
    runner = object.__new__(HermesCodexOAuth)
    oauth_checks = []
    oauth = SimpleNamespace(assert_healthy=lambda: oauth_checks.append("healthy"))
    with tempfile.TemporaryDirectory() as d:
        runner.logs_dir = d
        results = [(1, observed, ""), (0, "accepted", "")]
        attempts = []

        async def fake_run(args, env, oauth_arg):
            assert oauth_arg is oauth
            attempts.append(tuple(args))
            return results.pop(0)

        with patch.object(runner, "_run_hermes", side_effect=fake_run), \
             patch("scripts.harbor_hermes_codex_oauth.asyncio.sleep", new=AsyncMock()) as sleep:
            assert await runner._run_hermes_with_gateway_startup_retry(["-Q"], {}, oauth) == (0, "accepted", "")
            sleep.assert_awaited_once_with(2)
        assert len(attempts) == 2 and oauth_checks == ["healthy"]
        assert json.loads((Path(d) / "gateway-startup-retry.json").read_text()) == {
            "reason": "gateway-exit-75-before-send", "retryCount": 1}
        # If the startup still fails on attempt two, stop; never launch a third process.
        runner = object.__new__(HermesCodexOAuth)
        runner.logs_dir = d
        again = AsyncMock(side_effect=[(1, observed, ""), (1, observed, "")])
        with patch.object(runner, "_run_hermes", new=again), \
             patch("scripts.harbor_hermes_codex_oauth.asyncio.sleep", new=AsyncMock()) as sleep:
            assert await runner._run_hermes_with_gateway_startup_retry(
                ["-Q"], {}, SimpleNamespace(assert_healthy=lambda: None)) == (1, observed, "")
            assert again.await_count == 2
            sleep.assert_awaited_once_with(2)
        # No retry for quota, credential failures, other exit-75s, or a request that may have sent.
        for code, message in [(75, observed), (1, "provider 429"),
                              (1, "gateway exited with status 75"),
                              (1, observed.replace("Your message was not sent", "Request may have been sent"))]:
            runner = object.__new__(HermesCodexOAuth)
            runner.logs_dir = d
            with patch.object(runner, "_run_hermes", new=AsyncMock(return_value=(code, message, ""))) as fake, \
                 patch("scripts.harbor_hermes_codex_oauth.asyncio.sleep", new=AsyncMock()) as sleep:
                assert await runner._run_hermes_with_gateway_startup_retry(["-Q"], {}, oauth) == (code, message, "")
                fake.assert_awaited_once()
                sleep.assert_not_awaited()
        assert oauth_checks == ["healthy"]


def test_native_file_search_does_not_report_pruned_directories():
    # Upstream regression 1541858, executed against the installed Hermes runtime.
    program = """
from pathlib import Path
from tempfile import TemporaryDirectory
from tools.file_operations import ShellFileOperations
from tools.environments.local import LocalEnvironment

with TemporaryDirectory() as directory:
    root = Path(directory) / "repo"
    (root / ".git" / "objects").mkdir(parents=True)
    (root / "pkg" / ".cache").mkdir(parents=True)
    (root / "pkg" / "nodes.yaml").write_text("x")
    (root / "pkg" / "wanted").mkdir()
    ops = ShellFileOperations(LocalEnvironment("/"))
    assert ops._search_directories_with_find("nodes.yaml", str(root), 50)[0] == []
    assert ops._search_directories_with_find("*callProcedure*", str(root), 50)[0] == []
    assert ops._search_directories_with_find("wanted", str(root), 50)[0] == [str(root / "pkg" / "wanted")]
"""
    subprocess.run(["/opt/hermes/bin/python", "-c", program], check=True, timeout=30)


def test_native_request_component_profile():
    program = r"""
import hashlib
import json
import os
from types import SimpleNamespace
from unittest.mock import patch
from agent import turn_api_request as native
from agent.api_request_hooks import ApiRequestHooksMixin

class Agent(ApiRequestHooksMixin):
    session_id = "fixture"
    platform = "cli"
    model = "fixture-model"
    provider = "openai-codex"
    base_url = "http://fixture.invalid"
    api_mode = "codex_responses"
    max_tokens = 4096
    tools = []

agent = Agent()
tools = [{"type": "function", "name": "fixture", "description": "x" * 80000}]
body = {"input": [{"role": "user", "content": "fixture"}], "instructions": "fixture",
        "tools": tools, "store": False}
encoded = json.dumps(tools, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
expected = {"bytes": len(encoded), "count": 1, "sha256": hashlib.sha256(encoded).hexdigest()}
before = json.dumps(body, sort_keys=True)
with patch.dict(os.environ, {"HERMES_OBSERVE_REQUEST_COMPONENTS": "1"}), \
     patch("hermes_cli.lifecycle.has_hook", return_value=True), \
     patch("hermes_cli.lifecycle.invoke_hook") as hook:
    native._fire_pre_api_request_hook(
        agent, body, body["input"], [], messages=body["input"],
        original_user_message="fixture", approx_tokens=10, total_chars=7,
        retry_count=0, api_call_count=1, api_request_id="fixture-request",
        api_start_time=0, effective_task_id="fixture-task", turn_id="fixture-turn")
    hook.assert_called_once()
    assert hook.call_args.args == ("pre_api_request",)
    assert hook.call_args.kwargs["request_tool_profile"] == expected
    # Native sanitized preview cannot contain the full large schema.
    assert len(json.dumps(hook.call_args.kwargs["request"])) < len(encoded)
    assert json.dumps(body, sort_keys=True) == before
with patch.dict(os.environ, {"HERMES_OBSERVE_REQUEST_COMPONENTS": ""}):
    assert native._request_tool_profile(body) is None
"""
    subprocess.run(["/opt/hermes/bin/python", "-c", program], check=True, timeout=30)


def test_long_native_managed_profile():
    """Use actual native IPC and MCP discovery, no provider or remote transport."""
    program = r"""
import importlib.util, os, shutil, subprocess, tempfile
from pathlib import Path
spec = importlib.util.spec_from_file_location('bootstrap', '/opt/ace/integrations/hermes/ace-workspace-routing/native_bootstrap.py')
bootstrap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bootstrap)
binary = Path('/opt/ace/runtime/native/codebase-memory-mcp')
with tempfile.TemporaryDirectory(prefix='ace-long-profile-') as temporary:
    root = Path(temporary)
    home = root / 'home'
    profile = home / '.hermes/profiles' / ('guarded-' + 'x' * 100)
    home.mkdir(mode=0o700)
    profile.mkdir(parents=True, mode=0o700)
    repo = root / 'repo'
    repo.mkdir()
    # The trusted Runner intentionally has no Git executable. Native IPC and
    # scoped MCP discovery work with a plain source directory, without task-pod access.
    (repo / 'fixture.py').write_text('def guarded_fixture():\n    return 42\n')
    os.environ.update(HOME=str(home), HERMES_HOME=str(profile), XDG_CACHE_HOME=str(home / 'cache'))
    os.chdir(repo)
    assert not bootstrap._native_runtime_path_fits(profile / 'ace-managed-cbm/runtime')
    assert bootstrap.activate_managed_profile(binary, profile, repo) == bootstrap.READ_TOOLS
    storage = bootstrap.managed_storage(profile, repo)
    bootstrap.verify_native_profile_binding(binary, repo, storage)
    runtime = Path(storage['CBM_RUNTIME_DIR'])
    assert bootstrap._native_runtime_path_fits(runtime)
    assert not runtime.is_relative_to(profile)
    assert Path(storage['CBM_CACHE_DIR']).is_relative_to(profile)
    from tools.mcp_tool_discovery import discover_mcp_tools
    from tools.mcp_tool_lifecycle import shutdown_mcp_servers
    try:
        expected = {'mcp__codebase_memory_mcp__' + name for name in bootstrap.READ_TOOLS}
        assert set(discover_mcp_tools(allowed_mcp_names=['codebase-memory-mcp'])) == expected
    finally:
        shutdown_mcp_servers(names={'codebase-memory-mcp'})
        # Only the unique disposable fixture's native daemon is stopped.
        subprocess.run([str(binary), 'daemon', 'stop'], env={**os.environ, **storage},
                       check=True, timeout=30, capture_output=True)
        shutil.rmtree(runtime)
    print('PASS: long managed profile, original CBM daemon, all 12 scoped tools')
"""
    subprocess.run(["/opt/hermes/bin/python", "-I", "-c", program], check=True, timeout=90)


async def main():
    test_native_request_component_profile()
    test_long_native_managed_profile()
    test_native_file_search_does_not_report_pruned_directories()
    await test_gateway_pre_send_exit_75_retried_once_only()
    await test_parallel_task_commands_use_distinct_harbor_clients()
    await test_task_client_released_on_cancellation()
    await test_large_stdin_uses_native_harbor_upload()
    endpoint = "http://bifrost.ace-local.svc.cluster.local:8080/chatgpt_passthrough/backend-api/codex"
    remote_root = "/workspace/trpc"
    pod_uid = "01234567-89ab-cdef-0123-456789abcdef"
    runner = object.__new__(HermesCodexOAuth)
    test_remote_workspace_root_uses_task_pod_mount()
    test_native_session_counters_feed_harbor_metrics()
    test_native_session_tree_counters_feed_harbor_metrics()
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
        assert parsed["auxiliary"]["title_generation"]["model_upgrade_enabled"] is False
        assert parsed["tools"]["tool_search"]["enabled"] == "off"
        control = yaml.safe_load(runner._provider_config(
            runner._build_config_yaml("gpt-6-luna", None), "medium", False, endpoint, remote_root,
            context_length=500_000, compression_threshold_tokens=400_000,
            tool_search_mode="eager-core-manifest",
        ))
        assert control["tools"]["tool_search"] == {"enabled": "on", "defer": [], "listing": "auto"}
        selective = yaml.safe_load(runner._provider_config(
            runner._build_config_yaml("gpt-6-luna", None), "medium", False, endpoint, remote_root,
            context_length=500_000, compression_threshold_tokens=400_000,
            tool_search_mode="selective-cbm",
        ))
        assert selective["tools"]["tool_search"] == {**control["tools"]["tool_search"], "eager": [
            "mcp__codebase_memory_mcp__trace_path", "mcp__codebase_memory_mcp__get_code_snippet",
            "mcp__codebase_memory_mcp__search_code", "mcp__codebase_memory_mcp__check_index_coverage",
        ]}
        primary_control = yaml.safe_load(runner._provider_config(
            runner._build_config_yaml("gpt-6-luna", None), "medium", False, endpoint, remote_root,
            context_length=500_000, compression_threshold_tokens=400_000,
            tool_search_mode="cbm-primary", native_cbm_enabled=False,
        ))
        assert primary_control == parsed
        primary = yaml.safe_load(runner._provider_config(
            runner._build_config_yaml("gpt-6-luna", None), "medium", False, endpoint, remote_root,
            context_length=500_000, compression_threshold_tokens=400_000,
            tool_search_mode="cbm-primary", native_cbm_enabled=True,
        ))
        assert primary["tools"]["tool_search"] == {
            **selective["tools"]["tool_search"],
            "eager": ["mcp__codebase_memory_mcp__get_code_snippet", "terminal", "read_file", "search_files", "skills_list"],
            "defer": ["patch", "process_manage", "write_file", "skill_view"],
            "listing_max_tokens": 400,
        }
        assert primary["skills"] == {
            **parsed.get("skills", {}), "auto_load": ["codebase-memory"], "project_discovery": False,
            "trusted_project_dirs": [], "external_dirs": [], "create_dir": "", "inline_shell": False,
        }
        assert runner._retrieval_tool_args("cbm-primary", True) == [
            "--toolsets", "terminal,file,skills,codebase-memory-mcp"]
        assert runner._retrieval_tool_args("cbm-primary", False) == [
            "--toolsets", "terminal,file"]
        assert runner._retrieval_tool_args("selective-cbm", True) == [
            "--toolsets", "terminal,file,codebase-memory-mcp", "--skills", "codebase-memory"]
        graph_control = yaml.safe_load(runner._provider_config(
            runner._build_config_yaml("gpt-6-luna", None), "medium", False, endpoint, remote_root,
            context_length=500_000, compression_threshold_tokens=400_000,
            tool_search_mode="graph-primary", native_cbm_enabled=False,
        ))
        assert graph_control == parsed
        graph_yaml = runner._provider_config(
            runner._build_config_yaml("gpt-6-luna", None), "medium", False, endpoint, remote_root,
            context_length=500_000, compression_threshold_tokens=400_000,
            tool_search_mode="graph-primary", native_cbm_enabled=True,
        )
        graph = yaml.safe_load(graph_yaml)
        graph_settings = {**primary["tools"]["tool_search"],
            "eager": ["mcp__codebase_memory_mcp__get_code_snippet",
                      "mcp__codebase_memory_mcp__search_graph", "read_file", "skills_list"],
            "defer": ["patch", "process_manage", "write_file", "skill_view", "terminal", "search_files"]}
        assert graph["tools"]["tool_search"] == graph_settings
        assert graph["skills"] == primary["skills"]
        assert runner._retrieval_tool_args("graph-primary", True) == runner._retrieval_tool_args("cbm-primary", True)
        assert runner._retrieval_tool_args("graph-primary", False) == runner._retrieval_tool_args("cbm-primary", False)
        bounded_control = yaml.safe_load(runner._provider_config(
            runner._build_config_yaml("gpt-6-luna", None), "medium", False, endpoint, remote_root,
            context_length=500_000, compression_threshold_tokens=400_000,
            tool_search_mode="bounded-primary", native_cbm_enabled=False,
        ))
        assert bounded_control == parsed
        bounded_yaml = runner._provider_config(
            runner._build_config_yaml("gpt-6-luna", None), "medium", False, endpoint, remote_root,
            context_length=500_000, compression_threshold_tokens=400_000,
            tool_search_mode="bounded-primary", native_cbm_enabled=True,
        )
        bounded = yaml.safe_load(bounded_yaml)
        bounded_settings = {**graph_settings,
            "eager": ["mcp__codebase_memory_mcp__search_graph", "read_file", "terminal", "skills_list"],
            "defer": ["patch", "process_manage", "write_file", "skill_view", "search_files"]}
        assert bounded["tools"]["tool_search"] == bounded_settings
        assert bounded["skills"] == {**primary["skills"], "auto_load": ["ace-cbm-routing"]}
        assert runner._retrieval_tool_args("bounded-primary", True) == runner._retrieval_tool_args("graph-primary", True)
        assert runner._retrieval_tool_args("bounded-primary", False) == runner._retrieval_tool_args("graph-primary", False)
        with tempfile.TemporaryDirectory() as resume_directory:
            home = Path(resume_directory)
            (home / "config.yaml").write_text(bounded_yaml, encoding="utf-8")
            runner._prepare_compact_skill_profile(home, resume=False, bounded=True)
            runner._prepare_routing_skill(home, resume=False)
            skill = home / "skills/ace-cbm-routing/SKILL.md"
            assert skill.read_text() == runner._ROUTING_SKILL
            runner._prepare_compact_skill_profile(home, resume=True, bounded=True)
            runner._prepare_routing_skill(home, resume=True)
            skill.write_text("changed")
            try:
                runner._prepare_routing_skill(home, resume=True)
            except RuntimeError as error:
                assert "Trusted routing skill changed" in str(error)
            else:
                raise AssertionError("Accepted modified routing skill")
            skill.unlink()
            try:
                runner._prepare_routing_skill(home, resume=True)
            except RuntimeError:
                pass
            else:
                raise AssertionError("Accepted missing routing skill")
            (home / "config.yaml").write_text(graph_yaml)
            try:
                runner._prepare_compact_skill_profile(home, resume=True, bounded=True)
            except RuntimeError:
                pass
            else:
                raise AssertionError("Accepted wrong autoload on resume")
        # Exercise the actual resume guard, not a mock of profile preparation.
        with tempfile.TemporaryDirectory() as resume_directory:
            resume_home = Path(resume_directory)
            resume_config = resume_home / "config.yaml"
            for mode_yaml in (yaml.safe_dump(primary), graph_yaml):
                resume_config.write_text(mode_yaml, encoding="utf-8")
                runner._prepare_compact_skill_profile(resume_home, resume=False)
                runner._prepare_compact_skill_profile(resume_home, resume=True)
                for field, value in (("auto_load", []), ("auto_load", ["codebase-memory", "foreign"]),
                                     ("project_discovery", True), ("inline_shell", True),
                                     ("external_dirs", ["/foreign"]), ("trusted_project_dirs", ["/foreign"]),
                                     ("create_dir", "/foreign")):
                    invalid = yaml.safe_load(mode_yaml)
                    invalid["skills"][field] = value
                    resume_config.write_text(yaml.safe_dump(invalid), encoding="utf-8")
                    try:
                        runner._prepare_compact_skill_profile(resume_home, resume=True)
                    except RuntimeError as error:
                        assert "Trusted compact skill configuration changed" in str(error)
                    else:
                        raise AssertionError(f"Accepted changed compact skill profile: {field}")
                (resume_home / ".no-bundled-skills").unlink()
                try:
                    runner._prepare_compact_skill_profile(resume_home, resume=True)
                except RuntimeError:
                    pass
                else:
                    raise AssertionError("Accepted missing compact skill marker")
        graph["tools"]["tool_search"] = primary["tools"]["tool_search"]
        assert graph == primary
        primary["tools"]["tool_search"] = parsed["tools"]["tool_search"]
        if "skills" in parsed:
            primary["skills"] = parsed["skills"]
        else:
            primary.pop("skills")
        assert primary == parsed
        selective["tools"]["tool_search"] = parsed["tools"]["tool_search"]
        assert selective == parsed
        # The discovery experiment must not alter other native Hermes config.
        control["tools"]["tool_search"] = parsed["tools"]["tool_search"]
        assert control == parsed

        config.write_text(requested, encoding="utf-8")
        # Original Dispatch + native spillover with an isolated fake Harbor exec endpoint.
        subprocess.run(runner._native_runtime_program(r"""
from pathlib import Path
import asyncio, json, os, shutil, tempfile, sys, hashlib
from types import SimpleNamespace
from unittest.mock import patch
import importlib.util
transport_spec=importlib.util.spec_from_file_location("dispatch_transport", Path(os.environ["ACE_FIXTURE_TERMINAL_PLUGIN"]).with_name("transport.py"))
transport=importlib.util.module_from_spec(transport_spec);transport_spec.loader.exec_module(transport)
HarborTaskExecBroker=transport.HarborTaskExecBroker
from agent.context_compressor import ContextCompressor
for reservation in (None,32768,65536):
 c=ContextCompressor(model="gpt-6-luna",provider="openai-codex",config_context_length=500000,threshold_percent=.95,threshold_tokens_cap=400000,max_tokens=reservation,quiet_mode=True)
 assert c.context_length==500000 and c.threshold_tokens==400000

async def main():
 with tempfile.TemporaryDirectory() as directory:
  root=Path(directory);home=root/"hermes";home.mkdir(mode=0o700)
  workspace=root/"workspace";workspace.mkdir()
  plugin_dir=home/"plugins/ace_harbor_task"
  shutil.copytree(Path(os.environ["ACE_FIXTURE_TERMINAL_PLUGIN"]).parent,plugin_dir)
  uid="01234567-89ab-cdef-0123-456789abcdef"
  b=plugin_dir/"task-binding.json";b.write_text(json.dumps({"hostRoot":"/workspace","remoteRoot":str(workspace),"sourceCommit":"a"*40,"sourceTree":"b"*40,"taskPodUid":uid}));b.chmod(0o600)
  (home/"config.yaml").write_text("terminal:\n  backend: ace_harbor_task\n  cwd: "+str(workspace)+"\n")
  sock=root/"broker.sock";remote_home=root/"task-home";remote_home.mkdir()
  os.environ.update(HERMES_HOME=str(home),TERMINAL_ENV="ace_harbor_task",TERMINAL_CWD=str(workspace),ACE_HARBOR_TASK_SOCKET=str(sock),ACE_HARBOR_TASK_WORKSPACE_ROOT=str(workspace),ACE_HARBOR_TASK_POD_UID=uid,ACE_FIXTURE_SECRET="must-not-cross")
  calls=[]
  async def execute(command,cwd,timeout,stdin):
   calls.append((command,len(stdin or b"")))
   # A real task pod cannot read the controller's Hermes home.
   if str(home)+"/cache/spillover/" in command:
    return {"stdout":"","stderr":"","return_code":1}
   proc=await asyncio.create_subprocess_shell(command,cwd=cwd,env={"HOME":str(remote_home),"PATH":"/usr/local/bin:/usr/bin:/bin","LANG":"C.UTF-8"},stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE)
   out,err=await proc.communicate(stdin)
   return {"stdout":out.decode(),"stderr":err.decode(),"return_code":proc.returncode}
  broker=HarborTaskExecBroker(sock,execute,str(workspace));await broker.start()
  env=None
  try:
   import importlib.util
   spec=importlib.util.spec_from_file_location("harbor_fixture",plugin_dir/"__init__.py",submodule_search_locations=[str(plugin_dir)])
   plugin=importlib.util.module_from_spec(spec);sys.modules[spec.name]=plugin;spec.loader.exec_module(plugin)
   from agent.terminal_env_registry import register_provider
   from tools.terminal_tool_lifecycle import get_active_env
   from tools.tool_result_storage import maybe_persist_tool_result,extract_persisted_path
   from tools.budget_config import budget_for_context_window
   hooks={};plugin.register(SimpleNamespace(register_terminal_environment_provider=register_provider,register_hook=lambda n,c: hooks.update({n:c})))
   with patch("tools.terminal_tool._start_cleanup_thread"):
    await asyncio.to_thread(hooks["pre_llm_call"],task_id="dispatch-fixture")
   env=get_active_env("dispatch-fixture")
   assert env.__class__.__name__=="DispatchEnvironment",type(env)
   assert env._sync_manager is None
   print("UPSTREAM",type(env).__module__,type(env).__name__)
   def command(c,**kw):return env.execute(c,**kw)
   r=await asyncio.to_thread(command,'printf %s "$ACE_FIXTURE_SECRET"; printf "native-dispatch"')
   assert r["returncode"]==0 and r["output"].strip()=="native-dispatch",r
   payload="graph row: retained unicode π\n"*7000
   r=await asyncio.to_thread(maybe_persist_tool_result,payload,"mcp__codebase_memory_mcp__search_code","dispatch-fixture",env=env,config=budget_for_context_window(500000),threshold=100000)
   path=extract_persisted_path(r)
   assert path and path.startswith("/tmp/hermes-results/"),r[:400]
   import shlex
   result=await asyncio.to_thread(command,"sha256sum "+shlex.quote(path))
   assert result["returncode"]==0 and result["output"].split()[0]==hashlib.sha256(payload.encode()).hexdigest(),result
   from tools.file_tools import read_file_tool
   page=json.loads(await asyncio.to_thread(read_file_tool,path,offset=1,limit=5,task_id="dispatch-fixture"))
   assert page["total_lines"] == 7000 and page["file_size"] == len(payload.encode())
   assert "graph row: retained unicode π" in str(page)
   await asyncio.to_thread(command,"rm -- "+shlex.quote(path))
   assert workspace.is_dir() and sock.is_socket()
   assert max(n for c,n in calls)==len(payload.encode())
   print("PASS: native Dispatch, bound broker, no secret propagation, lossless",len(payload.encode()),"bytes, native read_file recovery")
  finally:
   if env:await asyncio.to_thread(env.cleanup,True)
   await broker.close()
asyncio.run(main())
"""), env=runner._runtime_environment({
            "HOME": directory, "HERMES_HOME": str(home),
            "ACE_FIXTURE_TERMINAL_PLUGIN": str(next(path for path in (
                Path(__file__).resolve().parents[1] / "integrations/hermes/harbor_task_terminal/__init__.py",
                Path("/opt/ace/integrations/hermes/harbor_task_terminal/__init__.py")) if path.is_file())),
        }), check=True, timeout=60)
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
        runner._prepare_routing_skill(home, resume=False)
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
# The session DB retains the cached base, not the CLI's preloaded skill.
# Exercise the exact pinned native loader and Responses request assembly, then
# intercept the actual SDK serialization locally. No credential or provider send.
import copy, hashlib, json, time
import httpx
from openai import OpenAI
from agent.skill_commands import build_preloaded_skills_prompt
from agent.turn_context import build_api_messages
from agent.transports.codex import ResponsesApiTransport
from agent.title_generator import _model_title_upgrade_enabled
from tools.skills_tool import skill_view
from agent.oneshot_footprint import prune_oneshot_tools
from model_tools import get_tool_definitions
previous_oneshot = os.environ.get("HERMES_SINGLE_QUERY_SESSION")
os.environ["HERMES_SINGLE_QUERY_SESSION"] = "1"
try:
    skill_defs = get_tool_definitions(["skills"], quiet_mode=True, skip_tool_search_assembly=True)
    skill_names = {d["function"]["name"] for d in prune_oneshot_tools(skill_defs)}
    assert {"skill_view", "skills_list"} <= skill_names
    assert "skill_manage" not in skill_names
finally:
    if previous_oneshot is None:
        os.environ.pop("HERMES_SINGLE_QUERY_SESSION", None)
    else:
        os.environ["HERMES_SINGLE_QUERY_SESSION"] = previous_oneshot
assert not _model_title_upgrade_enabled()
native_skill = json.loads(skill_view("codebase-memory", preprocess=False))
skill_prompt, loaded, missing = build_preloaded_skills_prompt(["codebase-memory"], task_id="ace-wire-probe")
assert loaded == ["codebase-memory"] and not missing and skill_prompt
assert Path(native_skill["skill_dir"]).resolve() == (home / "skills/codebase-memory").resolve()
assert native_skill["content"].strip() in skill_prompt

class WireProbeAgent:
    api_mode = "codex_responses"
    provider = "openai-codex"
    model = "gpt-6-luna"
    _compression_warning = None
    _current_turn_timestamp = time.time()
    ephemeral_system_prompt = None

    @staticmethod
    def _copy_reasoning_content_for_api(source, target):
        pass

    @staticmethod
    def _should_sanitize_tool_calls():
        return False

agent = WireProbeAgent()
history = [{"role": "user", "content": "Synthetic public fixture: locate function."}]
original = copy.deepcopy(history)
base = "Synthetic cached base prompt."
for arm, ephemeral in (("native", None), ("cbm", skill_prompt)):
    agent.ephemeral_system_prompt = ephemeral
    messages, effective = build_api_messages(
        agent, history, current_turn_user_idx=0, ext_prefetch_cache="",
        plugin_user_context="", moa_config=None, active_system_prompt=base)
    kwargs = ResponsesApiTransport().build_kwargs(
        "gpt-6-luna", messages, tools=[], provider="openai-codex",
        base_url="http://bifrost.invalid/chatgpt_passthrough/backend-api/codex", is_codex_backend=True)
    assert kwargs["instructions"] == effective
    assert effective.count(skill_prompt) == (1 if arm == "cbm" else 0)
    assert history == original
    observed = []

    def capture(request):
        body = json.loads(request.content)
        assert request.url.path == "/chatgpt_passthrough/backend-api/codex/responses"
        assert body["instructions"] == effective and body["store"] is False
        observed.append(hashlib.sha256(body["instructions"].encode()).hexdigest())
        return httpx.Response(200, json={
            "id": "resp_probe", "object": "response", "created_at": 0,
            "model": "gpt-6-luna", "status": "completed", "output": [],
            "parallel_tool_calls": True, "tools": [], "tool_choice": "auto",
        })

    with OpenAI(api_key="synthetic-local-only",
                base_url="http://bifrost.invalid/chatgpt_passthrough/backend-api/codex",
                http_client=httpx.Client(transport=httpx.MockTransport(capture)),
                max_retries=0) as client:
        client.responses.create(**kwargs)
    assert len(observed) == 1
print("PASS: native CBM skill in serialized Responses instructions; baseline absent; no provider send")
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
    baseline = {tool["function"]["name"] for tool in get_tool_definitions(["terminal", "file"], quiet_mode=True)}
    assert expected <= visible, (expected - visible, visible)
    assert baseline <= visible, (baseline - visible, visible)
    assert not visible.intersection({"tool_search", "tool_describe", "tool_call"}), visible
    assert not expected.intersection(baseline)
    from tools.tool_search import (ToolSearchConfig, assemble_tool_defs, dispatch_tool_describe,
                                   dispatch_tool_search, resolve_underlying_call, scoped_deferrable_names, scoped_bridge_names)
    from hermes_cli.config import save_config, load_config_readonly
    pins = {"mcp__codebase_memory_mcp__" + name for name in (
        "trace_path", "get_code_snippet", "search_code", "check_index_coverage")}
    bridge = {"tool_search", "tool_describe", "tool_call"}
    raw_defs = get_tool_definitions(selected, quiet_mode=True, skip_tool_search_assembly=True)
    base_defs = get_tool_definitions(["terminal", "file"], quiet_mode=True, skip_tool_search_assembly=True)
    cfg = ToolSearchConfig.from_raw({"enabled": "on", "defer": [], "listing": "auto", "eager": sorted(pins)})
    assert ToolSearchConfig.from_raw({"eager": "invalid"}).eager_tools == frozenset()
    # Explicit config works even while the actual profile is still off.
    assembled = assemble_tool_defs(raw_defs, config=cfg)
    assert assembled.deferred_count == 8
    assert {t["function"]["name"] for t in assembled.tool_defs} == baseline | pins | bridge
    assert assemble_tool_defs(base_defs, config=cfg).tool_defs == base_defs
    raw_names = {t["function"]["name"] for t in raw_defs}
    desc = json.loads(dispatch_tool_describe({"names": sorted(pins) + sorted(expected-pins)[:6]}, current_tool_defs=raw_defs, config=cfg))
    assert set(desc["errors"]) == pins and not pins.intersection(desc["tools"])
    search = json.loads(dispatch_tool_search({"queries": ["codebase memory"]}, current_tool_defs=raw_defs, config=cfg))
    assert search["total_available"] == 8 and not pins.intersection(search["tools"])
    graph_name = "mcp__codebase_memory_mcp__search_graph"
    primary_pins = pins | {graph_name}
    primary_cfg = ToolSearchConfig.from_raw({
        "enabled": "on", "defer": sorted(baseline), "listing": "auto",
        "listing_max_tokens": 400, "eager": sorted(primary_pins),
    })
    primary = assemble_tool_defs(raw_defs, config=primary_cfg)
    assert primary.deferred_count == 7 + len(baseline)
    assert {t["function"]["name"] for t in primary.tool_defs} == primary_pins | bridge
    catalog = next(t["function"]["description"] for t in primary.tool_defs
                   if t["function"]["name"] == "tool_search")
    assert all(n in catalog for n in (expected - primary_pins) | baseline)
    assert graph_name not in catalog
    encoded = lambda defs: len(json.dumps(defs, separators=(",", ":"), ensure_ascii=False).encode())
    # This historical five-eager variant is not the active cbm-primary
    # profile. Remote backends can have smaller fallback schemas, so do not
    # require the historical variant to beat the different selective variant.
    assert encoded(primary.tool_defs) < encoded(raw_defs)
    print("Historical catalog bytes (selective, five-eager, direct):",
          encoded(assembled.tool_defs), encoded(primary.tool_defs), encoded(raw_defs))
    profile = Path(os.environ["HERMES_HOME"]) / "config.yaml"
    profile_before = profile.read_bytes()
    try:
        # Exercise the actual primary profile with its native installed server
        # and skills, not the historical selective experiment above. Every
        # authorized capability must be visible by name AND purpose, with
        # exact argument schemas recoverable through the native bridge.
        previous_oneshot = os.environ.get("HERMES_SINGLE_QUERY_SESSION")
        os.environ["HERMES_SINGLE_QUERY_SESSION"] = "1"
        try:
            full_sets = ["terminal", "file", "skills", "codebase-memory-mcp"]
            complete_defs = get_tool_definitions(full_sets, quiet_mode=True, skip_tool_search_assembly=True)
            primary_settings = {"enabled": "on", "listing": "auto", "listing_max_tokens": 400,
                "eager": ["mcp__codebase_memory_mcp__get_code_snippet", "terminal", "read_file", "search_files", "skills_list"],
                "defer": ["patch", "process_manage", "write_file", "skill_view"]}
            primary_config = ToolSearchConfig.from_raw(primary_settings)
            complete = assemble_tool_defs(complete_defs, config=primary_config)
            visible_names = {d["function"]["name"] for d in complete.tool_defs}
            deferred = expected - visible_names
            assert len(deferred) == len(expected) - 1
            assert "mcp__codebase_memory_mcp__get_code_snippet" in visible_names
            assert "skills_list" in visible_names
            # Test the actual native auto-load gate with the assembled visible
            # names, not an artificial explicit --skills preload. The old
            # primary profile hid both skills tools and sent no skill at all.
            from agent.system_prompt import _auto_load_parts
            from types import SimpleNamespace
            save_config({"tools": {"tool_search": primary_settings},
                         "skills": {"auto_load": ["codebase-memory"],
                                    "project_discovery": False, "trusted_project_dirs": [],
                                    "external_dirs": [], "inline_shell": False}},
                        merge_existing=True, strip_defaults=False)
            actual_visible = {d["function"]["name"] for d in get_tool_definitions(full_sets, quiet_mode=True)}
            assert actual_visible == visible_names
            auto_agent = SimpleNamespace(valid_tool_names=actual_visible, skip_context_files=False,
                                         session_id="ace-native-auto-load-wire")
            auto_parts = _auto_load_parts(auto_agent)
            assert len(auto_parts) == 1 and native_skill["content"].strip() in auto_parts[0]
            assert auto_agent._auto_load_skills_result[1:] == (["codebase-memory"], [])
            assert _auto_load_parts(auto_agent) == auto_parts
            assert not _auto_load_parts(SimpleNamespace(valid_tool_names=baseline, skip_context_files=False))
            agent.ephemeral_system_prompt = None
            auto_base = base + (chr(10) * 2).join(["", *auto_parts])
            auto_messages, effective = build_api_messages(
                agent, history, current_turn_user_idx=0, ext_prefetch_cache="",
                plugin_user_context="", moa_config=None, active_system_prompt=auto_base)
            auto_wire = ResponsesApiTransport().build_kwargs(
                "gpt-6-luna", auto_messages, tools=complete.tool_defs, provider="openai-codex",
                base_url="http://bifrost.invalid/chatgpt_passthrough/backend-api/codex", is_codex_backend=True)
            marker = 'The "codebase-memory" skill is auto-loaded via config'
            assert auto_wire["instructions"].count(marker) == 1
            assert auto_wire["instructions"].count(native_skill["content"].strip()) == 1
            print("PASS: active cbm-primary native auto-loaded skill in Responses instructions")
            primary_catalog = next(d["function"]["description"] for d in complete.tool_defs
                                   if d["function"]["name"] == "tool_search")
            assert all(f"- {name}: " in primary_catalog for name in deferred), primary_catalog
            assert "mcp__codebase_memory_mcp__compare_graphs" not in primary_catalog
            assert "mcp__codebase_memory_mcp__index_repository" not in primary_catalog
            full_schemas = {d["function"]["name"]: d["function"]["parameters"] for d in complete_defs}
            # Hermes intentionally limits a describe call to ten names.
            # Keep that existing limit; verify the entire catalog in batches.
            ordered = sorted(deferred)
            recovered = {}
            for i in range(0, len(ordered), 10):
                described = json.loads(dispatch_tool_describe({"names": ordered[i:i+10]},
                    current_tool_defs=complete_defs, config=primary_config))
                assert not described.get("errors") and not described.get("not_found"), described
                recovered.update(described["tools"])
            assert set(recovered) == deferred
            assert all(recovered[name]["parameters"] == full_schemas[name] for name in deferred)
            selective_complete = assemble_tool_defs(complete_defs, config=cfg)
            actual_size = encoded(complete.tool_defs)
            selective_size = encoded(selective_complete.tool_defs)
            direct_size = encoded(complete_defs)
            print("Active cbm-primary catalog bytes (primary, selective, direct):",
                  actual_size, selective_size, direct_size)
            assert actual_size < min(selective_size, direct_size), (actual_size, selective_size, direct_size)
            graph_settings = {**primary_settings,
                "eager": ["mcp__codebase_memory_mcp__get_code_snippet", "mcp__codebase_memory_mcp__search_graph",
                          "read_file", "skills_list"],
                "defer": ["patch", "process_manage", "write_file", "skill_view", "terminal", "search_files"]}
            graph_config = ToolSearchConfig.from_raw(graph_settings)
            graph = assemble_tool_defs(complete_defs, config=graph_config)
            graph_visible = {d["function"]["name"] for d in graph.tool_defs}
            assert {"mcp__codebase_memory_mcp__get_code_snippet", "mcp__codebase_memory_mcp__search_graph", "skills_list"} <= graph_visible
            assert not {"terminal", "search_files", "process_manage"} & graph_visible
            graph_catalog = next(d["function"]["description"] for d in graph.tool_defs if d["function"]["name"] == "tool_search")
            graph_deferred = {d["function"]["name"] for d in complete_defs} - graph_visible
            assert all(f"- {n}: " in graph_catalog for n in expected - graph_visible), graph_catalog
            save_config({"tools": {"tool_search": graph_settings}}, merge_existing=True, strip_defaults=False)
            assert {d["function"]["name"] for d in get_tool_definitions(full_sets, quiet_mode=True)} == graph_visible
            graph_agent = SimpleNamespace(valid_tool_names=graph_visible, skip_context_files=False,
                                          session_id="ace-graph-auto-load-wire")
            assert _auto_load_parts(graph_agent) == auto_parts
            assert scoped_deferrable_names(complete_defs) == graph_deferred
            graph_names = {d["function"]["name"] for d in complete_defs}
            for name in graph_deferred:
                target, args, err = resolve_underlying_call({"calls": [{"name": name, "arguments": {}}]}, graph_names)
                assert target == name and err is None, (name, err)
            assert not expected.intersection(scoped_bridge_names(base_defs))
            from model_tools import handle_function_call
            for name in expected:
                denied = json.loads(handle_function_call("tool_call", {"calls": [{"name": name, "arguments": {}}]},
                    enabled_toolsets=["terminal", "file"], task_id="fixture-graph-primary",
                    session_id="fixture-graph-primary", turn_id="fixture-graph-primary", tool_call_id="denied-" + name))
                assert denied.get("error"), (name, denied)
            for forbidden in ("mcp__codebase_memory_mcp__compare_graphs", "mcp__codebase_memory_mcp__index_repository"):
                assert forbidden not in graph_catalog
                assert resolve_underlying_call({"calls": [{"name": forbidden, "arguments": {}}]}, graph_names)[0] is None
            # With actual native file and terminal schemas the graph-first policy
            # reduces permanent wire context; the reduced offline remote fixture
            # may omit those tools, so compare only when those schemas exist.
            if {"terminal", "read_file", "search_files"} <= graph_names:
                assert encoded(graph.tool_defs) < actual_size
            print("PASS: graph-primary native schema priority, deferred fallbacks, unchanged scope", encoded(graph.tool_defs))
            bounded_settings = {**graph_settings,
                "eager": [*[n for n in graph_settings["eager"] if not n.endswith("__get_code_snippet")], "terminal"],
                "defer": [n for n in graph_settings["defer"] if n != "terminal"]}
            bounded_config = ToolSearchConfig.from_raw(bounded_settings)
            bounded = assemble_tool_defs(complete_defs, config=bounded_config)
            bounded_visible = {d["function"]["name"] for d in bounded.tool_defs}
            assert bounded_visible == (graph_visible - {"mcp__codebase_memory_mcp__get_code_snippet"}) | ({"terminal"} & graph_names)
            save_config({"tools": {"tool_search": bounded_settings},
                         "skills": {"auto_load": ["ace-cbm-routing"]}}, merge_existing=True, strip_defaults=False)
            bounded_agent = SimpleNamespace(valid_tool_names=bounded_visible, skip_context_files=False,
                                           session_id="ace-bounded-auto-load-wire")
            bounded_parts = _auto_load_parts(bounded_agent)
            bounded_skill = json.loads(skill_view("ace-cbm-routing", preprocess=False))
            assert len(bounded_parts) == 1
            assert bounded_parts[0].count(bounded_skill["content"].strip()) == 1
            assert native_skill["content"].strip() not in bounded_parts[0]
            assert len(bounded_parts[0].encode()) < len(auto_parts[0].encode())
            assert json.loads(skill_view("codebase-memory", preprocess=False))["content"] == native_skill["content"]
            assert {d["function"]["name"] for d in get_tool_definitions(full_sets, quiet_mode=True)} == bounded_visible
            bounded_catalog = next(d["function"]["description"] for d in bounded.tool_defs if d["function"]["name"] == "tool_search")
            assert all(f"- {name}: " in bounded_catalog for name in expected-bounded_visible)
            print("PASS: bounded native skill loaded once; full native skill on demand", len(bounded_parts[0].encode()))


        finally:
            if previous_oneshot is None:
                os.environ.pop("HERMES_SINGLE_QUERY_SESSION", None)
            else:
                os.environ["HERMES_SINGLE_QUERY_SESSION"] = previous_oneshot
        save_config({"tools": {"tool_search": {"enabled": "on", "defer": [], "listing": "auto", "eager": sorted(pins)}}}, merge_existing=True, strip_defaults=False)
        assert scoped_deferrable_names(raw_defs) == expected-pins
        assert not scoped_deferrable_names(base_defs)
        assert scoped_bridge_names(raw_defs) == expected
        assert not scoped_bridge_names(base_defs)
        for name in expected:
            target, args, err = resolve_underlying_call({"calls": [{"name": name, "arguments": {}}]}, raw_names)
            assert target == name and err is None
            from model_tools import handle_function_call
            rejected = json.loads(handle_function_call("tool_call", {"calls": [{"name": name, "arguments": {}}]}, enabled_toolsets=["terminal", "file"], task_id="fixture-selective", session_id="fixture-selective", turn_id="fixture-selective", tool_call_id="fixture-baseline-" + name))
            assert rejected.get("error"), (name, rejected)
        from agent.tool_executor import _unwrap_tool_search_call
        from types import SimpleNamespace
        eager_name = "mcp__codebase_memory_mcp__trace_path"
        arguments = {"project": "fixture", "function_name": "root", "depth": 1}
        req = {"calls": [{"name": eager_name, "arguments": arguments}]}
        full = SimpleNamespace(enabled_toolsets=selected, disabled_toolsets=None)
        limited = SimpleNamespace(enabled_toolsets=["terminal", "file"], disabled_toolsets=None)
        assert _unwrap_tool_search_call(full, "tool_call", req) == (eager_name, arguments, None)
        blocked = _unwrap_tool_search_call(limited, "tool_call", req)
        assert blocked[0] == "tool_call" and blocked[2]
        invalid = _unwrap_tool_search_call(full, "tool_call",
            {"calls": [{"name": eager_name, "arguments": {}}]})
        assert invalid[0] == "tool_call" and invalid[2]
        save_config({"tools": {"tool_search": {"enabled": "off"}}}, merge_existing=True, strip_defaults=False)
        assert resolve_underlying_call(req, raw_names)[0] is None
        save_config({"tools": {"tool_search": {"enabled": "on", "eager": sorted(pins | {"terminal"})}}},
                    merge_existing=True, strip_defaults=False)
        assert resolve_underlying_call({"calls": [{"name": "terminal", "arguments": {"command": "true"}}]}, raw_names)[0] is None
        save_config({"tools": {"tool_search": {
            "enabled": "on", "defer": sorted(baseline), "listing": "auto",
            "listing_max_tokens": 400, "eager": sorted(primary_pins),
        }}}, merge_existing=True, strip_defaults=False)
        assert scoped_deferrable_names(raw_defs) == (expected - primary_pins) | baseline
        assert scoped_bridge_names(raw_defs) == expected | baseline
        assert {t["function"]["name"] for t in get_tool_definitions(selected, quiet_mode=True)} == primary_pins | bridge
        assert graph_name not in {t["function"]["name"] for t in get_tool_definitions(["terminal", "file"], quiet_mode=True)}
        target, args, err = resolve_underlying_call(
            {"calls": [{"name": graph_name, "arguments": {}}]}, raw_names)
        assert target == graph_name and err is None
        assert resolve_underlying_call({"calls": [{"name": graph_name, "arguments": {}}]},
                                       {t["function"]["name"] for t in base_defs})[0] is None
        for name in baseline:
            target, args, err = resolve_underlying_call(
                {"calls": [{"name": name, "arguments": {}}]}, raw_names)
            assert target == name and err is None, (name, err)
        save_config({"tools": {"tool_search": {"defer": []}}},
                    merge_existing=True, strip_defaults=False)
        # Per-server False and a string "false" have deliberately different meanings.
        original_servers = load_config_readonly()["mcp_servers"]
        for flag, pinned in ((False, True), ("false", False)):
            save_config({"mcp_servers": {"codebase-memory-mcp": {**original_servers["codebase-memory-mcp"], "defer": flag}}, "tools": {"tool_search": {"eager": []}}}, merge_existing=True, strip_defaults=False)
            assert ("mcp-codebase-memory-mcp" in tool_search_config().eager_tools) is pinned
    finally:
        profile.write_bytes(profile_before)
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

        # A failed routing source check must stop before OAuth/LLM, not
        # fall through the plugin loader to unsigned generation and a 403.
        routing_plugin = routing / "__init__.py"
        saved_plugin = routing_plugin.read_bytes()
        try:
            routing_plugin.write_text(
                "def verify_source(*args, **kwargs):\n"
                "    raise RuntimeError('ACE_HERMES_UNSUPPORTED_EXECUTION_SEAM')\n",
                encoding="utf-8")
            await reject("workspace-source", recover_quota=True)
            assert auth.read_bytes() == original
        finally:
            routing_plugin.write_bytes(saved_plugin)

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
    # Exercise the actual native helper program, with no network or credentials.
    from scripts.harbor_openbao_oauth import native_auth_operation
    import base64
    def jwt(account, subject, generation):
        payload = {"sub": subject, "https://api.openai.com/auth": {"chatgpt_account_id": account},
                   "generation": generation}
        return "e30." + base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=") + ".fixture"
    old = {"id": "fixture-pool", "auth_type": "oauth", "access_token": jwt("account", "user", 1),
           "refresh_token": "fixture-old"}
    new = {**old, "access_token": jwt("account", "user", 2), "refresh_token": "fixture-new"}
    observed = {**old, "timeout_seconds": 20}
    adopted = native_auth_operation({"operation": "refresh", "row": new, "observed": observed})
    assert adopted["refresh_token"] == "fixture-new"
    foreign = {**observed, "access_token": jwt("other-account", "user", 1)}
    denied = native_auth_operation({"operation": "refresh", "row": new, "observed": foreign})
    assert denied["error"] and denied["code"] == "harbor_principal_changed"
    merged = native_auth_operation({"operation": "merge", "row": new,
                                    "local": {**old, "last_status": "dead", "last_status_at": time.time()}})
    assert merged["refresh_token"] == "fixture-new"
    assert merged.get("last_status") != "dead"
    print("PASS: native shared Codex peer adoption, principal refusal and generation-safe merge")
    print("PASS: pinned Hermes and original CBM profile; read-only OAuth cooldown, unavailable and route drift fail closed")


if __name__ == "__main__":
    asyncio.run(main())
