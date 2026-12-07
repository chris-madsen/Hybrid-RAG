"""Disposable no-egress qualification of integrated #572 helpers, not Harbor E2E."""
import ast
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace

repo = Path(__file__).resolve().parents[1]
upstream = Path(sys.argv[1]).resolve(strict=True)
sys.path.insert(0, str(upstream))
import hermes_yaml as yaml
binary = Path(sys.argv[2]).resolve(strict=True)
assert os.geteuid() != 0
assert Path("/proc/1/comm").read_text().strip() == "runuser"
assert {line.split(":")[0].strip() for line in Path("/proc/net/dev").read_text().splitlines() if ":" in line} == {"lo"}
pin = "5b147ab036d6d19131bff8d20701b5001eab844a"
digest = "77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705"
assert hashlib.sha256(binary.read_bytes()).hexdigest() == digest
git = shutil.which("git")
assert git
python = sys.executable
assert python
def run(args, *, env, cwd=None, input=None, check=True):
    return subprocess.run(list(map(str, args)), env=env, cwd=cwd, input=input,
                          text=True, capture_output=True, check=check, timeout=120)
def hermes(code, args, env, check=True):
    return run([python, "-I", "-B", "-c",
        "import sys; sys.path.insert(0,sys.argv.pop(1)); " + code,
        upstream, *args], env=env, check=check)
