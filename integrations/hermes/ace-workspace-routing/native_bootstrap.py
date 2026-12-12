"""Original CBM registration hardening for a trusted, explicitly selected profile.

The host owns the isolation and model-egress decision. This module does not
create a graph, expose an ACE tool, authorize a project, or start a daemon.
The shared-worktree activation uses one native account cache and does not claim tenant isolation.
"""
from __future__ import annotations

import contextvars
import functools
import inspect
import hashlib
import json
import os
import shlex
from pathlib import Path
import stat
import subprocess
import threading

NATIVE_ID = "codebase-memory-mcp"
# Exact fixed CBM fork, built with the locked Nix toolchain.
PINNED_SOURCE_COMMIT = "f41d5d3199cb5b98258874f657f50a45bb417c76"
PINNED_LINUX_AMD64_SHA256 = "205dbc2f75f2b640e3cae1d7cf54b3056e07c5cd61e22ac9bc75c4b9d4b53962"
READ_TOOLS = frozenset({
    "search_graph", "search_code", "trace_path", "get_code_snippet",
    "get_architecture", "query_graph", "get_graph_schema", "get_file_outline",
    "detect_changes", "check_index_coverage", "index_status", "list_projects",
})
# Cross-project comparison is only for a host that has independently authorized
# both snapshots. Mutating/admin operations are deliberately not selected.
COMPARISON_TOOL = "compare_graphs"
INDEX_TOOL = "index_repository"


def _proxy_binding():
    proxy = os.environ.get("ACE_HARBOR_CBM_CLI_PROXY")
    python = os.environ.get("ACE_HARBOR_CBM_PROXY_PYTHON")
    if not proxy and not python:
        return None
    if not proxy or not python or not Path(proxy).is_absolute() or not Path(python).is_absolute():
        raise RuntimeError("Harbor native CBM proxy binding is incomplete")
    return python, proxy


def _native_commands(binary):
    binding = _proxy_binding()
    if binding is None:
        return str(binary), [], shlex.join([str(binary), "hook-augment", "--dialect", "hermes"])
    python, proxy = binding
    return python, [proxy, "mcp"], shlex.join([python, proxy, "hook"])


def _private_directory(path):
    path = Path(path)
    if not path.is_absolute() or path.is_symlink() or path.resolve(strict=True) != path:
        raise RuntimeError("Native profile requires a canonical private directory")
    info = path.stat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise RuntimeError("Native profile directory is not owner-private")
    return path


def canonical_workspace_root(root, *, remote_workspace=False):
    # A remote workspace is resolved by the authenticated task-pod proxy.
    raw = os.fspath(root)
    path = Path(raw)
    if remote_workspace:
        if (not path.is_absolute() or os.path.normpath(raw) != raw
                or any(part in {"", ".", ".."} for part in raw.split("/")[1:])):
            raise RuntimeError("Native remote workspace path is not canonical")
        return path
    return path.resolve(strict=True)


def verify_native_storage(profile, root, cache, runtime, *, remote_workspace=False):
    """Check original directory paths and disjoint source/state binding.

    Owner-private canonical directories are necessary but not sufficient
    for isolation from another process running with the same OS identity.
    """
    try:
        profile, cache, runtime = map(_private_directory, (profile, cache, runtime))
        root = canonical_workspace_root(root, remote_workspace=remote_workspace)
    except (OSError, RuntimeError, TypeError, ValueError) as exc:
        raise RuntimeError("Native private storage binding changed") from exc
    if (len({profile, cache, runtime}) != 3
            or any(state.is_relative_to(root) or root.is_relative_to(state)
                   for state in (profile, cache, runtime))
            or cache.is_relative_to(runtime) or runtime.is_relative_to(cache)):
        raise RuntimeError("Native private storage binding changed: overlapping source or state")
    return profile, cache, runtime


def verify_binary(binary):
    binary = Path(binary).resolve(strict=True)
    if not binary.is_file() or not os.access(binary, os.X_OK):
        raise RuntimeError("Native CBM executable is unavailable")
    if hashlib.sha256(binary.read_bytes()).hexdigest() != PINNED_LINUX_AMD64_SHA256:
        raise RuntimeError("Native CBM executable digest mismatch")
    version = subprocess.check_output([str(binary), "--version"], text=True, timeout=15).strip()
    if version != NATIVE_ID + " 0.13.0":
        raise RuntimeError("Native CBM executable version mismatch")
    return binary


def verify_profile(profile):
    from hermes_constants import get_hermes_home
    profile = _private_directory(profile)
    if get_hermes_home().resolve(strict=True) != profile:
        raise RuntimeError("Selected Hermes profile does not match the host binding")
    return profile


