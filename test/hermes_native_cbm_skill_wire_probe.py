#!/usr/bin/env python3
"""Offline probe of native CBM skill loading and known-argument Hermes Tool Search.

Run with pinned Hermes source/dependencies on PYTHONPATH. Uses an isolated
temporary profile and a public synthetic source fixture. No provider requests.
The bootstrap must be the artifact's original binding with its exact binary pin.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from types import SimpleNamespace
from unittest.mock import patch


def size(value):
    return len(json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode())


def probe(binary, bootstrap_path):
    with tempfile.TemporaryDirectory(prefix="ace-native-skill-wire-") as raw:
        state = Path(raw)
        for key in ("HOME", "HERMES_HOME", "CBM_CACHE_DIR", "CBM_RUNTIME_DIR",
                    "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"):
            directory = state / key
            directory.mkdir(mode=0o700)
            os.environ[key] = str(directory)
        home = Path(os.environ["HERMES_HOME"])
        source = state / "public-fixture"
        source.mkdir(mode=0o700)
        (source / "fixture.py").write_text(
            "def graph_target():\n    return 17\n\n"
            "def graph_caller():\n    return graph_target()\n"
        )
        (source / "gap.ts").write_text(
            "export function fixedTarget() {}\n"
            "export function dynamicRoot(proc: () => void) {\n"
            "  fixedTarget();\n  proc();\n}\n"
            "export function otherRoot(proc: () => void) {\n  proc();\n}\n"
        )
        os.environ["CBM_ALLOWED_ROOT"] = str(source)
        (home / "config.yaml").write_text(
            'tools:\n  tool_search:\n    enabled: "on"\n    defer: []\n    listing: "auto"\n'
        )
        spec = importlib.util.spec_from_file_location("native_bootstrap", bootstrap_path)
        bootstrap = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(bootstrap)
        bootstrap.install_original(binary, home, source)
        bootstrap.configure_native_profile(
            binary, home, source, os.environ["CBM_CACHE_DIR"], os.environ["CBM_RUNTIME_DIR"])
        index = json.loads(subprocess.check_output(
            [str(binary), "cli", "--quiet", "index_repository", "--repo-path", str(source),
             "--mode", "full"], text=True, timeout=30, cwd=source))
        project = index["project"]

        from hermes_cli.gateway_chat import _requested_policy
        from gateway.session_policy import render_launch_skills
        from gateway.session_worker_construct import _ephemeral_prompt, construct_kwargs
        from agent.turn_context import build_api_messages
        from tools.mcp_tool_discovery import discover_mcp_tools
        from tools.mcp_tool_lifecycle import shutdown_mcp_servers
        from tools.tool_search import ToolSearchConfig, assemble_tool_defs
        from model_tools import handle_function_call, get_tool_definitions
        from agent.tool_executor import _tool_search_scoped_names, _unwrap_tool_search_call

        toolsets = ["terminal", "file", bootstrap.NATIVE_ID]
        policy_args = _requested_policy(SimpleNamespace(
            skills=["codebase-memory"], toolsets=",".join(toolsets)))
        skill_file = home / "skills" / "codebase-memory" / "SKILL.md"
        skill_bytes = skill_file.read_bytes()
        skill = render_launch_skills(policy_args, "native-skill-wire-fixture")
        assert skill and "## Workflow" in skill and "check_index_coverage" in skill
        policy = SimpleNamespace(skills_prompt=skill, ignore_user_config=False)
        owner = SimpleNamespace(runner=SimpleNamespace())
        ephemeral = _ephemeral_prompt(owner, policy, "fixture")
        frame = {"policy": {"request_json": json.dumps({"construct_v1": {
            "ephemeral_system_prompt": ephemeral, "fallback_model": None,
            "prefill_messages": None}})}}
        construct = {"ephemeral_system_prompt": policy.skills_prompt, **construct_kwargs(frame)}
        assert construct["ephemeral_system_prompt"] == skill
        agent = SimpleNamespace(
            _current_turn_timestamp=time.time(),
            ephemeral_system_prompt=construct["ephemeral_system_prompt"],
            _copy_reasoning_content_for_api=lambda *a: None,
            _should_sanitize_tool_calls=lambda: False)
        # Synthetic text-only fixture: neither image nor Anthropic replay is relevant.
        # The actual native request assembler is exercised, not replaced.
        with patch("agent.image_replay.replay_for_agent"), patch(
                "agent.anthropic_thinking_replay.apply_rejected_thinking_suppression"):
            messages, effective = build_api_messages(
                agent, [{"role": "user", "content": "fixture"}], current_turn_user_idx=0,
                ext_prefetch_cache=None, plugin_user_context=None, moa_config=None,
                active_system_prompt="stable fixture")
        assert messages[0]["content"] == effective and effective.endswith(skill)
        assert effective.count("## Workflow") == 1

        prefix = "mcp__codebase_memory_mcp__"
        expected = {prefix + name for name in bootstrap.READ_TOOLS}
        discovered = set(discover_mcp_tools([bootstrap.NATIVE_ID]))
        assert discovered == expected, discovered
        try:
            raw = get_tool_definitions(enabled_toolsets=toolsets, quiet_mode=True,
                                       skip_tool_search_assembly=True)
            names = {t["function"]["name"] for t in raw}
            assert names & expected == expected
            off = ToolSearchConfig.from_raw({"enabled": "off"})
            on = ToolSearchConfig.from_raw({"enabled": "on", "defer": [], "listing": "auto"})
            direct = assemble_tool_defs(raw, config=off)
            deferred = assemble_tool_defs(raw, config=on)
            assert not direct.activated and deferred.activated
            assert deferred.deferred_count == len(expected), deferred
            shown = {t["function"]["name"] for t in deferred.tool_defs}
            assert not shown & expected
            assert {"tool_call", "tool_search", "tool_describe"} <= shown
            catalog_text = next(t["function"]["description"] for t in deferred.tool_defs
                                if t["function"]["name"] == "tool_search")
            assert all(name in catalog_text for name in expected), catalog_text
            native_agent = SimpleNamespace(enabled_toolsets=toolsets, disabled_toolsets=[])
            assert expected <= _tool_search_scoped_names(native_agent)

            count = 0

            def call(tool, args, via_bridge=True):
                nonlocal count
                name = prefix + tool
                bridge = {"calls": [{"name": name, "arguments": args}]}
                if via_bridge:
                    assert _unwrap_tool_search_call(native_agent, "tool_call", bridge) == (
                        name, args, None)
                count += 1
                reply = json.loads(handle_function_call(
                    "tool_call" if via_bridge else name, bridge if via_bridge else args,
                    task_id="native-skill-wire-fixture", session_id="native-skill-wire-fixture",
                    turn_id="fixture-turn", tool_call_id=f"fixture-{count}",
                    api_request_id="fixture-turn:api:fixture", enabled_toolsets=toolsets))
                assert "error" not in reply, reply
                result = reply["result"]
                assert isinstance(result, str), reply
                value = json.loads(result)
                assert "error" not in value, value
                return value

            target = call("trace_path", {
                "project": project, "function_name": "graph_target",
                "direction": "both", "depth": 2, "include_source": True, "format": "json"})
            qn = target["resolved_qn"]
            assert target["recorded_direct_callers"] == 1, target
            assert "graph_caller" in json.dumps(target)
            checks = {
                "get_code_snippet": {"project": project, "qualified_name": "graph_target",
                                     "source_mode": "auto", "format": "json"},
                "search_code": {"project": project, "mode": "lines",
                                "pattern": "graph_target|graph_caller", "regex": True,
                                "raw_limit": 30, "format": "json"},
                "search_graph": {"project": project, "name_pattern": "^graph_target$",
                                 "limit": 10, "format": "json"},
                "check_index_coverage": {"project": project, "symbols": [qn],
                                         "paths": ["fixture.py"], "diagnostics": "summary",
                                         "format": "json"},
                "query_graph": {"project": project, "query": "MATCH (a)-[:CALLS]->(b) "
                               f"WHERE b.qualified_name = '{qn}' RETURN a.qualified_name, b.qualified_name",
                                "format": "json"},
                "index_status": {"project": project, "format": "json"},
                "list_projects": {"format": "json"},
            }
            for tool, args in checks.items():
                bridged = call(tool, args)
                if tool == "search_code":
                    assert bridged["total"] == 3, bridged
                elif tool == "search_graph":
                    assert "graph_target" in json.dumps(bridged), bridged
                elif tool == "check_index_coverage":
                    assert bridged["path_total"] == 1, bridged
                elif tool == "get_code_snippet":
                    assert "return 17" in json.dumps(bridged), bridged
                elif tool == "query_graph":
                    assert "graph_caller" in json.dumps(bridged), bridged
                else:
                    assert project in json.dumps(bridged), bridged
            # Dynamic TypeScript dispatch must not become a fabricated CALLS edge.
            # The exact missing source site must survive the native deferred bridge.
            gap_args = {"project": project, "function_name": "dynamicRoot",
                        "direction": "outbound", "depth": 2, "include_source": True,
                        "format": "json"}
            gap_trace = call("trace_path", gap_args)
            assert gap_trace["recorded_direct_callees"] == 1, gap_trace
            assert gap_trace["callees_total_relation"] == "unknown", gap_trace
            gaps = gap_trace["unresolved_outbound_callsites"]
            assert len(gaps) == 1, gaps
            assert gaps[0] == {
                "caller_qn": gap_trace["resolved_qn"], "file": "gap.ts", "line": 4,
                "leaf": "proc", "reason": "local_callable_unresolved",
                "verified_source": "  proc();",
            }, gaps
            assert call("trace_path", gap_args, via_bridge=False) == gap_trace
            assert not gap_trace.get("unresolved_outbound_callsites_partial"), gap_trace
            # Verify equality through the real native dispatcher (no prior search/describe).
            trace_args = {"project": project, "function_name": "graph_target", "direction": "both",
                          "depth": 2, "include_source": True, "format": "json"}
            assert call("trace_path", trace_args, via_bridge=False) == target
            denied = _unwrap_tool_search_call(
                SimpleNamespace(enabled_toolsets=["terminal", "file"], disabled_toolsets=[]),
                "tool_call", {"calls": [{"name": prefix + "trace_path", "arguments": trace_args}]})
            assert denied[2], denied
            print(json.dumps({
                "binarySha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
                "skillSha256": hashlib.sha256(skill_bytes).hexdigest(),
                "skillBytes": len(skill_bytes), "ephemeralSkillBytes": len(skill.encode()),
                "skillInRequestExactlyOnce": True, "directSchemaBytes": size(direct.tool_defs),
                "deferredSchemaBytes": size(deferred.tool_defs), "nativeTools": len(expected),
                "nativeDeferredTools": deferred.deferred_count, "knownArgumentBridgeCalls": 9, "dynamicGapSourceVerified": True,
                "discoveryCalls": 0, "directBridgeResultIdentical": True,
                "baselineScopeBlocked": True, "providerRequests": 0,
            }, indent=2))
        finally:
            shutdown_mcp_servers(names={bootstrap.NATIVE_ID})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--native", type=Path, required=True)
    parser.add_argument("--bootstrap", type=Path, required=True)
    args = parser.parse_args()
    probe(args.native.resolve(strict=True), args.bootstrap.resolve(strict=True))
