# CBM token-savings evaluation inputs

This directory contains the pinned upstream Codebase Memory v0.12.1 TypeScript D1-D5 question set and a source-derived oracle for ACE adaptation.

The question wording comes from Codebase Memory v0.12.1's working TypeScript evaluation-plan section. That document is a plan rather than a completed result set. The original published 120x five-query report does not include its original questions or raw artifacts, so these tasks must not be presented as an exact reproduction.

The generic credential preflight in Harbor expects an API key, while Hermes openai-codex subscription authentication does not use one. Both paired jobs must set top-level skip_credential_checks: true to defer only that generic check; the pinned ACE Hermes adapter still validates the dedicated OAuth store and Bifröst endpoint before setup or model calls.

The historical paired observations used ACE internal CLI retrieval. For the native migration, all arms use the same Bifröst admission and final-send policy. A uses unrestricted native Hermes without CBM; B adds the original CBM tools, skill and hook; C is a separate treatment only if the additional factual control is actually enabled. The Harbor treatment now installs the original CBM Hermes server, skill and pre-LLM hook into a task-local Hermes profile. Before Hermes starts it requires a fresh pinned-source index, exact stable project name, matching root/SHA status, and a representative source-symbol query. This implementation is not qualified until the pinned runner image and a matched live job pass.

The experiment uses three fresh paired sessions per question, the fixed model/reasoning identity in the question manifest, and source-oracle scoring with the upstream PASS/PARTIAL/FAIL rubric. Provider usage and every Hermes tool invocation are captured directly from session exports. Cached and reasoning counts remain subsets. Observed token ratios stay separate from causal attribution and general route certification.

Report full-session tokens as the primary adopter-cost measure. Count every tool call, including CBM discovery calls, retries, errors and zero-result calls. Keep index/status/representative-query preflight outside the Hermes session and retain its redacted receipt and upstream daemon diagnostics log separately. The upstream 120x figure is query-scoped; compare only matching directly measured windows and never relabel full-session ratios as a reproduction of that figure.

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

### Native project identity

The enabled treatment's `project_name` pins the name returned by the original CBM index operation for the canonical task checkout; it is not an alias or a name override. The activation helper omits the native `name` argument and rejects a different returned project. This preserves the upstream session-project watcher relationship. Do not reproduce the upstream naming/sanitization algorithm in the runner, or create a second index just to obtain a friendly name. A watched index still has a post-edit convergence window; watcher presence is not immediate freshness proof.

### Local R&D credentials (owner decision 2026-12-06)

Both explicit paired arms reuse the existing Hermes subscription OAuth staging, refresh-state synchronization and cleanup lifecycle in owner-controlled local Harbor tasks. Use a dedicated Hermes auth store, serial trials and the configured Bifröst Responses route. The former unconditional NCBM-A10 startup block is removed for this local workflow; the existing actual credential and route checks remain. No production credential-isolation certification is implied. Do not use another agent's active auth store, share it across concurrent runs, or publish credentials in evidence. Production hardening remains separate from functional and economics testing.

### Optional treatment declarations

The optional `--cbm-treatment-manifest` input to paired preflight records the expected baseline/native profile digests, shared runtime digest and native binary, skill, hook and tool identities. The check is informational, not an additional startup gate. It is not proof of actual activation or execution eligibility; collect actual runtime evidence separately.

## Native D1-D5 preregistration (Agent B, 2026-12-07)

[The frozen question/oracle/order record](native-d1-d5-preregistration.json) binds the unchanged question manifest and corrected oracle v2 by exact raw-file SHA-256 and Git blob identities. It reuses `build_pair_trial_order` from the existing SWE-bench freezer: 15 pairs, 7 baseline-first and 8 CBM-first, no outcomes used. The existing Python regression independently recomputes both hashes and order. The record is deliberately not a runnable Harbor job or a `FeedbackTaskManifest`: it is the fixed-question preregistration, not a previously unseen holdout. The actual task directories, runner/task image digests, matched job/profile hashes and candidate binary remain to be bound with the existing freeze/preflight machinery. Do not copy the historical Docker/Codex job templates into the new cohort. Use the existing Helm Runner, subscription route and two explicit Hermes profiles, no additional prompt additions. Smoke/provisional attempts are retained separately; they cannot be silently promoted to the confirmatory cohort.

