"""Behavioral CBM-first policy for the pinned native Hermes dispatcher.

This is not source authorization. A trusted host must independently bind
each turn to its authorized project and source view before attaching it.
The existing shared-host production profile must not activate this policy
as a substitute for that missing boundary.
"""
from __future__ import annotations

import hashlib
import json
from threading import RLock

_PREFIX = "mcp__codebase_memory_mcp__"
_DISCOVERY = frozenset({"search_graph", "search_code", "trace_path", "get_architecture"})
_SOURCE_GLOBS = frozenset(
    "*." + ext for ext in (
        "py", "js", "ts", "tsx", "jsx", "go", "rs", "cs", "java", "kt",
        "c", "cc", "cpp", "h", "hpp", "rb", "php", "swift",
    )
)
_UNKNOWN_SURFACES = frozenset({"terminal", "execute_code", "tool_call", "delegate_task"})


def _identity(args):
    return hashlib.sha256(json.dumps(args, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":")).encode()).hexdigest()


def _key(session_id, task_id, turn_id):
    return (session_id, task_id, turn_id) if all(
        isinstance(value, str) and value for value in (session_id, task_id, turn_id)
    ) else None


def _broad_source_search(tool, args, root):
    # Only the native structured whole-workspace source-file enumeration is
    # classified. Do not parse shell commands, infer user intent from text, or
    # block literal/config searches, named files, reads, builds or edits.
    pattern = args.get("pattern")
    return (tool == "search_files" and args.get("target") in {"files", "find"}
            and isinstance(pattern, str) and pattern in _SOURCE_GLOBS
            and args.get("path", ".") in ("", ".", root))


def _native_discovery(tool, args):
    if not tool.startswith(_PREFIX):
        return False
    name = tool[len(_PREFIX):]
    if name not in _DISCOVERY:
        return False
    if name == "search_graph":
        return any(args.get(key) for key in ("query", "name_pattern", "qn_pattern",
                                              "file_pattern", "semantic_query", "label"))
    if name == "search_code":
        return bool(args.get("pattern"))
    if name == "trace_path":
        return bool(args.get("function_name"))
    return True


def _successful_payload(result):
    try:
        envelope = json.loads(result) if isinstance(result, str) else result
        if not isinstance(envelope, dict) or envelope.get("error"):
            return False
        payload = envelope.get("result")
        if isinstance(payload, str):
            if not payload.strip():
                return False
            try:
                payload = json.loads(payload)
            except json.JSONDecodeError:
                # The original native compact tree is also a valid result.
                return True
        return isinstance(payload, dict) and not payload.get("error") and not payload.get("isError")
    except (TypeError, ValueError):
        return False


class CbmFirstPolicy:
    """Native pre/post hooks, per trusted turn, no source or command retention.

    A transport outage is credited only via a trusted local connection-state
    observation supplied by the host; tool-controlled error text is not proof.
    A foreign or unknown scope, skipped hook or changed executed arguments
    never earns a successful discovery credit.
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
        if key is None or not project or not root:
            raise ValueError("Trusted turn and project binding required")
        with self._lock:
            if key in self._turns:
                raise RuntimeError("CBM policy turn already open")
            self._turns[key] = {"project": project, "root": root, "pending": {},
                                "credit": None, "seen": set()}

    def close_turn(self, session_id, task_id, turn_id):
        with self._lock:
            self._turns.pop(_key(session_id, task_id, turn_id), None)

    def attach(self, ctx):
        return (
            ctx.register_hook("pre_tool_call", self.before),
            ctx.register_hook("post_tool_call", self.after),
        )

    def _event(self, key, call_id, outcome):
        # No tool arguments, content, source path or raw errors are retained.
        self.emit({"session_id": key[0] if key else None,
                   "task_id": key[1] if key else None,
                   "turn_id": key[2] if key else None,
                   "tool_call_id": call_id or None, "mode": self.mode,
                   "outcome": outcome})

    def before(self, tool_name, args, session_id="", task_id="", turn_id="",
               tool_call_id="", **_):
        key = _key(session_id, task_id, turn_id)
        with self._lock:
            scope = self._turns.get(key)
            if scope is None:
                self._event(key, tool_call_id, "unbound")
                return None
            if tool_name.startswith(_PREFIX) and "project" in args and args["project"] != scope["project"]:
                self._event(key, tool_call_id, "foreign_project")
                if self.mode == "control":
                    return {"action": "block", "message": "Native discovery must use the bound project."}
                return None
            if _native_discovery(tool_name, args) and args.get("project") == scope["project"]:
                if tool_call_id and tool_call_id not in scope["seen"]:
                    scope["seen"].add(tool_call_id)
                    scope["pending"][tool_call_id] = (tool_name, _identity(args))
                else:
                    # An ambiguous/reused call ID cannot later earn credit.
                    scope["pending"].pop(tool_call_id, None)
                    self._event(key, tool_call_id, "ambiguous_native_call")
                return None
            if tool_name in _UNKNOWN_SURFACES:
                self._event(key, tool_call_id, "uncontrolled_surface")
                return None
            if not _broad_source_search(tool_name, args, scope["root"]):
                return None
            if scope["credit"] is not None:
                self._event(key, tool_call_id, "fallback_" + scope["credit"])
                return None
            self._event(key, tool_call_id,
                        "blocked_before_native_attempt" if self.mode == "control" else "would_block")
            if self.mode == "control":
                return {"action": "block", "message":
                        "Use the native CBM structural discovery tools for the bound project first. "
                        "Literal/config searches, exact reads, edits and tests remain available."}
            return None

    def after(self, tool_name, args, result, status=None, session_id="", task_id="",
              turn_id="", tool_call_id="", **_):
        key = _key(session_id, task_id, turn_id)
        with self._lock:
            scope = self._turns.get(key)
            if scope is None:
                return
            pending = scope["pending"].pop(tool_call_id, None)
            if not _native_discovery(tool_name, args):
                return
            if (pending != (tool_name, _identity(args))
                    or args.get("project") != scope["project"]):
                self._event(key, tool_call_id, "uncontrolled_native_outcome")
                return
            if status == "ok" and _successful_payload(result):
                scope["credit"] = "native_attempt"
                self._event(key, tool_call_id, "native_attempt")
            elif status == "error" and self.transport_unavailable(scope["project"]):
                if scope["credit"] is None:
                    scope["credit"] = "technical_unavailable"
                self._event(key, tool_call_id, "technical_unavailable")
            else:
                self._event(key, tool_call_id, "native_failed_unclassified")
