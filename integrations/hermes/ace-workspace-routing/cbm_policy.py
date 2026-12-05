"""Behavioral CBM-first policy for the pinned native Hermes dispatcher.

This is not source authorization. A trusted host must independently bind
each turn to its authorized project and source view before attaching it.
The existing shared-host production profile must not activate this policy
as a substitute for that missing boundary.
"""
from __future__ import annotations

import hashlib
import json
import re
from threading import RLock

_PREFIX = "mcp__codebase_memory_mcp__"
_DISCOVERY = frozenset({"search_graph", "search_code", "trace_path", "get_architecture", "query_graph"})
_SOURCE_GLOBS = frozenset(
    "*." + ext for ext in (
        "py", "js", "ts", "tsx", "jsx", "go", "rs", "cs", "java", "kt",
        "c", "cc", "cpp", "h", "hpp", "rb", "php", "swift",
    )
)
_UNKNOWN_SURFACES = frozenset({"terminal", "execute_code", "tool_call", "delegate_task"})


def _identity(args):
    try:
        return hashlib.sha256(json.dumps(args, sort_keys=True, ensure_ascii=False,
                                         separators=(",", ":"), allow_nan=False).encode()).hexdigest()
    except (TypeError, ValueError, UnicodeError):
        return None


def _key(session_id, task_id, turn_id):
    return (session_id, task_id, turn_id) if all(
        isinstance(value, str) and value for value in (session_id, task_id, turn_id)
    ) else None


def _broad_source_search(tool, args, root):
    # Only the native structured whole-workspace source-file enumeration is
    # classified. Do not parse shell commands, infer user intent from text, or
    # block literal/config searches, named files, reads, builds or edits.
    pattern = args.get("pattern")
    return (tool == "search_files" and args.get("target") in ("files", "find")
            and isinstance(pattern, str) and pattern in _SOURCE_GLOBS
            and args.get("path", ".") in ("", ".", root))


def _native_discovery(tool, args):
    if not tool.startswith(_PREFIX):
        return False
    name = tool[len(_PREFIX):]
    if name not in _DISCOVERY:
        return False
    # Only an explicit, typed discovery selector earns attempt credit.
    # This is not a relevance classifier or a replacement for upstream
    # argument validation. An unfiltered native listing is still allowed.
    def text_arg(key):
        value = args.get(key)
        return isinstance(value, str) and bool(value.strip())

    if name == "search_graph":
        semantic = args.get("semantic_query")
        semantic_selector = (isinstance(semantic, list) and bool(semantic)
                             and all(isinstance(item, str) and item.strip() for item in semantic))
        return (any(text_arg(key) for key in ("query", "name_pattern", "qn_pattern",
                                              "file_pattern", "label", "kind", "namespace",
                                              "relationship"))
                or semantic_selector
                or args.get("exclude_entry_points") is True
                or any(type(args.get(key)) is int and args[key] >= 0
                       for key in ("min_degree", "max_degree")))
    if name == "search_code":
        return text_arg("pattern")
    if name == "query_graph":
        return text_arg("query")
    if name == "trace_path":
        return text_arg("function_name")
    return True


def _error_fields(value):
    return isinstance(value, dict) and ("error" in value or value.get("isError") is True
        or value.get("is_error") is True or value.get("status") in ("error", "failed", "cancelled"))


