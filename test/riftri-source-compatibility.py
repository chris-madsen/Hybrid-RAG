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

# Keep failed mounted fixtures for the disposable runner to unmount; do not
# recursively remove live storage or mask the original exception.
scratch = tempfile.mkdtemp(prefix="ace-riftri-source-", dir=base)
print("Candidate fixture:", scratch, flush=True)
if True:
    root = Path(scratch) / "source"
    root.mkdir()
    # Do not inherit the hosted runner's system/global trust policy. Hermes
    # faithfully replays that policy, including wildcards, which this candidate
    # deliberately rejects. Test the positive case against explicit trust and
    # the negative wildcard case separately.
    global_config = Path(scratch) / "fixture.gitconfig"
    global_config.touch()
    os.environ["GIT_CONFIG_GLOBAL"] = str(global_config)
    os.environ["GIT_CONFIG_SYSTEM"] = os.devnull
    os.environ["GIT_CONFIG_NOSYSTEM"] = "1"
    for key in list(os.environ):
        if key == "GIT_CONFIG_COUNT" or key == "GIT_CONFIG_PARAMETERS" or key.startswith(("GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_")):
            del os.environ[key]
    git(root, "config", "--global", "--add", "safe.directory", str(root))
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
    trusted = [env[f"GIT_CONFIG_VALUE_{i}"] for i in range(int(env["GIT_CONFIG_COUNT"]))
               if env[f"GIT_CONFIG_KEY_{i}"] == "safe.directory"]
    assert trusted == [str(root)], trusted
    run(root, "riftri", "enable")
    # Explicitly verify that wildcard trust injection is still refused.
    bad = dict(env)
    index = int(bad["GIT_CONFIG_COUNT"])
    bad[f"GIT_CONFIG_KEY_{index}"] = "safe.directory"
    bad[f"GIT_CONFIG_VALUE_{index}"] = "*"
    bad["GIT_CONFIG_COUNT"] = str(index + 1)
    denied = run(root, "riftri", "worktree", "add", str(root / ".worktrees/wildcard"), "-b", "wildcard", "HEAD", env=bad, ok=False)
    assert denied.returncode != 0 and "safe.directory" in denied.stderr
    assert not (root / ".worktrees/wildcard").exists()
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
# Hermes itself deliberately refuses archives containing gitlinks. Do not
# turn that data-retention guard into a destructive "successful" archive.
dirty = native.finalize_subagent_worktree(nested)
assert not dirty.get("pruned") and np.exists(), dirty
assert (np / "source.txt").read_text() == "nested private\n"
parent = native.finalize_subagent_worktree(a)
assert not parent.get("pruned") and ap.exists(), parent
assert (ap / "parent.txt").read_text() == "committed by parent\n"
clean = native.finalize_subagent_worktree(b)
assert clean.get("pruned") and not bp.exists(), clean
# The remaining data is disposable fixture data. Prove ordinary clean removal
# after explicitly restoring the known fixture edit; no forced removal.
git(np, "restore", "source.txt")
git(root, "worktree", "remove", str(np))
git(root, "worktree", "remove", str(ap))
assert not np.exists() and not ap.exists()
# Prove native archive and restore independently on a tree without gitlinks.
# Preserve the original upstream submodule archive refusal above.
archive_repo = root.parent / "archive-source"
archive_repo.mkdir()
git(archive_repo, "init", "-q", "-b", "main")
git(archive_repo, "config", "user.name", "ACE fixture")
git(archive_repo, "config", "user.email", "ace@example.invalid")
(archive_repo / ".gitignore").write_text(".worktrees/\n")
(archive_repo / "source.txt").write_text("baseline\n")
(archive_repo / "deleted.txt").write_text("must not reappear\n")
git(archive_repo, "add", ".")
git(archive_repo, "commit", "-qm", "archive fixture")
subprocess.run(["riftri", "enable"], cwd=archive_repo, check=True)
archivable = native.create_subagent_worktree(str(archive_repo), "archive")
assert archivable
archive_path = Path(archivable["path"])
(archive_path / "source.txt").write_text("staged bytes\n")
git(archive_path, "add", "source.txt")
(archive_path / "source.txt").write_text("archive private\n")
(archive_path / "deleted.txt").unlink()
(archive_path / "untracked.txt").write_text("untracked bytes\n")
before_status = git(archive_path, "status", "--porcelain")
before_index = git(archive_path, "ls-files", "--stage")
saved = native.finalize_subagent_worktree(archivable)
assert saved.get("archive") and saved.get("pruned") and not archive_path.exists(), saved
assert git(archive_repo, "show", saved["archive"] + ":source.txt").strip() == "archive private"
from hermes_cli.worktree_archive import restore_archive
restored = restore_archive(str(archive_repo), saved["archive"])
assert Path(restored["path"]) == archive_path
assert (archive_path / "source.txt").read_text() == "archive private\n"
assert not (archive_path / "deleted.txt").exists()
assert (archive_path / "untracked.txt").read_text() == "untracked bytes\n"
assert git(archive_path, "status", "--porcelain") == before_status
assert git(archive_path, "ls-files", "--stage") == before_index
restored_report = json.loads(subprocess.check_output(["riftri", "worktree", "owner", str(archive_path), "--json"], cwd=archive_repo, text=True))
assert restored_report["state_directory"] is None, "ordinary recovery must not be reported as CoW"
assert os.environ.get("RIFTRI_BYPASS") != "1", "restore leaked bypass into normal allocations"
git(archive_path, "restore", "--source=HEAD", "--staged", "--worktree", "source.txt", "deleted.txt")
(archive_path / "untracked.txt").unlink()
git(archive_repo, "worktree", "remove", str(archive_path))
# An ordinary recovery must not disable later optimized allocations.
again = native.create_subagent_worktree(str(archive_repo), "after-restore")
assert again
report = json.loads(subprocess.check_output(["riftri", "worktree", "list", "--json"], cwd=archive_repo, text=True))
assert any(x["path"] == again["path"] and x["backend"] == backend for x in report["worktrees"])
assert native.finalize_subagent_worktree(again).get("pruned")
subprocess.run(["riftri", "gc", "--apply", "--yes", "--json"], cwd=archive_repo, check=True)
subprocess.run(["riftri", "disable"], cwd=archive_repo, check=True)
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
print("Patched native Hermes allocation, flat nested delegation, gitlink retention, native archive/restore and negative profile: PASS")
"""
    p = run(root, "riftri", "exec", "--", sys.executable, "-B", "-c", child_script, str(upstream), str(root), backend, expected)
    print(p.stdout)
    assert "PASS" in p.stdout
    run(root, "riftri", "gc", "--apply", "--yes", "--json")
    run(root, "riftri", "disable")
    import shutil
    shutil.rmtree(scratch)
