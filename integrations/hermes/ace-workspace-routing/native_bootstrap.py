"""Original CBM registration hardening for a trusted, explicitly selected profile.

The host owns the isolation and model-egress decision. This module does not
create a graph, expose an ACE tool, authorize a project, or start a daemon.
The shared-worktree activation uses one native account cache and does not claim tenant isolation.
"""
from __future__ import annotations

import functools
import hashlib
import json
import os
import shlex
from pathlib import Path
import stat
import subprocess

NATIVE_ID = "codebase-memory-mcp"
# The upstream v0.12.1 portable Linux amd64 executable observed in hosted CI.
PINNED_LINUX_AMD64_SHA256 = "77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705"
READ_TOOLS = frozenset({
    "search_graph", "search_code", "trace_path", "get_code_snippet",
    "get_architecture", "query_graph", "get_graph_schema", "get_file_outline",
    "detect_changes", "check_index_coverage", "index_status", "list_projects",
})
# Cross-project comparison is only for a host that has independently authorized
# both snapshots. Mutating/admin operations are deliberately not selected.
COMPARISON_TOOL = "compare_graphs"
INDEX_TOOL = "index_repository"


def _private_directory(path):
    path = Path(path)
    if not path.is_absolute() or path.is_symlink() or path.resolve(strict=True) != path:
        raise RuntimeError("Native profile requires a canonical private directory")
    info = path.stat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise RuntimeError("Native profile directory is not owner-private")
    return path


def verify_binary(binary):
    binary = Path(binary).resolve(strict=True)
    if not binary.is_file() or not os.access(binary, os.X_OK):
        raise RuntimeError("Native CBM executable is unavailable")
    if hashlib.sha256(binary.read_bytes()).hexdigest() != PINNED_LINUX_AMD64_SHA256:
        raise RuntimeError("Native CBM executable digest mismatch")
    version = subprocess.check_output([str(binary), "--version"], text=True, timeout=15).strip()
    if version != NATIVE_ID + " 0.12.1":
        raise RuntimeError("Native CBM executable version mismatch")
    return binary


def verify_profile(profile):
    from hermes_constants import get_hermes_home
    profile = _private_directory(profile)
    if get_hermes_home().resolve(strict=True) != profile:
        raise RuntimeError("Selected Hermes profile does not match the host binding")
    return profile


def install_original(binary, profile, cwd):
    """Config-only original install. Do not replace/activate a managed binary."""
    binary = verify_binary(binary)
    verify_profile(profile)
    subprocess.run([str(binary), "install", "--skip-binary", "--clients=hermes",
                    "--dir", str(binary.parent), "-y"], cwd=cwd,
                   check=True, timeout=120, capture_output=True, text=True)
    verify_binary(binary)


def configure_native_profile(binary, profile, root, cache=None, runtime=None, *, include=READ_TOOLS,
                             authorized_comparison=False, shared_worktrees=False):
    """Reuse the original entry and native writer; caller supplies a trusted view.

    Shared worktrees intentionally reuse the account cache. An indexing root
    and native project identity are not a confidentiality boundary.
    """
    from hermes_cli.config import load_config_readonly, save_config
    binary = verify_binary(binary)
    profile = verify_profile(profile)
    root = Path(root).resolve(strict=True)
    if shared_worktrees:
        if cache is not None or runtime is not None:
            raise RuntimeError("Shared worktrees must use the existing account cache")
        # Use the same values for the original hook, native CLI and native client.
        # Do not allocate a new cache, daemon or identity per delegated task.
        storage = {name: os.environ[name] for name in ("CBM_CACHE_DIR", "CBM_RUNTIME_DIR")
                   if os.environ.get(name)}
    else:
        cache, runtime = _private_directory(cache), _private_directory(runtime)
        if len({profile, cache, runtime}) != 3:
            raise RuntimeError("Native profile/cache/runtime directories must be distinct")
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
        for name in ("CBM_CACHE_DIR", "CBM_RUNTIME_DIR"):
            if name in env and env[name] != storage.get(name):
                raise RuntimeError("Native hook and client storage configuration disagree")
    env.update(storage)
    env["CBM_ALLOWED_ROOT"] = str(root)
    entry.update({
        "cwd": str(root),
        "env": env,
        "sampling": {"enabled": False}, "elicitation": {"enabled": False},
        "tools": {"include": sorted(tools), "resources": False, "prompts": False},
        "lazy": False,
    })
    save_config({"mcp_servers": {NATIVE_ID: entry}}, merge_existing=True, strip_defaults=False)
    effective = load_config_readonly()
    selected = effective["mcp_servers"][NATIVE_ID]
    if (selected["sampling"]["enabled"] is not False or selected["elicitation"]["enabled"] is not False
            or selected["tools"]["resources"] is not False or selected["tools"]["prompts"] is not False
            or set(selected["tools"]["include"]) != tools
            or selected["env"]["CBM_ALLOWED_ROOT"] != str(root)
            or any(selected["env"].get(name) != value for name, value in storage.items())
            or selected["cwd"] != str(root)):
        raise RuntimeError("Native Hermes effective configuration did not retain the binding")
    if any(effective["mcp_servers"].get(name) != value
           for name, value in entries.items() if name != NATIVE_ID):
        raise RuntimeError("Unrelated native server configuration changed")
    if [hook for hook in effective.get("hooks", {}).get("pre_llm_call", [])
        if hook.get("id") == NATIVE_ID] != original_hook:
        raise RuntimeError("Original native hook configuration changed")
    return tools

