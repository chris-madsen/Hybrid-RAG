#!/usr/bin/env python3
"""Freeze a deterministic SWE-bench Verified subset through Harbor's pinned adapter."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import stat
import subprocess
import sys
from collections.abc import Iterable
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

DATASET_ID = "princeton-nlp/SWE-bench_Verified"
DATASET_REVISION = "c104f840cc67f8b6eec6f759ebc8b2693d585d4a"
HARBOR_REVISION = "33e3a17b639bdb9b34a07f6418a9fe3d68fe7887"
DEFAULT_SEED = "ace-cbm-savings-2026-12-02"
DATASET_SIZE = 500
TASK_COUNT = 10
REPETITIONS = 3
HEX_40 = re.compile(r"^[a-f0-9]{40}$")
OCI_DIGEST = re.compile(r"^sha256:[a-f0-9]{64}$")


def select_task_ids(instance_ids: Iterable[str], *, seed: str, count: int) -> list[str]:
    """Select IDs by stable SHA-256 rank, independent of input row order."""
    ids = list(instance_ids)
    if not isinstance(seed, str) or not seed.strip():
        raise ValueError("selection seed must be non-empty")
    if isinstance(count, bool) or not isinstance(count, int) or count < 1:
        raise ValueError("selection count must be a positive integer")
    if any(not isinstance(instance_id, str) or not instance_id.strip() for instance_id in ids):
        raise ValueError("dataset instance IDs must be non-empty strings")
    if len(set(ids)) != len(ids):
        raise ValueError("dataset instance IDs must be unique")
    if count > len(ids):
        raise ValueError("selection count exceeds dataset size")
    rank = lambda instance_id: hashlib.sha256(f"{seed}\0{instance_id}".encode("utf-8")).hexdigest()
    return sorted(ids, key=lambda instance_id: (rank(instance_id), instance_id))[:count]


def build_pair_trial_order(
    task_ids: Iterable[str], *, seed: str, repetitions: int
) -> list[dict[str, Any]]:
    """Freeze a balanced, hash-ranked first-arm order for every paired trial."""
    ids = list(task_ids)
    if not isinstance(seed, str) or not seed.strip():
        raise ValueError("trial-order seed must be non-empty")
    if isinstance(repetitions, bool) or not isinstance(repetitions, int) or not 1 <= repetitions <= 10:
        raise ValueError("trial repetitions must be an integer from 1 through 10")
    if any(not isinstance(task_id, str) or not task_id.strip() for task_id in ids):
        raise ValueError("trial task IDs must be non-empty strings")
    if len(set(ids)) != len(ids):
        raise ValueError("trial task IDs must be unique")
    pairs = [
        {"taskId": task_id, "repetitionIndex": repetition}
        for repetition in range(1, repetitions + 1)
        for task_id in ids
    ]
    ranked = sorted(
        pairs,
        key=lambda pair: hashlib.sha256(
            f"{seed}{chr(0)}{pair['taskId']}{chr(0)}r{pair['repetitionIndex']}".encode("utf-8")
        ).hexdigest(),
    )
    native_first = {
        (pair["taskId"], pair["repetitionIndex"])
        for pair in ranked[: len(ranked) // 2]
    }
    return [
        {
            "sequence": sequence,
            **pair,
            "firstArm": "native" if (pair["taskId"], pair["repetitionIndex"]) in native_first else "ace_optional",
            "armOrder": (
                ["native", "ace_optional"]
                if (pair["taskId"], pair["repetitionIndex"]) in native_first
                else ["ace_optional", "native"]
            ),
        }
        for sequence, pair in enumerate(pairs, start=1)
    ]


def assert_pinned_dataset_revision(revision: str) -> str:
    """Reject dataset branches and any revision other than the reviewed commit."""
    if revision != DATASET_REVISION:
        raise ValueError(f"dataset revision must equal the frozen commit {DATASET_REVISION}")
    return revision


def canonical_json_sha256(value: object) -> str:
    """Hash a JSON value independent of mapping insertion order."""
    encoded = json.dumps(
        value,
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def hash_task_directory(directory: Path) -> str:
    """Hash every relative path, file byte and executable mode in a task directory."""
    root = Path(directory)
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Harbor task root must be a real directory")
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*"), key=lambda item: item.relative_to(root).as_posix()):
        relative = path.relative_to(root).as_posix().encode("utf-8")
        if path.is_symlink():
            raise ValueError(f"Harbor task must not contain symlinks: {relative.decode('utf-8')}")
        if path.is_dir():
            digest.update(b"D\0")
            digest.update(relative)
            digest.update(b"\0")
        elif path.is_file():
            mode = stat.S_IMODE(path.stat().st_mode)
            digest.update(b"F\0")
            digest.update(relative)
            digest.update(b"\0")
            digest.update(f"{mode:o}".encode("ascii"))
            digest.update(b"\0")
            with path.open("rb") as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(block)
            digest.update(b"\0")
        else:
            raise ValueError(f"Harbor task contains a non-file path: {relative.decode('utf-8')}")
    return digest.hexdigest()


def _write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + "\n",
        encoding="utf-8",
    )


def _harbor_commit(source: Path) -> str:
    commit = subprocess.run(
        ["git", "-C", str(source), "rev-parse", "HEAD"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    if commit != HARBOR_REVISION:
        raise ValueError(f"Harbor source must be pinned at {HARBOR_REVISION}")
    dirty = subprocess.run(
        ["git", "-C", str(source), "status", "--porcelain=v1", "--untracked-files=all"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    if dirty:
        raise ValueError("Harbor source checkout must be clean")
    return commit


def _pinned_adapter(harbor_source: Path):
    adapter_source = harbor_source / "adapters/swebench/src"
    if not adapter_source.is_dir():
        raise ValueError("pinned Harbor SWE-bench adapter source is missing")
    sys.path.insert(0, str(adapter_source))
    import swebench_adapter.adapter as adapter

    official_load_dataset = adapter.load_dataset

    def load_pinned_dataset(path: str, *args: Any, **kwargs: Any):
        if path != DATASET_ID:
            raise ValueError("Harbor adapter requested an unexpected dataset")
        configured_revision = kwargs.get("revision", DATASET_REVISION)
        kwargs["revision"] = assert_pinned_dataset_revision(configured_revision)
        return official_load_dataset(path, *args, **kwargs)

    adapter.load_dataset = load_pinned_dataset
    return adapter


def _raw_test_files(output: Path) -> tuple[list[dict[str, Any]], str]:
    from huggingface_hub import HfApi, hf_hub_download

    dataset = HfApi().dataset_info(DATASET_ID, revision=DATASET_REVISION)
    filenames = sorted(
        sibling.rfilename
        for sibling in dataset.siblings
        if sibling.rfilename.startswith("data/test")
        and sibling.rfilename.endswith(".parquet")
    )
    if not filenames:
        raise ValueError("pinned SWE-bench dataset exposes no raw test Parquet files")
    raw_root = output / "raw-dataset"
    raw_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    records: list[dict[str, Any]] = []
    for filename in filenames:
        cached = Path(
            hf_hub_download(
                repo_id=DATASET_ID,
                filename=filename,
                repo_type="dataset",
                revision=DATASET_REVISION,
            )
        )
        relative = Path(*PurePosixPath(filename).parts[1:])
        destination = raw_root / relative
        destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        shutil.copyfile(cached, destination)
        raw_bytes = destination.read_bytes()
        records.append({
            "path": filename,
            "sizeBytes": len(raw_bytes),
            "sha256": hashlib.sha256(raw_bytes).hexdigest(),
        })
    dataset_sha = canonical_json_sha256(records)
    return records, dataset_sha


def _dockerfile_base_image(task_directory: Path) -> str:
    dockerfile = task_directory / "environment/Dockerfile"
    lines = dockerfile.read_text(encoding="utf-8").splitlines()
    sources = [
        line.strip().split()[1]
        for line in lines
        if re.match(r"^\s*FROM\s+", line, re.IGNORECASE)
        and len(line.strip().split()) >= 2
    ]
    if len(sources) != 1 or "$" in sources[0]:
        raise ValueError(f"Harbor task {task_directory.name} has an unexpected Dockerfile base")
    return sources[0]


def _resolve_image_digest(image: str) -> str:
    result = subprocess.run(
        ["skopeo", "inspect", "--format", "{{.Digest}}", f"docker://{image}"],
        check=True,
        capture_output=True,
        text=True,
    )
    digest = result.stdout.strip()
    if not OCI_DIGEST.fullmatch(digest):
        raise ValueError(f"registry returned an invalid image digest for {image}")
    return digest


def _record_revision(record: dict[str, Any]) -> str:
    value = record.get("base_commit")
    if not isinstance(value, str) or not HEX_40.fullmatch(value):
        raise ValueError("SWE-bench row is missing its exact 40-character base_commit")
    return value


def freeze(args: argparse.Namespace) -> dict[str, Any]:
    dataset_revision = assert_pinned_dataset_revision(args.dataset_revision)
    harbor_source = Path(args.harbor_source).resolve(strict=True)
    harbor_revision = _harbor_commit(harbor_source)
    output = Path(args.output).expanduser().resolve()
    repo_root = Path(__file__).resolve().parents[1]
    if output == repo_root or repo_root in output.parents:
        raise ValueError("frozen benchmark output must stay outside the ACE repository")
    if output.exists():
        raise FileExistsError("frozen benchmark output already exists; it cannot be overwritten")
    output.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    output.mkdir(mode=0o700)

    adapter = _pinned_adapter(harbor_source)
    loader = adapter.SWEBenchLoader()
    all_records = loader.all_records()
    if len(all_records) != DATASET_SIZE:
        raise ValueError(f"pinned dataset test split must contain exactly {DATASET_SIZE} rows")
    ids = [row.get("instance_id") for row in all_records]
    selected_ids = select_task_ids(ids, seed=args.seed, count=TASK_COUNT)
    by_id = {row["instance_id"]: row for row in all_records}

    raw_files, raw_sha = _raw_test_files(output)
    selection = {
        "schemaVersion": 1,
        "status": "FROZEN_BEFORE_MODEL_OUTCOMES",
        "dataset": {"id": DATASET_ID, "revision": dataset_revision, "split": "test", "rowCount": len(all_records)},
        "harbor": {"repository": "tenstorrent/harbor", "revision": harbor_revision},
        "seed": args.seed,
        "selectionAlgorithm": "sha256(seed + NUL + instance_id), ascending digest, first 10",
        "rawFiles": raw_files,
        "rawDatasetSha256": raw_sha,
        "rankedInstanceIds": sorted(ids, key=lambda instance_id: (
            hashlib.sha256(f"{args.seed}\0{instance_id}".encode("utf-8")).hexdigest(),
            instance_id,
        )),
        "selectedInstanceIds": selected_ids,
        "trialOrder": build_pair_trial_order(selected_ids, seed=args.seed, repetitions=REPETITIONS),
        "selectedRecords": [
            {
                "instanceId": instance_id,
                "repository": by_id[instance_id]["repo"],
                "version": by_id[instance_id]["version"],
                "baseCommit": _record_revision(by_id[instance_id]),
                "recordSha256": canonical_json_sha256(by_id[instance_id]),
            }
            for instance_id in selected_ids
        ],
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    selection_path = output / "selection.json"
    _write_json(selection_path, selection)

    generated_root = output / "adapter-generated"
    task_adapter = adapter.SWEBenchAdapter(
        output_dir=generated_root,
        task_ids=selected_ids,
        all_tasks=False,
        max_timeout_sec=3000.0,
        template_dir=harbor_source / "adapters/swebench/src/swebench_adapter/task-template",
    )
    generated, failures = task_adapter.generate_many(selected_ids)
    if failures or len(generated) != TASK_COUNT:
        raise RuntimeError(f"pinned Harbor adapter did not generate every selected task: {failures}")
    tasks_root = output / "tasks"
    identities = []
    images = []
    for instance_id in selected_ids:
        source_task = generated_root / instance_id
        if not source_task.is_dir():
            raise RuntimeError(f"pinned Harbor adapter omitted selected task {instance_id}")
        task_digest = hash_task_directory(source_task)
        record = by_id[instance_id]
        source_revision = _record_revision(record)
        source_digest = canonical_json_sha256(record)
        base_image = _dockerfile_base_image(source_task)
        base_image_digest = _resolve_image_digest(base_image)
        repetition_root = tasks_root / instance_id
        for repetition in range(1, REPETITIONS + 1):
            repeated_task = repetition_root / f"r{repetition}"
            shutil.copytree(source_task, repeated_task)
        identities.append({
            "id": instance_id,
            "sourceRevision": source_revision,
            "sourceDigest": source_digest,
            "taskDigest": task_digest,
            "taskPath": f"tasks/{instance_id}",
        })
        images.append({
            "taskId": instance_id,
            "repository": record["repo"],
            "baseCommit": source_revision,
            "baseImageReference": base_image,
            "baseImageDigest": base_image_digest,
            "taskImageDigest": None,
        })

    identity_bytes = "".join(
        json.dumps(identity, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n"
        for identity in identities
    )
    (output / "task-identities.jsonl").write_text(identity_bytes, encoding="utf-8")
    _write_json(output / "task-images.json", {
        "schemaVersion": 1,
        "status": "BASE_IMAGES_PINNED_TASK_IMAGE_BUILD_PENDING",
        "images": images,
    })

    selected_arguments = [
        argument
        for instance_id in selected_ids
        for argument in ("--holdout-only-id", instance_id)
    ]
    repo_node = shutil.which("node")
    tsx = repo_root / "node_modules/.bin/tsx"
    if repo_node is None or not tsx.exists():
        raise RuntimeError("Node.js and the locked ACE tsx installation are required to freeze the domain manifest")
    manifest_command = [
        repo_node,
        str(tsx),
        str(repo_root / "scripts/freeze-feedback-task-manifest.ts"),
        "--tasks",
        str(output / "task-identities.jsonl"),
        "--dataset-id",
        DATASET_ID,
        "--dataset-revision",
        dataset_revision,
        "--dataset-sha256",
        raw_sha,
        "--repetitions",
        str(REPETITIONS),
        "--output",
        str(output / "frozen"),
        *selected_arguments,
    ]
    subprocess.run(manifest_command, check=True, cwd=repo_root, capture_output=True, text=True)
    manifest_path = output / "frozen/task-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("repetitions") != REPETITIONS or len(manifest.get("tasks", [])) != TASK_COUNT * REPETITIONS:
        raise RuntimeError("ACE domain validation did not freeze the expected task repetitions")

    result = {
        "schemaVersion": 1,
        "status": "READY_FOR_IMAGE_AND_HARBOR_PREFLIGHT",
        "datasetRevision": dataset_revision,
        "harborRevision": harbor_revision,
        "seed": args.seed,
        "selectedTaskCount": TASK_COUNT,
        "repetitions": REPETITIONS,
        "rawDatasetSha256": raw_sha,
        "selectionSha256": hashlib.sha256(selection_path.read_bytes()).hexdigest(),
        "taskManifestSha256": hashlib.sha256(manifest_path.read_bytes()).hexdigest(),
        "taskImagesStatus": "BASE_IMAGES_PINNED_TASK_IMAGE_BUILD_PENDING",
    }
    _write_json(output / "status.json", result)
    return result


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--harbor-source", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--dataset-revision", default=DATASET_REVISION)
    parser.add_argument("--seed", default=DEFAULT_SEED)
    return parser.parse_args()


def main() -> int:
    try:
        result = freeze(parse_args())
    except Exception as error:
        print(f"BLOCKED: {type(error).__name__}: {error}", file=sys.stderr)
        return 2
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
