"""Execute one reviewed, frozen D1-D5 cohort through the existing Harbor Runner.

Harbor owns trial scheduling, the task pod and native agent execution. This
driver only orders single-trial jobs and preserves evidence on the run PVC.
It never grades answers, resets credentials or retries a failed trial.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tomllib


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def read_json(path):
    return json.loads(path.read_bytes())


def sha(data):
    return hashlib.sha256(data).hexdigest()


def verified_bytes(path, expected):
    data = path.read_bytes()
    require(sha(data) == expected, "FROZEN_INPUT_HASH_MISMATCH")
    return data


NATIVE_ANSWER_SOURCE = "native-atif-v1"
NATIVE_VERIFIER = r'''
#!/usr/bin/env bash
set -euo pipefail
root=/workspace/trpc
status=0
[[ "$(git --no-optional-locks -C "$root" rev-parse --show-toplevel)" == "$root" ]] || status=1
[[ "$(git --no-optional-locks -C "$root" rev-parse HEAD)" == "05ad118fd697c28a596690cb6b071b6d5cb6dbd5" ]] || status=1
[[ "$(git --no-optional-locks -C "$root" rev-parse 'HEAD^{tree}')" == "ad7627ec2208b0d37965e53c6fba996fe520ef2c" ]] || status=1
worktree_status="$(git --no-optional-locks -C "$root" status --porcelain=v1 --untracked-files=all)" || status=1
[[ -z "$worktree_status" ]] || status=1
mkdir -p /logs/verifier
if [[ "$status" == 0 ]]; then
    printf '{"artifact_integrity":1}\n' > /logs/verifier/reward.json
else
    printf '{"artifact_integrity":0}\n' > /logs/verifier/reward.json
fi
'''.lstrip('\n')

def answer_source(run):
    source = run.get("answerSource", "legacy-verifier-file")
    require(source in ("legacy-verifier-file", NATIVE_ANSWER_SOURCE), "ANSWER_SOURCE_INVALID")
    return source


TOOL_SEARCH_MODE = "eager-core-manifest"


def tool_search_mode(run):
    # Old manifests belong to their immutable Runner and driver. Never apply
    # a new Runner default to a historical control silently.
    mode = run.get("toolSearchMode")
    require(mode in ("off", TOOL_SEARCH_MODE, "selective-cbm", "cbm-primary", "graph-primary", "bounded-primary"), "TOOL_SEARCH_MODE_INVALID")
    return mode


def validate_publication(run, runner, task):
    """Both immutable images must originate from the same exact CBM/ACE build."""
    cbm = run["nativeCbm"]
    digest = runner.get("nativeBinarySha256")
    revision = runner.get("codebaseMemorySourceCommit")
    require(isinstance(digest, str) and re.fullmatch(r"[a-f0-9]{64}", digest)
            and isinstance(revision, str) and re.fullmatch(r"[a-f0-9]{40}", revision)
            and runner.get("aceSourceCommit") == task.get("aceSourceCommit") == run["runnerSourceCommit"]
            and runner.get("codebaseMemoryVersion") == task.get("codebaseMemoryVersion") == cbm["version"]
            and digest == task.get("nativeBinarySha256") == cbm["binary_sha256"]
            and revision == task.get("codebaseMemorySourceCommit") == run["nativeCbmSourceCommit"]
            and run["runnerImage"] == "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@" + str(runner.get("manifestDigest"))
            and task.get("imageRepository") == "ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task"
            and run["taskImage"] == task["imageRepository"] + "@" + str(task.get("manifestDigest"))
            and all(re.fullmatch(r"sha256:[a-f0-9]{64}", str(m.get("manifestDigest")))
                    for m in (runner, task))
            and task.get("taskSourceRepository") == "https://github.com/trpc/trpc.git"
            and task.get("taskSourceRevision") == run["taskSourceRevision"]
            and task.get("taskSourceTree") == run["taskSourceTree"],
            "PUBLICATION_IDENTITY_INVALID")


def task_instruction(question, source):
    suffix = ("Do not modify the tRPC checkout." if source == NATIVE_ANSWER_SOURCE else
              "Save the same answer as plain text in /tmp/ace-cbm-answer.md. Do not modify the tRPC checkout.")
    return question["prompt"] + "\n\n" + question["runInstruction"] + "\n\n" + suffix + "\n"


def diagnostic_pair(run):
    """Optional explicit diagnostic selection; absence means full frozen cohort."""
    if "diagnosticPair" not in run:
        return None
    pair = run["diagnosticPair"]
    require(isinstance(pair, dict) and set(pair) == {"taskId", "repetitionIndex"}
            and pair["taskId"] in ("D1", "D2", "D3", "D4", "D5")
            and type(pair["repetitionIndex"]) is int and 1 <= pair["repetitionIndex"] <= 3,
            "DIAGNOSTIC_PAIR_INVALID")
    return pair


def prepare(input_dir, work, output):
    """Validate immutable inputs before starting any trial."""
    run = read_json(input_dir / "run-manifest.json")
    require(run.get("purpose") == "harbor-native-cbm-medium-cohort"
            and run.get("model") == "openai-codex/gpt-6-luna"
            and run.get("reasoningEffort") == "medium", "RUN_IDENTITY_INVALID")
    source = answer_source(run)
    diagnostic_pair(run)
    search_mode = tool_search_mode(run)
    runner = json.loads(verified_bytes(input_dir / "runner-inputs.json", run["runnerInputsSha256"]))
    task_image = json.loads(verified_bytes(input_dir / "task-image-inputs.json", run["taskImageInputsSha256"]))
    validate_publication(run, runner, task_image)
    prereg = json.loads(verified_bytes(input_dir / "preregistration.json", run["preregistrationSha256"]))
    questions = json.loads(verified_bytes(input_dir / "questions.json", prereg["questionManifest"]["sha256"]))
    tasks = json.loads(verified_bytes(input_dir / "task-manifest.json", run["taskManifestSha256"]))
    order = json.loads(verified_bytes(input_dir / "order.json", run["orderSha256"]))
    require(prereg["model"] == "gpt-6-luna" and prereg["reasoningEffort"] == "medium"
            and prereg["repository"]["commit"] == run["taskSourceRevision"]
            and prereg["repository"]["tree"] == run["taskSourceTree"]
            and prereg["repository"]["archiveSha256"] == run["taskSourceArchiveSha256"]
            and tasks["selection"] == "main" and tasks["holdout"] == []
            and tasks["repetitions"] == 3 and tasks["dataset"]["id"] == "upstream/codebase-memory-typescript"
            and tasks["dataset"]["rawSha256"] == prereg["questionManifest"]["sha256"]
            and tasks["dataset"]["revision"] == questions["attribution"]["sourceCommit"],
            "COHORT_IDENTITY_INVALID")
    expected = [(pair["taskId"], pair["repetitionIndex"], arm)
                for pair in prereg["trialOrder"] for arm in pair["armOrder"]]
    require(len(expected) == 30 and len(set(expected)) == 30
            and set(expected) == {(f"D{q}", r, arm) for q in range(1, 6)
                                  for r in range(1, 4) for arm in ("native", "ace_optional")},
            "COHORT_ORDER_INVALID")
    task_paths = {(t["baseTaskId"], t["repetitionIndex"]): t["taskPath"] for t in tasks["tasks"]}
    require(len(tasks["tasks"]) == len(task_paths) == 15
            and all(path == f"tasks/{q}/r{r}" for (q, r), path in task_paths.items()),
            "TASK_PATH_INVALID")
    require(isinstance(order, list) and len(order) == len(expected), "ORDER_COUNT_INVALID")
    files = set()
    for path in task_paths.values():
        files.update(f"{path}/{name}" for name in ("instruction.md", "task.toml", "tests/test.sh"))
    for i, (row, identity) in enumerate(zip(order, expected), 1):
        q, repeat, arm = identity
        name = f"cbm-medium-{i:02d}-{q.lower()}-r{repeat}-{'cbm' if arm == 'ace_optional' else 'native'}"
        require((row["taskId"], row["repetitionIndex"], row["arm"]) == identity
                and row["sequence"] == i and row["jobName"] == name
                and row["path"] == f"jobs/{name}.json", "ORDER_ROW_INVALID")
        files.add(row["path"])
    archive = input_dir / "task.tar"
    archive_bytes = verified_bytes(archive, run["taskArchiveSha256"])
    require(all(not (work / name).exists() and not (work / name).is_symlink() for name in ("tasks", "jobs")),
            "WORKSPACE_NOT_FRESH")
    # The reviewed archive contains only small regular files at known paths.
    with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:") as tar:
        members = tar.getmembers()
        require(len(members) == len(files) and {m.name for m in members} == files
                and all(m.isfile() and m.mode in (0o644, 0o755) and 0 < m.size <= 262144 for m in members)
                and sum(m.size for m in members) <= 1048576, "TASK_ARCHIVE_INVALID")
        tar.extractall(work, filter="data")
    question_map = {q["id"]: q for q in questions["questions"]}
    for task in tasks["tasks"]:
        q = task["baseTaskId"]
        root = work / task["taskPath"]
        question = question_map[q]
        require((root / "instruction.md").read_text() == task_instruction(question, source), "QUESTION_BYTES_MISMATCH")
        if source == NATIVE_ANSWER_SOURCE:
            require((root / "tests/test.sh").read_text() == NATIVE_VERIFIER, "NATIVE_VERIFIER_MISMATCH")
        entries = []
        for name in ("instruction.md", "task.toml", "tests/test.sh"):
            path = root / name
            data = path.read_bytes()
            entries.append({"path": name, "mode": stat.S_IMODE(path.stat().st_mode),
                            "sha256": sha(data), "sizeBytes": len(data)})
        digest = sha((json.dumps({"schemaVersion": 1, "taskId": q,
                                  "sourceRevision": run["taskSourceRevision"], "entries": entries},
                                 sort_keys=True, separators=(",", ":")) + "\n").encode())
        require(task["sourceRevision"] == run["taskSourceRevision"]
                and task["sourceDigest"] == run["taskSourceArchiveSha256"]
                and task["taskDigest"] == digest, "TASK_DIGEST_MISMATCH")
    shared = None
    expected_kwargs = {"version", "reasoning_effort", "bifrost_endpoint_sha256",
                       "ace_context_enabled", "ace_workspace_root", "ace_allowed_roots", "cbm_native",
                       "tool_search_mode"}
    for row in order:
        cfg = json.loads(verified_bytes(work / row["path"], row["sha256"]))
        q, r, arm = row["taskId"], row["repetitionIndex"], row["arm"]
        task = task_paths[q, r]
        agent = cfg["agents"][0]
        kwargs = agent["kwargs"]
        cbm = kwargs["cbm_native"]
        env = cfg["environment"]
        require(set(cfg) == {"job_name", "jobs_dir", "tasks", "agents", "n_attempts",
                             "n_concurrent_trials", "skip_credential_checks", "environment", "quiet"}
                and set(agent) == {"import_path", "model_name", "kwargs"}
                and set(kwargs) == expected_kwargs
                and kwargs["tool_search_mode"] == search_mode
                and set(env) == {"type", "force_build", "delete", "kwargs"}
                and set(env["kwargs"]) == {"namespace", "image_mode", "image_builder", "image_pull_policy",
                                            "compose_strategy", "service_account", "automount_service_account_token", "pod_labels"}
                and cfg["quiet"] is False
                and kwargs["ace_workspace_root"] == kwargs["ace_allowed_roots"] == "/workspace/trpc"
                and env["kwargs"]["image_pull_policy"] == "IfNotPresent"
                and cfg["job_name"] == row["jobName"] and cfg["jobs_dir"] == str(output / "jobs")
                and cfg["tasks"] == [{"path": str(work / task)}] and len(cfg["agents"]) == 1
                and type(cfg["n_attempts"]) is int and type(cfg["n_concurrent_trials"]) is int
                and cfg["n_attempts"] == cfg["n_concurrent_trials"] == 1
                and cfg["skip_credential_checks"] is True
                and agent["import_path"] == "scripts.harbor_hermes_codex_oauth:HermesCodexOAuth"
                and agent["model_name"] == run["model"] and kwargs["reasoning_effort"] == "medium"
                and kwargs["version"] == "v0.22.4" and kwargs["ace_context_enabled"] is False
                and kwargs["bifrost_endpoint_sha256"] == run["gatewayEndpointSha256"]
                and env["type"] == "kubernetes" and env["delete"] is True and env["force_build"] is False
                and env["kwargs"]["namespace"] == run["taskNamespace"]
                and env["kwargs"]["image_mode"] == "prebuilt" and env["kwargs"]["image_builder"] == "none"
                and env["kwargs"]["automount_service_account_token"] is False
                and env["kwargs"]["service_account"] == "ace-harbor-task"
                and env["kwargs"]["compose_strategy"] == "pods"
                and env["kwargs"]["pod_labels"] == {"ace-harbor-run": run["taskNamespace"]}
                and cbm["enabled"] is (arm == "ace_optional"), "JOB_IDENTITY_INVALID")
        require(cbm == (run["nativeCbm"] if arm == "ace_optional" else {"enabled": False}), "TREATMENT_INVALID")
        parity = {**cfg, "job_name": None, "tasks": None,
                  "agents": [{**agent, "kwargs": {**kwargs, "cbm_native": None}}]}
        require(shared is None or parity == shared, "ARM_CONFIG_PARITY_INVALID")
        shared = parity
        task_toml = tomllib.loads((work / task / "task.toml").read_text())
        require(task_toml["task"]["name"] == "chris-madsen/hybrid-rag-cbm__" + q.lower()
                and task_toml["environment"]["docker_image"] == run["taskImage"], "TASK_IMAGE_INVALID")
    return order


def artifact_bytes(root, path, limit=64 * 1024 * 1024):
    # Harbor downloads verifier files from the task pod. Never follow links
    # or open special files from those retained artifacts.
    try:
        relative = path.relative_to(root)
        parent = root
        for part in relative.parts[:-1]:
            parent = parent / part
            require(stat.S_ISDIR(parent.lstat().st_mode), "UNSAFE_ARTIFACT")
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor, "rb") as stream:
            before = os.fstat(stream.fileno())
            require(stat.S_ISREG(before.st_mode) and 0 < before.st_size <= limit, "UNSAFE_ARTIFACT")
            data = stream.read(before.st_size + 1)
            after = os.fstat(stream.fileno())
            require(len(data) == before.st_size
                    and before.st_mtime_ns == after.st_mtime_ns
                    and before.st_ctime_ns == after.st_ctime_ns
                    and before.st_size == after.st_size, "UNSAFE_ARTIFACT")
            return data
    except OSError:
        raise ValueError("UNSAFE_ARTIFACT") from None


def native_final_answer(trajectory_raw, session_raw):
    """Use the last native agent turn, not an earlier draft or a tool result."""
    trajectory = json.loads(trajectory_raw)
    session = json.loads(session_raw)
    require(trajectory.get("schema_version") == "ATIF-v1.2"
            and trajectory.get("steps") and session.get("messages"), "NATIVE_ANSWER_MISSING")
    step = trajectory["steps"][-1]
    message = session["messages"][-1]
    answer = step.get("message")
    require(step.get("source") == "agent" and step.get("tool_calls") in (None, [])
            and step.get("observation") is None and message.get("role") == "assistant"
            and message.get("tool_calls") in (None, []) and isinstance(answer, str)
            and answer.strip() and answer == message.get("content"), "NATIVE_ANSWER_MISMATCH")
    raw = answer.encode("utf-8")
    require(len(raw) <= 262144, "NATIVE_ANSWER_TOO_LARGE")
    return raw


def native_reported_usage(session_raw, input_tokens, output_tokens, scope_raw=None, *,
                          require_scope=False):
    """Expose only evidence-complete native usage, without guessing tip-only cost.

    Legacy verifier-file cohorts can retain their historical tip-only report.
    A native-ATIF run, however, requires the pinned persisted SessionDB
    lineage artifact: absence is UNKNOWN, not permission to count just its tip.
    """
    unknown = {"status": "UNKNOWN"}
    if require_scope and scope_raw is None:
        return unknown
    try:
        session = json.loads(session_raw)
    except (ValueError, UnicodeError, RecursionError):
        return unknown
    if not isinstance(session, dict):
        return unknown
    scope = None
    if scope_raw is not None:
        from scripts.harbor_native_usage import validate_native_usage
        try:
            scope = json.loads(scope_raw)
            counters = validate_native_usage(session_raw, scope)
        except (ValueError, TypeError, KeyError, RecursionError):
            return unknown
        # The native tool counter represents the current transcript, not
        # necessarily every historical execution across compression segments.
        session = {**counters, "tool_call_count": session.get("tool_call_count")
                   if len(scope["segments"]) == 1 else None}
    uncached, read, write, output = (
        session.get(key) for key in
        ("input_tokens", "cache_read_tokens", "cache_write_tokens", "output_tokens"))
    if (not all(type(n) is int and n >= 0 for n in (uncached, read, write, output))
            or uncached + read + write != input_tokens or output != output_tokens):
        return unknown

    def optional_count(key):
        value = session.get(key)
        return value if type(value) is int and value >= 0 else "UNKNOWN"

    return {"status": "REPORTED", "uncachedInputTokens": uncached,
            "cacheReadTokens": read, "cacheWriteTokens": write,
            "logicalModelCalls": optional_count("api_call_count"),
            "toolCalls": optional_count("tool_call_count"),
            "reasoningTokens": optional_count("reasoning_tokens"),
            **({"scope": scope["scope"], "segmentCount": len(scope["segments"]),
                "usageScopeSha256": sha(scope_raw),
                "auxiliaryByTask": scope["auxiliaryByTask"]} if scope is not None else {})}


def inspect_trial(row, config, output, source="legacy-verifier-file"):
    directory = output / "jobs" / row["jobName"]
    aggregate_raw = artifact_bytes(output, directory / "result.json")
    aggregate = json.loads(aggregate_raw)
    trials = list(directory.glob("*/result.json"))
    require(aggregate["n_total_trials"] == 1 and len(trials) == 1, "TRIAL_COUNT_INVALID")
    path = trials[0]
    raw = artifact_bytes(output, path)
    result = json.loads(raw)
    expected_path = config["tasks"][0]["path"]
    require(result["config"]["task"]["path"] == expected_path
            and result["config"]["agent"]["import_path"] == config["agents"][0]["import_path"]
            and result["task_id"]["path"] == expected_path
            and result["config"]["agent"]["model_name"] == config["agents"][0]["model_name"]
            and result["config"]["agent"]["kwargs"] == config["agents"][0]["kwargs"]
            and result["config"]["environment"]["kwargs"]["namespace"] == config["environment"]["kwargs"]["namespace"],
            "TRIAL_RESULT_BINDING_INVALID")
    require("exception_info" in result and result["exception_info"] is None, "TRIAL_EXCEPTION")
    require(result["reward_valid"] is True
            and result["verifier_result"]["rewards"].get("artifact_integrity") == 1,
            "ARTIFACT_INTEGRITY_FAILED")
    session = path.parent / "agent" / "hermes-session.jsonl"
    session_raw = artifact_bytes(output, session)
    scope_path = session.with_name("hermes-main-usage.json")
    scope_raw = (artifact_bytes(output, scope_path, 262144)
                 if scope_path.exists() or scope_path.is_symlink() else None)
    answer_evidence = {}
    if source == NATIVE_ANSWER_SOURCE:
        trajectory_raw = artifact_bytes(output, path.parent / "agent" / "trajectory.json")
        answer_raw = native_final_answer(trajectory_raw, session_raw)
        answer_evidence = {"trajectorySha256": sha(trajectory_raw)}
    else:
        answer_raw = artifact_bytes(output, path.parent / "verifier" / "answer.md", 262144)
    activation = path.parent / "agent" / "cbm-native-activation.json"
    if row["arm"] == "ace_optional":
        evidence = json.loads(artifact_bytes(output, activation, 262144))
        treatment = config["agents"][0]["kwargs"]["cbm_native"]
        require(evidence["status"] == "READY" and evidence["binarySha256"] == treatment["binary_sha256"]
                and evidence["sourceCommit"] == treatment["source_commit"]
                and evidence["projectName"] == treatment["project_name"], "CBM_ACTIVATION_MISMATCH")
    else:
        require(not activation.exists() and not activation.is_symlink(), "BASELINE_CBM_CONTAMINATION")
    usage = result.get("agent_result") or {}
    input_tokens, output_tokens = usage.get("n_input_tokens"), usage.get("n_output_tokens")
    require(type(input_tokens) is int and input_tokens > 0
            and type(output_tokens) is int and output_tokens >= 0, "REPORTED_USAGE_UNKNOWN")
    # The ATIF Runner's persisted root/delegate ancestry is required before
    # nativeReportedUsage may be labeled REPORTED; a missing sidecar never
    # licenses a smaller tip-only count. Historical file-verifier mode differs.
    return {"jobName": row["jobName"], "taskId": row["taskId"], "repetitionIndex": row["repetitionIndex"],
            "arm": row["arm"], "trialPath": str(path.relative_to(output)),
            "resultSha256": sha(raw), "aggregateSha256": sha(aggregate_raw),
            "answerSha256": sha(answer_raw), "sessionSha256": sha(session_raw), **answer_evidence,
            "reportedInputTokens": input_tokens,
            "reportedOutputTokens": output_tokens,
            "nativeReportedUsage": native_reported_usage(
                session_raw, input_tokens, output_tokens, scope_raw,
                require_scope=(source == NATIVE_ANSWER_SOURCE)),
            "quality": "UNKNOWN",
            "physicalProviderUsage": "UNKNOWN"}


def quiesce_trial_gateway(profile, executable="/opt/hermes/bin/hermes"):
    """Stop the *current private profile's* unmanaged gateway before deleting it.

    Without this, an idle gateway can retain Hermes' host-wide singleton lock
    after the serial Driver deletes its profile: the next fresh trial fails
    before model dispatch with EX_TEMPFAIL(75), even after a retry. Never stop
    another profile, kill by PID, or suppress a failed lifecycle command.
    """
    info = profile.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()
            and stat.S_IMODE(info.st_mode) == 0o700, "PROFILE_NOT_OWNED")
    env = dict(os.environ)
    env["HERMES_HOME"] = str(profile)
    try:
        command = subprocess.run([executable, "gateway", "stop", "--interrupt"],
                                 env=env, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                 timeout=35, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise ValueError("GATEWAY_SHUTDOWN_FAILED") from None
    # Never persist CLI output: lifecycle logs may include credential paths.
    require(command.returncode == 0, "GATEWAY_SHUTDOWN_FAILED")


def clean_trial_profile(profile):
    """Only remove the fresh, run-owned tmpfs profile after native export/CAS cleanup."""
    info = profile.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()
            and stat.S_IMODE(info.st_mode) == 0o700, "PROFILE_NOT_OWNED")
    require(not (profile / "auth.json").exists() and not (profile / "auth.json").is_symlink()
            and not (profile / "gateway-workspace-key").exists()
            and not (profile / "gateway-workspace-key").is_symlink(), "PROFILE_CREDENTIAL_CLEANUP_INCOMPLETE")
    require(not (profile.parent / "task.sock").exists() and not (profile.parent / "task.sock").is_symlink(),
            "BROKER_CLEANUP_INCOMPLETE")
    shutil.rmtree(profile)


def execute(input_dir, work, output, profile=Path("/run/ace/hermes"), harbor="/opt/harbor/bin/harbor"):
    os.umask(0o077)
    progress_path = output / "cohort-progress.json"
    require(not progress_path.exists() and not (output / "jobs").exists()
            and not profile.exists() and not profile.is_symlink(), "RUN_NOT_FRESH")
    logs = output / "cohort-logs"
    logs.mkdir(mode=0o700, exist_ok=False)
    progress = {"schemaVersion": 1, "status": "STARTED", "plannedTrials": 30,
                "attempted": [], "completed": [], "physicalProviderUsage": "UNKNOWN",
                "quality": "UNKNOWN", "fiveXClaimAllowed": False}

    def save():
        temporary = progress_path.with_suffix(".tmp")
        temporary.write_text(json.dumps(progress, indent=2) + "\n")
        os.replace(temporary, progress_path)

    save()
    try:
        run = read_json(input_dir / "run-manifest.json")
        require(run.get("status") != "NOT_AUTHORIZED_FOR_LIVE_EXECUTION", "OFFLINE_CANDIDATE")
        source = answer_source(run)
        pair = diagnostic_pair(run)
        if pair is not None:
            progress.update(plannedTrials=2, diagnosticPair=pair)
            save()
        # Validate all thirty frozen jobs, exact task bytes, publication identity,
        # and both-arm parity before selecting the requested diagnostic pair.
        order = prepare(input_dir, work, output)
        if pair is not None:
            order = [row for row in order if row["taskId"] == pair["taskId"]
                     and row["repetitionIndex"] == pair["repetitionIndex"]]
            require(len(order) == 2 and {row["arm"] for row in order} == {"native", "ace_optional"},
                    "DIAGNOSTIC_PAIR_INVALID")
        for row in order:
            cfg_path = work / row["path"]
            cfg = read_json(cfg_path)
            require(not profile.exists() and not profile.is_symlink(), "PROFILE_NOT_FRESH")
            progress["attempted"].append(row["jobName"])
            save()
            print("Starting", row["jobName"], flush=True)
            with (logs / (row["jobName"] + ".log")).open("xb") as log:
                result = subprocess.run([harbor, "run", "--config", str(cfg_path)], cwd=work,
                                        stdout=log, stderr=subprocess.STDOUT, check=False)
            require(result.returncode == 0, "HARBOR_EXIT_NONZERO")
            progress["completed"].append(inspect_trial(row, cfg, output, source))
            save()  # Preserve the completed result even if the gateway cannot shut down.
            quiesce_trial_gateway(profile)
            clean_trial_profile(profile)
            save()
        if pair is not None:
            # Keep raw trial evidence in progress; never emit full-cohort indexes
            # that could accidentally be admitted by the confirmatory collector.
            progress["status"] = "COMPLETE_DIAGNOSTIC_REPORTED_ONLY"
            save()
            return 0
        for arm, name in (("native", "native-results.json"), ("ace_optional", "ace-results.json")):
            index = {"schemaVersion": 2 if source == NATIVE_ANSWER_SOURCE else 1,
                     "kind": "harbor-serial-job-results", "arm": arm,
                     "results": [{"path": f"jobs/{row['jobName']}/result.json", "sha256": row["aggregateSha256"],
                                  "trialPath": row["trialPath"], "trialSha256": row["resultSha256"],
                                  "answerSha256": row["answerSha256"], "sessionSha256": row["sessionSha256"],
                                  **({"trajectorySha256": row["trajectorySha256"]}
                                     if source == NATIVE_ANSWER_SOURCE else {})}
                                 for row in progress["completed"] if row["arm"] == arm]}
            require(len(index["results"]) == 15, "COHORT_ORDER_INVALID")
            with (output / name).open("x", encoding="utf-8") as file:
                file.write(json.dumps(index, indent=2) + "\n")
        progress["status"] = "COMPLETE_REPORTED_ONLY"
        save()
        return 0
    except Exception as error:
        # Never surface native exceptions or raw provider output in job logs.
        reason = str(error) if type(error) is ValueError and re.fullmatch(r"[A-Z_]{1,80}", str(error)) else "COHORT_EXECUTION_ERROR"
        progress["status"] = "STOPPED"
        progress["reason"] = reason
        save()
        print("Stopped:", reason, flush=True)
        return 2


if __name__ == "__main__":
    sys.exit(execute(Path("/input"), Path("/work"), Path("/output")))
