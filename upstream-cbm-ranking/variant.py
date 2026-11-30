#!/usr/bin/env python3
"""Native C rank alternatives; preserve eligibility, count, and pagination."""
import pathlib
import sys
p=pathlib.Path(sys.argv[1])/"src/mcp/mcp.c"
s=p.read_text()
old='        "        - CASE WHEN n.name = ?8 OR (?7 IS NULL AND " BM25_EXACT_VARIABLE ") THEN 30.0 "'
new='        "        - CASE WHEN n.name = ?8 THEN 30.0 "'
assert s.count(old)==1
s=s.replace(old,new)
if sys.argv[2]=="D":
    # Reuse the existing 10-point definition tier for token-only matches.
    # Whole-query exact matches retain the original upstream rank and label tiers.
    old='        "        - CASE WHEN n.label IN (\'Function\',\'Method\') THEN 10.0 "'
    new=('        "        - CASE WHEN n.label IN (\'Function\',\'Method\') THEN 10.0 "\n'
         '        "               WHEN ?7 IS NULL AND n.name <> ?8 AND " BM25_EXACT_VARIABLE\n'
         '        " THEN 10.0 "')
    assert s.count(old)==1
    s=s.replace(old,new)
else:
    assert sys.argv[2]=="C"
p.write_text(s)
