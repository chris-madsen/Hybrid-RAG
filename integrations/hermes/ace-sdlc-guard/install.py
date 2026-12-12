#!/usr/bin/env python3
"""Explicit experimental install into a disposable pinned Hermes checkout.

No profile, gateway, board, worker or provider is activated by this command.
"""
import argparse
import importlib.util
import json
import subprocess
import shutil
from pathlib import Path


LEGACY_PIN = "5b147ab036d6d19131bff8d20701b5001eab844a"
SOURCE_BLOBS = {
    "hermes_cli/kanban_db_connect.py": "27fcf568db9c4a67a349dd53f17748b55897cf6c",
    "hermes_cli/kanban_db.py": "4279503ff55521f2d7b17579c982f6c5b6b12ab2",
    "hermes_cli/kanban_db_dispatch.py": "e25346e58dd39fd567ad764534a64ad157e46786",
    "gateway/session_kanban.py": "6b89dfa3737d29f613b2fa5320bd5ca444e2b005",
    "tools/kanban_tools.py": "c8b64c095c30a5d8f599869cace132d47d05654e",
}
HERE = Path(__file__).resolve().parent


def fork_pin():
    """Use the same reviewed fork revision as the native Runner."""
    inputs = HERE.parents[2] / "infra/k8s/harbor-sandbox/runner-image-inputs.json"
    return json.loads(inputs.read_text())["hermesRevision"]


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args], text=True, timeout=30).strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--check", action="store_true", help="Verify pin and applicability without changing source")
    args = parser.parse_args()
    root = args.source.resolve(strict=True)
    if Path(git(root, "rev-parse", "--show-toplevel")).resolve() != root or git(root, "rev-parse", "HEAD") not in {LEGACY_PIN, fork_pin()}:
        raise SystemExit("Incorrect Hermes source pin or checkout root")
    if git(root, "rev-parse", "HEAD") == fork_pin():
        spec = importlib.util.spec_from_file_location(
            "ace_guard_routing", HERE.parent / "ace-workspace-routing/__init__.py")
        routing = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(routing)
        routing.verify_source(root)
    for path, sha in SOURCE_BLOBS.items():
        target = root / path
        if target.is_symlink() or git(root, "hash-object", "--no-filters", path) != sha:
            raise SystemExit("Native source drift: " + path)
    destination = root / "hermes_cli/ace_sdlc_guard.py"
    package = root / "hermes_cli/ace_sdlc_runtime"
    if destination.exists() or destination.is_symlink() or package.exists() or package.is_symlink():
        raise SystemExit("Refusing to overwrite an existing guard")
    patch = HERE / "native.patch"
    git(root, "apply", "--check", str(patch))
    if args.check:
        print("Pinned source and patch applicability verified; no changes made")
        return
    # Exclusive creation; if the patch is rejected, remove only our new file.
    with destination.open("xb") as stream:
        stream.write((HERE / "ace_sdlc_guard.py").read_bytes())
    created = False
    try:
        package.mkdir()
        created = True
        for name in ("ace_sdlc_runtime", "ace_sdlc_binding", "ace_sdlc_policy", "ace_sdlc_evidence"):
            target = package / ("__init__.py" if name == "ace_sdlc_runtime" else name + ".py")
            target.write_bytes((HERE.parent / (name + ".py")).read_bytes())
        git(root, "apply", str(patch))
    except BaseException:
        destination.unlink()
        if created:
            shutil.rmtree(package)
        raise
    print("Experimental source integration installed; no board sealed or profile activated")


if __name__ == "__main__":
    main()
