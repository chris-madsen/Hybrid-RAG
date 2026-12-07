#!/usr/bin/env python3
"""Apply a bounded correctness experiment to the exact upstream source.

The MIT-licensed upstream checkout and its license are retained, not vendored.
This is a research-only source patch, not an installed ACE runtime change.
"""
import argparse
import subprocess
from pathlib import Path

REVISION = "a7158ac2f48ca646b4527341b76f930f2aeff87e"
SOURCE_BLOB = "99df053e41a1c6de031fa3cd4f40840361a41f18"
RELATIVE = "src/pipeline/pipeline_incremental.c"

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("checkout", type=Path)
root = parser.parse_args().checkout.resolve(strict=True)
source = root / RELATIVE
def git(*args):
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()

if git("rev-parse", "HEAD") != REVISION or git("hash-object", RELATIVE) != SOURCE_BLOB:
    raise SystemExit("Unexpected upstream source revision or bytes")
if git("status", "--porcelain", "--untracked-files=no"):
    raise SystemExit("Refuse to patch a modified upstream checkout")
data = source.read_text()
anchor = "        if (force_full_on_mismatch) {"
if data.count(anchor) != 1:
    raise SystemExit("Unexpected incremental routing anchor")
# Exact no-op above is preserved. The closure route lacks the complete
# semantic corpus and its persistence path does not republish native vectors.
# Preserve the existing fallback and atomic full publication boundary.
replacement = """        bool semantic_artifacts_require_full =
            cbm_pipeline_get_mode(p) <= CBM_MODE_MODERATE ||
            cbm_pipeline_doc_candidates_enabled(p);
        if (force_full_on_mismatch || semantic_artifacts_require_full) {"""
old_reason = '            cbm_log_info("incremental.force_full", "reason", "mode_downgrade_changed");'
if data.count(old_reason) != 1:
    raise SystemExit("Unexpected force-full diagnostic anchor")
new_reason = """            cbm_log_info("incremental.force_full", "reason",
                         force_full_on_mismatch ? "mode_downgrade_changed"
                                                : "semantic_artifacts_require_full");"""
source.write_text(data.replace(anchor, replacement).replace(old_reason, new_reason))
print(git("diff", "--", RELATIVE))
