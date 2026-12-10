"""Offline, no-network regression for per-trial Hermes gateway lifecycle."""
from __future__ import annotations

from pathlib import Path
import importlib.util
import os
import subprocess
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("cohort", ROOT / "scripts/run_harbor_cbm_cohort.py")
assert spec and spec.loader
cohort = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cohort)


def main():
    with tempfile.TemporaryDirectory() as work:
        profile = Path(work) / "hermes"
        profile.mkdir(mode=0o700)
        captured = []

        def fake_run(command, **kwargs):
            captured.append((command, kwargs))
            return SimpleNamespace(returncode=0, stdout=b"fake potentially private diagnostic")

        with patch.object(cohort.subprocess, "run", side_effect=fake_run):
            cohort.quiesce_trial_gateway(profile, executable="/opt/hermes/bin/hermes")
        assert len(captured) == 1
        command, kwargs = captured[0]
        assert command == ["/opt/hermes/bin/hermes", "gateway", "stop", "--interrupt"]
        assert kwargs["env"]["HERMES_HOME"] == str(profile)
        assert kwargs["stdin"] == subprocess.DEVNULL
        assert kwargs["stdout"] == subprocess.PIPE
        assert kwargs["stderr"] == subprocess.STDOUT
        assert kwargs["timeout"] == 35 and kwargs["check"] is False
        assert not list(Path(work).rglob("fake*"))
        for failure in (SimpleNamespace(returncode=9),
                        subprocess.TimeoutExpired("hermes", 35), OSError("missing cli")):
            with patch.object(cohort.subprocess, "run", side_effect=failure if isinstance(failure, BaseException)
                              else lambda *_, **__: failure):
                try:
                    cohort.quiesce_trial_gateway(profile, executable="/opt/hermes/bin/hermes")
                except ValueError as exc:
                    assert str(exc) == "GATEWAY_SHUTDOWN_FAILED"
                else:
                    raise AssertionError("gateway shutdown failed open")
        profile.chmod(0o755)
        with patch.object(cohort.subprocess, "run") as run:
            try:
                cohort.quiesce_trial_gateway(profile)
            except ValueError as exc:
                assert str(exc) == "PROFILE_NOT_OWNED"
            else:
                raise AssertionError("unowned profile allowed")
            run.assert_not_called()
        profile.chmod(0o700)
        cohort.clean_trial_profile(profile)
        assert not profile.exists()
        print("PASS: native per-trial stop, exact profile binding, fail-closed paths, cleanup")


if __name__ == "__main__":
    main()
