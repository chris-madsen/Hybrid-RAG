# CBM token-savings evaluation inputs

This directory contains the pinned upstream Codebase Memory v0.12.1 TypeScript D1-D5 question set and a source-derived oracle for ACE adaptation.

The question wording comes from Codebase Memory v0.12.1's working TypeScript evaluation-plan section. That document is a plan rather than a completed result set. The original published 120x five-query report does not include its original questions or raw artifacts, so these tasks must not be presented as an exact reproduction.

The historical paired observations used ACE internal CLI retrieval. For the native migration, all arms use the same Bifröst admission and final-send policy. A uses unrestricted native Hermes without CBM; B adds the original CBM tools, skill and hook; C is a separate treatment only if the additional factual control is actually enabled. The native treatment runner and live matched evaluation are not yet qualified. Never run the retired automatic projector to simulate B or C.

## Native treatment declaration preflight

`feedback-loop-preflight.ts --paired-harbor --native-job <baseline-job> --ace-job <native-CBM-job> --cbm-treatment-manifest <manifest>` can validate an offline declaration pair before a runner exists. The version-1 manifest binds the expected common non-CBM runtime digest, distinct profile digests, explicit baseline CBM absence, and the original native-CBM binary/skill/hook digests plus discovered tool IDs. Its `harborTreatmentDeclaration` check validates only the supplied declarations; the digests and tool IDs are not independently read from a Hermes profile by this preflight.

This check is informational and does not make the preflight ready. `harborJobs` remains `not_ready` with `NCBM-A10`, `runtime` stays absent, and the domain result fixes `executionEligible` to `false` with `activationEvidence: not-verified`. Actual Harbor profile activation, loaded skill/hook and tools/list evidence, model-selected calls, authorization, provider-wire receipts, accepted task quality and usage joins remain separate B0/C08 work. Do not copy fixture hashes into a run manifest or report a declaration as native-agent qualification. Normative acceptance remains [G11-017–020](../../openspec/changes/013-gateway-g11-production-acceptance/specs/gateway-real-agent-and-economics/spec.md).

The experiment uses three fresh paired sessions per question, the fixed model/reasoning identity in the question manifest, and source-oracle scoring with the upstream PASS/PARTIAL/FAIL rubric. Provider usage and every Hermes tool invocation are captured directly from session exports. Cached and reasoning counts remain subsets. Observed token ratios stay separate from causal attribution and general route certification.

`trpc-05ad118-oracle.json` records verified facts at the pinned source commit, including absent symbols and workspaces, so graders do not assume placeholders in the upstream questions are true.

## Post-merge evidence review of #435

The D1-r3 attempt 2 and D5-r1 attempt 4 reports retain observed usage,
answers, receipt counts and original reported isolation flags under
`reviewDisposition`. Their reviewed disposition is blocked pending source
and isolation evidence, not an accepted paired experiment. The older runtime's
default workspace identity does not establish that the ACE index used the
pinned tRPC corpus. Distinct local Gateway endpoints require configuration
parity evidence; SSH session counts do not prove a fresh task pod, source
identity or denied network egress. Do not mix the original descriptive
observations with the confirmatory denominator as accepted tasks. Retain all
attempts and re-establish source/receipt binding, isolated fresh environments,
matched settings and blind quality before accepting a paired result.

Queued CBM trace records are not completed provider operations. D1 has 43
completed operations plus 4 queue records, D5 has 171 plus 21. D1 total
tokens fell from 60,873 to 35,127, while uncached prompt tokens fell from
24,662 to 24,240 (about 1.7%). D5 uncached prompt tokens rose from 63,326 to
1,139,424. Neither ratio is a cash-cost estimate. Subscription inclusion,
cached token counts and unknown infrastructure costs remain separate.


**Versioned D2 source-oracle correction.** The original frozen oracle remains byte-for-byte at `trpc-05ad118-oracle.json`; the corrected oracle is `trpc-05ad118-oracle-v2.json`. Pin its file hash in any new evaluation manifest before running trials. Do not silently regrade historical observations against v2. At the pinned tRPC source, callProcedure has three direct non-HTTP call sites (localLink.ts:128, nextCache.ts:77, ssgProxy.ts:116) and two callers through its callTRPCProcedure alias (ws.ts:617, createOptionsProxy.ts:439). The HTTP request handler resolveResponse does not call callProcedure; it invokes proc(opts) directly. The previous empty directCallSites entry overstated the absence of repository callers. Question bytes and existing raw trials are unchanged.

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
