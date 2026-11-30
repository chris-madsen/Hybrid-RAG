#!/usr/bin/env python3
"""Compile the exact native ranked SQL and test it using local SQLite FTS5."""
import json
import re
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

root = Path(sys.argv[1])
mcp = (root / "src/mcp/mcp.c").read_text()
constants = (root / "src/foundation/constants.h").read_text()
def macro(source, name):
    lines = source.splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith("#define " + name + " "))
    end = start
    while lines[end].rstrip().endswith("\\"):
        end += 1
    return "\n".join(lines[start:end+1])
defs = [macro(mcp, n) for n in ("BM25_WEIGHTS", "BM25_EXACT_VARIABLE", "BM25_UNLABELLED_EXCLUSION")]
defs.extend(macro(constants, n) for n in ("CBM_SQL_TYPE_LIKE_LABELS", "CBM_SQL_RELATION_LABELS"))
search = mcp[mcp.index("static char *bm25_search("):]
start = search.index("    const char *sql =")
end = search.index("\n    sqlite3_stmt *stmt", start)
with tempfile.TemporaryDirectory() as temp:
    c, exe = Path(temp)/"sql.c", Path(temp)/"sql"
    c.write_text("#include <stdio.h>\n" + "\n".join(defs) + "\nint main(void) {\n" + search[start:end] + "\nputs(sql); return 0;\n}\n")
    subprocess.run(["gcc", "-Wall", "-Wextra", "-Werror", str(c), "-o", str(exe)], check=True)
    sql = subprocess.check_output([exe], text=True)
db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE nodes(id INTEGER PRIMARY KEY, project TEXT, label TEXT, name TEXT, qualified_name TEXT, file_path TEXT, properties TEXT DEFAULT '{}',start_line INTEGER DEFAULT 1,end_line INTEGER DEFAULT 1);
CREATE INDEX idx_nodes_name ON nodes(project,name);
CREATE VIRTUAL TABLE nodes_fts USING fts5(name,qualified_name,label,file_path,body);
""")
def add(label, name, qn, path):
    i = db.execute("INSERT INTO nodes(project,label,name,qualified_name,file_path) VALUES ('p',?,?,?,?)", (label,name,qn,path)).lastrowid
    db.execute("INSERT INTO nodes_fts(rowid,name,qualified_name,label,file_path,body) VALUES (?,?,?,?,?,?)", (i,name,qn,label,path,""))
def run(raw, label=None, limit=10, offset=0):
    tokens = re.findall(r"[a-zA-Z0-9_]+", raw)
    fts = " OR ".join(tokens)
    if label:
        fts = f'({fts}) AND label : "{label}"'
    return db.execute(sql, (fts,"p",limit,offset,-1,None,label,raw,None,None,0.0 if label else 1.0,json.dumps(tokens))).fetchall()
def rank(rows, name):
    return next(i for i, r in enumerate(rows) if r[3] == name)
for i in range(2105):
    add("Function", f"crowd{i}", f"p.nativeScaleRefreshMarker.crowd{i}", "src/nativeScaleRefreshMarker/crowd.ts")
for path in ("src/settings.ts", "src/second.ts"):
    add("Variable", "nativeScaleRefreshMarker", f"p.{path}.nativeScaleRefreshMarker", path)
for i in range(12):
    add("Variable", "schema", f"p.example{i}.schema", "examples/example.ts")
    add("Variable", "validation", f"p.example{i}.validation", "examples/validation.ts")
for n in ("parse", "schema", "validate"):
    add("Function", n, "p.core."+n, "core/validation.ts")
add("Function", "_parse", "p.core.parse._parse", "core/parse.ts")
add("Variable", "parse", "p.core.parse.parse", "core/parse.ts")
add("Variable", "parse", "p.classic.parse.parse", "classic/parse.ts")
checks = []
def check(name, condition):
    assert condition, name
    checks.append(name)
q = "Find nativeScaleRefreshMarker in src/settings.ts"
check("saturation named declarations", sum(r[1]=="Variable" and r[2]=="nativeScaleRefreshMarker" for r in run(q,limit=6))==2)
check("stable pagination", run(q,limit=12)==sum([run(q,limit=3,offset=i) for i in range(0,12,3)],[]))
check("broad callable preservation", {"parse","schema","validate"} <= {r[2] for r in run("parse schema validate") if r[1]=="Function"})
check("common word does not displace callable", any(r[1]=="Function" and r[2]=="parse" for r in run("parse validation")))
rows=run("Find _parse in parse.ts")
check("filename stem is not an identifier", rank(rows,"p.core.parse._parse") < rank(rows,"p.core.parse.parse"))
rows=run("Find parse in parse.ts")
check("separate exact name still promoted", rank(rows,"p.core.parse.parse") < rank(rows,"p.core.parse._parse"))
check("quoted identifier still promoted", run("Find "+chr(96)+"parse"+chr(96)+".")[0][1]=="Variable")
check("label scoping", all(r[1]=="Variable" for r in run("parse",label="Variable")))
check("case-sensitive eligibility", not any(r[1]=="Variable" and r[2]=="nativeScaleRefreshMarker" for r in run("NATIVESCALE_REFRESH_MARKER")))
print("SQL_PREFLIGHT_PASS", len(checks), checks, flush=True)
