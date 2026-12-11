"""Read and reconcile persisted Hermes main-loop usage, not physical sends."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import sys

FIELDS = ("input_tokens", "output_tokens", "cache_read_tokens",
          "cache_write_tokens", "reasoning_tokens", "api_call_count")
SCOPE = "native-persisted-session-tree"


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _counts(row):
    counts = {key: row.get(key) for key in FIELDS}
    if not all(type(value) is int and value >= 0 for value in counts.values()):
        raise ValueError("Invalid native usage counters")
    return counts


def collect_native_usage(db, session_raw):
    """Reuse native compression lineage and explicit delegate ownership.

    Never count an arbitrary parent_session_id child as a delegate; resets
    and branches own their usage. Each physical session is counted once.
    """
    from hermes_state_sessions import _parse_model_config

    session = json.loads(session_raw)
    sid = session["id"]
    primary = db._resume_lineage_ids(sid)
    if not primary or primary[-1] != sid:
        raise ValueError("Native session lineage unavailable")
    root = db.get_session(primary[0])
    if not root or db._is_compression_child_row(root):
        raise ValueError("Native session lineage truncated")
    pending = [(key, "primary") for key in primary]
    seen = set(primary)
    records = []
    logical_tips = [sid]
    for key, kind in pending:
        row = db.get_session(key)
        if not row:
            raise ValueError("Native session missing")
        if kind == "delegate" and row.get("ended_at") is None:
            raise ValueError("Native delegated session still active")
        records.append({"idSha256": _sha(key.encode()), "kind": kind, **_counts(row)})
        for child in db._read_all(
            "SELECT id, source, parent_session_id, model_config FROM sessions WHERE parent_session_id = ?",
            (key,),
        ):
            child = dict(child)
            child_id = child["id"]
            config = _parse_model_config(child["model_config"])
            if child_id in seen:
                continue
            if config.get("_delegate_from") != key:
                if db._is_compression_child_row(child):
                    raise ValueError("Unselected native compression continuation")
                if (child["source"] == "subagent"
                        and not db._is_explicit_fork_child_row(child, include_reset=True)):
                    raise ValueError("Native delegate ownership unavailable")
                continue
            if key in (config.get("_branched_from"), config.get("_reset_from")):
                raise ValueError("Conflicting native delegate ownership")
            chain = db.get_compression_chain(child_id)
            if not chain or db._resume_lineage_ids(chain[-1]) != chain:
                raise ValueError("Native delegate lineage unavailable")
            if seen.intersection(chain):
                raise ValueError("Duplicate native usage lineage")
            seen.update(chain)
            pending.extend((segment, "delegate") for segment in chain)
            logical_tips.append(chain[-1])
    # The upstream lineage fix (#129197) makes these logical scopes disjoint.
    # Do not add task-coded auxiliary counters to main-loop counters.
    auxiliary = {}
    aux_fields = ("api_calls", *FIELDS[:-1])
    for tip in logical_tips:
        for task, usage in db.auxiliary_usage_by_task(tip).items():
            counts = {field: usage.get(field) for field in aux_fields}
            if not all(type(value) is int and value >= 0 for value in counts.values()):
                raise ValueError("Invalid native auxiliary counters")
            totals = auxiliary.setdefault(task, dict.fromkeys(aux_fields, 0))
            for field, value in counts.items():
                totals[field] += value
    report = {"schemaVersion": 1, "scope": SCOPE,
              "sessionSha256": _sha(session_raw),
              "rootSessionIdSha256": _sha(primary[0].encode()),
              "tipSessionIdSha256": _sha(sid.encode()), "segments": records,
              "auxiliaryByTask": auxiliary}
    validate_native_usage(session_raw, report)
    return report


def validate_native_usage(session_raw, report):
    """Bind the counter evidence to the unchanged native transcript."""
    session = json.loads(session_raw)
    if not isinstance(session, dict) or not isinstance(session.get("id"), str):
        raise ValueError("Invalid native session")
    if (not isinstance(report, dict) or type(report.get("schemaVersion")) is not int
            or report["schemaVersion"] != 1
            or report.get("scope") != SCOPE or report.get("sessionSha256") != _sha(session_raw)
            or report.get("tipSessionIdSha256") != _sha(session["id"].encode())):
        raise ValueError("Native usage evidence mismatch")
    rows = report.get("segments")
    if not isinstance(rows, list) or not rows:
        raise ValueError("Native usage segments unavailable")
    by_id = {}
    totals = dict.fromkeys(FIELDS, 0)
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Invalid native usage segment")
        identity = row.get("idSha256")
        if (not isinstance(identity, str) or not re.fullmatch(r"[a-f0-9]{64}", identity)
                or identity in by_id or row.get("kind") not in ("primary", "delegate")):
            raise ValueError("Invalid native usage segment")
        by_id[identity] = row
        for key, value in _counts(row).items():
            totals[key] += value
    root = by_id.get(report.get("rootSessionIdSha256"))
    tip = by_id.get(report.get("tipSessionIdSha256"))
    if (not root or not tip or root["kind"] != "primary" or tip["kind"] != "primary"
            or _counts(tip) != _counts(session)):
        raise ValueError("Native tip counters do not match exported session")
    auxiliary = report.get("auxiliaryByTask")
    if not isinstance(auxiliary, dict):
        raise ValueError("Native auxiliary usage unavailable")
    for task, counts in auxiliary.items():
        if (not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", task)
                or not isinstance(counts, dict)
                or set(counts) != {"api_calls", *FIELDS[:-1]}
                or not all(type(value) is int and value >= 0 for value in counts.values())):
            raise ValueError("Invalid native auxiliary usage")
    return totals


if __name__ == "__main__":
    from hermes_state import SessionDB

    raw, target = map(Path, sys.argv[1:])
    db = SessionDB(read_only=True)
    try:
        report = collect_native_usage(db, raw.read_bytes())
    finally:
        db.close()
    with os.fdopen(os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600),
                   "w", encoding="utf-8") as stream:
        json.dump(report, stream, allow_nan=False)
        stream.write("\n")
