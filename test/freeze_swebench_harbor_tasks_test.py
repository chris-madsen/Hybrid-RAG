from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
try:
    from freeze_swebench_harbor_tasks import (
        assert_pinned_dataset_revision,
        build_pair_trial_order,
        canonical_json_sha256,
        hash_task_directory,
        select_task_ids,
    )
except ImportError:
    assert_pinned_dataset_revision = None
    build_pair_trial_order = None
    canonical_json_sha256 = None
    hash_task_directory = None
    select_task_ids = None


class SelectSweBenchTasksTests(unittest.TestCase):
    def test_selection_is_stable_and_independent_of_dataset_row_order(self) -> None:
        self.assertTrue(callable(select_task_ids), "pinned SWE-bench selection function must exist")
        instance_ids = [f"repo__project-{index:03d}" for index in range(35)]

        selected = select_task_ids(
            instance_ids,
            seed="ace-cbm-savings-2026-12-02",
            count=10,
        )
        shuffled = select_task_ids(
            list(reversed(instance_ids)),
            seed="ace-cbm-savings-2026-12-02",
            count=10,
        )

        self.assertEqual(selected, shuffled)
        self.assertEqual(len(selected), 10)
        self.assertEqual(len(set(selected)), 10)
        self.assertTrue(set(selected).issubset(instance_ids))

    def test_selection_rejects_duplicate_ids_and_invalid_counts(self) -> None:
        self.assertTrue(callable(select_task_ids), "pinned SWE-bench selection function must exist")

        for instance_ids, count in ((["same", "same"], 1), (["one"], 2), (["one"], 0)):
            with self.subTest(instance_ids=instance_ids, count=count):
                with self.assertRaises(ValueError):
                    select_task_ids(instance_ids, seed="fixed", count=count)


