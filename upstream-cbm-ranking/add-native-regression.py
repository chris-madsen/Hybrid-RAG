#!/usr/bin/env python3
"""Add the identical upstream-native broad-ranking regression to each arm."""
from pathlib import Path
import sys

p = Path(sys.argv[1]) / "tests/test_mcp.c"
s = p.read_text()
anchor = "/* Labels are case-sensitive. A BM25 query whose label no node carries as"
suite = "    RUN_TEST(tool_search_graph_bm25_serves_unranked_labels_when_named);"
assert s.count(anchor) == 1
assert s.count(suite) == 1
test = (Path(__file__).parent / "broad-regression.c").read_text()
s = s.replace(anchor, test + anchor)
s = s.replace(suite, suite + "\n    RUN_TEST(tool_search_graph_bm25_broad_variable_does_not_hide_callables);")
p.write_text(s)
