# CBM token-savings evaluation inputs

This directory contains the pinned upstream Codebase Memory v0.12.1 TypeScript D1-D5 question set and a source-derived oracle for ACE adaptation.

The question wording comes from Codebase Memory v0.12.1's working TypeScript evaluation-plan section. That document is a plan rather than a completed result set. The original published 120x five-query report does not include its original questions or raw artifacts, so these tasks must not be presented as an exact reproduction.

The treatment arm uses the normal agent-facing Bifrost route. ACE fetches source context internally through the pinned Codebase Memory CLI. The baseline uses the same Hermes model, tools, task source and Bifrost endpoint with ACE context disabled. No CBM command is exposed to Hermes.

The experiment uses three fresh paired sessions per question, the fixed model/reasoning identity in the question manifest, and source-oracle scoring with the upstream PASS/PARTIAL/FAIL rubric. Provider usage and every Hermes tool invocation are captured directly from session exports. Cached and reasoning counts remain subsets. Observed token ratios stay separate from causal attribution and general route certification.

`trpc-05ad118-oracle.json` records verified facts at the pinned source commit, including absent symbols and workspaces, so graders do not assume placeholders in the upstream questions are true.

Upstream references: [evaluation plan](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/EVALUATION_PLAN.md), [measurement guide](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/MEASURING_SAVINGS.md).
## Frozen SWE-bench Verified input

scripts/freeze_swebench_harbor_tasks.py uses the maintained Harbor adapter at commit 33e3a17b639bdb9b34a07f6418a9fe3d68fe7887. It pins the adapter dataset loader to princeton-nlp/SWE-bench_Verified revision c104f840cc67f8b6eec6f759ebc8b2693d585d4a, retains the raw test Parquet, selects ten IDs by ascending SHA-256 rank of seed + NUL + instance_id, and writes three task copies per ID. The paired arm execution order is hash-ranked and balanced before outcomes.

Run it from the pinned Harbor adapter environment in the Nix harbor-kubernetes shell:

    uv sync --locked --project <harbor-source>/adapters/swebench
    uv run --locked --no-sync --project <harbor-source>/adapters/swebench \
      python scripts/freeze_swebench_harbor_tasks.py \
      --harbor-source <harbor-source> \
      --output <external-evidence-directory>

The output path must be new and outside the ACE repository. selection.json, task-identities.jsonl, task-images.json, and frozen/task-manifest.json retain the dataset, selected task, repetition, task, and base-image identities. sourceDigest hashes the exact upstream dataset row; sourceRevision is the row's repository base commit; taskDigest hashes the official Harbor adapter output. The current freeze records the base image digests; the derived runnable task-image digests remain pending until the task image build is frozen. The generator makes no model or provider calls.
