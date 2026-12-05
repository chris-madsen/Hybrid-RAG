"""Actual Git and subprocess evidence checks; no model, no provider."""
from hashlib import sha256
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from integrations.hermes.ace_sdlc_binding import digest
from integrations.hermes.ace_sdlc_evidence import (observe_checkout, execute_checks,
    run_trusted_offline, require_ancestor, CheckResult)
from integrations.hermes.ace_sdlc_policy import PolicyError


class EvidenceTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.git("init", "-q")
        self.git("config", "user.email", "fixture@example.invalid")
        self.git("config", "user.name", "Offline fixture")
        self.file = self.root / "check.py"
        self.file.write_text("assert 2 + 2 == 4\nprint('fixture')\n")
        self.git("add", "check.py")
        self.git("commit", "-qm", "fixture")
        self.head = self.git("rev-parse", "HEAD")
        self.checked = observe_checkout(self.root, self.head)
        self.protected = {"check.py": sha256(self.file.read_bytes()).hexdigest()}
        self.gates = {"unit": [sys.executable, "-B", "check.py"]}

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.root), *args],
                                       stderr=subprocess.DEVNULL, text=True).strip()

    def run_checks(self, **kw):
        options = dict(approved_catalog_digest=digest(self.gates),
                       protected_files=self.protected, runner=run_trusted_offline)
        options.update(kw)
        return execute_checks(self.checked, self.gates, **options)

    def test_real_command_and_evidence(self):
        receipt = self.run_checks()
        self.assertEqual(receipt["unit"]["exit"], 0)
        self.assertEqual(receipt["unit"]["command"], self.gates["unit"])
        self.assertRegex(receipt["unit"]["artifact"], r"^[a-f0-9]{64}$")
        require_ancestor(self.checked, self.head)

    def test_changed_protected_file_or_registry_denied(self):
        with self.assertRaises(PolicyError):
            self.run_checks(approved_catalog_digest="0"*64)
        self.file.write_text("print('weakened')\n")
        self.git("add", "check.py")
        self.git("commit", "-qm", "changed")
        self.checked = observe_checkout(self.root, self.git("rev-parse", "HEAD"))
        with self.assertRaisesRegex(PolicyError, "PROTECTED_GATE_FILE_CHANGED"):
            self.run_checks()

    def test_nonzero_and_wrong_result_denied(self):
        self.gates["unit"] = [sys.executable, "-c", "raise SystemExit(4)"]
        with self.assertRaisesRegex(PolicyError, "GATE_FAILED"):
            self.run_checks()
        with self.assertRaises(PolicyError):
            self.run_checks(runner=lambda *_: CheckResult(("other",), 0, "1"*64, 1))

    def test_dirty_and_stale_predecessor_denied(self):
        (self.root / "untracked").touch()
        with self.assertRaisesRegex(PolicyError, "DIRTY"):
            self.run_checks()
        with self.assertRaisesRegex(PolicyError, "PREDECESSOR"):
            require_ancestor(self.checked, "9"*40)

    def test_inherited_environment_absent_and_timeout(self):
        os.environ["ACE_FIXTURE_PRIVATE"] = "not-for-child"
        self.addCleanup(os.environ.pop, "ACE_FIXTURE_PRIVATE", None)
        self.gates["unit"] = [sys.executable, "-c",
            "import os; assert 'ACE_FIXTURE_PRIVATE' not in os.environ"]
        self.run_checks()
        with self.assertRaisesRegex(PolicyError, "GATE_TIMEOUT"):
            run_trusted_offline(self.checked, (sys.executable, "-c", "import time; time.sleep(20)"),
                                timeout_seconds=1)


if __name__ == "__main__":
    unittest.main()