def _result_shape(name, value, args=None):
    """Recognize known upstream result headers only, not graph/source truth.

    Native tree and JSON results are preserved byte-for-byte. Unknown modes
    are unclassified rather than requiring another query or converting format.
    A valid zero-row reply is a discovery attempt, not a relevance claim.
    """
    if isinstance(value, dict):
        if _error_fields(value):
            return False
        has = value.__contains__
        count = lambda key: type(value.get(key)) is int and value[key] >= 0
        flag = lambda key: type(value.get(key)) is bool
        table = lambda key: isinstance(value.get(key), list)
    elif isinstance(value, str) and value.strip():
        # Top-level tree headers only; don't interpret embedded source lines.
        headers = set(re.findall(r"^([a-z][a-z0-9_]*)(?:\[[^\r\n]*?\])?\s*:", value, re.M))
        if "error" in headers or re.search(r"^isError:\s*true\s*$", value, re.M):
            return False
        has = headers.__contains__
        count = lambda key: re.search(r"^" + key + r":[ \t]*[0-9]+[ \t]*$", value, re.M) is not None
        flag = lambda key: re.search(r"^" + key + r":[ \t]*(?:true|false)[ \t]*$", value, re.M) is not None
        table = lambda key: re.search(r"^" + key + r":[ \t]*[0-9]+(?:[ \t]+\(cols:[^\r\n]*\))?[ \t]*$", value, re.M) is not None
    else:
        return False
    if name == "search_graph":
        return count("total") and count("returned") and flag("has_more")
    if name == "search_code":
        # The pinned renderer uses rows/cols or files in JSON, results in
        # tree, and no table at all in the output-budget floor. The native
        # summary fields are common to all these successful attempt shapes.
        return (count("total_results") and count("raw_match_count")
                and count("result_offset") and count("results_returned")
                and flag("has_more"))
    if name == "trace_path":
        return has("function") and (count("callers_total") or count("callees_total"))
    if name == "get_architecture":
        # system_structure is an upstream asynchronous JSON operation even
        # when the ordinary default format is tree. Pending is not a result;
        # a ready envelope can contain a limited projection (attempt only).
        if isinstance(args, dict) and args.get("aspects") == ["system_structure"]:
            if (not isinstance(value, dict) or value.get("status") != "ready"
                    or not isinstance(value.get("generation"), str) or not value["generation"]):
                return False
            projection = value.get("result")
            if not isinstance(projection, dict) or _error_fields(projection):
                return False
            totals = projection.get("totals")
            return (type(projection.get("schema_version")) is int
                    and projection["schema_version"] == 1
                    and projection.get("kind") == "static_projection"
                    and projection.get("project") == args.get("project")
                    and projection.get("status") in ("ready", "limited")
                    and type(projection.get("complete")) is bool
                    and isinstance(totals, dict)
                    and all(type(totals.get(key)) is int and totals[key] >= 0
                            for key in ("nodes", "edges")))
        return has("project") and count("total_nodes") and count("total_edges")
    if name == "query_graph":
        # A compact table is `rows: N  (cols: ...)`; the budget floor
        # deliberately emits just `rows: 0`. Both include these counters.
        return table("rows") and count("returned") and count("total") and flag("has_more")
    return False


def _successful_payload(tool, result, args=None):
    try:
        envelope = json.loads(result) if isinstance(result, str) else result
        if not isinstance(envelope, dict) or _error_fields(envelope):
            return False
        structured = envelope.get("structuredContent")
        if _error_fields(structured):
            return False
        payload = envelope.get("result")
        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except json.JSONDecodeError:
                pass  # Keep original compact tree; do not convert it to JSON.
        return _result_shape(tool[len(_PREFIX):], payload, args)
    except (TypeError, ValueError):
        return False


