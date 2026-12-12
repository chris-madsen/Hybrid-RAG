#!/usr/bin/env python3
"""Install the pinned ACE workspace-routing plugin into the active Hermes profile.

Use Hermes's selected dependency environment and native config writer. Do not
copy or change provider credentials, upstream source files, or model selection.
"""
from __future__ import annotations

import argparse
import hashlib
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
TASK_SHELL_PLUGIN = ROOT / "integrations" / "hermes" / "k3s-task-shell"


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


def install_managed_skills(root, source, home):
    """Populate an owner-controlled native Skill directory from canonical bytes."""
    root,source,home = map(Path,(root,source,home))
    skills = root / ".agents/skills"
    if subprocess.check_output(["git","-C",str(root),"status","--porcelain",
                                "--untracked-files=all","--",".agents/skills"],timeout=30):
        raise RuntimeError("Managed Skills require a clean canonical source")
    parent = home / "skills"
    destination = parent / "ace-managed"
    for directory in (parent,destination):
        if directory.is_symlink() or (directory.exists() and not directory.is_dir()):
            raise RuntimeError("Unsafe native Skills directory")
        directory.mkdir(mode=0o700,exist_ok=True)
    records = {}
    files = {}
    for skill in sorted(skills.iterdir()):
        if skill.is_symlink():
            raise RuntimeError("Unexpected linked canonical Skill")
        if not skill.is_dir():
            continue
        if not (skill/"SKILL.md").is_file():
            raise RuntimeError("Missing canonical Skill entry")
        for path in sorted(skill.rglob("*")):
            if path.is_symlink():
                raise RuntimeError("Unexpected linked Skill file")
            if path.is_file():
                files[str(path.relative_to(skills))] = path.read_bytes()
    review = source / "skills/devops/sdlc-review/SKILL.md"
    raw = review.read_bytes()
    if hashlib.sha1(f"blob {len(raw)}\0".encode()+raw).hexdigest() != "c9d3450361ce7c475fc509aa6672a75a2f5780b8":
        raise RuntimeError("Pinned native review Skill mismatch")
    files["sdlc-review/SKILL.md"] = raw
    for path in destination.rglob("*"):
        if path.is_symlink() or (path.is_file() and str(path.relative_to(destination))
                not in {*files,".ace-sdlc-skills.json"}):
            raise RuntimeError("Unexpected file in managed Skill directory")
    for relative,raw in files.items():
        target = destination / relative
        target.parent.mkdir(parents=True,mode=0o700,exist_ok=True)
        atomic_write(target,raw)
        records[relative] = hashlib.sha256(raw).hexdigest()
    atomic_write(destination/".ace-sdlc-skills.json",
                 json.dumps({"files":records},sort_keys=True).encode())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, help="Pinned Hermes install directory")
    parser.add_argument("--native-cbm", type=Path,
                        help="Explicitly activate the original pinned CBM in this Hermes profile")
    parser.add_argument("--managed-worktree", type=Path,
                        help="Bind an existing dedicated native CBM profile to one registered phase checkout")
    parser.add_argument("--planning-role", choices=("A", "B", "C"),
                        help="Use a dedicated private Docker planning profile without shared package mounts")
    parser.add_argument("--pnpm-archive", type=Path, help="Local copy of the exact pinned pnpm distribution (offline bootstrap)")
    parser.add_argument("--terminal-backend", choices=("docker", "local", "k3s-task-shell"),
                        help="Native terminal execution; inherits the configured backend, otherwise defaults to docker for --native-cbm")
    parser.add_argument("--verify-source", action="store_true", help="Check upstream seams without installing")
    parser.add_argument("--runtime", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--endpoint", default="http://127.0.0.1:8080/chatgpt_passthrough/backend-api/codex")
    args = parser.parse_args()
    plugin = load_plugin()
    source = args.source
    if source is None:
        executable = shutil.which("hermes")
        if not executable:
            raise RuntimeError("Install the pinned ACE Hermes fork before enabling ACE worktrees")
        version = subprocess.check_output([executable, "--version"], text=True, timeout=30)
        match = re.search(r"^Install directory: (.+)$", version, re.MULTILINE)
        if match is None:
            raise RuntimeError("Cannot establish the Hermes installation directory")
        source = Path(match.group(1))
    source = plugin.verify_source(source, require_guard=args.managed_worktree is not None)
    if args.verify_source:
        print("Pinned Hermes execution seams verified")
        return
    endpoint = plugin.validate_endpoint(args.endpoint)
    if not args.runtime:
        sys.path.insert(0, str(source))
        from pm.environments import selected_venv, venv_command
        command = venv_command(source, selected_venv(source), ["-I", "-B"])
        arguments = [*command, str(Path(__file__).resolve()), "--runtime",
                     "--source", str(source), "--endpoint", endpoint]
        if args.native_cbm:
            arguments += ["--native-cbm", str(args.native_cbm.resolve(strict=True))]
        if args.terminal_backend:
            arguments += ["--terminal-backend", args.terminal_backend]
        if args.pnpm_archive:
            arguments += ["--pnpm-archive", str(args.pnpm_archive.resolve(strict=True))]
        if args.managed_worktree:
            arguments += ["--managed-worktree", str(args.managed_worktree)]
        if args.planning_role:
            arguments += ["--planning-role", args.planning_role]
        os.execvpe(command[0], arguments, os.environ)
    sys.path.insert(0, str(source))
    from hermes_cli.config import load_config_readonly, remove_env_value, save_config, save_env_value
    from hermes_constants import get_hermes_home
    home = get_hermes_home()
    cfg = load_config_readonly()
    terminal = cfg.get("terminal") or {}
    terminal_backend = args.terminal_backend or str(
        terminal.get("backend") or ("docker" if args.native_cbm else "local")
    ).strip().lower()
    if terminal_backend not in {"local", "docker", "k3s-task-shell"}:
        raise RuntimeError("Unsupported Hermes workspace terminal backend")
    model_settings = cfg.get("model")
    if isinstance(model_settings, str):
        model_settings = {"default": model_settings}
    elif isinstance(model_settings, dict):
        model_settings = dict(model_settings)
    else:
        model_settings = {}
    configured_provider = model_settings.get("provider") or cfg.get("provider")
    configured_provider = str(configured_provider).strip().lower() if configured_provider else ""
    if configured_provider == "auto":
        configured_provider = ""
    default_model = model_settings.get("default")
    model_provider = (
        default_model.split("/", 1)[0].strip().lower()
        if isinstance(default_model, str) and "/" in default_model else ""
    )
    if any(provider != "openai-codex" for provider in (configured_provider, model_provider) if provider):
        raise RuntimeError("The Codex Responses Bifrost endpoint requires the openai-codex provider")
    # Hermes' Codex OAuth pool otherwise retains its canonical ChatGPT endpoint:
    # model.base_url is applied only when model.provider is explicitly openai-codex.
    model_settings["provider"] = "openai-codex"
    model_settings["base_url"] = endpoint
    workspace_root = Path(os.environ.get("ACE_LOCAL_WORKSPACE_ROOT") or ROOT)
    if not workspace_root.is_absolute() or workspace_root.is_symlink():
        raise RuntimeError("ACE_LOCAL_WORKSPACE_ROOT must be an absolute non-symlink checkout")
    workspace_root = workspace_root.resolve(strict=True)
    workspace_id = os.environ.get("ACE_LOCAL_WORKSPACE_ID") or "ace-local-workspace-v2"
    if workspace_root != ROOT.resolve() and workspace_id == "ace-local-workspace-v2":
        raise RuntimeError("Set ACE_LOCAL_WORKSPACE_ID when overriding the workspace root")
    if Path(plugin.git(workspace_root, "rev-parse", "--show-toplevel").strip()).resolve(strict=True) != workspace_root:
        raise RuntimeError("ACE_LOCAL_WORKSPACE_ROOT must name a Git checkout root")
    managed = None
    if args.managed_worktree:
        if not args.native_cbm or terminal_backend not in {"local", "docker"}:
            raise RuntimeError("Managed worktrees require explicit native CBM and a supported writable backend")
        checkout = args.managed_worktree
        if not checkout.is_absolute() or checkout.resolve(strict=True) != checkout:
            raise RuntimeError("Managed worktree must be a canonical absolute path")
        branch = plugin.git(checkout, "symbolic-ref", "--short", "HEAD").strip()
        plugin.managed_checkout_selector(workspace_root, str(checkout), branch)
        if home.resolve(strict=True).is_relative_to(workspace_root):
            raise RuntimeError("Managed profile must be outside the repository")
        managed = {"workspace": str(checkout), "branch": branch}
    existing_binding = home / "plugins" / "ace-workspace-routing" / "binding.json"
    if existing_binding.exists() or existing_binding.is_symlink():
        if existing_binding.is_symlink() or not existing_binding.is_file():
            raise RuntimeError("Unsafe existing Hermes workspace binding")
        previous_binding = json.loads(existing_binding.read_text())
        if previous_binding.get("managed") != managed:
            raise RuntimeError("Refusing to repurpose an existing Hermes profile; select a dedicated profile")
    task_binding = None
    if terminal_backend == "k3s-task-shell":
        remote_root = os.environ.get("ACE_AGENT_TASK_SHELL_CWD", "")
        if not remote_root.startswith("/workspace/") or str(Path(remote_root)) != remote_root or ".." in Path(remote_root).parts:
            raise RuntimeError("K3s task-shell requires an exact remote workspace root")
        commit = plugin.git(workspace_root, "rev-parse", "HEAD").strip()
        if not re.fullmatch(r"[a-f0-9]{40}(?:[a-f0-9]{24})?", commit):
            raise RuntimeError("K3s task-shell requires a pinned source revision")
        if plugin.git(workspace_root, "status", "--porcelain", "--untracked-files=all").strip():
            raise RuntimeError("K3s task-shell requires a clean frozen source checkout")
        task_binding = {"hostRoot": str(workspace_root), "remoteRoot": remote_root, "sourceCommit": commit}
    terminal_update = (plugin.docker_worktree_settings(workspace_root, terminal)
                       if terminal_backend == "docker" else
                       {"backend": terminal_backend})
    if args.planning_role:
        if managed is None or terminal_backend != "docker":
            raise RuntimeError("Planning roles require a dedicated managed Docker checkout")
        plugin.check_private_planning_mounts(workspace_root, terminal_update)
    key_file = Path.home() / ".config" / "ace" / "local-bifrost-workspace-key"
    plugin.workspace_routing_key(plugin.read_key(key_file), workspace_id, workspace_root)
    # Reject an invalid native executable before changing profile files.
    if args.native_cbm:
        bootstrap = plugin.load_native_bootstrap()
        binary = bootstrap.verify_binary(args.native_cbm)
        if managed is not None:
            bootstrap.managed_storage(home, Path(managed["workspace"]), create=True)
    # Native plugin installation into the active profile; never rewrite Hermes.
    destination = home / "plugins" / "ace-workspace-routing"
    if destination.is_symlink() or (destination.exists() and not destination.is_dir()):
        raise RuntimeError("Unsafe Hermes plugin path")
    destination.mkdir(parents=True, mode=0o700, exist_ok=True)
    # The explicit native option reuses the upstream installer. No default
    # changes to an existing operator profile or account cache.
    # The original hook/skill provide CBM-first guidance. The experimental
    # enforcement controller is a diagnostic only, not an installed runtime layer.
    for name in ("__init__.py", "plugin.yaml", "native_bootstrap.py"):
        atomic_write(destination / name, (PLUGIN / name).read_bytes())
    binding = {"root": str(workspace_root), "workspaceId": workspace_id, "endpoint": endpoint, "keyFile": str(key_file)}
    if args.native_cbm:
        if terminal_backend not in {"local", "docker", "k3s-task-shell"}:
            raise RuntimeError("Native CBM requires a supported Hermes terminal backend")
        if managed is None:
            bootstrap.activate_shared_profile(binary, home, workspace_root)
        else:
            bootstrap.activate_managed_profile(binary, home, Path(managed["workspace"]))
            install_managed_skills(ROOT, source, home)
            binding["managed"] = managed
        binding["nativeCbmBinary"] = str(binary)
    else:
        existing = destination / "binding.json"
        if existing.is_file():
            previous = json.loads(existing.read_text())
            if previous.get("nativeCbmBinary"):
                binding["nativeCbmBinary"] = previous["nativeCbmBinary"]
    if binding.get("nativeCbmBinary") and terminal_backend not in {"local", "docker", "k3s-task-shell"}:
        raise RuntimeError("Native CBM requires a supported Hermes terminal backend")
    if binding.get("nativeCbmBinary") and terminal_backend in {"local", "docker"} and not args.planning_role:
        # The K3s task-shell backend is read-only and has its own pinned tools;
        # it must not gain host PNPM store/cache mounts for retrieval trials.
        spec = importlib.util.spec_from_file_location("ace_pnpm_runtime", PLUGIN / "pnpm_runtime.py")
        pnpm_runtime = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(pnpm_runtime)
        state = Path.home() / ".local/share/ace/pnpm"
        store, cache = pnpm_runtime.state_dirs(state, workspace_root)
        if terminal_backend == "docker":
            distribution, launcher = pnpm_runtime.prepare_distribution(state, args.pnpm_archive)
            terminal_update = pnpm_runtime.docker_settings(
                terminal_update, store, cache, distribution, launcher)
            terminal_update["docker_env"] = {
                **(terminal.get("docker_env") or {}), **terminal_update["docker_env"]}
        else:
            pnpm_runtime.verify_host_pnpm()
        for name, value in pnpm_runtime.environment(store, cache).items():
            save_env_value(name, value)
        soul = home / "SOUL.md"
        previous = soul.read_text(encoding="utf-8") if soul.exists() else ""
        atomic_write(soul, pnpm_runtime.profile_guidance(previous).encode("utf-8"))
    atomic_write(destination / "binding.json", (json.dumps(binding) + "\n").encode())
    plugins = cfg.get("plugins") or {}
    enabled = list(plugins.get("enabled") or [])
    required_plugins = {"ace-workspace-routing"}
    if terminal_backend == "k3s-task-shell":
        required_plugins.add("k3s-task-shell")
    disabled = [name for name in (plugins.get("disabled") or []) if name not in required_plugins]
    if terminal_backend == "k3s-task-shell":
        task_shell_destination = home / "plugins" / "k3s-task-shell"
        if task_shell_destination.is_symlink() or (
            task_shell_destination.exists() and not task_shell_destination.is_dir()
        ):
            raise RuntimeError("Unsafe Hermes K3s task-shell plugin path")
        task_shell_destination.mkdir(parents=True, mode=0o700, exist_ok=True)
        for name in ("__init__.py", "plugin.yaml"):
            atomic_write(task_shell_destination / name, (TASK_SHELL_PLUGIN / name).read_bytes())
        atomic_write(task_shell_destination / "task-binding.json", (json.dumps(task_binding) + "\n").encode())
        if "k3s-task-shell" not in enabled:
            enabled.insert(0, "k3s-task-shell")
    if "ace-workspace-routing" not in enabled:
        enabled.append("ace-workspace-routing")
    update = {"model": model_settings,
              "delegation": {"worktree_isolation": True},
              "plugins": {"enabled": enabled, "disabled": disabled}}
    if terminal_update:
        update["terminal"] = terminal_update
    save_config(update,
                merge_existing=True, preserve_keys={("delegation", "worktree_isolation")})
    remove_env_value("HERMES_CODEX_BASE_URL")
    save_env_value("ACE_AGENT_GATEWAY_BASE_URL", endpoint)
    current = load_config_readonly()
    if current.get("delegation", {}).get("worktree_isolation") is not True or \
            "ace-workspace-routing" not in current.get("plugins", {}).get("enabled", []) or \
            (current.get("model") or {}).get("base_url") != endpoint or \
            (current.get("model") or {}).get("provider") != "openai-codex" or \
            (current.get("terminal") or {}).get("backend") != terminal_backend:
        raise RuntimeError("Hermes configuration did not retain the workspace activation")
    if terminal_backend == "docker":
        plugin.check_docker_worktrees(workspace_root, current.get("terminal") or {})
        if args.planning_role:
            plugin.check_private_planning_mounts(workspace_root, current.get("terminal") or {})
    if terminal_backend == "k3s-task-shell":
        from agent.terminal_env_registry import get_provider
        from hermes_cli.plugins import discover_plugins

        discover_plugins()
        task_shell = get_provider("k3s-task-shell")
        if task_shell is None or not task_shell.is_available():
            raise RuntimeError("K3s task-shell plugin is unavailable or not configured")
    print("ACE workspace routing enabled; restart Hermes from the ACE checkout.")


if __name__ == "__main__":
    main()
