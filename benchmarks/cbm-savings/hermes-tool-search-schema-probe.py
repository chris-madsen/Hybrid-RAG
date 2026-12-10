#!/usr/bin/env python3
"""Measure native Hermes Tool Search schema overhead without provider/tool calls.

Run under the pinned Hermes Python environment with its source on PYTHONPATH.
The only subprocess is the pinned CBM binary's initialize/tools/list exchange.
All registry handlers are deliberately non-executable; this is not live E2E.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace


APPROVED = frozenset({
    "search_graph", "query_graph", "trace_path", "get_code_snippet",
    "get_file_outline", "get_graph_schema", "get_architecture", "search_code",
    "list_projects", "index_status", "check_index_coverage", "detect_changes",
})
BASE = frozenset({
    "terminal", "process_manage", "patch", "read_file", "search_files", "write_file",
})
SERVER = "codebase-memory-mcp"
TOOLSET = "mcp-codebase-memory-mcp"


def native_tools(binary):
    requests = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": "2024-11-05", "capabilities": {},
            "clientInfo": {"name": "offline-schema-probe", "version": "1"},
        }},
        {"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
    ]
    completed = subprocess.run(
        [str(binary), "--tool-profile=analysis", "--ui=false"],
        input="".join(json.dumps(request) + "\n" for request in requests),
        capture_output=True, text=True, timeout=30, check=True,
    )
    replies = [json.loads(line) for line in completed.stdout.splitlines() if line.strip()]
    tools = next(reply["result"]["tools"] for reply in replies if reply.get("id") == 2)
    raw_names = {tool["name"] for tool in tools}
    assert raw_names == APPROVED | {"compare_graphs"}, raw_names
    return [tool for tool in tools if tool["name"] in APPROVED]


def deny_handler(*args, **kwargs):
    raise AssertionError("offline probe must not execute a tool handler")


def probe(binary):
    from agent.tool_executor import _tool_search_scoped_names, _unwrap_tool_search_call
    from agent.transports.codex import ResponsesApiTransport
    from model_tools import get_tool_definitions
    from tools.mcp_tool_schema import _convert_mcp_schema
    from tools.registry import registry
    from tools.tool_search import (
        ToolSearchConfig, assemble_tool_defs, classify_tools, dispatch_tool_describe,
    )

    base = get_tool_definitions(
        enabled_toolsets=["terminal", "file"], quiet_mode=True,
        skip_tool_search_assembly=True,
    )
    assert {tool["function"]["name"] for tool in base} == BASE and len(base) == 6
    cbm = []
    for raw in native_tools(binary):
        schema = _convert_mcp_schema(SERVER, SimpleNamespace(**raw))
        registry.register(
            name=schema["name"], toolset=TOOLSET, schema=schema, handler=deny_handler,
        )
        cbm.append({"type": "function", "function": schema})
    all_defs = base + cbm
    cbm_names = {tool["function"]["name"] for tool in cbm}
    assert len(cbm_names) == 12

    def wire(defs):
        kwargs = ResponsesApiTransport().build_kwargs(
            "gpt-6-luna", [{"role": "user", "content": "Synthetic public fixture."}],
            tools=defs, provider="openai-codex",
            base_url="http://bifrost.invalid/chatgpt_passthrough/backend-api/codex",
            is_codex_backend=True,
        )
        assert kwargs["store"] is False
        return kwargs["tools"]

    def measure(defs):
        return len(json.dumps(wire(defs), ensure_ascii=False, separators=(",", ":")).encode())

    def assembly(defs, enabled, listing, defer=None):
        config = {"enabled": enabled, "listing": listing}
        if defer is not None:
            config["defer"] = defer
        cfg = ToolSearchConfig.from_raw(config)
        return cfg, assemble_tool_defs(defs, context_length=500000, config=cfg)

    report = {"baseline_off": measure(base), "cbm_off": measure(all_defs), "variants": []}
    for mode, defer in (("default", None), ("eager_core", [])):
        for listing in ("auto", "off"):
            _, baseline = assembly(base, "on", listing, defer)
            cfg, treatment = assembly(all_defs, "on", listing, defer)
            visible, deferred = classify_tools(all_defs, cfg.effective_defer_tools)
            names = [tool["function"]["name"] for tool in deferred]
            assert cbm_names <= set(names)
            # Actual runtime config retains eager core tools. Compare CBM
            # descriptions only; process_manage is a default-assembly counterfactual.
            selected_cbm = [name for name in names if name in cbm_names]
            for i in range(0, len(selected_cbm), 10):
                selected = selected_cbm[i:i + 10]
                response = json.loads(dispatch_tool_describe(
                    {"names": selected}, current_tool_defs=all_defs, config=cfg,
                ))
                for name in selected:
                    expected = next(t["function"] for t in all_defs if t["function"]["name"] == name)
                    assert response["tools"][name] == {
                        "description": expected["description"],
                        "parameters": expected["parameters"],
                    }
            if mode == "eager_core":
                assert wire(baseline.tool_defs) == wire(base)
                assert {t["function"]["name"] for t in visible} == BASE
                assert set(names) == cbm_names
            report["variants"].append({
                "mode": mode, "listing": listing,
                "baseline_bytes": measure(baseline.tool_defs),
                "cbm_bytes": measure(treatment.tool_defs),
                "deferred_count": treatment.deferred_count,
                "listing_form": treatment.listing_form,
            })
    # The isolated config below retains eager core tools. Native scope resolution
    # must allow the deferred CBM tool only in the treatment session.
    treatment = SimpleNamespace(enabled_toolsets=["terminal", "file", TOOLSET], disabled_toolsets=[])
    baseline = SimpleNamespace(enabled_toolsets=["terminal", "file"], disabled_toolsets=[])
    assert _tool_search_scoped_names(treatment) == cbm_names
    target = next(name for name in cbm_names if name.endswith("__search_graph"))
    args = {"project": "synthetic-project", "name_pattern": "^example$"}
    call = {"calls": [{"name": target, "arguments": args}]}
    assert _unwrap_tool_search_call(treatment, "tool_call", call) == (target, args, None)
    blocked = _unwrap_tool_search_call(baseline, "tool_call", call)
    assert blocked[0] == "tool_call" and blocked[2]
    report["checks"] = {
        "all_12_schemas_recoverable": True,
        "baseline_eager_core_wire_identical": True,
        "treatment_native_unwrap": True,
        "baseline_scope_blocks_cbm": True,
        "provider_requests": 0,
        "tool_handler_calls": 0,
    }
    print(json.dumps(report, indent=2, sort_keys=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cbm-binary", type=Path, required=True)
    args = parser.parse_args()
    binary = args.cbm_binary.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="hermes-tool-search-probe-") as directory:
        root = Path(directory)
        for key in ("HERMES_HOME", "CBM_CACHE_DIR", "CBM_RUNTIME_DIR", "XDG_CONFIG_HOME",
                    "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"):
            location = root / key
            location.mkdir(mode=0o700)
            os.environ[key] = str(location)
        (Path(os.environ["HERMES_HOME"]) / "config.yaml").write_text(
            'tools:\n  tool_search:\n    enabled: "on"\n    defer: []\n', encoding="utf-8",
        )
        probe(binary)


if __name__ == "__main__":
    main()