def original_install_is_current(binary, profile):
    """Return whether the pinned upstream server, hook and skill are already installed."""
    from hermes_cli.config import load_config_readonly
    binary = Path(binary).resolve(strict=True)
    profile = verify_profile(profile)
    config = load_config_readonly()
    entries = config.get("mcp_servers")
    entry = entries.get(NATIVE_ID) if isinstance(entries, dict) else None
    if not isinstance(entry, dict) or entry.get("url"):
        return False
    try:
        if Path(entry.get("command", "")).resolve(strict=True) != binary:
            return False
    except (OSError, RuntimeError):
        return False
    hooks = config.get("hooks", {}).get("pre_llm_call", [])
    owned_hooks = [hook for hook in hooks if isinstance(hook, dict) and hook.get("id") == NATIVE_ID]
    if len(owned_hooks) != 1 or owned_hooks[0].get("type") != "command":
        return False
    try:
        hook_argv = shlex.split(owned_hooks[0].get("command", ""))
        if (len(hook_argv) != 4 or Path(hook_argv[0]).resolve(strict=True) != binary
                or hook_argv[1:] != ["hook-augment", "--dialect", "hermes"]):
            return False
    except (OSError, RuntimeError, ValueError):
        return False
    skill = profile / "skills" / "codebase-memory" / "SKILL.md"
    return skill.is_file() and not skill.is_symlink()


def install_original(binary, profile, cwd):
    """Install the original integration only when its upstream-owned surface is missing."""
    binary = verify_binary(binary)
    profile = verify_profile(profile)
    # CBM 0.12.1's Hermes YAML writer refused an existing server entry with
    # client-owned fields. ACE adds those fields to scope tools and bind the
    # workspace, so a refresh must retain a complete original installation.
    if original_install_is_current(binary, profile):
        return
    working_directory = Path.cwd() if _proxy_binding() is not None else cwd
    subprocess.run([str(binary), "install", "--skip-binary", "--clients=hermes",
                    "--dir", str(binary.parent), "-y"], cwd=working_directory,
                   check=True, timeout=120, capture_output=True, text=True)
    verify_binary(binary)
    if not original_install_is_current(binary, profile):
        raise RuntimeError("Pinned CBM install did not produce the original Hermes server, hook and skill")


def configure_native_profile(binary, profile, root, cache=None, runtime=None, *, include=READ_TOOLS,
                             authorized_comparison=False, shared_worktrees=False, diagnostics=False):
    """Reuse the original entry and native writer; caller supplies a trusted view.

    Shared worktrees intentionally reuse the account cache. An indexing root
    and native project identity are not a confidentiality boundary.
    """
    from hermes_cli.config import load_config_readonly, load_env, save_config, save_env_value
    binary = verify_binary(binary)
    profile = verify_profile(profile)
    remote_workspace = _proxy_binding() is not None
    root = canonical_workspace_root(root, remote_workspace=remote_workspace)
    if shared_worktrees:
        if cache is not None or runtime is not None:
            raise RuntimeError("Shared worktrees must use the existing account cache")
        # Use the existing profile registration when these values are scoped to
        # the Hermes-managed child process rather than exported in the installer shell.
        storage = {}
    else:
        profile, cache, runtime = verify_native_storage(
            profile, root, cache, runtime, remote_workspace=remote_workspace)
        storage = {"CBM_CACHE_DIR": str(cache), "CBM_RUNTIME_DIR": str(runtime)}
    tools = frozenset(include)
    allowed = READ_TOOLS | ({COMPARISON_TOOL} if authorized_comparison else set())
    if shared_worktrees:
        allowed |= {INDEX_TOOL}
    if not tools or not tools <= allowed:
        raise RuntimeError("Unapproved native operation selection")
    config = load_config_readonly()
    entries = config.get("mcp_servers")
    if not isinstance(entries, dict) or not isinstance(entries.get(NATIVE_ID), dict):
        raise RuntimeError("Original native server registration is missing")
    entry = dict(entries[NATIVE_ID])
    if Path(entry.get("command", "")).resolve(strict=True) != binary or entry.get("url"):
        raise RuntimeError("Original native server executable binding changed")
    original_hook = [hook for hook in config.get("hooks", {}).get("pre_llm_call", [])
                     if hook.get("id") == NATIVE_ID]
    skill = profile / "skills" / "codebase-memory" / "SKILL.md"
    if len(original_hook) != 1 or not skill.is_file():
        raise RuntimeError("Original native hook or skill missing/duplicated")
    # Keep upstream identifiers/arguments and unowned entries. Use only native
    # supported configuration, never a handwritten request/response transport.
    env = dict(entry.get("env") or {})
    if shared_worktrees:
        profile_env = load_env()
        for name in ("CBM_CACHE_DIR", "CBM_RUNTIME_DIR"):
            values = {value for value in (os.environ.get(name), env.get(name), profile_env.get(name)) if value}
            if len(values) > 1:
                raise RuntimeError("Native hook and client storage configuration disagree")
            if values:
                storage[name] = values.pop()
    env.update(storage)
    if diagnostics:
        env["CBM_DIAGNOSTICS"] = "1"
    env["CBM_ALLOWED_ROOT"] = str(root)
    if remote_workspace:
        # Hermes deliberately filters the MCP child's inherited environment.
        # Pass only the non-secret task and in-cluster API coordinates.
        env.update({name: os.environ[name] for name in (
            "HERMES_HOME", "ACE_HARBOR_TASK_NAMESPACE", "ACE_HARBOR_TASK_POD",
            "ACE_HARBOR_TASK_POD_UID", "ACE_HARBOR_REMOTE_CBM_CACHE_DIR",
            "KUBERNETES_SERVICE_HOST", "KUBERNETES_SERVICE_PORT",
        )})
    server_command, server_args, hook_command = _native_commands(binary)
    entry.update({
        "enabled": True,
        "command": server_command,
        "args": server_args,
        "cwd": str(root),
        "env": env,
        "sampling": {"enabled": False}, "elicitation": {"enabled": False},
        "tools": {"include": sorted(tools), "resources": False, "prompts": False},
        "lazy": False,
    })
    hooks_config = dict(config.get("hooks") or {})
    rewritten_hooks = []
    for hook in config.get("hooks", {}).get("pre_llm_call", []):
        current = dict(hook)
        if current.get("id") == NATIVE_ID:
            current["command"] = hook_command
        rewritten_hooks.append(current)
    hooks_config["pre_llm_call"] = rewritten_hooks
    save_config({"mcp_servers": {NATIVE_ID: entry}, "hooks": hooks_config},
                merge_existing=True, strip_defaults=False)
    effective = load_config_readonly()
    selected = effective["mcp_servers"][NATIVE_ID]
    if (selected.get("enabled") is not True or selected.get("command") != server_command
            or selected.get("args") != server_args
            or selected["sampling"]["enabled"] is not False or selected["elicitation"]["enabled"] is not False
            or selected["tools"]["resources"] is not False or selected["tools"]["prompts"] is not False
            or set(selected["tools"]["include"]) != tools
            or selected["env"]["CBM_ALLOWED_ROOT"] != str(root)
            or any(selected["env"].get(name) != value for name, value in storage.items())
            or selected["cwd"] != str(root)):
        raise RuntimeError("Native Hermes effective configuration did not retain the binding")
    if any(effective["mcp_servers"].get(name) != value
           for name, value in entries.items() if name != NATIVE_ID):
        raise RuntimeError("Unrelated native server configuration changed")
    expected_hooks = [dict(hook, command=hook_command) for hook in original_hook]
    if [hook for hook in effective.get("hooks", {}).get("pre_llm_call", [])
        if hook.get("id") == NATIVE_ID] != expected_hooks:
        raise RuntimeError("Original native hook configuration changed")
    if shared_worktrees:
        # The original hook and turn-boundary CLI do not inherit the native
        # server entry's child environment. Persist the same selected storage
        # through Hermes' existing profile environment for subsequent launches.
        for name, value in storage.items():
            if profile_env.get(name) != value:
                save_env_value(name, value)
        if any(load_env().get(name) != value for name, value in storage.items()):
            raise RuntimeError("Native shared storage was not retained in the Hermes profile")
    return tools

