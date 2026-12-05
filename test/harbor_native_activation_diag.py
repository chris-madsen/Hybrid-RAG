#!/usr/bin/env python3
"""Diagnostic-only actual Harbor activation on a synthetic frozen checkout."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()

def main():
    assert os.geteuid() != 0
    assert {line.split(":", 1)[0].strip() for line in Path("/proc/net/dev").read_text().splitlines() if ":" in line} == {"lo"}
    assert Path("/proc/1/comm").read_text().strip() == "runuser"
    upstream, binary, candidate = (Path(arg).resolve(strict=True) for arg in sys.argv[1:])
    assert git(candidate, "rev-parse", "HEAD") == "49a2a6b810ecb374b92ff7f612519cd055bd7c55"
    assert git(upstream, "rev-parse", "HEAD") == "5b147ab036d6d19131bff8d20701b5001eab844a"
    python_dir = Path(sys.executable).parent
    with tempfile.TemporaryDirectory(prefix="ace-harbor-activation-diag-") as directory:
        root = Path(directory).resolve()
        home, profile, cache, runtime, workspace = (
            root / name for name in ("home", "profile", "cache", "runtime", "workspace"))
        for path in (home, profile, cache, runtime, workspace):
            path.mkdir(mode=0o700)
        os.environ.clear()
        os.environ.update({
            "PATH": os.pathsep.join(map(str, (python_dir, binary.parent, "/usr/bin", "/bin"))),
            "HOME": str(home), "HERMES_HOME": str(profile),
            "XDG_CACHE_HOME": str(home / ".cache"),
            "XDG_CONFIG_HOME": str(home / ".config"),
            "XDG_DATA_HOME": str(home / ".local/share"),
            "XDG_STATE_HOME": str(home / ".local/state"),
            "CBM_CACHE_DIR": str(cache), "CBM_RUNTIME_DIR": str(runtime),
            "CBM_ALLOWED_ROOT": str(workspace), "LANG": "C.UTF-8",
            "PYTHONDONTWRITEBYTECODE": "1", "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": "/dev/null",
        })
        (profile / "config.yaml").write_text("terminal:\n  backend: local\n", encoding="utf-8")
        git(workspace, "init", "-q")
        (workspace / "fixture.py").write_text("def harbor_fixture_symbol():\n    return 17\n", encoding="utf-8")
        git(workspace, "add", "fixture.py")
        git(workspace, "-c", "user.name=ACE", "-c", "user.email=fixture@example.invalid",
            "commit", "-qm", "frozen fixture")
        head = git(workspace, "rev-parse", "HEAD")
        staged = profile / "ace-runtime"
        for relative in ("scripts/activate_harbor_native_cbm.py",
                         "integrations/hermes/ace-workspace-routing/native_bootstrap.py"):
            target = staged / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(candidate / relative, target)
        native = profile / "native" / binary.name
        native.parent.mkdir(mode=0o700)
        shutil.copyfile(binary, native)
        native.chmod(0o700)
        digest = hashlib.sha256(native.read_bytes()).hexdigest()
        sys.path.insert(0, str(upstream))
        activation = staged / "scripts/activate_harbor_native_cbm.py"
        spec = importlib.util.spec_from_file_location("harbor_activation_diagnostic", activation)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        receipt_path = root / "receipt.json"
        # Oracle for this controlled ASCII fixture only (no runtime name mapper).
        expected_project = str(workspace).lstrip("/").replace("/", "-")
        sys.argv = [str(activation), "--binary", str(native), "--profile", str(profile),
                    "--cache", str(cache), "--runtime", str(runtime),
                    "--workspace-root", str(workspace), "--project-name", expected_project,
                    "--source-commit", head, "--representative-symbol", "harbor_fixture_symbol",
                    "--expected-version", "0.12.1", "--expected-binary-sha256", digest,
                    "--receipt", str(receipt_path)]
        os.chdir(workspace)
        module.main()
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        assert receipt["status"] == "READY" and receipt["sourceCommit"] == head
        assert receipt["representativeQuery"] == "PASS" and receipt["indexStatus"] == "ready"
        assert receipt["binarySha256"] == digest
        bootstrap = module._load_native_bootstrap()
        assert set(receipt["nativeTools"]) == bootstrap.READ_TOOLS
        from hermes_cli.config import load_config_readonly
        from tools.skills_tool import skill_view
        config = load_config_readonly()
        entries = [section[bootstrap.NATIVE_ID] for section in config.values()
                   if isinstance(section, dict) and bootstrap.NATIVE_ID in section]
        assert len(entries) == 1 and entries[0]["cwd"] == str(workspace)
        assert set(entries[0]["tools"]["include"]) == bootstrap.READ_TOOLS
        skill = json.loads(skill_view("codebase-memory", preprocess=False))
        assert skill.get("success") is True
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from hermes_native_cbm_probe import observe_harbor_session_project
        observe_harbor_session_project(profile, workspace, receipt["projectName"], bootstrap.READ_TOOLS)
        assert not (profile / "auth.json").exists(), "no credential material in fixture"
        assert not git(workspace, "status", "--porcelain", "--untracked-files=all")
        print(json.dumps({"actual_staged_harbor_activation": "PASS",
                          "native_profile_skill": "PASS", "provider_egress": "NOT_RUN",
                          "harbor_task_execution": "NOT_RUN", "candidate": "49a2a6b810ecb374b92ff7f612519cd055bd7c55"}), flush=True)
        os.chdir(root.parent)

if __name__ == "__main__":
    main()
