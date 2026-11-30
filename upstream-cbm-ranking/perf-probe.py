#!/usr/bin/env python3
"""Performance-only change: test existence, not ranking, of the 2001st FTS row."""
from pathlib import Path
import sys
p=Path(sys.argv[1])/"src/mcp/mcp.c"
s=p.read_text()
old='                            "ORDER BY bm25(nodes_fts), rowid LIMIT 1 OFFSET ?2";'
new='                            "LIMIT 1 OFFSET ?2";'
assert s.count(old)==1
s=s.replace(old,new)
old="     * work is linear in the token's match count (the saturation probe already\n     * orders every match), and the total becomes exact."
new="     * work is linear in the token's match count, and the total becomes exact."
assert s.count(old)==1
s=s.replace(old,new)
p.write_text(s)