def shared_skill_autoload_patch(config):
    """Use native Hermes auto_load on an explicitly activated ordinary profile.

    Keep an existing user's skills and tool-search policy; never apply this to
    governed worker profiles (the free-form SDLC role forbids auto-load).
    """
    skills = config.get("skills", {})
    tools = config.get("tools", {})
    if not isinstance(skills, dict) or not isinstance(tools, dict):
        raise RuntimeError("Invalid native skills/tools configuration")
    auto = skills.get("auto_load", [])
    if not isinstance(auto, list) or not all(isinstance(name, str) for name in auto):
        raise RuntimeError("Invalid native skills.auto_load configuration")
    patch = {"skills": {"auto_load": list(dict.fromkeys([*auto, "codebase-memory"]))}}
    search = tools.get("tool_search", {})
    if not isinstance(search, dict):
        raise RuntimeError("Invalid native tool-search configuration")
    if search.get("enabled") in ("on", "auto", True):
        eager, defer = search.get("eager", []), search.get("defer", [])
        if (not isinstance(eager, list) or not isinstance(defer, list)
                or not all(isinstance(name, str) for name in [*eager, *defer])):
            raise RuntimeError("Invalid native tool-search lists")
        # Hermes _auto_load_parts requires a visible skills tool, not just a
        # deferred bridge entry. skills_list is the smallest native surface.
        patch["tools"] = {"tool_search": {
            "eager": list(dict.fromkeys([*eager, "skills_list"])),
            "defer": [name for name in defer if name != "skills_list"],
        }}
    return patch


def configure_shared_skill_autoload(profile):
    from hermes_cli.config import load_config_readonly, save_config
    profile = verify_profile(profile)
    if not (profile / "skills" / "codebase-memory" / "SKILL.md").is_file():
        raise RuntimeError("Original native CBM skill is missing")
    patch = shared_skill_autoload_patch(load_config_readonly())
    save_config(patch, merge_existing=True, strip_defaults=False)
    effective = load_config_readonly()
    if effective.get("skills", {}).get("auto_load") != patch["skills"]["auto_load"]:
        raise RuntimeError("Native CBM skill auto-load was not retained")
    if "tools" in patch:
        expected = patch["tools"]["tool_search"]
        actual = effective.get("tools", {}).get("tool_search", {})
        if any(actual.get(key) != value for key, value in expected.items()):
            raise RuntimeError("Native CBM skill visibility was not retained")