class CbmFirstPolicy:
    """Native pre/post hooks, per trusted turn, no source or command retention.

    A transport outage is credited only via a trusted local connection-state
    observation supplied by the host; tool-controlled error text is not proof.
    A foreign or unknown scope, skipped hook or changed executed arguments
    never earns a discovery-attempt credit. A recognized native response is
    not proof of relevance, actual executed source, or coverage. At most one
    broad-search redirect per turn; an unqualified fallback is measured as
    such, never relabeled a successful native attempt.

    Host contract: use fresh native turn identities; call close_turn in finally.
    Both callbacks are trusted, synchronous, bounded and non-reentrant. The
    connection observer receives session/task/turn/project, not an ambiguous
    project name alone; it must not perform remote I/O. The close summary is
    local hook consistency evidence only; join it with native dispatch traces.
    """

    def __init__(self, mode, emit, transport_unavailable):
        if mode not in {"observe", "control"}:
            raise ValueError("Unsupported CBM policy mode")
        self.mode = mode
        self.emit = emit
        self.transport_unavailable = transport_unavailable
        self._lock = RLock()
        self._turns = {}

    def open_turn(self, session_id, task_id, turn_id, project, root):
        key = _key(session_id, task_id, turn_id)
        if key is None or not all(isinstance(v, str) and v for v in (project, root)):
            raise ValueError("Trusted turn and project binding required")
        with self._lock:
            if key in self._turns:
                raise RuntimeError("CBM policy turn already open")
            self._turns[key] = {"project": project, "root": root, "pending": {},
                                "credit": None, "seen": set(), "redirected": False,
                                "observation_failed": False}

    def close_turn(self, session_id, task_id, turn_id):
        with self._lock:
            scope = self._turns.pop(_key(session_id, task_id, turn_id), None)
            if scope is None:
                return None
            # Host records this in existing protected trial evidence. No
            # source, argument digest, model payload or persistent policy state.
            return {"observation_complete": not scope["observation_failed"] and not scope["pending"],
                    "pending_calls": len(scope["pending"]),
                    "native_attempt_observed": scope["credit"] == "native_attempt",
                    "redirected": scope["redirected"]}

    def attach(self, ctx):
        return (
            ctx.register_hook("pre_tool_call", self.before),
            ctx.register_hook("post_tool_call", self.after),
        )

    def _down(self, scope, key, call_id, api_request_id):
        # The observer is supplied by the trusted host for this exact bound
        # project/connection. An unavailable observer is not a native outage.
        try:
            return self.transport_unavailable(*key, scope["project"]) is True
        except Exception:
            self._event(key, call_id, "transport_observation_unknown", api_request_id)
            return False

    def _event(self, key, call_id, outcome, api_request_id=""):
        # No tool arguments, content, source path or raw errors are retained.
        scope = self._turns.get(key)
        if scope is not None and outcome in (
                "unclassified_call", "ambiguous_native_call", "uncontrolled_native_outcome",
                "transport_observation_unknown"):
            scope["observation_failed"] = True
        try:
            self.emit({"session_id": key[0] if key else None,
                       "task_id": key[1] if key else None,
                       "turn_id": key[2] if key else None,
                       "tool_call_id": call_id if isinstance(call_id, str) and call_id else None,
                       "api_request_id": api_request_id if isinstance(api_request_id, str) and api_request_id else None,
                       "mode": self.mode, "outcome": outcome})
        except Exception:
            # Observation is not admission. Missing telemetry disqualifies a
            # benchmark, not an ordinary authorized local operation.
            scope = self._turns.get(key)
            if scope is not None:
                scope["observation_failed"] = True

    def before(self, tool_name, args, session_id="", task_id="", turn_id="",
               tool_call_id="", api_request_id="", **_):
        key = _key(session_id, task_id, turn_id)
        with self._lock:
            scope = self._turns.get(key)
            if scope is None:
                self._event(key, tool_call_id, "unbound", api_request_id)
                return None
            if not isinstance(tool_name, str) or not isinstance(args, dict):
                self._event(key, tool_call_id, "unclassified_call", api_request_id)
                return None
            valid_id = isinstance(tool_call_id, str) and bool(tool_call_id)
            fresh = valid_id and tool_call_id not in scope["seen"]
            valid_request = isinstance(api_request_id, str) and bool(api_request_id)
            if not fresh or not valid_request:
                scope["observation_failed"] = True
            if valid_id:
                scope["seen"].add(tool_call_id)
                if not fresh:
                    scope["pending"].pop(tool_call_id, None)
            if tool_name.startswith(_PREFIX) and "project" in args and args["project"] != scope["project"]:
                self._event(key, tool_call_id, "foreign_project", api_request_id)
                if self.mode == "control":
                    # Track a known refusal through the same terminal hook.
                    # A blocked call must not earn discovery credit, but a
                    # confirmed refusal is complete evidence.
                    identity = _identity(args)
                    if fresh and valid_request and identity is not None:
                        scope["pending"][tool_call_id] = (tool_name, identity, api_request_id, "foreign_block")
                    else:
                        scope["observation_failed"] = True
                    return {"action": "block", "message": "Native discovery must use the bound project."}
                return None
            if _native_discovery(tool_name, args) and args.get("project") == scope["project"]:
                identity = _identity(args)
                if fresh and identity is not None and valid_request:
                    scope["pending"][tool_call_id] = (tool_name, identity, api_request_id, "discovery")
                else:
                    self._event(key, tool_call_id, "ambiguous_native_call", api_request_id)
                return None
            if not fresh or not valid_request:
                self._event(key, tool_call_id, "unclassified_call", api_request_id)
                return None
            if tool_name in _UNKNOWN_SURFACES:
                self._event(key, tool_call_id, "uncontrolled_surface", api_request_id)
                return None
            if not _broad_source_search(tool_name, args, scope["root"]):
                return None
            if scope["credit"] == "native_attempt":
                self._event(key, tool_call_id, "fallback_native_attempt", api_request_id)
                return None
            if self._down(scope, key, tool_call_id, api_request_id):
                # Before dispatch is important: an absent native tool cannot
                # generate a post hook to report a connection failure.
                self._event(key, tool_call_id, "fallback_technical_unavailable", api_request_id)
                return None
            if scope["redirected"]:
                self._event(key, tool_call_id, "fallback_unqualified_after_redirect", api_request_id)
                return None
            scope["redirected"] = True
            self._event(key, tool_call_id,
                        "blocked_before_native_attempt" if self.mode == "control" else "would_block", api_request_id)
            if self.mode == "control":
                # A pre-hook decision is not evidence that dispatch stopped.
                # Match the native terminal refusal just as for foreign scope.
                identity = _identity(args)
                if identity is not None:
                    scope["pending"][tool_call_id] = (tool_name, identity, api_request_id, "redirect_block")
                else:
                    scope["observation_failed"] = True
                return {"action": "block", "message":
                        "Try a relevant native CBM discovery operation for the bound project. "
                        "If it is unsuitable or fails, continue with targeted source search; "
                        "exact reads, edits and tests remain available."}
            return None

    def after(self, tool_name, args, result, status=None, session_id="", task_id="",
              turn_id="", tool_call_id="", api_request_id="", **_):
        key = _key(session_id, task_id, turn_id)
        with self._lock:
            scope = self._turns.get(key)
            if scope is None:
                return
            if not isinstance(tool_call_id, str) or not tool_call_id:
                self._event(key, tool_call_id, "uncontrolled_native_outcome", api_request_id)
                return
            pending = scope["pending"].pop(tool_call_id, None)
            if pending is not None and pending[3] in ("foreign_block", "redirect_block"):
                identity = _identity(args) if isinstance(args, dict) else None
                if (identity is not None
                        and pending == (tool_name, identity, api_request_id, pending[3])
                        and status == "blocked"):
                    outcome = "foreign_project_blocked" if pending[3] == "foreign_block" else "redirect_blocked"
                    self._event(key, tool_call_id, outcome, api_request_id)
                else:
                    self._event(key, tool_call_id, "uncontrolled_native_outcome", api_request_id)
                return
            if not isinstance(tool_name, str) or not isinstance(args, dict) or not _native_discovery(tool_name, args):
                if pending is not None:
                    self._event(key, tool_call_id, "uncontrolled_native_outcome", api_request_id)
                return
            identity = _identity(args)
            if (identity is None or pending != (tool_name, identity, api_request_id, "discovery")
                    or args.get("project") != scope["project"]):
                self._event(key, tool_call_id, "uncontrolled_native_outcome", api_request_id)
                return
            if status == "ok" and _successful_payload(tool_name, result, args):
                scope["credit"] = "native_attempt"
                self._event(key, tool_call_id, "native_attempt", api_request_id)
            elif status == "error" and self._down(scope, key, tool_call_id, api_request_id):
                # Never turn transient connection state into permanent credit.
                # A subsequent broad call observes current transport state.
                self._event(key, tool_call_id, "technical_unavailable", api_request_id)
            else:
                self._event(key, tool_call_id, "native_failed_unclassified", api_request_id)
