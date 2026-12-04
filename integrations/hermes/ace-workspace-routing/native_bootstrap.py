"""Original CBM registration hardening for a trusted, explicitly selected profile.

The host owns the isolation and model-egress decision. This module does not
create a graph, expose an ACE tool, authorize a project, or start a daemon.
It is intentionally not called by the existing shared-host installer.
"""
from __future__ import annotations

import hashlib
import os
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


def configure_native_profile(binary, profile, root, cache, runtime, *, include=READ_TOOLS,
                             authorized_comparison=False):
    """Reuse the original entry and native writer; caller supplies a trusted view.

    An indexing root and private config are NOT source authorization. The
    current shared-host profile remains unqualified and must not invoke this.
    """
    from hermes_cli.config import load_config_readonly, save_config
    binary = verify_binary(binary)
    profile = verify_profile(profile)
    root = Path(root).resolve(strict=True)
    cache, runtime = _private_directory(cache), _private_directory(runtime)
    if len({profile, cache, runtime}) != 3:
        raise RuntimeError("Native profile/cache/runtime directories must be distinct")
    tools = frozenset(include)
    allowed = READ_TOOLS | ({COMPARISON_TOOL} if authorized_comparison else set())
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
    entry.update({
        "cwd": str(root),
        "env": {**(entry.get("env") or {}), "CBM_CACHE_DIR": str(cache),
                "CBM_RUNTIME_DIR": str(runtime), "CBM_ALLOWED_ROOT": str(root)},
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
            or selected["env"]["CBM_CACHE_DIR"] != str(cache)
            or selected["env"]["CBM_RUNTIME_DIR"] != str(runtime)
            or selected["cwd"] != str(root)):
        raise RuntimeError("Native Hermes effective configuration did not retain the binding")
    if any(effective["mcp_servers"].get(name) != value
           for name, value in entries.items() if name != NATIVE_ID):
        raise RuntimeError("Unrelated native server configuration changed")
    if [hook for hook in effective.get("hooks", {}).get("pre_llm_call", [])
        if hook.get("id") == NATIVE_ID] != original_hook:
        raise RuntimeError("Original native hook configuration changed")
    return tools
