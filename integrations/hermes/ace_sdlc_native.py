"""Trusted host-side parked publication using the existing native board and seal.

This is not a worker tool, scheduler, CLI authorization, receipt issuer or
sandbox. The protected caller must independently verify owner scope, the source
snapshot and command registry, and supply the expected binding digest. This
function deliberately cannot resume, claim, publish evidence or start workers.
"""
from importlib.util import module_from_spec, spec_from_file_location
import os
from pathlib import Path
import stat

from .ace_sdlc_binding import PreparedProjection, guard_manifest, hex_id, require, token, token_list


def _peer(name, relative):
    path = Path(__file__).resolve().parent / relative
    spec = spec_from_file_location(name, path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def publish_parked_board(conn, db, source, prepared, *, expected_binding_digest,
                         board, executors, expected_native_ids=None, budget=None):
    """Create or read back one sealed graph; never create replacement identities.

    Native transactions own all graph changes. Roots remain blocked and
    descendants remain todo; the guard requires separate protected admission
    for each claim. A crash before sealing leaves a non-runnable board.
    Reopening an incomplete seal is deliberately denied by the native guard;
    the owner must reconcile the parked graph rather than recreate it.
    """
    require(type(prepared) is PreparedProjection and hex_id(expected_binding_digest)
            and prepared.binding_digest == expected_binding_digest, "PROJECTION_BINDING_MISMATCH")
    binding, projection = prepared.binding, prepared.projection
    require(binding["projection"] == prepared.projection_digest
            and binding["source_sha"] == projection["source_sha"]
            and binding["policy"] == projection["policy_sha256"], "ALTERED_PROJECTION")
    require(token(board) and token_list(executors) and executors, "INVALID_GUARD_CONTEXT")
    source = Path(source).resolve(strict=True)
    routing = _peer("ace_sdlc_native_routing", "ace-workspace-routing/__init__.py")
    routing.verify_source(source, require_guard=True)
    from hermes_cli import kanban_db, kanban_db_connect, ace_sdlc_guard as guard
    for mod, name in ((kanban_db, "kanban_db.py"), (kanban_db_connect, "kanban_db_connect.py"),
                      (guard, "ace_sdlc_guard.py")):
        require(Path(mod.__file__).resolve() == source / "hermes_cli" / name, "WRONG_NATIVE_MODULE")
    db = Path(db)
    require(db.is_absolute() and db.resolve(strict=True) == db, "INVALID_BOARD_PATH")
    parent = db.parent.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.geteuid()
            and not parent.st_mode & 0o077, "UNPROTECTED_BOARD_DIRECTORY")
    require(Path(conn.execute("PRAGMA database_list").fetchone()[2]).resolve() == db
            and not conn.in_transaction, "WRONG_BOARD_CONNECTION")
    projector = _peer("ace_sdlc_native_projector", "ace-sdlc-kanban/projector.py")
    options = dict(expected_manifest_sha256=prepared.projection_digest,
                   expected_source_sha=projection["source_sha"],
                   expected_policy_sha256=projection["policy_sha256"])
    sealed = guard.is_sealed(conn)
    if sealed:
        require(expected_native_ids is not None, "RECONCILIATION_NEEDS_NATIVE_IDS")
        guard.attach(conn, db)
        ids = projector.reconcile(conn, projection, expected_native_ids=expected_native_ids,
            reviewers={pid: card["reviewer"] for pid, card in binding["cards"].items()}, **options)
    else:
        ids = projector.project(conn, projection, expected_native_ids=expected_native_ids, **options)
    manifest = guard_manifest(prepared, expected_binding_digest=expected_binding_digest,
        board=board, graph_digest=guard.graph_digest(conn), native_ids=ids, executors=executors)
    if budget is not None:
        manifest["budget"] = budget
        guard.validate_manifest(manifest)
    location = guard.manifest_path(db)
    if sealed or location.exists() or location.is_symlink():
        require(guard.protected_json(location) == manifest, "SEALED_MANIFEST_MISMATCH")
    else:
        guard._atomic_json(location, manifest)
    if not sealed:
        directory = guard.receipt_path(db, next(iter(ids.values())), "claim").parent
        directory.mkdir(mode=0o700, exist_ok=True)
        guard.seal_board(conn, db)
    return ids, manifest
