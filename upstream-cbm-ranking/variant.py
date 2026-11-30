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
elif sys.argv[2]=="E":
    # Hypothesis: the existing 30-point exact-name tier is appropriate for a
    # single unambiguous named variable, not every variable token in a broad
    # query. Keep eligibility and whole-query exact-name semantics unchanged.
    # This is an uncorrelated, project-scoped lookup on the existing name index.
    old=new
    new=(
        '        "        - CASE WHEN n.name = ?8 OR (?7 IS NULL AND " BM25_EXACT_VARIABLE\n'
        '        " AND n.name = (SELECT CASE WHEN sum(has_variable) = 1 "\n'
        '        " AND sum(CASE WHEN has_variable = 1 AND has_other = 0 THEN 1 ELSE 0 END) = 1 "\n'
        '        " THEN max(CASE WHEN has_variable = 1 THEN name END) END FROM ("\n'
        '        " SELECT candidate.name AS name, max(candidate.label = \'Variable\') AS has_variable, "\n'
        '        " max(candidate.label <> \'Variable\') AS has_other "\n'
        '        " FROM json_each(?12) AS tokens CROSS JOIN nodes AS candidate INDEXED BY idx_nodes_name "\n'
        '        " WHERE candidate.project = ?2 AND candidate.name = tokens.value "\n'
        '        " AND candidate.label NOT IN (\'File\',\'Folder\',\'Project\') "\n'
        '        " GROUP BY candidate.name))) THEN 30.0 "'
    )
    assert s.count(old)==1
    s=s.replace(old,new)
else:
    assert sys.argv[2]=="C"
p.write_text(s)