The repository-level Hermes and Harbor pins are recorded; actual installation identities are not observed here. Agent B's current hosted session has GitHub API access but no local k3s, Hermes, Harbor, Nix or authorized model runtime. B1 local preflight and B3 live smoke are BLOCKED; B2 static question/oracle/order freeze is prepared for CI verification. B4 must reconcile actual physical usage including failure/retry/child/auxiliary calls; native cumulative session snapshots and matched unsigned receipt subsets are diagnostic, not additive ledgers. B5 uses all attempted tokens divided by accepted tasks; no ratio for missing data or zero accepted tasks. B6 reuses the already pinned SWE-bench selection script only after D1-D5 protocol qualification; neither image creation nor model trials have been run here. See [parallel plan](../../docs/plans/2026-12-07-native-cbm-p0-p1-p2-three-agent-completion.md). Coordinate existing OpenSpec 017 / #588 rather than changing credentials or the Runner boundary in this slice.

### Materializing the fixed D1-D5 cohort

After the actual local task identity records have been generated from the pinned tRPC checkout and runnable task definitions, reuse the existing freezer (no new runner):

```sh
pnpm exec tsx scripts/freeze-feedback-task-manifest.ts \\
  --tasks "$EVIDENCE/task-identities.jsonl" \\
  --dataset-id upstream/codebase-memory-typescript \\
  --dataset-revision a7158ac2f48ca646b4527341b76f930f2aeff87e \\
  --dataset-sha256 3699481ece540129b4456afb5e2172ce6af14a0c57e6fc355dc1b9b496054258 \\
  --repetitions 3 --output "$EVIDENCE/frozen" \\
  --main-id D1 --main-id D2 --main-id D3 --main-id D4 --main-id D5
```

The dataset revision/hash bind the upstream question manifest's source and bytes; each record must independently bind the actual tRPC revision/source digest, task digest and base relative task directory. The five known public questions use `selection: main`, an explicitly empty holdout and 15 repeated identities. No new selection schema and no fabricated unseen tasks. Keep the existing preregistered pair order (do not use manifest list order as execution order). Each of the 15 byte-identical-per-question task copies must have its own frozen relative path, with its native `[task].name` equal to the namespaced Harbor package name (e.g. `chris-madsen/hybrid-rag-cbm__d1` for D1). The collector binds absolute Harbor `task_id.path` and that exact package name to one repeat, not a display name shared by all three copies. For results exported from the trusted Runner to a different host directory, pass `--harbor-task-root /work` to `collect:feedback-loop` when the reviewed job used `/work/tasks/...`; the default remains the local freezer root. This option records the runtime root without accepting suffix matches or rewriting retained results. Use the full collector model identity `openai-codex/gpt-6-luna`; the preregistration uses the unqualified model name. This path binding is not itself proof of the actual file/image bytes. Actual source, task images, runner and final native CBM treatment remain separately qualified by the existing preflight. Existing release acceptance still requires its separate holdout and provider/quality/cost evidence; the public D1-D5 main cohort stays diagnostic under that gate. Do not copy fixture hashes from tests or call the freezer before the actual identity inputs exist. No live task materialization or model run is claimed here.

## D5 oracle v3: review required before native live A/B

