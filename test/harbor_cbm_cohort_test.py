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
from scripts.run_harbor_cbm_cohort import execute, native_final_answer, NATIVE_ANSWER_SOURCE, NATIVE_VERIFIER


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
        # Reuse the historical task/source fixture without changing its retained evidence.
        template["agents"][0]["kwargs"]["version"] = "v0.22.4"
        template["agents"][0]["kwargs"]["cbm_native"].update(
            version="0.13.0",
            binary_sha256="5de0b8c9dcf511fe1960c5f42f1b06f3bb9426a3a1beb5e7b3c7bb12567b090e",
        )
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
        self.gateway_stops = []
        self.failure = None
        # The source candidate is immutable; old-answer tests explicitly freeze a control.
        from scripts.prepare_harbor_cbm_run import package
        self.original_input = self.input
        common = {"aceSourceCommit": "b" * 40, "codebaseMemorySourceCommit": "c" * 40,
                  "codebaseMemoryVersion": "0.13.0", "nativeBinarySha256": "d" * 64}
        self.runner_metadata = root / "runner-inputs.json"
        self.task_metadata = root / "task-image-inputs.json"
        self.runner_metadata.write_bytes(json_bytes({**common, "manifestDigest": "sha256:" + "a" * 64}))
        self.task_metadata.write_bytes(json_bytes({
            **common, "manifestDigest": "sha256:" + "e" * 64,
            "imageRepository": "ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task",
            "taskSourceRepository": "https://github.com/trpc/trpc.git",
            "taskSourceRevision": run["taskSourceRevision"], "taskSourceTree": run["taskSourceTree"],
        }))
        self.publication = {"runner_inputs": self.runner_metadata, "task_inputs": self.task_metadata}
        self.input = root / "cbm-medium-control-fixture"
        package(self.original_input, self.input,
                "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:" + "a" * 64,
                "b" * 40, "fixture", native_answer=False, tool_search_mode="off", **self.publication)

    def fake_harbor(self, argv, **kwargs):
        if argv == ["/opt/hermes/bin/hermes", "gateway", "stop", "--interrupt"]:
            self.assertTrue(self.profile.is_dir(), "stop must run before profile deletion")
            self.assertEqual(kwargs["env"]["HERMES_HOME"], str(self.profile))
            self.gateway_stops.append(list(argv))
            return subprocess.CompletedProcess(argv, 0)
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

    def test_packaged_reader_uses_admitted_name_and_exact_runner(self):
        from scripts.prepare_harbor_cbm_run import package

        output = self.input.parent / "cbm-medium-reader-fixture"
        image = "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:" + "a" * 64
        package(self.original_input, output, image, "b" * 40, "fixture", **self.publication)
        driver = (output / "run_harbor_cbm_cohort.py").read_bytes()
        self.assertEqual(driver, (ROOT / "scripts/run_harbor_cbm_cohort.py").read_bytes())
        self.assertEqual(sha(driver),
                         json.loads((output / "run-manifest.json").read_bytes())["driverSha256"])
        reader = (output / "diagnostic-reader.yaml").read_text()
        self.assertEqual(json.loads((output / "run-manifest.json").read_bytes())["toolSearchMode"], "off")
        with tarfile.open(output / "task.tar") as archive:
            for row in json.loads((output / "order.json").read_bytes()):
                self.assertEqual(
                    json.loads(archive.extractfile(row["path"]).read())["agents"][0]["kwargs"]["tool_search_mode"],
                    "off",
                )
        self.assertRegex(reader, r"(?m)^  name: artifact-reader(?:-r[0-9]+)?$")
        self.assertIn("      image: " + image + "\n", reader)
        self.assertIn("claimName: " + json.loads((output / "run-manifest.json").read_text())["outputClaim"], reader)

    def test_all_thirty_in_frozen_order_and_fresh_profiles(self):
        self.assertEqual(self.launch(), 0)
        self.assertEqual(self.invocations, self.expected)
        self.assertEqual(len(self.gateway_stops), 30, "every successful arm must stop Hermes before cleanup")
        self.assertEqual(self.progress()["status"], "COMPLETE_REPORTED_ONLY")
        self.assertEqual(len(self.progress()["completed"]), 30)
        self.assertFalse(self.progress()["fiveXClaimAllowed"])
        self.assertEqual(self.progress()["quality"], "UNKNOWN")
        for entry in self.progress()["completed"]:
            self.assertEqual(entry["nativeReportedUsage"], {"status": "UNKNOWN"})
        self.assertFalse(self.profile.exists())
        for arm, name in (("native", "native-results.json"), ("ace_optional", "ace-results.json")):
            index = json.loads((self.output / name).read_bytes())
            self.assertEqual(index["kind"], "harbor-serial-job-results")
            self.assertEqual(index["arm"], arm)
            self.assertEqual(len(index["results"]), 15)
            for entry in index["results"]:
                self.assertEqual(sha((self.output / entry["path"]).read_bytes()), entry["sha256"])
                trial = self.output / entry["trialPath"]
                self.assertEqual(sha(trial.read_bytes()), entry["trialSha256"])
                self.assertEqual(sha((trial.parent / "verifier/answer.md").read_bytes()), entry["answerSha256"])
                self.assertEqual(sha((trial.parent / "agent/hermes-session.jsonl").read_bytes()), entry["sessionSha256"])

    def package_diagnostic(self, pair):
        from scripts.prepare_harbor_cbm_run import package
        self.input = self.input.parent / "cbm-medium-diagnostic-fixture"
        package(self.original_input, self.input,
                "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:" + "a" * 64,
                "b" * 40, "fixture", native_answer=False, diagnostic=pair, **self.publication)

    def test_diagnostic_pair_preserves_order_and_never_emits_cohort_indexes(self):
        pair = {"taskId": "D4", "repetitionIndex": 1}
        self.package_diagnostic(pair)
        order = json.loads((self.input / "order.json").read_bytes())
        self.assertEqual(len(order), 30)
        expected = [r["jobName"] for r in order if r["taskId"] == "D4" and r["repetitionIndex"] == 1]
        self.assertEqual(self.launch(), 0)
        self.assertEqual(self.invocations, expected)
        self.assertEqual(len(self.gateway_stops), 2)
        progress = self.progress()
        self.assertEqual(progress["diagnosticPair"], pair)
        self.assertEqual(progress["plannedTrials"], 2)
        self.assertEqual(progress["status"], "COMPLETE_DIAGNOSTIC_REPORTED_ONLY")
        self.assertEqual(len(progress["completed"]), 2)
        self.assertFalse(progress["fiveXClaimAllowed"])
        self.assertFalse((self.output / "native-results.json").exists())
        self.assertFalse((self.output / "ace-results.json").exists())

    def test_diagnostic_pair_rejects_malformed_selection_before_execution(self):
        self.package_diagnostic({"taskId": "D4", "repetitionIndex": 1})
        path = self.input / "run-manifest.json"
        run = json.loads(path.read_bytes())
        run["diagnosticPair"]["repetitionIndex"] = True
        path.write_bytes(json_bytes(run))
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.progress()["reason"], "DIAGNOSTIC_PAIR_INVALID")
        self.assertEqual(self.invocations, [])

    def test_diagnostic_pair_still_validates_nonselected_jobs(self):
        self.package_diagnostic({"taskId": "D4", "repetitionIndex": 1})
        path = self.input / "order.json"
        order = json.loads(path.read_bytes())
        unrelated = next(row for row in order if row["taskId"] != "D4")
        unrelated["sha256"] = "0" * 64
        path.write_bytes(json_bytes(order))
        manifest = self.input / "run-manifest.json"
        run = json.loads(manifest.read_bytes())
        run["orderSha256"] = sha(path.read_bytes())
        manifest.write_bytes(json_bytes(run))
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.progress()["reason"], "FROZEN_INPUT_HASH_MISMATCH")
        self.assertEqual(self.invocations, [])

    def test_native_usage_missing_or_inconsistent_remains_unknown(self):
        from scripts.run_harbor_cbm_cohort import native_reported_usage

        base = {"input_tokens": 25, "cache_read_tokens": 70,
                "cache_write_tokens": 5, "output_tokens": 10}
        for payload in (
            {}, [], {**base, "cache_read_tokens": True},
            {**base, "cache_read_tokens": -1},
            {**base, "cache_read_tokens": 69},
            {**base, "output_tokens": 11},
            {k: v for k, v in base.items() if k != "cache_write_tokens"},
        ):
            with self.subTest(payload=payload):
                self.assertEqual(native_reported_usage(json_bytes(payload), 100, 10),
                                 {"status": "UNKNOWN"})
        self.assertEqual(native_reported_usage(b"not-json", 100, 10), {"status": "UNKNOWN"})
        self.assertEqual(native_reported_usage(b"\xff", 100, 10), {"status": "UNKNOWN"})
        self.assertEqual(native_reported_usage(json_bytes({
            **base, "api_call_count": True, "tool_call_count": -1,
        }), 100, 10), {
            "status": "REPORTED", "uncachedInputTokens": 25, "cacheReadTokens": 70,
            "cacheWriteTokens": 5, "logicalModelCalls": "UNKNOWN",
            "toolCalls": "UNKNOWN", "reasoningTokens": "UNKNOWN",
        })

    def test_scoped_usage_reconciles_every_persisted_segment(self):
        from scripts.run_harbor_cbm_cohort import native_reported_usage
        from scripts.harbor_native_usage import FIELDS, SCOPE

        tip = dict(zip(FIELDS, (25, 10, 70, 5, 2, 3)))
        delegate = dict(zip(FIELDS, (30, 7, 10, 0, 1, 2)))
        raw = json_bytes({"id": "root", **tip, "tool_call_count": 8})
        root_hash = sha(b"root")
        scope = {"schemaVersion": 1, "scope": SCOPE, "sessionSha256": sha(raw),
                 "rootSessionIdSha256": root_hash, "tipSessionIdSha256": root_hash,
                 "segments": [{"idSha256": root_hash, "kind": "primary", **tip},
                              {"idSha256": sha(b"delegate"), "kind": "delegate", **delegate}],
                 "auxiliaryByTask": {}}
        scoped_raw = json_bytes(scope)
        # Native-ATIF runs need the complete persisted parent/delegate scope:
        # falling back to tip-only counters silently understates usage.
        self.assertEqual(native_reported_usage(raw, 100, 10, require_scope=True),
                         {"status": "UNKNOWN"})
        self.assertEqual(native_reported_usage(raw, 140, 17, require_scope=True),
                         {"status": "UNKNOWN"})
        # Historical legacy-mode callers can still use their original tip-only
        # measurement when the scope requirement is not requested.
        self.assertEqual(native_reported_usage(raw, 100, 10)["status"], "REPORTED")
        usage = native_reported_usage(raw, 140, 17, scoped_raw, require_scope=True)
        self.assertEqual(usage["status"], "REPORTED")
        self.assertEqual(usage["logicalModelCalls"], 5)
        self.assertEqual(usage["uncachedInputTokens"], 55)
        self.assertEqual(usage["toolCalls"], "UNKNOWN")
        self.assertEqual(usage["usageScopeSha256"], sha(scoped_raw))
        self.assertEqual(native_reported_usage(raw, 100, 10, scoped_raw), {"status": "UNKNOWN"})
        self.assertEqual(native_reported_usage(raw, 140, 17, b"{}"), {"status": "UNKNOWN"})
        # Deeply nested malformed lineage must remain diagnostic, not abort
        # the cohort or the offline D2 review with RecursionError.
        for malformed in (b"[" * 10000 + b"0" + b"]" * 10000, b"not-json", b"\xff",
                          json_bytes({**scope, "rootSessionIdSha256": []})):
            with self.subTest(malformed_size=len(malformed)):
                self.assertEqual(native_reported_usage(raw, 140, 17, malformed, require_scope=True),
                                 {"status": "UNKNOWN"})

    def test_native_answer_requires_matching_terminal_agent_response(self):
        step = {"source": "agent", "message": "answer"}
        message = {"role": "assistant", "content": "answer"}
        trajectory = {"schema_version": "ATIF-v1.2", "steps": [step]}
        session = {"messages": [message]}
        self.assertEqual(native_final_answer(json_bytes(trajectory), json_bytes(session)), b"answer")
        for changed in (
            {**step, "source": "user"}, {**step, "message": "other"},
            {**step, "tool_calls": [{"name": "terminal"}]}, {**step, "observation": {"results": []}},
        ):
            with self.assertRaisesRegex(ValueError, "NATIVE_ANSWER_MISMATCH"):
                native_final_answer(json_bytes({**trajectory, "steps": [changed]}), json_bytes(session))
        with self.assertRaisesRegex(ValueError, "NATIVE_ANSWER_MISMATCH"):
            native_final_answer(json_bytes(trajectory), json_bytes({"messages": [message, {"role": "tool"}]}))

    def test_tool_search_candidate_freezes_all_jobs_and_preserves_input(self):
        from scripts.prepare_harbor_cbm_run import package
        output = self.input.parent / "cbm-medium-tool-search-fixture"
        self.input = self.original_input
        original_tar = (self.input / "task.tar").read_bytes()
        original_order = (self.input / "order.json").read_bytes()
        original_run = (self.input / "run-manifest.json").read_bytes()
        image = "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:" + "a" * 64
        package(self.input, output, image, "b" * 40, "fixture",
                native_answer=False, tool_search_mode="eager-core-manifest", **self.publication)
        self.assertEqual((self.input / "task.tar").read_bytes(), original_tar)
        self.assertEqual((self.input / "order.json").read_bytes(), original_order)
        self.assertEqual((self.input / "run-manifest.json").read_bytes(), original_run)
        run = json.loads((output / "run-manifest.json").read_bytes())
        self.assertEqual(run["toolSearchMode"], "eager-core-manifest")
        order = json.loads((output / "order.json").read_bytes())
        with tarfile.open(output / "task.tar") as archive:
            for row in order:
                raw = archive.extractfile(row["path"]).read()
                self.assertEqual(sha(raw), row["sha256"])
                kwargs = json.loads(raw)["agents"][0]["kwargs"]
                self.assertEqual(kwargs["tool_search_mode"], "eager-core-manifest")
        self.input = output
        self.assertEqual(self.launch(), 0)
        self.assertEqual(self.invocations, self.expected)

    def test_selective_cbm_candidate_freezes_all_jobs_and_preserves_input(self):
        from scripts.prepare_harbor_cbm_run import package
        output = self.input.parent / "cbm-medium-selective-cbm-fixture"
        self.input = self.original_input
        original_tar = (self.input / "task.tar").read_bytes()
        original_order = (self.input / "order.json").read_bytes()
        original_run = (self.input / "run-manifest.json").read_bytes()
        image = "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:" + "a" * 64
        package(self.input, output, image, "b" * 40, "fixture",
                native_answer=False, tool_search_mode="selective-cbm", **self.publication)
        self.assertEqual((self.input / "task.tar").read_bytes(), original_tar)
        self.assertEqual((self.input / "order.json").read_bytes(), original_order)
        self.assertEqual((self.input / "run-manifest.json").read_bytes(), original_run)
        run = json.loads((output / "run-manifest.json").read_bytes())
        self.assertEqual(run["toolSearchMode"], "selective-cbm")
        order = json.loads((output / "order.json").read_bytes())
        with tarfile.open(output / "task.tar") as archive:
            for row in order:
                raw = archive.extractfile(row["path"]).read()
                self.assertEqual(sha(raw), row["sha256"])
                kwargs = json.loads(raw)["agents"][0]["kwargs"]
                self.assertEqual(kwargs["tool_search_mode"], "selective-cbm")
        self.input = output
        self.assertEqual(self.launch(), 0)
        self.assertEqual(self.invocations, self.expected)

    def test_cbm_primary_candidate_freezes_all_jobs_and_preserves_input(self):
        from scripts.prepare_harbor_cbm_run import package
        output = self.input.parent / "cbm-medium-cbm-primary-fixture"
        self.input = self.original_input
        original_tar = (self.input / "task.tar").read_bytes()
        original_order = (self.input / "order.json").read_bytes()
        original_run = (self.input / "run-manifest.json").read_bytes()
        image = "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:" + "a" * 64
        package(self.input, output, image, "b" * 40, "fixture",
                native_answer=False, tool_search_mode="cbm-primary", **self.publication)
        self.assertEqual((self.input / "task.tar").read_bytes(), original_tar)
        self.assertEqual((self.input / "order.json").read_bytes(), original_order)
        self.assertEqual((self.input / "run-manifest.json").read_bytes(), original_run)
        run = json.loads((output / "run-manifest.json").read_bytes())
        self.assertEqual(run["toolSearchMode"], "cbm-primary")
        order = json.loads((output / "order.json").read_bytes())
        with tarfile.open(output / "task.tar") as archive:
            for row in order:
                raw = archive.extractfile(row["path"]).read()
                self.assertEqual(sha(raw), row["sha256"])
                kwargs = json.loads(raw)["agents"][0]["kwargs"]
                self.assertEqual(kwargs["tool_search_mode"], "cbm-primary")
        self.input = output
        self.assertEqual(self.launch(), 0)
        self.assertEqual(self.invocations, self.expected)

    def test_graph_primary_candidate_freezes_all_jobs_and_preserves_input(self):
        from scripts.prepare_harbor_cbm_run import package
        output = self.input.parent / "cbm-medium-graph-primary-fixture"
        self.input = self.original_input
        original_tar = (self.input / "task.tar").read_bytes()
        original_order = (self.input / "order.json").read_bytes()
        original_run = (self.input / "run-manifest.json").read_bytes()
        image = "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:" + "a" * 64
        package(self.input, output, image, "b" * 40, "fixture",
                native_answer=False, tool_search_mode="graph-primary", **self.publication)
        self.assertEqual((self.input / "task.tar").read_bytes(), original_tar)
        self.assertEqual((self.input / "order.json").read_bytes(), original_order)
        self.assertEqual((self.input / "run-manifest.json").read_bytes(), original_run)
        run = json.loads((output / "run-manifest.json").read_bytes())
        self.assertEqual(run["toolSearchMode"], "graph-primary")
        order = json.loads((output / "order.json").read_bytes())
        with tarfile.open(output / "task.tar") as archive:
            for row in order:
                raw = archive.extractfile(row["path"]).read()
                self.assertEqual(sha(raw), row["sha256"])
                kwargs = json.loads(raw)["agents"][0]["kwargs"]
                self.assertEqual(kwargs["tool_search_mode"], "graph-primary")
        self.input = output
        self.assertEqual(self.launch(), 0)
        self.assertEqual(self.invocations, self.expected)

    def test_bounded_primary_candidate_freezes_all_jobs_and_preserves_input(self):
        from scripts.prepare_harbor_cbm_run import package
        output = self.input.parent / "cbm-medium-bounded-primary-fixture"
        self.input = self.original_input
        original_tar = (self.input / "task.tar").read_bytes()
        original_order = (self.input / "order.json").read_bytes()
        original_run = (self.input / "run-manifest.json").read_bytes()
        image = "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:" + "a" * 64
        package(self.input, output, image, "b" * 40, "fixture",
                native_answer=False, tool_search_mode="bounded-primary", **self.publication)
        self.assertEqual((self.input / "task.tar").read_bytes(), original_tar)
        self.assertEqual((self.input / "order.json").read_bytes(), original_order)
        self.assertEqual((self.input / "run-manifest.json").read_bytes(), original_run)
        run = json.loads((output / "run-manifest.json").read_bytes())
        self.assertEqual(run["toolSearchMode"], "bounded-primary")
        order = json.loads((output / "order.json").read_bytes())
        with tarfile.open(output / "task.tar") as archive:
            for row in order:
                raw = archive.extractfile(row["path"]).read()
                self.assertEqual(sha(raw), row["sha256"])
                kwargs = json.loads(raw)["agents"][0]["kwargs"]
                self.assertEqual(kwargs["tool_search_mode"], "bounded-primary")
        self.input = output
        self.assertEqual(self.launch(), 0)
        self.assertEqual(self.invocations, self.expected)

    def test_tool_search_mixed_arm_config_rejected_even_with_matching_hashes(self):
        from scripts.prepare_harbor_cbm_run import package
        output = self.input.parent / "cbm-medium-tool-search-mixed"
        image = "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:" + "a" * 64
        package(self.original_input, output, image, "b" * 40, "fixture", **self.publication)
        self.input = output
        self.change_job(lambda cfg: cfg["agents"][0]["kwargs"].update(tool_search_mode="eager-core-manifest"))
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.invocations, [])
        self.assertEqual(self.progress()["reason"], "JOB_IDENTITY_INVALID")

    def test_historical_manifest_requires_its_original_runner(self):
        self.input = self.original_input
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.invocations, [])
        self.assertEqual(self.progress()["reason"], "TOOL_SEARCH_MODE_INVALID")

    def test_latest_publication_rebinds_every_task_and_treatment(self):
        run = json.loads((self.input / "run-manifest.json").read_bytes())
        self.assertEqual(run["nativeCbmSourceCommit"], "c" * 40)
        self.assertEqual(run["nativeCbm"]["binary_sha256"], "d" * 64)
        self.assertTrue(run["taskImage"].endswith("sha256:" + "e" * 64))
        self.assertEqual(run["runnerInputsSha256"], sha(self.runner_metadata.read_bytes()))
        self.assertEqual(run["taskImageInputsSha256"], sha(self.task_metadata.read_bytes()))
        self.assertEqual(self.launch(), 0)
        for task in (self.work / "tasks").glob("D*/r*/task.toml"):
            self.assertIn(run["taskImage"], task.read_text())
        for path in (self.work / "jobs").glob("*.json"):
            cbm = json.loads(path.read_bytes())["agents"][0]["kwargs"]["cbm_native"]
            self.assertEqual(cbm, run["nativeCbm"] if cbm["enabled"] else {"enabled": False})

    def test_mixed_binary_publication_rejected_before_packaging(self):
        from scripts.prepare_harbor_cbm_run import package
        data = json.loads(self.task_metadata.read_bytes())
        data["nativeBinarySha256"] = "f" * 64
        self.task_metadata.write_bytes(json_bytes(data))
        output = self.input.parent / "cbm-medium-mixed-publication"
        with self.assertRaisesRegex(ValueError, "PUBLICATION_IDENTITY_INVALID"):
            package(self.original_input, output,
                    "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:" + "a" * 64,
                    "b" * 40, "fixture", **self.publication)
        self.assertFalse(output.exists())

    def test_publication_tampering_rejected_before_model(self):
        (self.input / "runner-inputs.json").write_bytes(b"{}")
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.invocations, [])
        self.assertEqual(self.progress()["reason"], "FROZEN_INPUT_HASH_MISMATCH")

    def test_mixed_source_with_recomputed_hash_is_rejected(self):
        path = self.input / "task-image-inputs.json"
        data = json.loads(path.read_bytes())
        data["codebaseMemorySourceCommit"] = "f" * 40
        path.write_bytes(json_bytes(data))
        manifest = self.input / "run-manifest.json"
        run = json.loads(manifest.read_bytes())
        run["taskImageInputsSha256"] = sha(path.read_bytes())
        manifest.write_bytes(json_bytes(run))
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.invocations, [])
        self.assertEqual(self.progress()["reason"], "PUBLICATION_IDENTITY_INVALID")

    def test_explicit_control_freezes_off_in_every_job(self):
        run = json.loads((self.input / "run-manifest.json").read_bytes())
        self.assertEqual(run["toolSearchMode"], "off")
        order = json.loads((self.input / "order.json").read_bytes())
        with tarfile.open(self.input / "task.tar") as archive:
            for row in order:
                raw = archive.extractfile(row["path"]).read()
                self.assertEqual(sha(raw), row["sha256"])
                self.assertEqual(json.loads(raw)["agents"][0]["kwargs"]["tool_search_mode"], "off")

    def test_tool_search_unrecognized_manifest_mode_rejected(self):
        path = self.input / "run-manifest.json"
        run = json.loads(path.read_bytes())
        run["toolSearchMode"] = "unknown"
        path.write_bytes(json_bytes(run))
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.invocations, [])
        self.assertEqual(self.progress()["reason"], "TOOL_SEARCH_MODE_INVALID")

    def test_native_candidate_preserves_original_and_validates_final_answer(self):
        from scripts.prepare_harbor_cbm_run import package
        output = self.input.parent / "cbm-medium-native-answer-fixture"
        self.input = self.original_input
        original_tar = (self.input / "task.tar").read_bytes()
        original_manifest = (self.input / "task-manifest.json").read_bytes()
        image = "ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:" + "a" * 64
        package(self.input, output, image, "b" * 40, "fixture", **self.publication)
        self.assertEqual((self.input / "task.tar").read_bytes(), original_tar)
        self.assertEqual((self.input / "task-manifest.json").read_bytes(), original_manifest)
        run = json.loads((output / "run-manifest.json").read_bytes())
        self.assertEqual(run["answerSource"], NATIVE_ANSWER_SOURCE)
        self.assertEqual(run["toolSearchMode"], "off")
        self.assertEqual(run["parentTaskManifestSha256"], sha(original_manifest))
        original_harbor = self.fake_harbor

        def native_harbor(argv, **kwargs):
            result = original_harbor(argv, **kwargs)
            if argv == ["/opt/hermes/bin/hermes", "gateway", "stop", "--interrupt"]:
                return result
            cfg = json.loads(Path(argv[3]).read_bytes())
            trial = self.output / "jobs" / cfg["job_name"] / "fixture-trial"
            (trial / "verifier/answer.md").unlink()
            (trial / "agent/trajectory.json").write_bytes(json_bytes({
                "schema_version": "ATIF-v1.2", "steps": [{"source": "agent", "message": "native answer"}]}))
            (trial / "agent/hermes-session.jsonl").write_bytes(json_bytes({
                "messages": [{"role": "assistant", "content": "native answer"}],
                "input_tokens": 25, "cache_read_tokens": 70, "cache_write_tokens": 5,
                "output_tokens": 10, "api_call_count": 4, "tool_call_count": 7,
                "reasoning_tokens": 3}))
            return result

        self.input = output
        self.fake_harbor = native_harbor
        self.assertEqual(self.launch(), 0)
        self.assertEqual(len(self.invocations), 30)
        self.assertNotIn("/tmp/ace-cbm-answer.md", (self.work / "tasks/D2/r1/instruction.md").read_text())
        self.assertEqual((self.work / "tasks/D2/r1/tests/test.sh").read_text(), NATIVE_VERIFIER)
        self.assertEqual(self.progress()["quality"], "UNKNOWN")
        for entry in self.progress()["completed"]:
            # This fake native-ATIF Runner exports no persisted lineage JSON;
            # its tip counters are not evidence of full-token accounting.
            self.assertEqual(entry["nativeReportedUsage"], {"status": "UNKNOWN"})
            self.assertEqual(entry["reportedInputTokens"], 100)
            self.assertEqual(entry["reportedOutputTokens"], 10)
            self.assertEqual(entry["physicalProviderUsage"], "UNKNOWN")
        for name in ("native-results.json", "ace-results.json"):
            index = json.loads((self.output / name).read_bytes())
            self.assertEqual(index["schemaVersion"], 2)
            self.assertEqual(len(index["results"]), 15)
            for entry in index["results"]:
                trial = (self.output / entry["trialPath"]).parent
                self.assertEqual(entry["answerSha256"], sha(b"native answer"))
                self.assertEqual(entry["trajectorySha256"], sha((trial / "agent/trajectory.json").read_bytes()))
                self.assertEqual(entry["sessionSha256"], sha((trial / "agent/hermes-session.jsonl").read_bytes()))
                self.assertFalse((trial / "verifier/answer.md").exists())

    def test_failure_retains_first_trial_and_never_retries(self):
        self.failure = "exception"
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.invocations, self.expected[:1])
        self.assertEqual(self.progress()["reason"], "TRIAL_EXCEPTION")
        self.assertEqual(self.progress()["completed"], [])
        self.assertTrue((self.output / "jobs" / self.expected[0] / "fixture-trial/result.json").is_file())
        self.assertFalse((self.output / "native-results.json").exists())
        self.assertFalse((self.output / "ace-results.json").exists())

    def change_job(self, mutate):
        archive = self.input / "task.tar"
        with tarfile.open(archive, "r") as tar:
            members = [(m, tar.extractfile(m).read()) for m in tar.getmembers()]
        order_path = self.input / "order.json"
        order = json.loads(order_path.read_bytes())
        target = order[0]["path"]
        with tarfile.open(archive, "w") as tar:
            for member, data in members:
                if member.name == target:
                    config = json.loads(data)
                    mutate(config)
                    data = json_bytes(config)
                    member.size = len(data)
                    order[0]["sha256"] = sha(data)
                tar.addfile(member, io.BytesIO(data))
        order_path.write_bytes(json_bytes(order))
        manifest_path = self.input / "run-manifest.json"
        manifest = json.loads(manifest_path.read_bytes())
        manifest.update(orderSha256=sha(order_path.read_bytes()), taskArchiveSha256=sha(archive.read_bytes()))
        manifest_path.write_bytes(json_bytes(manifest))

    def test_hidden_retry_rejected_even_with_matching_hashes(self):
        self.change_job(lambda cfg: cfg.update(retry={"max_retries": 1}))
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.invocations, [])
        self.assertEqual(self.progress()["reason"], "JOB_IDENTITY_INVALID")

    def test_explicit_offline_candidate_cannot_execute(self):
        path = self.input / "run-manifest.json"
        manifest = json.loads(path.read_bytes())
        manifest["status"] = "NOT_AUTHORIZED_FOR_LIVE_EXECUTION"
        path.write_bytes(json_bytes(manifest))
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.invocations, [])
        self.assertEqual(self.progress()["reason"], "OFFLINE_CANDIDATE")

    def test_symlink_answer_is_not_hashed(self):
        original = self.fake_harbor
        def fake(argv, **kwargs):
            result = original(argv, **kwargs)
            cfg = json.loads(Path(argv[3]).read_bytes())
            answer = self.output / "jobs" / cfg["job_name"] / "fixture-trial/verifier/answer.md"
            answer.unlink()
            target = self.input / "questions.json"
            answer.symlink_to(target)
            return result
        self.fake_harbor = fake
        self.assertEqual(self.launch(), 2)
        self.assertEqual(self.invocations, self.expected[:1])
        self.assertEqual(self.progress()["reason"], "UNSAFE_ARTIFACT")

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