def activate_shared_profile(binary, profile, root):
    """Explicit installation; preserve native installer and one account cache."""
    install_original(binary, profile, root)
    tools = configure_native_profile(
        binary, profile, root, include=READ_TOOLS | {INDEX_TOOL},
        shared_worktrees=True,
    )
    approve_original_hook(binary)
    configure_shared_skill_autoload(profile)
    return tools


def approve_original_hook(binary):
    # Explicit native activation is consent for this exact original hook only.
    # Hermes normally skips an unapproved shell hook even if installed in YAML.
    # Do not set hooks_auto_accept or approve unrelated user commands.
    from agent import shell_hooks
    from hermes_cli.config import load_config_readonly
    owned = [hook for hook in load_config_readonly()["hooks"]["pre_llm_call"]
             if hook.get("id") == NATIVE_ID]
    if len(owned) != 1:
        raise RuntimeError("Original native hook registration is ambiguous")
    _, _, expected_command = _native_commands(Path(binary).resolve(strict=True))
    if owned[0]["command"] != expected_command:
        raise RuntimeError("Original native hook command changed")
    shell_hooks.record_consent_from_config(
        {"hooks": {"pre_llm_call": owned}}, accept_hooks=True)
    if ("pre_llm_call", owned[0]["command"]) not in shell_hooks.allowlisted_pairs():
        raise RuntimeError("Original native hook consent did not persist")


def _native_runtime_path_fits(parent):
    # Linux sockaddr_un.sun_path is 108 bytes including NUL. CBM 0.13
    # appends its owner directory and a 16-hex-character rendezvous key.
    socket_path = Path(parent) / f"cbm-daemon-{os.geteuid()}" / ("cbm-" + "0" * 16 + ".sock")
    return len(os.fsencode(socket_path)) < 108


def _short_runtime_base():
    # Use the same OS rendezvous parent as native CBM on Linux. A root-owned
    # sticky directory prevents other users from replacing an owned entry.
    base = Path("/tmp")
    info = base.lstat()
    if (base.resolve(strict=True) != base or not stat.S_ISDIR(info.st_mode)
            or info.st_uid != 0 or not info.st_mode & stat.S_ISVTX):
        raise RuntimeError("Native short runtime requires a root-owned sticky /tmp")
    return base


def _managed_runtime_path(profile, checkout, default):
    if _native_runtime_path_fits(default):
        return default
    # Never alias different profile/checkouts to the same daemon. Keep the
    # graph/cache in the original profile; only the native IPC parent moves.
    identity = hashlib.sha256(os.fsencode(profile) + b"\0" + os.fsencode(checkout)).hexdigest()[:32]
    path = _short_runtime_base() / f"ace-cbm-{os.getuid()}-{identity}"
    if not _native_runtime_path_fits(path):
        raise RuntimeError("Native short runtime path exceeds Unix socket limit")
    if any(path.is_relative_to(item) or item.is_relative_to(path) for item in (profile, checkout)):
        raise RuntimeError("Native short runtime overlaps source or profile")
    return path


def managed_storage(profile, checkout, *, create=False):
    """Dedicated existing profile; native CBM owns the cache and daemon.

    Owner-private directories separate configurations, not OS identities.
    Actual filesystem/process isolation is an independent acceptance gate.
    """
    from hermes_constants import get_default_hermes_root
    profile = verify_profile(profile)
    if profile == Path(get_default_hermes_root(home=profile)).resolve():
        raise RuntimeError("Managed CBM requires a dedicated non-default Hermes profile")
    checkout = Path(checkout).resolve(strict=True)
    if profile.is_relative_to(checkout) or checkout.is_relative_to(profile):
        raise RuntimeError("Managed CBM profile must be outside the checkout")
    state = profile / "ace-managed-cbm"
    runtime = _managed_runtime_path(profile, checkout, state / "runtime")
    for path in (state, state / "cache", runtime):
        if create:
            path.mkdir(mode=0o700, exist_ok=True)
        _private_directory(path)
    return {"CBM_ALLOWED_ROOT": str(checkout),
            "CBM_CACHE_DIR": str(state / "cache"),
            "CBM_RUNTIME_DIR": str(runtime)}


def activate_managed_profile(binary, profile, checkout):
    """Explicit configuration only, no OAuth copy or shared-cache adoption."""
    from hermes_cli.config import save_env_value
    storage = managed_storage(profile, checkout, create=True)
    install_original(binary, profile, checkout)
    tools = configure_native_profile(binary, profile, checkout,
        Path(storage["CBM_CACHE_DIR"]), Path(storage["CBM_RUNTIME_DIR"]))
    for name, value in storage.items():
        save_env_value(name, value)
    approve_original_hook(binary)
    return tools


