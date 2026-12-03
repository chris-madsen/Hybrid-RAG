#!/usr/bin/env python3
"""Actual Hermes protective Git environment; no provider credentials or network."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys

source = Path(sys.argv[1]).resolve(strict=True)
root = Path(sys.argv[2]).resolve(strict=True)
expected = "5b147ab036d6d19131bff8d20701b5001eab844a"
assert subprocess.check_output(["git", "-C", str(source), "rev-parse", "HEAD"], text=True).strip() == expected
spec = importlib.util.spec_from_file_location("hermes_git_compat", source / "hermes_cli/_subprocess_compat.py")
compat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compat)
env = compat.noninteractive_repo_git_env(root)
assert env is not None, "Hermes Git hardening discovery failed"
settings = {env[f"GIT_CONFIG_KEY_{i}"]: env[f"GIT_CONFIG_VALUE_{i}"] for i in range(int(env["GIT_CONFIG_COUNT"]))}
assert settings["core.hooksPath"] == os.devnull
assert settings["core.fsmonitor"] == "false"
assert settings["filter.ace-probe.smudge"] == ""
assert settings["filter.ace-probe.required"] == "false"
path = root / ".worktrees/subagent-hardened"
before = subprocess.check_output(["git", "worktree", "list", "--porcelain"], cwd=root)
result = subprocess.run(["git", *compat.harden_git_argv(["worktree", "add", str(path), "-b", "hermes-subagent/subagent-hardened", "HEAD"])],
                        cwd=root, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
# v0.7.1's upstream environment guard deliberately rejects local configuration.
# This is a characterization of the blocker, NOT a passing Hermes CoW test.
assert result.returncode != 0, "Upstream behavior changed; requalify the real hardened Hermes lifecycle"
assert "GIT_CONFIG_COUNT" in result.stderr, result.stderr
assert not path.exists(), "Refusal must not create a checkout"
assert subprocess.check_output(["git", "worktree", "list", "--porcelain"], cwd=root) == before
assert not (root / "hook-executed").exists()
assert not (root / "filter-executed").exists()
print("OBSERVED BLOCKER: pinned Riftri rejects native Hermes protective Git configuration without mutation")
