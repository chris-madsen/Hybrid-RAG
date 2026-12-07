"""Temporary no-egress native CBM cost measurement on an actual ACE tree."""
from __future__ import annotations
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

repo = Path(__file__).resolve().parents[1]
binary = Path(sys.argv[1]).resolve(strict=True)
assert os.geteuid() != 0
assert Path("/proc/1/comm").read_text().strip() == "runuser"
assert {line.split(":")[0].strip() for line in Path("/proc/net/dev").read_text().splitlines() if ":" in line} == {"lo"}
git = shutil.which("git")
assert git
python = sys.executable
with tempfile.TemporaryDirectory(prefix="ace-cbm-real-cost-") as directory:
    root = Path(directory).resolve()
    home, cache, runtime, workspace = (root / name for name in ("home", "cache", "runtime", "source"))
    for d in (home, cache, runtime, workspace):
        d.mkdir(mode=0o700)
    env = {"PATH": os.pathsep.join(map(str, (Path(git).parent, Path(python).parent, binary.parent, "/usr/bin", "/bin"))),
        "HOME": str(home), "CBM_CACHE_DIR": str(cache), "CBM_RUNTIME_DIR": str(runtime),
        "CBM_ALLOWED_ROOT": str(workspace), "XDG_CACHE_HOME": str(home / ".cache"),
        "XDG_CONFIG_HOME": str(home / ".config"), "XDG_DATA_HOME": str(home / ".local/share"),
        "XDG_STATE_HOME": str(home / ".local/state"), "LANG": "C.UTF-8",
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"}
    def run(args, cwd=workspace, input=None, timeout=600):
        return subprocess.run(list(map(str, args)), cwd=cwd, env=env, input=input,
                              capture_output=True, check=True, timeout=timeout)
    commit = run([git,"rev-parse","HEAD"], cwd=repo).stdout.decode().strip()
    archive = root / "snapshot.tar"
    with archive.open("wb") as stream:
        subprocess.run([git,"archive","HEAD"], cwd=repo, env=env, stdout=stream, check=True, timeout=120)
    run(["tar","-xf",archive,"-C",workspace])
    archive.unlink()
    marker = workspace / "src" / "ace_native_refresh_cost_fixture.ts"
    marker.write_text("export function aceCostMarkerOriginal(): number { return 1; }\n")
    run([git,"init","-q"])
    run([git,"add","-f","."])
    run([git,"-c","user.name=ACE","-c","user.email=fixture@example.invalid","commit","-qm","snapshot"])
    files = run([git,"ls-files","-z"]).stdout.split(b"\0")
    count = sum(bool(x) for x in files)
    os.environ.clear()
    os.environ.update(env)
    spec = importlib.util.spec_from_file_location("native_bootstrap", repo / "integrations/hermes/ace-workspace-routing/native_bootstrap.py")
    bootstrap = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bootstrap)
    bootstrap.verify_binary(binary)
    run([binary,"daemon","start"], timeout=30)
    def call(tool, args):
        result = run([binary,"cli","--quiet",tool], input=json.dumps(args).encode())
        payload = json.loads(result.stdout)
        assert isinstance(payload,dict) and not payload.get("error") and not payload.get("isError"), tool
        return payload
    start=time.monotonic()
    index=call("index_repository",{"repo_path":str(workspace),"mode":"full"})
    initial=(time.monotonic()-start)*1000
    assert index["status"]=="indexed"
    project=index["project"]
    def graph(symbol):
        payload=call("search_graph",{"project":project,"name_pattern":"^"+symbol+"$","label":"Function","format":"json"})
        assert payload["has_more"] is False and payload["truncated"] is False and payload["returned"]==payload["total"]
        return payload["total"]
    assert graph("aceCostMarkerOriginal")==1
    def refresh():
        start=time.monotonic()
        assert bootstrap.refresh_workspace(binary,workspace,workspace,environment=env)==project
        return round((time.monotonic()-start)*1000,2)
    no_op=[refresh() for _ in range(3)]
    marker.write_text("export function aceCostMarkerRenamed(): number { return 2; }\n")
    edited=refresh()
    assert graph("aceCostMarkerRenamed")==1 and graph("aceCostMarkerOriginal")==0
    unchanged_after=refresh()
    status=call("index_status",{"project":project,"format":"json"})
    assert status["status"]=="ready"
    print(json.dumps({"actual_ace_native_refresh_cost":"PASS","snapshot_commit":commit,
        "tracked_files":count,"initial_full_index_ms":round(initial,2),
        "noop_refresh_ms":no_op,"one_file_rename_refresh_ms":edited,
        "noop_after_edit_ms":unchanged_after,
        "indexed_nodes":status.get("nodes"),"indexed_edges":status.get("edges"),
        "source_symbol_oracle":"PASS","provider_egress":"NOT_RUN"}),flush=True)