def verify_native_profile_binding(binary, checkout, storage):
    """Verify the existing native registration without rewriting the profile."""
    from agent import shell_hooks
    from hermes_constants import get_hermes_home
    from hermes_cli.config import load_config_readonly
    config = load_config_readonly()
    entries = config.get("mcp_servers")
    entry = (entries or {}).get(NATIVE_ID) or {}
    server_command, server_args, hook_command = _native_commands(binary)
    if (entry.get("command") != server_command or entry.get("url")
            or entry.get("enabled", True) is not True
            or entry.get("args") not in (None, server_args)
            or entry.get("cwd") != str(checkout)
            or any((entry.get("env") or {}).get(name) != value
                   for name, value in storage.items())
            or (entry.get("sampling") or {}).get("enabled") is not False
            or (entry.get("elicitation") or {}).get("enabled") is not False
            or (entry.get("tools") or {}).get("resources") is not False
            or (entry.get("tools") or {}).get("prompts") is not False
            or set((entry.get("tools") or {}).get("include") or ()) != READ_TOOLS):
        raise RuntimeError("Managed native CBM profile binding changed")
    hooks = [hook for hook in (config.get("hooks") or {}).get("pre_llm_call", [])
             if hook.get("id") == NATIVE_ID]
    try:
        argv = shlex.split(hooks[0].get("command") or "") if len(hooks) == 1 else []
    except (TypeError, ValueError) as exc:
        raise RuntimeError("Managed native CBM hook binding changed") from exc
    if (len(hooks) != 1 or hooks[0].get("type") != "command"
            or shlex.join(argv) != hook_command):
        raise RuntimeError("Managed native CBM hook binding changed")
    # A historical activation receipt cannot prove that the skill or the
    # user's consent still exists. Do not repair or re-approve on resume.
    skill = get_hermes_home() / "skills" / "codebase-memory" / "SKILL.md"
    if not skill.is_file() or skill.is_symlink():
        raise RuntimeError("Managed native CBM skill binding changed")
    if ("pre_llm_call", hooks[0]["command"]) not in shell_hooks.allowlisted_pairs():
        raise RuntimeError("Managed native CBM hook consent binding changed")


def managed_profile_environment(binary, checkout):
    """Compare native server, hook child environment and exact checkout."""
    from agent.secret_scope import is_multiplex_active
    from hermes_constants import get_hermes_home
    from tools.environments.local import build_subprocess_env
    storage = managed_storage(get_hermes_home(), checkout)
    verify_native_profile_binding(binary, checkout, storage)
    hook_env = build_subprocess_env(scrub_secrets=is_multiplex_active())
    if any(hook_env.get(name) != value for name, value in storage.items()):
        raise RuntimeError("Managed native CBM hook environment does not match the profile")
    # Match the original hook's selected storage; use native secret scrubbing
    # for the explicit incremental index subprocess.
    return build_subprocess_env(scrub_secrets=True, extra=storage)


def _indexed_project(payload):
    if (not isinstance(payload, dict) or payload.get("isError") or payload.get("is_error")
            or "error" in payload or not isinstance(payload.get("project"), str)
            or not payload["project"] or payload.get("status") != "indexed"):
        raise ValueError("Native index did not complete successfully")
    return payload["project"]


def _native_index_payload(result):
    envelope = json.loads(result) if isinstance(result, str) else result
    if (not isinstance(envelope, dict) or "error" in envelope
            or envelope.get("isError") or envelope.get("is_error")):
        raise ValueError("Native index tool failed")
    payload = envelope.get("result")
    return json.loads(payload) if isinstance(payload, str) else payload


def _connected_index_config_matches(config, binary, root, environment, *, host_only=False):
    """Only reuse the same original native CBM route bound to the exact workspace."""
    if not isinstance(config, dict):
        return False
    try:
        if (config.get("enabled") is not True or config.get("url")
                or config.get("cwd") != str(root)
                or config.get("command") != _native_commands(binary)[0]
                or config.get("args") != _native_commands(binary)[1]
                or config.get("lazy") is not False
                or config.get("sampling", {}).get("enabled") is not False
                or config.get("elicitation", {}).get("enabled") is not False
                or (set(config.get("tools", {}).get("include", [])) != READ_TOOLS
                    if host_only else INDEX_TOOL not in config.get("tools", {}).get("include", []))):
            return False
        env = config.get("env")
        if not isinstance(env, dict) or env.get("CBM_ALLOWED_ROOT") != str(root):
            return False
        # The CLI and live client must share the same explicit account cache
        # and rendezvous. Unknown defaults or additional environment overrides
        # are not grounds for assuming a shared native index.
        for key in ("CBM_CACHE_DIR", "CBM_RUNTIME_DIR"):
            if not env.get(key) or env[key] != environment.get(key):
                return False
            if str(_private_directory(env[key])) != env[key]:
                return False
        expected = {key: value for key, value in environment.items()
                    if key.startswith("CBM_") and key != "CBM_ALLOWED_ROOT"}
        return {key: value for key, value in env.items()
                if key != "CBM_ALLOWED_ROOT"} == expected
    except (OSError, RuntimeError, TypeError, ValueError, KeyError, AttributeError):
        return False


