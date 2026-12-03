#!/usr/bin/env python3
"""Positive candidate integration: actual patched Hermes allocation/finalization, native Riftri.
No provider credentials or model calls. All repository data is disposable.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

upstream = Path(sys.argv[1]).resolve(strict=True)
base = Path(sys.argv[2]).resolve(strict=True)
backend = sys.argv[3]
sys.path.insert(0, str(upstream))
from tools import subagent_worktree as native
from hermes_cli import _subprocess_compat as compat

def run(cwd, *args, env=None, ok=True):
    p = subprocess.run(args, cwd=cwd, env=env, text=True, capture_output=True, timeout=120)
    if ok:
        assert p.returncode == 0, (args, p.stderr)
    return p

def git(cwd, *args, env=None):
    return run(cwd, "git", *args, env=env).stdout

with tempfile.TemporaryDirectory(prefix="ace-riftri-source-", dir=base) as scratch:
    root = Path(scratch) / "source"
    root.mkdir()
    git(root, "init", "-q", "-b", "main")
    git(root, "config", "user.name", "ACE fixture")
    git(root, "config", "user.email", "ace@example.invalid")
    (root / ".gitignore").write_text(".worktrees/\n")
    (root / "source.txt").write_text("baseline\n")
    git(root, "add", ".")
    git(root, "commit", "-qm", "base")
    head = git(root, "rev-parse", "HEAD").strip()
    (root / ".gitmodules").write_text('[submodule "fixture"]\n\tpath = vendor/fixture\n\turl = ../does-not-exist\n')
    git(root, "add", ".gitmodules")
    git(root, "update-index", "--add", "--cacheinfo", f"160000,{head},vendor/fixture")
    git(root, "commit", "-qm", "uninitialized gitlink")
    expected = git(root, "ls-files", "--stage")
    os.environ["HERMES_SUBAGENT_FLAT_WORKTREES"] = "1"
    os.environ["HERMES_HOME"] = str(Path(scratch) / "profile")
    os.environ["ACE_RIFTRI_SENTINEL_ROOT"] = str(root)
    hook = root / ".git/hooks/post-checkout"
    hook.write_text('#!/bin/sh\ntouch "$ACE_RIFTRI_SENTINEL_ROOT/hook-executed"\n')
    hook.chmod(0o755)
    git(root, "config", "filter.ace-probe.smudge", 'touch "$ACE_RIFTRI_SENTINEL_ROOT/filter-executed"; cat')
    git(root, "config", "filter.ace-probe.required", "true")
    env = compat.noninteractive_repo_git_env(root)
    assert env is not None
    run(root, "riftri", "enable")
    # riftri exec controls the Git executable for this subprocess only.
    # Run the actual upstream allocation function inside that scope.
    child_script = r"""
import json, os, sys
from pathlib import Path
import subprocess
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, sys.argv[1])
from tools import subagent_worktree as native
from hermes_cli import _subprocess_compat as compat
root = Path(sys.argv[2])
backend = sys.argv[3]
expected = sys.argv[4]
def git(cwd, *args):
    env = compat.noninteractive_repo_git_env(cwd)
    assert env is not None
    return subprocess.check_output(["git", *args], cwd=cwd, env=env, text=True, timeout=120)
def assert_checkout(info, expected_head):
    assert info, "native Hermes did not allocate an isolated checkout"
    path = Path(info["path"])
    assert path.parent == root / ".worktrees"
    assert git(path, "rev-parse", "HEAD").strip() == expected_head
    assert git(path, "ls-files", "--stage") == expected
    assert not git(path, "status", "--porcelain")
    assert (path / "vendor/fixture").is_dir()
    assert not list((path / "vendor/fixture").iterdir())
    return path
head = git(root, "rev-parse", "HEAD").strip()
with ThreadPoolExecutor(max_workers=2) as pool:
    a, b = list(pool.map(lambda name: native.create_subagent_worktree(str(root), name), ["a", "b"]))
ap = assert_checkout(a, head)
bp = assert_checkout(b, head)
# A nested delegate starts from its parent's actual HEAD, not main.
(ap / "parent.txt").write_text("committed by parent\n")
git(ap, "add", "parent.txt")
git(ap, "commit", "-qm", "parent change")
parent_head = git(ap, "rev-parse", "HEAD").strip()
expected = git(ap, "ls-files", "--stage")
nested = native.create_subagent_worktree(str(ap), "nested")
np = assert_checkout(nested, parent_head)
assert (np / "parent.txt").read_text() == "committed by parent\n"
assert not (bp / "parent.txt").exists()
report = json.loads(subprocess.check_output(["riftri", "worktree", "list", "--json"], cwd=root, text=True))
assert {x["path"] for x in report["worktrees"] if x["backend"] == backend} >= {str(ap), str(bp), str(np)}
(np / "source.txt").write_text("nested private\n")
assert (ap / "source.txt").read_text() == "baseline\n"
assert (bp / "source.txt").read_text() == "baseline\n"
assert (root / "source.txt").read_text() == "baseline\n"
# Native archive/finalize must preserve dirty work and remove a clean sibling.
dirty = native.finalize_subagent_worktree(nested)
assert dirty.get("archive") and dirty.get("pruned"), dirty
assert not np.exists()
assert git(root, "show", dirty["archive"] + ":source.txt").strip() == "nested private"
clean = native.finalize_subagent_worktree(b)
assert clean.get("pruned") and not bp.exists(), clean
parent = native.finalize_subagent_worktree(a)
assert parent.get("archive") and parent.get("pruned") and not ap.exists(), parent
assert not (root / "hook-executed").exists()
assert not (root / "filter-executed").exists()
# Unsupported active attribute profile must still refuse without mutation.
(root / ".gitattributes").write_text("source.txt filter=ace-probe\n")
git(root, "add", ".gitattributes")
git(root, "commit", "-qm", "active custom filter")
before = git(root, "worktree", "list", "--porcelain")
assert native.create_subagent_worktree(str(root), "unsafe") is None
assert git(root, "worktree", "list", "--porcelain") == before
assert not (root / "hook-executed").exists()
assert not (root / "filter-executed").exists()
print("Patched native Hermes allocation, flat nested delegation, gitlinks, archive, cleanup and negative profile: PASS")
"""
    p = run(root, "riftri", "exec", "--", sys.executable, "-B", "-c", child_script, str(upstream), str(root), backend, expected)
    print(p.stdout)
    assert "PASS" in p.stdout
    run(root, "riftri", "gc", "--apply", "--yes", "--json")
    run(root, "riftri", "disable")