def activate_shared_profile(binary, profile, root):
    """Explicit installation; preserve native installer and one account cache."""
    install_original(binary, profile, root)
    tools = configure_native_profile(
        binary, profile, root, include=READ_TOOLS | {INDEX_TOOL},
        shared_worktrees=True,
    )
    # Explicit native activation is consent for this exact original hook only.
    # Hermes normally skips an unapproved shell hook even if installed in YAML.
    # Do not set hooks_auto_accept or approve unrelated user commands.
    from agent import shell_hooks
    from hermes_cli.config import load_config_readonly
    owned = [hook for hook in load_config_readonly()["hooks"]["pre_llm_call"]
             if hook.get("id") == NATIVE_ID]
    if len(owned) != 1:
        raise RuntimeError("Original native hook registration is ambiguous")
    argv = shlex.split(owned[0]["command"])
    if (len(argv) != 4 or Path(argv[0]).resolve(strict=True) != Path(binary).resolve(strict=True)
            or argv[1:] != ["hook-augment", "--dialect", "hermes"]):
        raise RuntimeError("Original native hook command changed")
    shell_hooks.record_consent_from_config(
        {"hooks": {"pre_llm_call": owned}}, accept_hooks=True)
    if ("pre_llm_call", owned[0]["command"]) not in shell_hooks.allowlisted_pairs():
        raise RuntimeError("Original native hook consent did not persist")
    return tools


def refresh_workspace(binary, root, checkout):
    """One native incremental index request at the turn boundary.

    The upstream owns indexing, cache, concurrency, persistence and updates.
    A worktree not rooted in the client session is not watched by CBM v0.12.1.
    Do not substitute the parent graph when a child index cannot be prepared.
    """
    root, checkout = Path(root).resolve(strict=True), Path(checkout).resolve(strict=True)
    if not checkout.is_relative_to(root):
        raise RuntimeError("Native CBM workspace is outside the configured repository")
    try:
        result = subprocess.run(
            [str(binary), "cli", "--quiet", INDEX_TOOL],
            cwd=checkout, env={**os.environ, "CBM_ALLOWED_ROOT": str(root)},
            input=json.dumps({"repo_path": str(checkout)}), text=True,
            capture_output=True, check=True, timeout=300,
        )
        payload = json.loads(result.stdout)
        if (not isinstance(payload, dict) or payload.get("isError") or payload.get("error")
                or not isinstance(payload.get("project"), str) or not payload["project"]):
            raise ValueError("Native index did not return a project")
        if payload.get("status") in {"error", "failed", "degraded", "cancelled"}:
            raise ValueError("Native index is not ready")
        return payload["project"]
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        # The old parent project must not be presented as the child graph.
        # No raw source, command output or credential data in the diagnostic.
        raise RuntimeError("ACE_NATIVE_CBM_WORKSPACE_INDEX_UNAVAILABLE") from exc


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