def refresh_connected_native(binary, root, checkout, dispatch, *, task_id, session_id, host_only=False):
    """Reuse the pinned Hermes registry's already connected shared CBM client.

    Return None only before dispatch when no equivalent live binding exists.
    A failed or ambiguous dispatched operation is not repeated through CLI.
    Managed profiles and multiplexed profile scopes remain on their existing
    private CLI path; this does not register or expose any new agent tool.
    """
    from agent.secret_scope import is_multiplex_active
    from hermes_cli.config import load_config_readonly
    from tools import mcp_tool
    from tools.registry import registry
    if (is_multiplex_active() or mcp_tool._mcp_registry_scope() is not None
            or (host_only and checkout != root)):
        return None
    name = NATIVE_TOOL_PREFIX + INDEX_TOOL
    environment = dict(os.environ)
    config = load_config_readonly().get("mcp_servers", {}).get(NATIVE_ID)
    if not _connected_index_config_matches(config, binary, root, environment, host_only=host_only):
        return None
    with mcp_tool._lock:
        server = mcp_tool._servers.get(NATIVE_ID)
        if (server is None or server.session is None
                or server.tool_timeout != 300
                or not _connected_index_config_matches(server._config, binary, root, environment,
                                                       host_only=host_only)):
            return None
        if host_only:
            if name in server._registered_tool_names or not any(
                    tool.name == INDEX_TOOL for tool in server._tools):
                return None
        elif name not in server._registered_tool_names:
            return None
    if host_only:
        if registry.get_schema(name) is not None:
            return None
        # Hermes PluginContext.call_mcp uses this same native handler factory
        # for host-initiated calls without adding a model tool. The fixed
        # maintenance operation uses the existing trust/retry/timeout path.
        from tools.mcp_tool_handlers import _make_tool_handler
        handler = _make_tool_handler(NATIVE_ID, INDEX_TOOL, 300)
    elif registry.get_schema(name) is None:
        return None
    # Native registry handler owns transport, timeout, serialization and
    # reconnect. This is the existing host maintenance index operation,
    # never a synthetic model tool call or alternative transport.
    try:
        args = {"repo_path": str(checkout)}
        result = (handler(args) if host_only else
                  dispatch(name, args, task_id=task_id, session_id=session_id))
        project = _indexed_project(_native_index_payload(result))
        with mcp_tool._lock:
            if (mcp_tool._servers.get(NATIVE_ID) is not server
                    or not _connected_index_config_matches(server._config, binary, root, environment,
                                                           host_only=host_only)):
                raise ValueError("Native connection binding changed")
        return project
    except Exception as exc:
        raise RuntimeError("ACE_NATIVE_CBM_WORKSPACE_INDEX_UNAVAILABLE") from exc


def refresh_workspace(binary, root, checkout, *, environment=None, connected_dispatch=None,
                      task_id=None, session_id=None, host_only=False, remote_workspace=False):
    """One native incremental index request at the turn boundary.

    The upstream owns indexing, cache, concurrency, persistence and updates.
    A worktree not rooted in the client session is not watched by the previous CBM v0.12.1.
    Do not substitute the parent graph when a child index cannot be prepared.
    """
    root = canonical_workspace_root(root, remote_workspace=remote_workspace)
    checkout = canonical_workspace_root(checkout, remote_workspace=remote_workspace)
    if not checkout.is_relative_to(root):
        raise RuntimeError("Native CBM workspace is outside the configured repository")
    if (connected_dispatch is not None or host_only) and environment is None:
        project = refresh_connected_native(binary, root, checkout, connected_dispatch,
                                           task_id=task_id, session_id=session_id,
                                           host_only=host_only)
        if project is not None:
            return project
    try:
        run_environment = {**(os.environ if environment is None else environment),
                           "CBM_ALLOWED_ROOT": str(root)}
        if remote_workspace:
            binding = _proxy_binding()
            if binding is None:
                raise RuntimeError("Remote CBM workspace requires the task-pod proxy")
            python, proxy = binding
            command = [python, proxy, "cli", "--quiet", INDEX_TOOL]
            working_directory = None
        else:
            command = [str(binary), "cli", "--quiet", INDEX_TOOL]
            working_directory = checkout
        result = subprocess.run(
            command, cwd=working_directory, env=run_environment,
            input=json.dumps({"repo_path": str(checkout)}), text=True,
            capture_output=True, check=True, timeout=300,
        )
        return _indexed_project(json.loads(result.stdout))
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        # The old parent project must not be presented as the child graph.
        # No raw source, command output or credential data in the diagnostic.
        raise RuntimeError("ACE_NATIVE_CBM_WORKSPACE_INDEX_UNAVAILABLE") from exc


