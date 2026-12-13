"""Package an existing frozen medium cohort for the normal Harbor GitOps queue.

This is the materialization step, not a second scheduler. It creates a new run
directory and leaves the queue untouched. The published Runner invokes the
existing serial driver. The original candidate and previous runs stay intact.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tomllib


ROOT = Path(__file__).resolve().parents[1]
RUNS = ROOT / "infra/k8s/harbor-sandbox/runs"
TEMPLATE = RUNS / "trpc-image-smoke-20261210-r31-live-d1"
DRIVER = ROOT / "scripts/run_harbor_cbm_cohort.py"


def encode(value):
    return (json.dumps(value, indent=2) + "\n").encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def package(candidate, output, runner_image, runner_source, publication, *,
            runner_inputs, task_inputs, native_answer=True, tool_search_mode="off", diagnostic=None):
    if tool_search_mode not in ("off", "eager-core-manifest", "selective-cbm", "cbm-primary", "graph-primary", "bounded-primary"):
        raise ValueError("Unsupported matched benchmark tool search mode")
    run_id = output.name
    if not re.fullmatch(r"cbm-medium-[a-z0-9-]{1,34}", run_id):
        raise ValueError("Use a unique cbm-medium-* run directory")
    if not re.fullmatch(r"ghcr\.io/chris-madsen/hybrid-rag-harbor-runner@sha256:[a-f0-9]{64}", runner_image):
        raise ValueError("Use the published immutable Runner image")
    if not re.fullmatch(r"[a-f0-9]{40}", runner_source):
        raise ValueError("Use the exact published Runner source commit")
    old = json.loads((TEMPLATE / "run-manifest.json").read_bytes())
    original = json.loads((candidate / "run-manifest.json").read_bytes())
    if "toolSearchMode" in original:
        raise ValueError("Use the original candidate, not an already modified tool search run")
    if __package__:
        from .run_harbor_cbm_cohort import NATIVE_ANSWER_SOURCE, NATIVE_VERIFIER, task_instruction, validate_publication, diagnostic_pair
    else:
        from run_harbor_cbm_cohort import NATIVE_ANSWER_SOURCE, NATIVE_VERIFIER, task_instruction, validate_publication, diagnostic_pair
    pair = diagnostic_pair({"diagnosticPair": diagnostic}) if diagnostic is not None else None
    if "diagnosticPair" in original:
        raise ValueError("Use the original full frozen candidate")
    runner_raw = runner_inputs.read_bytes()
    task_image_raw = task_inputs.read_bytes()
    runner_metadata, task_metadata = json.loads(runner_raw), json.loads(task_image_raw)
    image = str(task_metadata.get("imageRepository")) + "@" + str(task_metadata.get("manifestDigest"))
    native_cbm = {**original["nativeCbm"], "version": runner_metadata.get("codebaseMemoryVersion"),
                  "binary_sha256": runner_metadata.get("nativeBinarySha256")}
    publication_identity = {
        "runnerSourceCommit": runner_source, "runnerImage": runner_image,
        "taskImage": image, "nativeCbm": native_cbm,
        "nativeCbmSourceCommit": runner_metadata.get("codebaseMemorySourceCommit"),
        "taskSourceRevision": original["taskSourceRevision"], "taskSourceTree": original["taskSourceTree"],
    }
    validate_publication(publication_identity, runner_metadata, task_metadata)
    namespace = "ace-harbor-" + run_id
    release = "ace-harbor-run-" + run_id
    configmap = "ace-harbor-input-" + run_id
    claim = "ace-harbor-output-" + digest(run_id.encode())[:16]
    if max(map(len, (namespace, release, configmap))) > 63:
        raise ValueError("Run resource name too long")
    # The archived paths are Runner paths (/work), not the host's paths.
    # Keep task bytes untouched and validate the resulting package in the Runner.
    order_bytes = (candidate / "order.json").read_bytes()
    archive_bytes = (candidate / "task.tar").read_bytes()
    if digest(order_bytes) != original["orderSha256"] or digest(archive_bytes) != original["taskArchiveSha256"]:
        raise ValueError("Frozen candidate input changed")
    rows = json.loads(order_bytes)
    files = {}
    with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:") as tar:
        for member in tar.getmembers():
            if not member.isfile() or member.name in files:
                raise ValueError("Expected distinct regular files in the frozen archive")
            files[member.name] = (tar.extractfile(member).read(), member.mode)
    for row in rows:
        raw, mode = files[row["path"]]
        if digest(raw) != row["sha256"]:
            raise ValueError("Frozen job changed")
        config = json.loads(raw)
        agent_kwargs = config["agents"][0]["kwargs"]
        # The frozen candidate predates the pinned Hermes v0.22.4 Runner.
        agent_kwargs["version"] = "v0.22.4"
        if "tool_search_mode" in agent_kwargs:
            raise ValueError("Original candidate already changes the tool search mode")
        agent_kwargs["tool_search_mode"] = tool_search_mode
        expected_cbm = original["nativeCbm"] if row["arm"] == "ace_optional" else {"enabled": False}
        if agent_kwargs["cbm_native"] != expected_cbm:
            raise ValueError("Frozen CBM treatment changed")
        if row["arm"] == "ace_optional":
            agent_kwargs["cbm_native"] = native_cbm
        kwargs = config["environment"]["kwargs"]
        kwargs["namespace"] = namespace
        kwargs["pod_labels"]["ace-harbor-run"] = namespace
        raw = encode(config)
        row["sha256"] = digest(raw)
        files[row["path"]] = (raw, mode)
    task_manifest_bytes = (candidate / "task-manifest.json").read_bytes()
    prereg_bytes = (candidate / "preregistration.json").read_bytes()
    questions_bytes = (candidate / "questions.json").read_bytes()
    if (digest(task_manifest_bytes) != original["taskManifestSha256"]
            or digest(prereg_bytes) != original["preregistrationSha256"]
            or digest(questions_bytes) != json.loads(prereg_bytes)["questionManifest"]["sha256"]):
        raise ValueError("Frozen task or question manifest changed")
    tasks = json.loads(task_manifest_bytes)
    questions = {q["id"]: q for q in json.loads(questions_bytes)["questions"]}
    for task in tasks["tasks"]:
        q, path = task["baseTaskId"], task["taskPath"]
        names = ("instruction.md", "task.toml", "tests/test.sh")

        def task_digest():
            entries = [{"path": name, "mode": files[f"{path}/{name}"][1],
                        "sha256": digest(files[f"{path}/{name}"][0]),
                        "sizeBytes": len(files[f"{path}/{name}"][0])} for name in names]
            return digest((json.dumps({"schemaVersion": 1, "taskId": q,
                                       "sourceRevision": original["taskSourceRevision"], "entries": entries},
                                      sort_keys=True, separators=(",", ":")) + "\n").encode())

        if task_digest() != task["taskDigest"] or files[f"{path}/instruction.md"][0] != task_instruction(
                questions[q], "legacy-verifier-file").encode():
            raise ValueError("Frozen task changed")
        toml_path = f"{path}/task.toml"
        raw_toml, mode = files[toml_path]
        prior_image = original["taskImage"]
        old_line = f'docker_image = "{prior_image}"'.encode()
        if (tomllib.loads(raw_toml.decode())["environment"]["docker_image"] != prior_image
                or raw_toml.count(old_line) != 1):
            raise ValueError("Frozen task image changed")
        files[toml_path] = (raw_toml.replace(old_line, f'docker_image = "{image}"'.encode()), mode)
        if native_answer:
            files[f"{path}/instruction.md"] = (task_instruction(questions[q], NATIVE_ANSWER_SOURCE).encode(), 0o644)
            files[f"{path}/tests/test.sh"] = (NATIVE_VERIFIER.encode(), 0o755)
        task["taskDigest"] = task_digest()
    task_manifest_bytes = encode(tasks)
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        for name, (raw, mode) in sorted(files.items()):
            member = tarfile.TarInfo(name)
            member.size, member.mode = len(raw), mode
            tar.addfile(member, io.BytesIO(raw))
    source = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    run = {key: value for key, value in original.items()
           if key not in {"status", "questionId", "pairOrder", "executedArm", "taskPath", "jobConfigSha256", "purposeLimit"}}
    run.update(runId=run_id, queueBaseCommit=source, sourceCommit=source,
               runnerImage=runner_image, runnerSourceCommit=runner_source, runnerPublication=publication,
               taskNamespace=namespace, outputClaim=claim, taskArchiveSha256=digest(archive.getvalue()),
               orderSha256=digest(encode(rows)), driverSha256=digest(DRIVER.read_bytes()),
               purposeLimit="15 paired D1-D5 medium comparisons (30 sessions); reported usage and retained answers, independent grading separate")
    if pair is not None:
        run["diagnosticPair"] = pair
        run["purposeLimit"] = (f"Diagnostic pair {pair['taskId']} repetition {pair['repetitionIndex']} only; "
                               "two sessions, not confirmatory cohort evidence")
    run["toolSearchMode"] = tool_search_mode
    run["purposeLimit"] += f"; matched native Tool Search mode: {tool_search_mode}"
    run.update(publication_identity, runnerInputsSha256=digest(runner_raw),
               taskImageInputsSha256=digest(task_image_raw), taskManifestSha256=digest(task_manifest_bytes),
               parentTaskManifestSha256=original["taskManifestSha256"])
    if native_answer:
        run["answerSource"] = NATIVE_ANSWER_SOURCE
    inputs = {name: (candidate / name).read_bytes()
              for name in ("preregistration.json", "questions.json")}
    inputs["task-manifest.json"] = task_manifest_bytes
    inputs["runner-inputs.json"] = runner_raw
    inputs["task-image-inputs.json"] = task_image_raw
    inputs.update({"run-manifest.json": encode(run), "order.json": encode(rows),
                   "run_harbor_cbm_cohort.py": DRIVER.read_bytes()})
    output.mkdir(parents=True, exist_ok=False)
    for name, raw in inputs.items():
        (output / name).write_bytes(raw)
    (output / "task.tar").write_bytes(archive.getvalue())
    pairs = [
        (old["runId"], run_id), (old["taskNamespace"], namespace), (old["outputClaim"], claim),
        (old["runnerImage"], runner_image),
        ("ace-harbor-input-cbm-d1-live-smoke-r31-20261210", configmap),
        ("ace-harbor-run-harbor-d1-cbm-live-smoke-r31-20261210", release),
        ("artifact-reader-r32", "artifact-reader-r" + str(int(digest(run_id.encode())[:16], 16))),
    ]
    for name in ("kustomization.yaml", "task-namespace.yaml", "task-resources.yaml",
                 "task-pull-secret.yaml", "diagnostic-reader.yaml"):
        content = (TEMPLATE / name).read_text()
        for before, after in pairs:
            content = content.replace(before, after)
        if name == "diagnostic-reader.yaml":
            content = re.sub(r"(?m)^(      image: ).+$", r"\g<1>" + runner_image, content)
        (output / name).write_text(content)
    release_text = (TEMPLATE / "run-helmrelease.yaml").read_text()
    for before, after in pairs + [
        (old["sourceCommit"], source),
        (old["taskManifestSha256"], run["taskManifestSha256"]),
        (old["runnerImage"].split("@")[1], runner_image.split("@")[1]),
    ]:
        release_text = release_text.replace(before, after)
    start = release_text.index('            command:')
    end = release_text.index('    persistence:', start)
    release_text = (release_text[:start] +
                    '            command: ["/opt/harbor/bin/python"]\n'
                    '            args: ["/input/run_harbor_cbm_cohort.py"]\n' + release_text[end:])
    (output / "run-helmrelease.yaml").write_text(release_text)
    header = (
        "apiVersion: v1\nkind: ConfigMap\nmetadata:\n"
        f"  name: {configmap}\n  namespace: ace-harbor-trusted\n"
        f"  labels:\n    ace.local/benchmark-run: {run_id}\n"
        f"  annotations:\n    ace.local/task-manifest-sha256: {run['taskManifestSha256']}\n"
        "data:\n"
    )
    for name, raw in inputs.items():
        text = raw.decode("utf-8")
        header += "  " + name + ": |\n" + "".join(("    " + line if line else "") + "\n" for line in text.splitlines())
    header += "binaryData:\n  task.tar: " + base64.b64encode(archive.getvalue()).decode() + "\n"
    (output / "input-configmap.yaml").write_text(header)
    scope = (f"diagnostic {pair['taskId']} repetition {pair['repetitionIndex']} (2 jobs)"
             if pair else "full cohort (30 jobs)")
    (output / "README.md").write_text(
        "# Medium CBM D1-D5 cohort\n\n"
        "Run through the existing trusted Harbor Helm Runner. The serial driver validates "
        f"all frozen inputs, then executes the {scope} and retains answers and usage on the named output PVC. "
        "Diagnostic runs do not emit full-cohort indexes. "
        "This directory is not an active queue entry. No results are claimed.\n"
    )
    print(f"Prepared {output}: 15 frozen task directories, {scope}, queue unchanged.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidate", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--runner-image", required=True)
    parser.add_argument("--runner-source", required=True)
    parser.add_argument("--runner-publication", required=True)
    parser.add_argument("--runner-inputs", required=True, type=Path)
    parser.add_argument("--task-inputs", required=True, type=Path)
    parser.add_argument("--native-answer", action=argparse.BooleanOptionalAction, default=True,
                        help="Use native ATIF answers by default; disable only for an explicit control")
    parser.add_argument("--tool-search-mode", choices=["eager-core-manifest", "selective-cbm", "cbm-primary", "graph-primary", "bounded-primary", "off"],
                        default="off", help="Freeze the matched native Tool Search mode (direct tools by default)")
    parser.add_argument("--diagnostic-task", choices=["D1", "D2", "D3", "D4", "D5"],
                        help="Execute only one preregistered pair; not full-cohort evidence")
    parser.add_argument("--diagnostic-repetition", type=int, choices=[1, 2, 3])
    args = parser.parse_args()
    if (args.diagnostic_task is None) != (args.diagnostic_repetition is None):
        parser.error("Both diagnostic task and repetition are required")
    pair = ({"taskId": args.diagnostic_task, "repetitionIndex": args.diagnostic_repetition}
            if args.diagnostic_task is not None else None)
    package(args.candidate, args.output, args.runner_image, args.runner_source, args.runner_publication,
            runner_inputs=args.runner_inputs, task_inputs=args.task_inputs,
            native_answer=args.native_answer, tool_search_mode=args.tool_search_mode, diagnostic=pair)


if __name__ == "__main__":
    main()
