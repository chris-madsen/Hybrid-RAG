from __future__ import annotations

import copy
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.run_harbor_cbm_cohort import execute


def sha(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(data):
    return (json.dumps(data, sort_keys=True, separators=(",", ":")) + "\n").encode()


class CohortTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.input, self.work, self.output, self.profile = (
            root / "input", root / "work", root / "output", root / "runtime" / "hermes")
        for path in (self.input, self.work, self.output, self.profile.parent):
            path.mkdir()
        prereg_path = ROOT / "benchmarks/cbm-savings/native-d1-d5-preregistration-medium-v1.json"
        question_path = ROOT / "benchmarks/cbm-savings/typescript-d1-d5.json"
        prereg = json.loads(prereg_path.read_bytes())
        qbytes = question_path.read_bytes()
        questions = json.loads(qbytes)
        smoke = ROOT / "infra/k8s/harbor-sandbox/runs/trpc-image-smoke-20261210-r30-live-d1"
        template = json.loads((smoke / "job.json").read_bytes())
        run = json.loads((smoke / "run-manifest.json").read_bytes())
        run["purpose"] = "harbor-native-cbm-medium-cohort"
        run["nativeCbm"] = template["agents"][0]["kwargs"]["cbm_native"]
        run["taskNamespace"] = template["environment"]["kwargs"]["namespace"]
        files, tasks, order = {}, [], []
        for question in questions["questions"]:
            q = question["id"]
            contents = {
                "instruction.md": (question["prompt"] + "\n\n" + question["runInstruction"] +
                                   "\n\nSave the same answer as plain text in /tmp/ace-cbm-answer.md. Do not modify the tRPC checkout.\n").encode(),
                "task.toml": (smoke / "task/task.toml").read_text().replace("hybrid-rag-cbm__d1", "hybrid-rag-cbm__" + q.lower()).encode(),
                "tests/test.sh": b"#!/bin/sh\n# synthetic verifier fixture only\n",
            }
            entries = [{"path": name, "mode": 0o755 if name.endswith(".sh") else 0o644,
                        "sha256": sha(data), "sizeBytes": len(data)} for name, data in contents.items()]
            task_digest = sha(json_bytes({"schemaVersion": 1, "taskId": q,
                                          "sourceRevision": run["taskSourceRevision"], "entries": entries}))
            for repeat in range(1, 4):
                path = f"tasks/{q}/r{repeat}"
                for name, data in contents.items():
                    files[f"{path}/{name}"] = data
                tasks.append({"id": f"{q}-r{repeat}", "baseTaskId": q, "repetitionIndex": repeat,
                              "taskPath": path, "sourceRevision": run["taskSourceRevision"],
                              "sourceDigest": run["taskSourceArchiveSha256"], "taskDigest": task_digest})
        for pair in prereg["trialOrder"]:
            q, repeat = pair["taskId"], pair["repetitionIndex"]
            for arm in pair["armOrder"]:
                sequence = len(order) + 1
                name = f"cbm-medium-{sequence:02d}-{q.lower()}-r{repeat}-{'cbm' if arm == 'ace_optional' else 'native'}"
                cfg = copy.deepcopy(template)
                cfg.update(job_name=name, jobs_dir=str(self.output / "jobs"), tasks=[{"path": str(self.work / f"tasks/{q}/r{repeat}")}])
                if arm == "native":
                    cfg["agents"][0]["kwargs"]["cbm_native"] = {"enabled": False}
                path = f"jobs/{name}.json"
                files[path] = json_bytes(cfg)
                order.append({"sequence": sequence, "taskId": q, "repetitionIndex": repeat, "arm": arm,
                              "jobName": name, "path": path, "sha256": sha(files[path])})
        task_manifest = {"selection": "main", "holdout": [], "repetitions": 3,
                         "dataset": {"id": "upstream/codebase-memory-typescript", "revision": questions["attribution"]["sourceCommit"],
                                     "rawSha256": sha(qbytes)}, "tasks": tasks}
        for name, data in (("preregistration.json", prereg_path.read_bytes()), ("questions.json", qbytes),
                           ("task-manifest.json", json_bytes(task_manifest)), ("order.json", json_bytes(order))):
            (self.input / name).write_bytes(data)
        with tarfile.open(self.input / "task.tar", "w", format=tarfile.USTAR_FORMAT) as tar:
            for name, data in sorted(files.items()):
                member = tarfile.TarInfo(name)
                member.size, member.mode = len(data), 0o755 if name.endswith(".sh") else 0o644
                tar.addfile(member, io.BytesIO(data))
        run.update(preregistrationSha256=sha(prereg_path.read_bytes()),
                   taskManifestSha256=sha((self.input / "task-manifest.json").read_bytes()),
                   orderSha256=sha((self.input / "order.json").read_bytes()),
                   taskArchiveSha256=sha((self.input / "task.tar").read_bytes()))
        (self.input / "run-manifest.json").write_bytes(json_bytes(run))
        self.expected = [row["jobName"] for row in order]
        self.invocations = []
        self.failure = None

    def fake_harbor(self, argv, **kwargs):
        self.assertEqual(argv[:3], ["/fixture/harbor", "run", "--config"])
        self.assertFalse(self.profile.exists(), "each arm must start with a fresh profile")
        cfg = json.loads(Path(argv[3]).read_bytes())
        self.invocations.append(cfg["job_name"])
        self.profile.mkdir(mode=0o700)
        directory = self.output / "jobs" / cfg["job_name"]
        trial = directory / "fixture-trial"
        for name in ("agent", "verifier"):
            (trial / name).mkdir(parents=True)
        (directory / "result.json").write_bytes(json_bytes({"n_total_trials": 1}))
        config = {"task": cfg["tasks"][0], "agent": cfg["agents"][0], "environment": cfg["environment"]}
        result = {"config": config, "task_id": cfg["tasks"][0],
                  "exception_info": {"type": "FixtureError"} if self.failure == "exception" else None,
                  "reward_valid": True, "verifier_result": {"rewards": {"artifact_integrity": 1}},
                  "agent_result": {"n_input_tokens": 100, "n_output_tokens": 10}}
        (trial / "result.json").write_bytes(json_bytes(result))
        (trial / "verifier/answer.md").write_text("synthetic answer")
        (trial / "agent/hermes-session.jsonl").write_text('{"id":"fixture"}\n')
        cbm = cfg["agents"][0]["kwargs"]["cbm_native"]
        if cbm["enabled"]:
            (trial / "agent/cbm-native-activation.json").write_bytes(json_bytes({
                "status": "READY", "binarySha256": cbm["binary_sha256"],
                "sourceCommit": cbm["source_commit"], "projectName": cbm["project_name"],
            }))
        return subprocess.CompletedProcess(argv, 1 if self.failure == "exit" else 0)

    def launch(self):
        with patch("scripts.run_harbor_cbm_cohort.subprocess.run", side_effect=self.fake_harbor):
            return execute(self.input, self.work, self.output, self.profile, "/fixture/harbor")

    def progress(self):
        return json.loads((self.output / "cohort-progress.json").read_bytes())

    def test_all_thirty_in_frozen_order_and_fresh_profiles(self):
        self.assertEqual(self.launch(), 0)
        self.assertEqual(self.invocations, self.expected)
        self.assertEqual(self.progress()["status"], "COMPLETE_REPORTED_ONLY")
        self.assertEqual(len(self.progress()["completed"]), 30)
        self.assertFalse(self.progress()["fiveXClaimAllowed"])
        self.assertEqual(self.progress()["quality"], "UNKNOWN")
        self.assertFalse(self.profile.exists())

    def test_failure_retains_first_trial_and_never_retries(self):
        self.failure = "exception"
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.invocations, self.expected[:1])
        self.assertEqual(self.progress()["reason"], "TRIAL_EXCEPTION")
        self.assertEqual(self.progress()["completed"], [])
        self.assertTrue((self.output / "jobs" / self.expected[0] / "fixture-trial/result.json").is_file())

    def test_tampered_frozen_input_never_invokes_harbor(self):
        with (self.input / "order.json").open("ab") as file:
            file.write(b"\n")
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.invocations, [])
        self.assertEqual(self.progress()["reason"], "FROZEN_INPUT_HASH_MISMATCH")

    def test_existing_profile_is_not_touched(self):
        self.profile.mkdir(mode=0o700)
        fixture = self.profile / "keep"
        fixture.write_text("existing fixture")
        with self.assertRaisesRegex(ValueError, "RUN_NOT_FRESH"):
            self.launch()
        self.assertEqual(fixture.read_text(), "existing fixture")
        self.assertEqual(self.invocations, [])


if __name__ == "__main__":
    unittest.main()