# Graph-dependent reads that can select the bound project need this repair.
# Native coverage/status/list remain diagnostics; foreign shared-trust queries
# retain upstream behavior and are not certified by this turn's refresh.
_GRAPH_READS = READ_TOOLS - {"index_status", "list_projects", "check_index_coverage"}
NATIVE_TOOL_PREFIX = "mcp__codebase_memory_mcp__"


class NativeTurnFreshness:
    """One turn's completed-effect -> bound graph read synchronization.

    Reuse the native effect classifier and incremental index. This is not a
    watcher or source authorization. Native task-owned tracked processes
    are checked separately. For a checkout that can have external writers,
    refresh even clean reads: the native semantic manifest compares bytes
    and cannot be replaced by metadata-only coverage or watcher timestamps.
    This observes completed writes before the refresh, not an atomic
    source snapshot against concurrent untracked writes.
    Never hold the state lock across native tool execution/delegation.
    """

    def __init__(self, project, refresh, *, checkout=None, background_active=None,
                 initially_dirty=False, refresh_clean_reads=False):
        self.project = project
        self.refresh = refresh
        self.checkout = str(checkout) if checkout is not None else None
        self.background_active = background_active or (lambda: False)
        self.dirty = initially_dirty
        self.refresh_clean_reads = refresh_clean_reads
        self.active_effects = 0
        self.effect_epoch = 0
        self.lock = threading.RLock()
        self.closed = threading.Event()

    def _may_target_bound_project(self, args):
        # Pinned CBM get_project_arg accepts these aliases in this order;
        # normalize_project_arg and resolve_project_tail also accept paths
        # and unique segment-aligned suffixes. Do not copy its resolver,
        # read its cache, rewrite arguments or select a different project.
        if not isinstance(args, dict):
            return False
        for key in ("project", "project_name", "project_id", "projectName"):
            value = args.get(key)
            if isinstance(value, str):
                # Non-ASCII names and path selectors have upstream-only
                # normalization. Native C string copies also truncate embedded NUL.
                # Conservatively allow for the bound target without rewriting.
                return (value == self.project or self.project.endswith("-" + value)
                        or "/" in value or "\\" in value or "\0" in value
                        or not value.isascii())
        return False

    def _background_pending(self):
        # Native ProcessRegistry owns process lifecycle. An unavailable
        # observation must not certify a graph. Keep dirty until a subsequent
        # successful refresh after all tracked task-owned work has finished.
        try:
            active = self.background_active()
        except Exception:
            active = True
        if active:
            self.dirty = True
        return active

    def _same_native_index(self, native_name, args):
        # The pinned native schema's default is full, synchronous indexing.
        # Do not credit async/status, alternate modes, custom project names,
        # explicit semantic/doc settings or a different checkout.
        return (native_name == INDEX_TOOL and self.checkout is not None
                and isinstance(args, dict) and set(args) <= {"repo_path", "mode"}
                and args.get("repo_path") == self.checkout
                and args.get("mode", "full") == "full")

    def _completed_native_index(self, result):
        # Hermes' original registry returns a JSON envelope; its native
        # index result is JSON (possibly nested as a string). Preserve bytes.
        try:
            return _indexed_project(_native_index_payload(result)) == self.project
        except (ValueError, TypeError):
            return False

    def invoke(self, name, args, dispatch, may_have_side_effect, tool_error):
        native_name = name.removeprefix(NATIVE_TOOL_PREFIX) if name.startswith(NATIVE_TOOL_PREFIX) else None
        if native_name in _GRAPH_READS and self._may_target_bound_project(args):
            with self.lock:
                if self.closed.is_set():
                    return tool_error("Bound CBM turn has ended; start a new turn before using its graph.")
                if self.active_effects:
                    return tool_error("Bound CBM graph may be stale while another tool is running; retry after it completes.")
                if self._background_pending():
                    return tool_error("Bound CBM graph may be stale while task background work is active; use exact source or retry after it completes.")
                if self.dirty or self.refresh_clean_reads:
                    # Even a failed clean-read refresh must leave dirty.
                    self.dirty = True
                    try:
                        if self.refresh() != self.project:
                            raise RuntimeError("Native CBM project changed")
                    except Exception:
                        # Keep dirty on failure. Do not execute a stale graph
                        # read or disclose raw native errors/source paths.
                        return tool_error("Native CBM refresh unavailable; use exact source or retry the graph query.")
                    if self.closed.is_set():
                        return tool_error("Bound CBM turn has ended; start a new turn before using its graph.")
                    if self._background_pending():
                        return tool_error("Bound CBM graph may be stale while task background work is active; retry after it completes.")
                    self.dirty = False
                epoch = self.effect_epoch
            result = dispatch()
            with self.lock:
                if self.closed.is_set():
                    return tool_error("Bound CBM turn has ended; start a new turn before using its graph.")
                if self.active_effects or self.effect_epoch != epoch or self._background_pending():
                    self.dirty = True
                    return tool_error("Bound CBM graph read raced with another tool or background work; retry after it completes.")
            return result
        if native_name in READ_TOOLS or not may_have_side_effect(name):
            return dispatch()
        # Even a failed/partial effect can have changed source. Do not parse
        # terminal commands or assume tool errors mean no writes occurred.
        # An exact, successful native index operation already did our refresh.
        # Credit it only when no other effect was in flight or started.
        exact_index = self._same_native_index(native_name, args)
        with self.lock:
            alone = self.active_effects == 0 and not self._background_pending() if exact_index else False
            self.active_effects += 1
            self.effect_epoch += 1
            epoch = self.effect_epoch
            self.dirty = True
        indexed = False
        try:
            result = dispatch()
            indexed = exact_index and self._completed_native_index(result)
            return result
        finally:
            with self.lock:
                self.active_effects -= 1
                self.dirty = not (indexed and alone and not self.active_effects
                                  and self.effect_epoch == epoch and not self.closed.is_set()
                                  and not self._background_pending())


