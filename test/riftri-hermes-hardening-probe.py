#!/usr/bin/env python3
"""Exercise the actual pinned Hermes hardening helper with native Git and Riftri."""
import os
from pathlib import Path
import subprocess
import sys

source = Path(sys.argv[1]).resolve(strict=True)
root = Path(sys.argv[2]).resolve(strict=True)
mode = sys.argv[3]
assert mode in {"native", "shim"}
expected = "5b147ab036d6d19131bff8d20701b5001eab844a"
assert subprocess.check_output(["git", "-C", str(source), "rev-parse", "HEAD"], text=True).strip() == expected
# bounded_probe_run lazily imports the upstream process supervisor and psutil.
# Loading a single file through importlib without its package is not sufficient.
sys.path.insert(0, str(source))
from hermes_cli import _subprocess_compat as compat

env = compat.noninteractive_repo_git_env(root)
assert env is not None, "Hermes Git hardening discovery failed"
settings = {env[f"GIT_CONFIG_KEY_{i}"]: env[f"GIT_CONFIG_VALUE_{i}"] for i in range(int(env["GIT_CONFIG_COUNT"]))}
assert settings["core.hooksPath"] == os.devnull
assert settings["core.fsmonitor"] == "false"
assert settings["filter.ace-probe.smudge"] == ""
assert settings["filter.ace-probe.required"] == "false"
path = root / ".worktrees" / ("subagent-" + mode)
branch = "hermes-subagent/subagent-" + mode
def git(*args):
    return subprocess.check_output(["git", *args], cwd=root)
before = git("worktree", "list", "--porcelain")
result = subprocess.run(["git", *compat.harden_git_argv(["worktree", "add", str(path), "-b", branch, "HEAD"])],
                        cwd=root, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
if mode == "native":
    assert result.returncode == 0, result.stderr
    assert (path / "source.txt").read_text() == "baseline\n"
    subprocess.run(["git", "worktree", "remove", str(path)], cwd=root, env=env, check=True)
    subprocess.run(["git", "branch", "-d", branch], cwd=root, env=env, check=True)
    print("Native Git control: protective Hermes configuration retained, checkout and cleanup succeeded")
else:
    # Negative characterization, not acceptance of native Hermes CoW.
    assert result.returncode != 0, "Upstream behavior changed; requalify the real hardened Hermes lifecycle"
    assert "GIT_CONFIG_COUNT" in result.stderr, result.stderr
    assert not path.exists(), "Refusal must not create a checkout"
    assert not git("branch", "--list", branch), "Refusal must not create a branch"
    print("OBSERVED BLOCKER: pinned Riftri rejects protective Hermes configuration without mutation")
assert git("worktree", "list", "--porcelain") == before
assert not (root / "hook-executed").exists()
assert not (root / "filter-executed").exists()
