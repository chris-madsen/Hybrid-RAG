from __future__ import annotations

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