def bind_native_freshness_dispatch(current):
    """Wrap the existing approved registry dispatch, retaining native handler execution."""
    from agent.tool_result_classification import tool_may_have_side_effect
    from tools.registry import registry, tool_error
    original = registry.dispatch
    if getattr(original, "_ace_native_graph_freshness", False):
        raise RuntimeError("Native graph freshness binding already installed")

    @functools.wraps(original)
    def dispatch(name, args, **kwargs):
        state = current(kwargs)
        if state is None:
            return original(name, args, **kwargs)
        return state.invoke(name, args, lambda: original(name, args, **kwargs),
                            tool_may_have_side_effect, tool_error)

    dispatch._ace_native_graph_freshness = True
    registry.dispatch = dispatch
    return original


def bind_harbor_turn_freshness(binary, checkout, project):
    """Reuse the native freshness barrier in a standalone Harbor CLI process.

    Each native turn owns its task state, including delegated turns. The
    single trusted task checkout is fixed by activation, not by tool args.
    Completed out-of-band writes are checked by the native incremental
    refresh before every bound graph read. Concurrent untracked writes
    during the refresh/read remain outside the guarantee.
    The Harbor read-only tool profile does not expose index_repository.
    Host maintenance reuses the already connected native handler when its
    binding matches; otherwise use the existing CLI before any dispatch.
    """
    from agent import conversation_loop
    from tools.process_registry import process_registry

    remote_workspace = _proxy_binding() is not None
    checkout = canonical_workspace_root(checkout, remote_workspace=remote_workspace)
    native_turn = conversation_loop.run_conversation
    if getattr(native_turn, "_ace_harbor_freshness", False):
        raise RuntimeError("Harbor native graph freshness already installed")
    signature = inspect.signature(native_turn)
    scope = contextvars.ContextVar("ace_harbor_native_freshness", default=None)

    def current(kwargs):
        binding = scope.get()
        if binding is None:
            return None
        task, agent, state = binding
        if kwargs.get("task_id") != task:
            return None
        session = kwargs.get("session_id")
        if session and session != str(getattr(agent, "session_id", "") or ""):
            return None
        return state

    def refresh():
        return refresh_workspace(binary, checkout, checkout, host_only=True,
                                 remote_workspace=remote_workspace)

    @functools.wraps(native_turn)
    def turn(*args, **kwargs):
        bound = signature.bind(*args, **kwargs)
        agent = bound.arguments["agent"]
        task = bound.arguments.get("task_id")
        if not task:
            raise RuntimeError("Harbor native graph task identity unavailable")
        # Initial activation/Resume already indexed the checkout. Refresh
        # lazily before the first graph read: source may have changed since
        # activation, but turns which never query the graph incur no index.
        state = NativeTurnFreshness(
            project, refresh, checkout=checkout, initially_dirty=True,
            refresh_clean_reads=True,
            background_active=lambda: process_registry.has_active_processes(task))
        token = scope.set((task, agent, state))
        try:
            return native_turn(*args, **kwargs)
        finally:
            state.closed.set()
            scope.reset(token)

    turn._ace_harbor_freshness = True
    bind_native_freshness_dispatch(current)
    conversation_loop.run_conversation = turn


def bind_task_hook_cwd(resolve_checkout):
    """Correct the pinned Hermes shell-hook cwd metadata, not CBM guidance.

    Hermes serializes process cwd even for task-local delegated worktrees.
    Use the already bound task identity. No process-wide chdir, new hook
    transport, prompt text, query planner or tool result rewriting.
    """
    from agent import shell_hooks
    native = shell_hooks._serialize_payload
    if getattr(native, "_ace_task_cwd_binding", False):
        raise RuntimeError("Native shell hook cwd binding already installed")

    @functools.wraps(native)
    def serialize(event, kwargs):
        raw = native(event, kwargs)
        if event != "pre_llm_call":
            return raw
        checkout = resolve_checkout(kwargs)
        if checkout is None:
            return raw
        payload = json.loads(raw)
        payload["cwd"] = str(checkout)
        return json.dumps(payload, ensure_ascii=False)

    serialize._ace_task_cwd_binding = True
    shell_hooks._serialize_payload = serialize
    return native
