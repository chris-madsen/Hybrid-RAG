from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from hermes_state import SessionDB

class AuxiliaryLineageTest(unittest.TestCase):
    def check_lineage(self, kind, expected):
        with TemporaryDirectory() as root:
            db=SessionDB(db_path=Path(root)/"state.db")
            try:
                db.create_session("parent", "cli", model="fixture")
                db.record_auxiliary_usage("parent", "compression", input_tokens=300)
                reason, config = {
                    "compression": ("compression", {}),
                    "reset": ("compression", {"_reset_from":"parent"}),
                    "legacy_reset": ("reset", {}),
                    "delegate": ("compression", {"_delegate_from":"parent"}),
                    "branch": ("compression", {"_branched_from":"parent"}),
                }[kind]
                db.end_session("parent",reason)
                db.create_session("child","subagent" if kind=="delegate" else "cli",
                                  model="fixture",parent_session_id="parent",model_config=config)
                db.record_auxiliary_usage("child", "compression", input_tokens=5)
                self.assertEqual(db.auxiliary_usage_by_task("child")["compression"]["input_tokens"],expected)
                self.assertEqual(db.auxiliary_usage_by_task("parent")["compression"]["input_tokens"],300)
            finally:
                db.close()
    def test_compression(self): self.check_lineage("compression",305)
    def test_reset(self): self.check_lineage("reset",5)
    def test_legacy_reset(self): self.check_lineage("legacy_reset",5)
    def test_delegate(self): self.check_lineage("delegate",5)
    def test_branch(self): self.check_lineage("branch",5)

if __name__=="__main__":
    unittest.main()
