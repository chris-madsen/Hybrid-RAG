#!/usr/bin/env python3
"""Protected host entry for the pinned native Hermes SDLC.

Run under the trusted owner identity, never from an agent terminal. Approval
digests and observations are supplied by the owner after independent review.
"""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))

from integrations.hermes.ace_sdlc_binding import Assignment, require
from integrations.hermes.ace_sdlc_policy import (Authority, Request, StageInput, Observation,
    Risk, Mode, Intent, Stage, build_manifest)
from integrations.hermes.ace_sdlc_entry import enter_stage, enter_phases, enter_planning, record_reviews
from integrations.hermes.ace_sdlc_synthesis import NeutralInput
from integrations.hermes.ace_sdlc_native import _peer


def stage_input(data):
    return StageInput(**dict(data,stage=Stage(data["stage"])))


def observations(rows):
    return tuple(Observation(stage_input(row["inputs"]),row["artifact_digest"]) for row in rows)


def assignment(raw):
    data = dict(raw)
    req = dict(data.pop("request"))
    req.update(risk=Risk(req["risk"]),mode=Mode(req["mode"]),intent=Intent(req["intent"]))
    if req.get("target") is not None:
        req["target"] = Stage(req["target"])
    request = Request(**req)
    auth = dict(data.pop("authority"))
    auth.update(risk_floor=Risk(auth["risk_floor"]),
                allowed_stages=tuple(Stage(s) for s in auth["allowed_stages"]),
                blocked_material_stages=tuple(Stage(s) for s in auth.get("blocked_material_stages",[])))
    authority = Authority(**auth)
    inputs = tuple(stage_input(v) for v in data.pop("inputs"))
    route = build_manifest(request,authority,inputs)
    return Assignment(**dict(data,route=route,current_authority=authority,
        writes=tuple(data["writes"]),gates=tuple((name,tuple(argv)) for name,argv in data["gates"].items()),
        reviewers=tuple(data["reviewers"])))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source",type=Path,required=True,help="Pinned, patched Hermes checkout")
    parser.add_argument("--board",required=True,help="Dedicated native board slug, not default")
    parser.add_argument("--request",type=Path,required=True,help="Owner-protected JSON request (0600)")
    args=parser.parse_args()
    require(bool(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}",args.board)) and args.board!="default",
            "DEDICATED_BOARD_REQUIRED")
    require(not any(k.startswith("HERMES_KANBAN_") for k in os.environ),
            "OWNER_CONTEXT_REQUIRED")
    source=args.source.resolve(strict=True)
    _peer("ace_sdlc_cli_routing","ace-workspace-routing/__init__.py").verify_source(source,require_guard=True)
    sys.path.insert(0,str(source))
    from hermes_cli import kanban_db as kb, kanban_db_connect as kbc, ace_sdlc_guard as guard
    req=guard.protected_json(args.request.absolute())
    kind=req["kind"]
    db=kb.kanban_db_path(board=args.board)
    require(db.is_absolute(),"INVALID_BOARD_PATH")
    if not db.exists():
        require(kind!="reviews" and req.get("expected_native_ids") is None,"BOARD_NOT_FOUND")
        # A fresh native board only; do not change permissions of existing data.
        require(not db.parent.exists(),"BOARD_DIRECTORY_ALREADY_EXISTS")
        db.parent.mkdir(parents=True,mode=0o700)
        kb.create_board(args.board)
    with closing(kbc.connect(db)) as conn:
        if kind=="reviews":
            record_reviews(conn,db,source,req["record"]["task"],req["record"])
            print(json.dumps({"board":args.board,"reviews":"recorded"}))
            return
        common=dict(settings=req["settings"],runtime_digest=req["runtime_digest"],
                    board=args.board,expected_native_ids=req.get("expected_native_ids"))
        if kind=="stage":
            a=assignment(req["assignment"])
            result=enter_stage(conn,db,source,a,a.route.inputs,observations(req["observations"]),
                authority=a.current_authority,scope_digest=req["scope_digest"],
                gate_catalog_digest=req["gate_catalog_digest"],brief_digest=req["brief_digest"],**common)
        elif kind=="phases":
            result=enter_phases(conn,db,source,req["reports"],tuple(assignment(a) for a in req["assignments"]),
                {k:observations(v) for k,v in req["observations"].items()},source_sha=req["source_sha"],
                policy_digest=req["policy_digest"],canonical_digest=req["canonical_digest"],
                gate_catalog_digest=req["gate_catalog_digest"],**common)
        elif kind=="planning":
            roles={k:assignment(v) for k,v in req["roles"].items()}
            a=roles["C"]
            result=enter_planning(conn,db,source,roles,a.route.inputs,observations(req["observations"]),
                neutral=NeutralInput(**req["neutral"]),neutral_path=req["neutral_path"],
                required_acs=tuple(req["required_acs"]),authority=a.current_authority,
                scope_digest=req["scope_digest"],gate_catalog_digest=req["gate_catalog_digest"],
                brief_digest=req["brief_digest"],**common)
        else:
            raise ValueError("UNKNOWN_ENTRY_KIND")
        ids,manifest,bound=result
        print(json.dumps({"board":args.board,"native_ids":ids,"binding":bound.binding_digest,
                          "manifest":guard.digest(manifest)},sort_keys=True))


if __name__=="__main__":
    main()