The original [native D1–D5 preregistration](native-d1-d5-preregistration.json) and its oracle v2 remain immutable for prior evidence. A new [versioned v3 oracle](trpc-05ad118-oracle-v3.json) with [v2 preregistration](native-d1-d5-preregistration-v2.json) keeps the same original question bytes, pinned tRPC source, model/effort, seeded 15-pair arm order and published PASS/PARTIAL/FAIL baseline rubric. It only reclassifies source-confirmed D5 findings, before the next native model trials: `getTRPCErrorFromUnknown` (TRPCError.ts:64) is the primary normalizer; `TRPCError` (line 95) constructs typed errors; `createInputMiddleware` (middleware.ts:215,224) catches parsing causes and constructs BAD_REQUEST; `callRecursive` (procedureBuilder.ts:722,756) converts caught causes using the primary normalizer. `getErrorShape` formats already typed errors for the wire, `getCauseFromUnknown` converts to a generic Error, and `createMiddlewareFactory` builds middleware without handling unknown exceptions. The oracle includes the exact pinned Git blob identities of the cited source files. It does not claim exhaustive repository-wide recovery or exact reproduction of the published 120x query window.

**Do not silently regrade historical v2 observations.** An independent grader must review these exact v3 source distinctions before results are accepted. Both raw question and new oracle SHA-256 are pinned; model execution, provider completeness and economic success remain NOT_RUN/UNKNOWN. This versioned correction is methodological, not an already-measured quality result.

## Separate medium-reasoning cohort (2026-12-10)

The owner-requested gpt-6-luna / medium experiment has its own [preregistration](native-d1-d5-preregistration-medium-v1.json), bound to the exact corrected v2 record. It preserves the five questions, oracle v3, tRPC source, 15-pair order, stop rules and measurement policy. It does not supersede or regrade the xhigh cohort. Select it explicitly with `pnpm run e2e:local -- --mode benchmark --benchmark-cohort medium`. The approved launcher, when installed, must honor the selected cohort; collector reports with the other reasoning effort are rejected.

The grader matches `dataset.revision` and `dataset.rawSha256` to the upstream question source commit and question-manifest bytes, as required by the freezer command above. Each task's source revision remains the pinned tRPC commit. Neither a frozen protocol nor a passing grader fixture is a live measurement. Physical usage, independent grading and runtime binding are still required; no release acceptance is inferred from this known-question cohort.

### Native final-answer protocol (new runs only)

Package a new frozen candidate with scripts/prepare_harbor_cbm_run.py --native-answer and the existing candidate/output/runner arguments. The package validates the original task digests, preserves the original candidate, removes only the synthetic file-writing instruction from both arms, and freezes new task hashes. The native task verifier checks pinned source identity and a clean checkout, not answer quality. The trusted cohort driver validates the final ATIF agent step against the final native assistant message; the version-2 result index binds both raw artifacts and the exact answer bytes. The existing collector revalidates the hashes and answer. No extra terminal tool call is needed. Historical version-1 indexes and task definitions remain supported unchanged. artifact_integrity is not a semantic grade; independent source-oracle assessment is still required.

### Short diagnostic pair (not a confirmatory cohort)

The existing packager accepts `--diagnostic-task D4 --diagnostic-repetition 1` (or any preregistered D1–D5 pair and repetition 1–3) with the same published Runner/task identities and `--tool-search-mode cbm-primary`. The driver validates every frozen task and all 30 job configs before selecting the two arms in preregistered order. It retains both complete raw results, usage and answer hashes in `cohort-progress.json`, marked `COMPLETE_DIAGNOSTIC_REPORTED_ONLY`. No full-cohort indexes are emitted; these two sessions are not confirmatory evidence. Without these flags the full 30-trial path is unchanged.

The opt-in `graph-primary` policy uses the same native auto-loaded CBM skill as `cbm-primary`, with direct symbol/definition and source retrieval plus structured native reads. Text search, shell, editing and process control remain available through the scoped native Hermes Tool Search bridge; all authorized CBM tools remain reachable. Baseline remains fully direct. The mode is recorded in every job and its run manifest; use the same policy for all tasks in a confirmatory cohort. No task, oracle, scoring, provider or reasoning changes are made by selecting it.