class SweBenchFreezeIdentityTests(unittest.TestCase):
    def test_dataset_revision_must_match_the_frozen_commit(self) -> None:
        self.assertTrue(callable(assert_pinned_dataset_revision), "dataset pin validator must exist")
        self.assertEqual(assert_pinned_dataset_revision("c104f840cc67f8b6eec6f759ebc8b2693d585d4a"), "c104f840cc67f8b6eec6f759ebc8b2693d585d4a")
        with self.assertRaises(ValueError):
            assert_pinned_dataset_revision("main")

    def test_record_digest_uses_canonical_json(self) -> None:
        self.assertTrue(callable(canonical_json_sha256), "canonical record digest function must exist")
        self.assertEqual(
            canonical_json_sha256({"repo": "a/b", "base_commit": "abc"}),
            canonical_json_sha256({"base_commit": "abc", "repo": "a/b"}),
        )

    def test_task_directory_digest_binds_relative_paths_and_bytes(self) -> None:
        self.assertTrue(callable(hash_task_directory), "Harbor task digest function must exist")
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "task"
            (root / "tests").mkdir(parents=True)
            (root / "instruction.md").write_text("fix the bug\n", encoding="utf-8")
            (root / "tests" / "test.sh").write_text("exit 0\n", encoding="utf-8")
            first = hash_task_directory(root)
            (root / "tests" / "test.sh").write_text("exit 1\n", encoding="utf-8")
            second = hash_task_directory(root)

        self.assertNotEqual(first, second)
        self.assertRegex(first, r"^[a-f0-9]{64}$")
        self.assertRegex(second, r"^[a-f0-9]{64}$")

    def test_d1_d5_preregistration_binds_raw_inputs_and_existing_pair_order(self) -> None:
        root = Path(__file__).resolve().parents[1]
        frozen = json.loads((root / "benchmarks/cbm-savings/native-d1-d5-preregistration.json").read_bytes())
        sources = {}
        for name in ("questionManifest", "oracle"):
            binding = frozen[name]
            raw = (root / binding["path"]).read_bytes()
            self.assertEqual(hashlib.sha256(raw).hexdigest(), binding["sha256"])
            self.assertEqual(hashlib.sha1(f"blob {len(raw)}\0".encode() + raw).hexdigest(), binding["gitBlobSha1"])
            sources[name] = json.loads(raw)
        questions = sources["questionManifest"]
        ids = [row["id"] for row in questions["questions"]]
        self.assertEqual(ids, ["D1", "D2", "D3", "D4", "D5"])
        self.assertEqual(frozen["questionIds"], ids)
        self.assertEqual(frozen["repository"], questions["repository"])
        self.assertEqual(frozen["repository"], sources["oracle"]["repository"])
        for field in ("model", "reasoningEffort", "seed", "repetitions"):
            self.assertEqual(frozen[field], questions["experiment"][field])
        schedule = build_pair_trial_order(ids, seed=frozen["seed"], repetitions=frozen["repetitions"])
        self.assertEqual(frozen["trialOrder"], schedule)
        self.assertEqual(len(schedule), 15)
        self.assertEqual(sum(row["firstArm"] == "native" for row in schedule), 7)
        self.assertEqual(len({(row["taskId"], row["repetitionIndex"]) for row in schedule}), 15)
        self.assertEqual(frozen["arms"]["native"]["cbm_native"], {"enabled": False})
        self.assertEqual(frozen["arms"]["ace_optional"]["cbm_native"], {"enabled": True})
        self.assertEqual(frozen["execution"]["extraInstructions"], [])
        self.assertEqual(frozen["execution"]["nConcurrentTrials"], 1)
        self.assertEqual(frozen["execution"]["nAttempts"], 1)
        self.assertEqual(frozen["status"], "QUESTION_ORACLE_AND_ORDER_FROZEN_RUNTIME_BINDINGS_PENDING")

    def test_versioned_d5_oracle_rejects_middleware_factory_false_positive(self) -> None:
        root = Path(__file__).resolve().parents[1]
        old_freeze = json.loads((root / "benchmarks/cbm-savings/native-d1-d5-preregistration.json").read_bytes())
        updated = json.loads((root / "benchmarks/cbm-savings/native-d1-d5-preregistration-v2.json").read_bytes())
        old_oracle = json.loads((root / old_freeze["oracle"]["path"]).read_bytes())
        oracle_bytes = (root / updated["oracle"]["path"]).read_bytes()
        new_oracle = json.loads(oracle_bytes)
        self.assertEqual(hashlib.sha256(oracle_bytes).hexdigest(), updated["oracle"]["sha256"])
        self.assertEqual(
            hashlib.sha1(f"blob {len(oracle_bytes)}\\0".encode().replace(b"\\0", b"\\x00") + oracle_bytes).hexdigest(),
            updated["oracle"]["gitBlobSha1"],
        )
        self.assertEqual(updated["supersedes"], "benchmarks/cbm-savings/native-d1-d5-preregistration.json")
        self.assertEqual(updated["questionManifest"], old_freeze["questionManifest"])
        for key in ("repository", "seed", "model", "reasoningEffort", "repetitions", "questionIds", "trialOrder", "arms", "execution", "measurement", "pendingBindings"):
            self.assertEqual(updated[key], old_freeze[key])
        self.assertEqual(new_oracle["repository"], old_oracle["repository"])
        for key in ("D1", "D2", "D3", "D4"):
            self.assertEqual(new_oracle["sourceOracle"][key], old_oracle["sourceOracle"][key])
        d5 = new_oracle["sourceOracle"]["D5"]
        present = {row["symbol"]: row for row in d5["present"]}
        related = {row["symbol"]: row for row in d5["relatedNotNormalizers"]}
        self.assertEqual(present["getTRPCErrorFromUnknown"]["line"], 64)
        self.assertEqual(present["createInputMiddleware"]["line"], 215)
        self.assertEqual(present["callRecursive"]["line"], 722)
        self.assertEqual(present["TRPCError"]["line"], 95)
        self.assertNotIn("createMiddlewareFactory", present)
        self.assertNotIn("getErrorShape", present)
        self.assertEqual(related["createMiddlewareFactory"]["line"], 155)
        self.assertEqual(related["getErrorShape"]["line"], 11)
        self.assertEqual(related["getCauseFromUnknown"]["line"], 35)
        self.assertIn("getErrorFromUnknown", d5["absent"])
        self.assertEqual(new_oracle["rubric"]["pass"], old_oracle["rubric"]["pass"])
        self.assertEqual(updated["oracleReviewStatus"], "AWAITING_INDEPENDENT_REVIEW")
        self.assertEqual(updated["status"], "QUESTION_ORACLE_AND_ORDER_FROZEN_RUNTIME_BINDINGS_PENDING")

    def test_pair_order_is_frozen_and_balances_the_first_arm(self) -> None:
        self.assertTrue(callable(build_pair_trial_order), "paired execution order function must exist")
        ids = [f"task-{index}" for index in range(10)]

        schedule = build_pair_trial_order(ids, seed="fixed", repetitions=3)
        repeated = build_pair_trial_order(ids, seed="fixed", repetitions=3)
        self.assertEqual(schedule, repeated)
        self.assertEqual(len(schedule), 30)
        self.assertEqual([row["sequence"] for row in schedule], list(range(1, 31)))
        self.assertEqual(
            {row["firstArm"] for row in schedule},
            {"native", "ace_optional"},
        )
        first_arm_counts = {
            arm: sum(row["firstArm"] == arm for row in schedule)
            for arm in ("native", "ace_optional")
        }
        self.assertEqual(first_arm_counts, {"native": 15, "ace_optional": 15})
        self.assertEqual(len({(row["taskId"], row["repetitionIndex"]) for row in schedule}), 30)


if __name__ == "__main__":
    unittest.main()
