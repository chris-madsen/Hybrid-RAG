#!/usr/bin/env python3
"""Install the pinned ACE workspace-routing plugin into the active Hermes profile.

Use Hermes's selected dependency environment and native config writer. Do not
copy or change provider credentials, upstream source files, or model selection.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "integrations" / "hermes" / "ace-workspace-routing"


def load_plugin():
    spec = importlib.util.spec_from_file_location("ace_workspace_install_check", PLUGIN / "__init__.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def atomic_write(path, data):
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise RuntimeError("Refusing to replace non-regular Hermes plugin file")
    fd, temporary = tempfile.mkstemp(prefix=".ace-workspace-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, help="Pinned Hermes install directory")
    parser.add_argument("--verify-source", action="store_true", help="Check upstream seams without installing")
    parser.add_argument("--runtime", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--endpoint", default="http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex")
    args = parser.parse_args()
    plugin = load_plugin()
    source = args.source
    if source is None:
        executable = shutil.which("hermes")
        if not executable:
            raise RuntimeError("Install Hermes v0.22.3 before enabling ACE worktrees")
        version = subprocess.check_output([executable, "--version"], text=True, timeout=30)
        match = re.search(r"^Install directory: (.+)$", version, re.MULTILINE)
        if match is None:
            raise RuntimeError("Cannot establish the Hermes installation directory")
        source = Path(match.group(1))
    source = plugin.verify_source(source)
    if args.verify_source:
        print("Pinned Hermes execution seams verified")
        return
    endpoint = plugin.validate_endpoint(args.endpoint)
    if not args.runtime:
        sys.path.insert(0, str(source))
        from pm.environments import selected_venv, venv_command
        command = venv_command(source, selected_venv(source), ["-I", "-B"])
        os.execvpe(command[0], [*command, str(Path(__file__).resolve()), "--runtime",
                               "--source", str(source), "--endpoint", endpoint], os.environ)
    sys.path.insert(0, str(source))
    from hermes_cli.config import load_config_readonly, save_config, save_env_value
    from hermes_constants import get_hermes_home
    home = get_hermes_home()
    cfg = load_config_readonly()
    terminal = cfg.get("terminal") or {}
    if str(terminal.get("backend") or "local").lower() != "local":
        raise RuntimeError("Hermes worktree isolation requires the local terminal backend")
    key_file = Path.home() / ".config" / "ace" / "local-bifrost-workspace-key"
    plugin.read_key(key_file)
    # Native plugin installation into the active profile; never rewrite Hermes.
    destination = home / "plugins" / "ace-workspace-routing"
    if destination.is_symlink() or (destination.exists() and not destination.is_dir()):
        raise RuntimeError("Unsafe Hermes plugin path")
    destination.mkdir(parents=True, mode=0o700, exist_ok=True)
    for name in ("__init__.py", "plugin.yaml"):
        atomic_write(destination / name, (PLUGIN / name).read_bytes())
    atomic_write(destination / "binding.json", (json.dumps({
        "root": str(ROOT.resolve()), "endpoint": endpoint, "keyFile": str(key_file),
    }) + "\n").encode())
    plugins = cfg.get("plugins") or {}
    enabled = list(plugins.get("enabled") or [])
    disabled = [name for name in (plugins.get("disabled") or []) if name != "ace-workspace-routing"]
    if "ace-workspace-routing" not in enabled:
        enabled.append("ace-workspace-routing")
    save_config({"delegation": {"worktree_isolation": True},
                 "plugins": {"enabled": enabled, "disabled": disabled}},
                merge_existing=True, preserve_keys={("delegation", "worktree_isolation")})
    save_env_value("HERMES_CODEX_BASE_URL", endpoint)
    current = load_config_readonly()
    if current.get("delegation", {}).get("worktree_isolation") is not True or \
            "ace-workspace-routing" not in current.get("plugins", {}).get("enabled", []):
        raise RuntimeError("Hermes configuration did not retain the workspace activation")
    print("ACE workspace routing enabled; restart Hermes from the ACE checkout.")


if __name__ == "__main__":
    main()