with tempfile.TemporaryDirectory(prefix="ace-harbor-native-ci-") as directory:
    root = Path(directory).resolve()
    home, profile, cache, runtime, workspace, discover_cache, discover_runtime = (
        root / name for name in ("home", "profile", "cache", "runtime", "source", "discover-cache", "discover-runtime"))
    for d in (home, profile, cache, runtime, workspace, discover_cache, discover_runtime):
        d.mkdir(mode=0o700)
    env = {"PATH": os.pathsep.join(map(str, (Path(git).parent, Path(python).parent, binary.parent, "/usr/bin", "/bin"))),
        "HOME": str(home), "HERMES_HOME": str(profile), "CBM_CACHE_DIR": str(cache),
        "CBM_RUNTIME_DIR": str(runtime), "CBM_ALLOWED_ROOT": str(workspace),
        "XDG_CACHE_HOME": str(home / ".cache"), "XDG_CONFIG_HOME": str(home / ".config"),
        "XDG_DATA_HOME": str(home / ".local/share"), "XDG_STATE_HOME": str(home / ".local/state"),
        "LANG": "C.UTF-8", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
        "PYTHONDONTWRITEBYTECODE": "1"}
    assert run([git, "-C", upstream, "rev-parse", "HEAD"], env=env).stdout.strip() == pin
    provenance = json.loads(hermes("from hermes_cli.version_info import get_version_info; import json; i=get_version_info(); print(json.dumps({'commit':i.commit,'dirty':i.dirty,'base_version':i.base_version}))", [], env).stdout)
    assert provenance["commit"] == pin and provenance["dirty"] is False, provenance
    print(json.dumps({"actual_hermes_provenance": "PASS", **provenance}), flush=True)
    # Execute exact adapter source program (no Harbor container or transport).
    module = ast.parse((repo / "scripts/harbor_hermes_codex_oauth.py").read_text())
    adapter = next(node for node in module.body if isinstance(node, ast.ClassDef) and node.name == "HermesCodexOAuth")
    guard = next(node for node in adapter.body if isinstance(node, ast.AsyncFunctionDef) and node.name == "_verify_native_gateway_profile")
    program = next(node.value.value for node in guard.body if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name) and node.targets[0].id == "program" and isinstance(node.value, ast.Constant))
    endpoint = "http://127.0.0.1:8765/chatgpt_passthrough/backend-api/codex"
    config_path = profile / "config.yaml"
    # Use the actual adapter YAML generator; the upstream CBM installer is a YAML text editor.
    provider_config = next(node for node in adapter.body if isinstance(node, ast.FunctionDef) and node.name == "_provider_config")
    provider_config.decorator_list = []
    namespace = {"yaml": SimpleNamespace(safe_load=yaml.safe_load, dump=yaml.safe_dump)}
    exec(compile(ast.Module(body=[provider_config], type_ignores=[]), "<adapter provider config>", "exec"), namespace)
    base_yaml = namespace["_provider_config"]('model:\n  default: gpt-5.6-sol\nterminal:\n  backend: local\n', "high", False, endpoint)
    base = yaml.safe_load(base_yaml)
    config_path.write_text(base_yaml)
    route_env = {**env, "ACE_AGENT_GATEWAY_BASE_URL": endpoint, "HERMES_CODEX_BASE_URL": endpoint}
    result = hermes(program, [], route_env, check=False)
    if result.returncode:
        print(result.stderr, file=sys.stderr)
        raise AssertionError("actual native Gateway guard rejected valid fixture")
    for kind in ("profile-env", "config-model", "auxiliary", "fallback", "vision-auto", "vision-missing", "vision-no-endpoint", "vision-api-mode", "auxiliary-key-env"):
        cfg = json.loads(json.dumps(base))
        if kind == "profile-env":
            (profile / ".env").write_text("HERMES_CODEX_BASE_URL=https://invalid.example.invalid\n")
        elif kind == "config-model":
            cfg["model"]["base_url"] = "https://invalid.example.invalid"
        elif kind == "auxiliary":
            cfg["auxiliary"]["compression"] = {"provider": "openrouter"}
        elif kind == "vision-auto":
            cfg["auxiliary"]["vision"]["provider"] = "auto"
        elif kind == "vision-missing":
            del cfg["auxiliary"]["vision"]
        elif kind == "vision-no-endpoint":
            del cfg["auxiliary"]["vision"]["base_url"]
        elif kind == "vision-api-mode":
            cfg["auxiliary"]["vision"]["api_mode"] = "chat_completions"
        elif kind == "auxiliary-key-env":
            cfg["auxiliary"]["compression"] = {"provider": "auto", "key_env": "OTHER_API_KEY"}
        else:
            cfg["fallback_providers"] = [{"provider": "openrouter", "model": "fixture"}]
        config_path.write_text(yaml.safe_dump(cfg))
        result = hermes(program, [], route_env, check=False)
        assert result.returncode != 0 and "RuntimeError" in result.stderr, (kind, result.stderr)
        (profile / ".env").unlink(missing_ok=True)
    config_path.write_text(base_yaml)
    print(json.dumps({"actual_native_gateway_route_guard": "PASS", "negative_cases": 9, "provider_egress": "NOT_RUN"}), flush=True)
    run([git, "init", "-q", workspace], env=env)
    source = workspace / "fixture.py"
    source.write_text("def fixture_original():\n    return 1\n")
    run([git,"add","fixture.py"], env=env, cwd=workspace)
    run([git,"-c","user.name=ACE","-c","user.email=fixture@example.invalid","commit","-qm","fixture"], env=env, cwd=workspace)
    head = run([git,"rev-parse","HEAD"],env=env,cwd=workspace).stdout.strip()
    # Discover native project identity using a separate disposable cache/runtime.
    discovery_env = {**env,"CBM_CACHE_DIR":str(discover_cache),"CBM_RUNTIME_DIR":str(discover_runtime)}
    indexed = json.loads(run([binary,"cli","--quiet","index_repository"],env=discovery_env,cwd=workspace,
        input=json.dumps({"repo_path":str(workspace),"mode":"full"})).stdout)
    assert indexed["status"]=="indexed"
    project = indexed["project"]
    receipt = root / "receipt.json"
    args = [str(repo / "scripts/activate_harbor_native_cbm.py"), "--binary", str(binary),
        "--profile",str(profile),"--cache",str(cache),"--runtime",str(runtime),
        "--workspace-root",str(workspace),"--project-name",project,"--source-commit",head,
        "--representative-symbol","fixture_original","--expected-version","0.12.1",
        "--expected-binary-sha256",digest,"--receipt",str(receipt)]
    launch = "import runpy; sys.argv=sys.argv[1:]; runpy.run_path(sys.argv[0],run_name='__main__')"
    # Bypass only the production error redaction in this synthetic diagnostic,
    # so a failed installer can be distinguished from a fixture mismatch.
    diagnostic_launch = "import runpy; sys.argv=sys.argv[1:]; ns=runpy.run_path(sys.argv[0]); ns['main']()"
    initial=hermes(diagnostic_launch,args,env,check=False)
    assert initial.returncode==0, initial.stderr
    frozen=receipt.read_bytes()
    assert json.loads(frozen)["status"]=="READY"
    source.write_text("def fixture_renamed():\n    return 2\n")
    resumed=hermes(launch,args+["--resume"],env,check=False)
    assert resumed.returncode==0,resumed.stderr
    assert receipt.read_bytes()==frozen
    def search(symbol):
        return json.loads(run([binary,"cli","--quiet","search_graph"],env=env,cwd=workspace,
            input=json.dumps({"project":project,"name_pattern":"^"+symbol+"$","format":"json"})).stdout)
    assert search("fixture_renamed").get("total")==1
    assert search("fixture_original").get("total")==0
    skill=profile/"skills"/"codebase-memory"/"SKILL.md"
    allow=profile/"shell-hooks-allowlist.json"
    saved_skill=skill.read_bytes()
    saved_allow=allow.read_bytes()
    for kind,target in (("missing-skill",skill),("revoked-consent",allow)):
        target.unlink()
        rejected=hermes(launch,args+["--resume"],env,check=False)
        assert rejected.returncode==2 and not target.exists(), (kind,rejected.stderr)
        assert receipt.read_bytes()==frozen
        target.write_bytes(saved_skill if target==skill else saved_allow)
    assert hermes(launch,args+["--resume"],env,check=False).returncode==0
    # Enter the same pinned upstream CLI with the standalone barrier installed.
    # --help exercises parser/entry without model calls or credentials.
    launch_env = {**route_env, "HARBOR_INSTRUCTION": "fixture ; literal $ prompt"}
    launch_program = "import runpy; helper=runpy.run_path(sys.argv[1]); helper['launch_bound_chat'](*sys.argv[2:5],sys.argv[5:])"
    from collections.abc import Mapping
    pin_method = next(node for node in adapter.body if isinstance(node, ast.FunctionDef) and node.name == "_pinned_native_program")
    pin_method.decorator_list = []
    pin_ns = {"Mapping": Mapping, "re": re}
    exec(compile(ast.Module(body=[pin_method], type_ignores=[]), "<adapter pin check>", "exec"), pin_ns)
    artifact_pins = {str(path): hashlib.sha256(path.read_bytes()).hexdigest() for path in
        (binary, repo / "scripts/activate_harbor_native_cbm.py", repo / "integrations/hermes/ace-workspace-routing/native_bootstrap.py")}
    guarded = pin_ns["_pinned_native_program"](artifact_pins, launch_program)
    launch_args = [str(repo / "scripts/activate_harbor_native_cbm.py"),str(binary),str(workspace),project,"--yolo","chat","--help"]
    launched=hermes(guarded,launch_args,launch_env,check=False)
    assert launched.returncode == 0, launched.stderr
    bad_pins = dict(artifact_pins)
    bad_pins[str(binary)] = "0"*64
    rejected = hermes(pin_ns["_pinned_native_program"](bad_pins, launch_program),launch_args,launch_env,check=False)
    assert rejected.returncode != 0 and "Staged native CBM runtime identity changed" in rejected.stderr and "usage:" not in rejected.stdout.lower(), rejected.stderr
    print(json.dumps({"staged_native_runtime_identity":"PASS","mismatched_pin":"REJECTED","provider_egress":"NOT_RUN"}),flush=True)
    assert launched.returncode == 0 and "usage:" in launched.stdout.lower(), (launched.returncode, launched.stderr)
    print(json.dumps({"standalone_harbor_native_cli_entry":"PASS","provider_egress":"NOT_RUN"}),flush=True)
    print(json.dumps({"actual_native_activation_resume":"PASS","dirty_source_refresh":"PASS",
        "missing_skill":"REJECTED","revoked_consent":"REJECTED","immutable_receipt":True,
        "harbor_task_pod":"NOT_RUN","provider_egress":"NOT_RUN"}),flush=True)
