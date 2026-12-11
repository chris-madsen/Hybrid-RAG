#!/usr/bin/env python3
"""Activate the original CBM Hermes integration and preflight its frozen project.

This script runs inside the pinned Hermes environment. It calls upstream CBM's
installer and CLI and delegates native profile configuration to the existing
CBM registration helper; it does not implement a client protocol or retrieval.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from typing import Any

_ACTIVATION_PHASE = "argument_validation"
_ACTIVATION_PHASES = frozenset({
    "argument_validation", "native_bootstrap_import", "binary_validation", "binary_pin",
    "frozen_workspace_validation", "workspace_root_resolution", "workspace_root_directory",
    "profile_path_resolution", "cache_path_resolution", "runtime_path_resolution",
    "workspace_git_snapshot", "workspace_source_sha", "profile_install", "native_profile_configuration",
    "native_hook_consent", "repository_index", "repository_index_response", "index_status",
    "representative_search", "final_workspace_validation", "result_validation",
    "resume_binding", "resume_refresh", "git_top_level", "git_head", "git_working_tree_status",
    "workspace_git_root_mismatch", "workspace_dirty_tracked", "workspace_dirty_untracked",
    "workspace_dirty_mixed", "git_state_unavailable", "git_safe_directory_denied",
    "git_not_repository", "git_permission_denied", "git_command_failed",
})


def _set_activation_phase(phase: str) -> None:
    global _ACTIVATION_PHASE
    if phase not in _ACTIVATION_PHASES:
        raise ValueError("unknown activation diagnostic phase")
    _ACTIVATION_PHASE = phase


def _safe_stderr_summary(stderr: str, workspace_root: str | None) -> str:
    summary = stderr.replace(workspace_root, "<workspace>") if workspace_root else stderr
    summary = re.sub(r"(?i)\bbearer\s+[^\s,;]+", "Bearer [redacted]", summary)
    summary = re.sub(
        r"(?i)\b(authorization|access[_ -]?token|refresh[_ -]?token|token|password|api[_ -]?key)\b\s*[:=]\s*['\"]?[^\s,;]+",
        r"\1=[redacted]", summary,
    )
    summary = re.sub(r"(?<![A-Za-z0-9])/(?:[A-Za-z0-9._-]+/)*[A-Za-z0-9._-]+", "<path>", summary)
    summary = re.sub(r"\b[A-Za-z0-9_-]{48,}\b", "[redacted]", summary)
    lines = [line.strip() for line in summary.splitlines() if line.strip()]
    return " | ".join(lines[-3:])[:500]


class NativeCbmCliError(RuntimeError):
    def __init__(self, tool: str, return_code: int, stderr: str, workspace_root: str | None) -> None:
        super().__init__("native CBM command failed")
        self.tool = tool
        self.return_code = return_code
        self.stderr_sha256 = _sha256(stderr.encode("utf-8", errors="replace"))
        self.stderr_summary = _safe_stderr_summary(stderr, workspace_root)


def _failure_diagnostic(phase: str, error: BaseException) -> dict[str, Any]:
    cause = error.__cause__
    diagnostic = {
        "schemaVersion": 1,
        "status": "FAILED",
        "phase": phase if phase in _ACTIVATION_PHASES else "unknown",
        "errorType": type(error).__name__,
        **({"causeType": type(cause).__name__} if cause is not None else {}),
    }
    if isinstance(error, NativeCbmCliError):
        diagnostic.update({
            "commandTool": error.tool,
            "returnCode": error.return_code,
            "stderrSha256": error.stderr_sha256,
            "stderrSummary": error.stderr_summary,
        })
    return diagnostic


def _write_failure_diagnostic(path: Path, phase: str, error: BaseException) -> None:
    diagnostic = _failure_diagnostic(phase, error)
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.write_text(json.dumps(diagnostic, sort_keys=True) + "\n", encoding="utf-8")
        path.chmod(0o600)
    except OSError:
        # A diagnostic write must never mask the original activation error.
        return


def _load_native_bootstrap():
    path = (Path(__file__).resolve().parents[1] / "integrations" / "hermes"
            / "ace-workspace-routing" / "native_bootstrap.py")
    spec = importlib.util.spec_from_file_location("ace_native_bootstrap", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("native CBM registration helper is unavailable")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _run_cli(binary: Path, tool: str, arguments: dict[str, Any], environment: dict[str, str]) -> str:
    proxy = environment.get("ACE_HARBOR_CBM_CLI_PROXY")
    command = ([environment.get("ACE_HARBOR_CBM_PROXY_PYTHON", sys.executable), proxy,
                "cli", "--quiet", tool] if proxy else [str(binary), "cli", "--quiet", tool])
    result = subprocess.run(
        command,
        input=json.dumps(arguments, separators=(",", ":")),
        text=True,
        encoding="utf-8",
        capture_output=True,
        env=environment,
        timeout=600 if tool == "index_repository" else 30,
        check=False,
    )
    if result.returncode != 0:
        raise NativeCbmCliError(
            tool, result.returncode, result.stderr, environment.get("CBM_ALLOWED_ROOT"),
        )
    return result.stdout


def _contains_symbol(payload: Any, symbol: str) -> bool:
    if not isinstance(payload, dict):
        return False
    columns = payload.get("cols")
    if not isinstance(columns, list) or "name" not in columns:
        return False
    name_index = columns.index("name")
    def matches(rows: Any, *, full_qn: bool = False) -> bool:
        if not isinstance(rows, list):
            return False
        for row in rows:
            if not isinstance(row, list) or len(row) <= name_index:
                continue
            name = row[name_index]
            if name == symbol:
                return True
            if (full_qn and isinstance(name, str) and "." in name
                    and name.rsplit(".", 1)[-1] == symbol):
                return True
        return False

    if matches(payload.get("rows")):
        return True
    groups = payload.get("groups")
    if not isinstance(groups, list):
        return False
    # In native grouped JSON the empty prefix means the row contains the
    # complete QN, not a short name. Accept its final component only for
    # that documented shape; do not broaden matches in ordinary rows.
    qn_rule = payload.get("qn_rule") == 'qn = qn_prefix == "" ? name : qn_prefix + "." + name'
    return any(isinstance(group, dict) and matches(
        group.get("rows"), full_qn=qn_rule and group.get("qn_prefix") == "")
        for group in groups)


def _source_snapshot(root: Path, *, require_clean: bool = True) -> str:
    proxy = os.environ.get("ACE_HARBOR_CBM_CLI_PROXY")
    if proxy:
        try:
            _set_activation_phase("workspace_git_snapshot")
            result = subprocess.run(
                [os.environ.get("ACE_HARBOR_CBM_PROXY_PYTHON", sys.executable), proxy, "snapshot"],
                capture_output=True, text=True, timeout=30, check=True, env=os.environ,
            )
            rows = result.stdout.splitlines()
            if len(rows) < 2:
                raise RuntimeError("remote source identity response is incomplete")
            top, head = rows[0], rows[1]
            dirty = "\n".join(rows[2:])
        except (OSError, subprocess.SubprocessError) as error:
            _set_activation_phase("git_state_unavailable")
            raise RuntimeError("CBM workspace Git identity is unavailable") from error
    else:
        try:
            canonical_root = root.resolve(strict=True)
            git_environment = os.environ.copy()
            git_environment["GIT_OPTIONAL_LOCKS"] = "0"

            def inspect_git(arguments: list[str], *, timeout: int) -> str:
                result = subprocess.run(
                    ["git", "-c", f"safe.directory={canonical_root}", "-C", str(canonical_root), *arguments],
                    capture_output=True,
                    text=True,
                    timeout=timeout,
                    check=True,
                    env=git_environment,
                )
                return result.stdout.strip()

            _set_activation_phase("git_top_level")
            top = inspect_git(["rev-parse", "--show-toplevel"], timeout=15)
            _set_activation_phase("git_head")
            head = inspect_git(["rev-parse", "HEAD"], timeout=15)
            _set_activation_phase("git_working_tree_status")
            dirty = inspect_git(["status", "--porcelain=v1", "--untracked-files=all"], timeout=30) if require_clean else ""
        except subprocess.CalledProcessError as error:
            detail = "\n".join(
                value for value in (error.stderr, error.output)
                if isinstance(value, str)
            ).lower()
            if "detected dubious ownership" in detail:
                _set_activation_phase("git_safe_directory_denied")
            elif "not a git repository" in detail:
                _set_activation_phase("git_not_repository")
            elif "permission denied" in detail:
                _set_activation_phase("git_permission_denied")
            else:
                _set_activation_phase("git_command_failed")
            raise RuntimeError("CBM workspace Git identity is unavailable") from error
        except (OSError, subprocess.SubprocessError) as error:
            _set_activation_phase("git_state_unavailable")
            raise RuntimeError("CBM workspace Git identity is unavailable") from error
    proxy = os.environ.get("ACE_HARBOR_CBM_CLI_PROXY")
    same_root = top == str(root) if proxy else Path(top).resolve(strict=True) == root.resolve(strict=True)
    if not same_root:
        _set_activation_phase("workspace_git_root_mismatch")
        raise RuntimeError("CBM workspace must be the exact clean frozen Git checkout")
    if require_clean and dirty:
        changes = dirty.splitlines()
        has_untracked = any(line.startswith("??") for line in changes)
        has_tracked = any(not line.startswith("??") for line in changes)
        _set_activation_phase(
            "workspace_dirty_mixed" if has_tracked and has_untracked
            else "workspace_dirty_untracked" if has_untracked
            else "workspace_dirty_tracked"
        )
        raise RuntimeError("CBM workspace must be the exact clean frozen Git checkout")
    return head


def _activate(args: argparse.Namespace) -> dict[str, Any]:
    _set_activation_phase("native_bootstrap_import")
    bootstrap = _load_native_bootstrap()
    _set_activation_phase("binary_validation")
    binary = bootstrap.verify_binary(Path(args.binary))
    _set_activation_phase("binary_pin")
    if _sha256(binary.read_bytes()) != args.expected_binary_sha256:
        raise RuntimeError("native CBM binary does not match the Harbor job pin")
    if args.expected_version != "0.13.0":
        raise RuntimeError("native CBM version does not match the supported Harbor pin")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,199}", args.project_name):
        raise RuntimeError("native CBM project name is invalid")
    if not re.fullmatch(r"[a-f0-9]{40,64}", args.source_commit):
        raise RuntimeError("native CBM source commit is invalid")
    if not re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]{0,127}", args.representative_symbol):
        raise RuntimeError("native CBM representative symbol is invalid")

    _set_activation_phase("workspace_root_resolution")
    remote_workspace = bool(os.environ.get("ACE_HARBOR_CBM_CLI_PROXY"))
    root = bootstrap.canonical_workspace_root(
        args.workspace_root, remote_workspace=remote_workspace)
    _set_activation_phase("workspace_root_directory")
    if not remote_workspace and not root.is_dir():
        raise RuntimeError("native CBM workspace is unavailable")
    # Validate the original paths before resolution hides an alias. Resume
    # must recheck the same owner-private/disjoint storage as fresh activation.
    profile, cache, runtime = bootstrap.verify_native_storage(
        Path(args.profile), root, Path(args.cache), Path(args.runtime),
        remote_workspace=remote_workspace)
    bootstrap.verify_profile(profile)
    environment = {
        **os.environ,
        "HERMES_HOME": str(profile),
        "CBM_ALLOWED_ROOT": str(root),
        "CBM_CACHE_DIR": str(cache),
        "CBM_RUNTIME_DIR": str(runtime),
        "CBM_DIAGNOSTICS": "1",
    }

    if args.resume:
        # Keep the initial frozen-source receipt immutable. The agent may
        # legitimately have changed HEAD, edited files or removed the original
        # representative symbol. The same native project is refreshed, not
        # reinstalled or fully reindexed against an obsolete source pin.
        _set_activation_phase("resume_binding")
        receipt = json.loads(Path(args.receipt).read_text(encoding="utf-8"))
        if not isinstance(receipt, dict):
            raise RuntimeError("native CBM initial activation receipt is unavailable")
        _source_snapshot(root, require_clean=False)
        bootstrap.verify_native_profile_binding(binary, root, {
            name: environment[name] for name in ("CBM_ALLOWED_ROOT", "CBM_CACHE_DIR", "CBM_RUNTIME_DIR")
        })
        _set_activation_phase("resume_refresh")
        if bootstrap.refresh_workspace(binary, root, root, environment=environment,
                                         remote_workspace=remote_workspace) != args.project_name:
            raise RuntimeError("native CBM resumed a different project")
        return receipt

    _set_activation_phase("workspace_git_snapshot")
    source_before = _source_snapshot(root)
    _set_activation_phase("workspace_source_sha")
    if source_before != args.source_commit:
        raise RuntimeError("native CBM workspace SHA does not match the frozen task")
    _set_activation_phase("profile_install")
    bootstrap.install_original(binary, profile, Path.cwd() if remote_workspace else root)
    _set_activation_phase("native_profile_configuration")
    selected_tools = bootstrap.configure_native_profile(
        binary, profile, root, cache, runtime, include=bootstrap.READ_TOOLS, diagnostics=True,
    )
    _set_activation_phase("native_hook_consent")
    bootstrap.approve_original_hook(binary)

    _set_activation_phase("repository_index")
    index_raw = _run_cli(binary, "index_repository", {
        "repo_path": str(root),
        # Omit the optional custom name: the native session owns its project
        # identity and watcher registration. The job name is an expected pin.
        "mode": "full",
    }, environment)
    _set_activation_phase("repository_index_response")
    try:
        index = json.loads(index_raw)
    except json.JSONDecodeError as error:
        raise RuntimeError("native CBM index response is malformed") from error
    if not isinstance(index, dict) or index.get("project") != args.project_name or index.get("status") != "indexed":
        raise RuntimeError("native CBM did not publish the expected native session project")

    _set_activation_phase("index_status")
    status_raw = _run_cli(binary, "index_status", {
        "project": args.project_name,
        "verbose": True,
        "format": "json",
    }, environment)
    try:
        status = json.loads(status_raw)
    except json.JSONDecodeError as error:
        raise RuntimeError("native CBM status response is malformed") from error
    _set_activation_phase("representative_search")
    search_raw = _run_cli(binary, "search_graph", {
        "project": args.project_name,
        "name_pattern": "^" + re.escape(args.representative_symbol) + "$",
        "format": "json",
        "limit": 10,
    }, environment)
    try:
        search = json.loads(search_raw)
    except json.JSONDecodeError as error:
        raise RuntimeError("native CBM representative query response is malformed") from error
    _set_activation_phase("final_workspace_validation")
    source_after = _source_snapshot(root)
    _set_activation_phase("result_validation")
    if source_after != source_before:
        raise RuntimeError("native CBM source changed during the fresh index")
    if (not isinstance(status, dict) or status.get("isError") is True or "error" in status
            or status.get("project") != args.project_name or status.get("status") != "ready"
            or status.get("root_path") != str(root) or not isinstance(status.get("git"), dict)
            or status["git"].get("head_sha") != args.source_commit):
        raise RuntimeError("native CBM status does not bind the intended root and source SHA")
    if not _contains_symbol(search, args.representative_symbol):
        raise RuntimeError("native CBM representative query did not find the pinned source symbol")

    receipt = {
        "schemaVersion": 1,
        "status": "READY",
        "integration": "upstream-native-hermes",
        "version": args.expected_version,
        "binarySha256": args.expected_binary_sha256,
        "projectName": args.project_name,
        "workspaceRootSha256": _sha256(str(root).encode("utf-8")),
        "sourceCommit": args.source_commit,
        "representativeSymbol": args.representative_symbol,
        "representativeQuery": "PASS",
        "diagnosticsEnabled": True,
        "indexStatus": "ready",
        "indexResponseSha256": _sha256(index_raw.encode("utf-8")),
        "statusResponseSha256": _sha256(status_raw.encode("utf-8")),
        "representativeResponseSha256": _sha256(search_raw.encode("utf-8")),
        "nativeTools": sorted(selected_tools),
        "upstreamSkillPresent": (profile / "skills" / "codebase-memory" / "SKILL.md").is_file(),
        "upstreamHookApproved": True,
    }
    if receipt["upstreamSkillPresent"] is not True:
        raise RuntimeError("upstream Codebase Memory skill was not installed")
    return receipt


def launch_bound_chat(binary_path: str, workspace_root: str, project: str, cli_args: list[str]) -> None:
    """Enter the unchanged native CLI with the existing graph barrier installed."""
    import runpy
    bootstrap = _load_native_bootstrap()
    binary = bootstrap.verify_binary(Path(binary_path))
    remote_workspace = bool(os.environ.get("ACE_HARBOR_CBM_CLI_PROXY"))
    root = bootstrap.canonical_workspace_root(
        workspace_root, remote_workspace=remote_workspace)
    storage = {name: os.environ[name] for name in
               ("CBM_ALLOWED_ROOT", "CBM_CACHE_DIR", "CBM_RUNTIME_DIR")}
    if storage["CBM_ALLOWED_ROOT"] != str(root):
        raise RuntimeError("Harbor native workspace binding changed")
    bootstrap.verify_native_storage(
        Path(os.environ["HERMES_HOME"]), root,
        Path(storage["CBM_CACHE_DIR"]), Path(storage["CBM_RUNTIME_DIR"]),
        remote_workspace=remote_workspace)
    bootstrap.verify_native_profile_binding(binary, root, storage)
    bootstrap.bind_harbor_turn_freshness(binary, root, project)
    # Pass the prompt as one argv element, never as interpolated Python/shell
    # source. Keep the upstream CLI, quiet session footer and exit semantics.
    sys.argv = ["hermes", *cli_args, "-q", os.environ["HARBOR_INSTRUCTION"]]
    runpy.run_module("hermes_cli.main", run_name="__main__", alter_sys=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True)
    parser.add_argument("--profile", required=True)
    parser.add_argument("--cache", required=True)
    parser.add_argument("--runtime", required=True)
    parser.add_argument("--workspace-root", required=True)
    parser.add_argument("--project-name", required=True, help="expected upstream-derived session project, never a custom index name")
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--representative-symbol", required=True)
    parser.add_argument("--expected-version", required=True)
    parser.add_argument("--expected-binary-sha256", required=True)
    parser.add_argument("--receipt", default="/logs/agent/cbm-native-activation.json")
    parser.add_argument(
        "--failure-diagnostic",
        default="/logs/artifacts/cbm-native-activation-failure.json",
        help="private path for sanitized activation failure details",
    )
    parser.add_argument("--resume", action="store_true", help="refresh the existing native project without replacing initial activation evidence")
    args = parser.parse_args()
    try:
        receipt = _activate(args)
        if not args.resume:
            receipt_path = Path(args.receipt)
            receipt_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            receipt_path.write_text(json.dumps(receipt, sort_keys=True) + "\n", encoding="utf-8")
            receipt_path.chmod(0o600)
        sys.stdout.write(json.dumps(receipt, sort_keys=True) + "\n")
    except Exception as error:
        # Keep raw stderr and private paths out of output; retain only the
        # sanitized failure record in Harbor's durable per-trial log directory.
        _write_failure_diagnostic(Path(args.failure_diagnostic), _ACTIVATION_PHASE, error)
        sys.stderr.write(
            f"native CBM activation failed: phase={_ACTIVATION_PHASE} "
            f"type={type(error).__name__}\n"
        )
        raise SystemExit(2) from None


if __name__ == "__main__":
    main()
