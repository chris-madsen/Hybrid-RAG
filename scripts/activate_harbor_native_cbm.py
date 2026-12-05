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


def _run_cli(binary: Path, tool: str, arguments: dict[str, Any], environment: dict[str, str], *, json_output: bool) -> str:
    flags = ["cli", "--json" if json_output else "--quiet", tool]
    result = subprocess.run(
        [str(binary), *flags],
        input=json.dumps(arguments, separators=(",", ":")),
        text=True,
        encoding="utf-8",
        capture_output=True,
        env=environment,
        timeout=600 if tool == "index_repository" else 30,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError("native CBM command failed")
    return result.stdout


def _parse_status_envelope(raw: str) -> dict[str, str]:
    try:
        envelope = json.loads(raw)
    except json.JSONDecodeError as error:
        raise RuntimeError("native CBM status response is malformed") from error
    if not isinstance(envelope, dict) or envelope.get("isError") is True:
        raise RuntimeError("native CBM status response failed")
    content = envelope.get("content")
    if not isinstance(content, list) or not content or not isinstance(content[0], dict):
        raise RuntimeError("native CBM status response is incomplete")
    text = content[0].get("text")
    if not isinstance(text, str):
        raise RuntimeError("native CBM status response has no text")
    fields: dict[str, str] = {}
    section = ""
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.endswith(":") and ":" not in stripped[:-1]:
            section = stripped[:-1]
            continue
        key, separator, value = stripped.partition(":")
        if separator:
            fields[f"{section}.{key}" if section else key] = value.strip().strip('"')
    return fields


def _contains_symbol(payload: Any, symbol: str) -> bool:
    if not isinstance(payload, dict):
        return False
    columns = payload.get("cols")
    if not isinstance(columns, list) or "name" not in columns:
        return False
    name_index = columns.index("name")
    tables = []
    rows = payload.get("rows")
    if isinstance(rows, list):
        tables.append(rows)
    groups = payload.get("groups")
    if isinstance(groups, list):
        tables.extend(group["rows"] for group in groups if isinstance(group, dict) and isinstance(group.get("rows"), list))
    return any(isinstance(row, list) and len(row) > name_index and row[name_index] == symbol
               for table in tables for row in table)


def _source_snapshot(root: Path) -> str:
    try:
        top = subprocess.run(
            ["git", "-C", str(root), "rev-parse", "--show-toplevel"],
            capture_output=True, text=True, timeout=15, check=True,
        ).stdout.strip()
        head = subprocess.run(
            ["git", "-C", str(root), "rev-parse", "HEAD"],
            capture_output=True, text=True, timeout=15, check=True,
        ).stdout.strip()
        dirty = subprocess.run(
            ["git", "-C", str(root), "status", "--porcelain=v1", "--untracked-files=all"],
            capture_output=True, text=True, timeout=30, check=True,
        ).stdout
    except (OSError, subprocess.SubprocessError) as error:
        raise RuntimeError("CBM workspace Git identity is unavailable") from error
    if Path(top).resolve(strict=True) != root or dirty:
        raise RuntimeError("CBM workspace must be the exact clean frozen Git checkout")
    return head


def _activate(args: argparse.Namespace) -> dict[str, Any]:
    bootstrap = _load_native_bootstrap()
    binary = bootstrap.verify_binary(Path(args.binary))
    if _sha256(binary.read_bytes()) != args.expected_binary_sha256:
        raise RuntimeError("native CBM binary does not match the Harbor job pin")
    if args.expected_version != "0.12.1":
        raise RuntimeError("native CBM version does not match the supported Harbor pin")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,62}", args.project_name):
        raise RuntimeError("native CBM project name is invalid")
    if not re.fullmatch(r"[a-f0-9]{40,64}", args.source_commit):
        raise RuntimeError("native CBM source commit is invalid")
    if not re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]{0,127}", args.representative_symbol):
        raise RuntimeError("native CBM representative symbol is invalid")

    root = Path(args.workspace_root).resolve(strict=True)
    if not root.is_dir():
        raise RuntimeError("native CBM workspace is unavailable")
    source_before = _source_snapshot(root)
    if source_before != args.source_commit:
        raise RuntimeError("native CBM workspace SHA does not match the frozen task")
    profile = Path(args.profile).resolve(strict=True)
    cache = Path(args.cache).resolve(strict=True)
    runtime = Path(args.runtime).resolve(strict=True)
    environment = {
        **os.environ,
        "HERMES_HOME": str(profile),
        "CBM_ALLOWED_ROOT": str(root),
        "CBM_CACHE_DIR": str(cache),
        "CBM_RUNTIME_DIR": str(runtime),
        "CBM_DIAGNOSTICS": "1",
    }

    bootstrap.install_original(binary, profile, root)
    selected_tools = bootstrap.configure_native_profile(
        binary, profile, root, cache, runtime, include=bootstrap.READ_TOOLS,
    )
    bootstrap.approve_original_hook(binary)

    index_raw = _run_cli(binary, "index_repository", {
        "repo_path": str(root),
        "name": args.project_name,
        "mode": "full",
    }, environment, json_output=False)
    try:
        index = json.loads(index_raw)
    except json.JSONDecodeError as error:
        raise RuntimeError("native CBM index response is malformed") from error
    if not isinstance(index, dict) or index.get("project") != args.project_name or index.get("status") != "indexed":
        raise RuntimeError("native CBM did not publish the pinned project")

    status_raw = _run_cli(binary, "index_status", {
        "project": args.project_name,
        "verbose": True,
    }, environment, json_output=True)
    status = _parse_status_envelope(status_raw)
    search_raw = _run_cli(binary, "search_graph", {
        "project": args.project_name,
        "name_pattern": "^" + re.escape(args.representative_symbol) + "$",
        "format": "json",
        "limit": 10,
    }, environment, json_output=False)
    try:
        search = json.loads(search_raw)
    except json.JSONDecodeError as error:
        raise RuntimeError("native CBM representative query response is malformed") from error
    source_after = _source_snapshot(root)
    if source_after != source_before:
        raise RuntimeError("native CBM source changed during the fresh index")
    if (status.get("project") != args.project_name or status.get("status") != "ready"
            or status.get("root_path") != str(root) or status.get("git.head_sha") != args.source_commit):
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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True)
    parser.add_argument("--profile", required=True)
    parser.add_argument("--cache", required=True)
    parser.add_argument("--runtime", required=True)
    parser.add_argument("--workspace-root", required=True)
    parser.add_argument("--project-name", required=True)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--representative-symbol", required=True)
    parser.add_argument("--expected-version", required=True)
    parser.add_argument("--expected-binary-sha256", required=True)
    parser.add_argument("--receipt", default="/logs/agent/cbm-native-activation.json")
    args = parser.parse_args()
    receipt = _activate(args)
    receipt_path = Path(args.receipt)
    receipt_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    receipt_path.write_text(json.dumps(receipt, sort_keys=True) + "\n", encoding="utf-8")
    receipt_path.chmod(0o600)
    sys.stdout.write(json.dumps(receipt, sort_keys=True) + "\n")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Do not expose source paths, raw provider/tool output or OAuth state.
        sys.stderr.write(f"native CBM activation failed: {type(error).__name__}\n")
        raise SystemExit(2)
