# Local Hermes/CBM E2E verdict

Run from the ACE Git checkout after `pnpm install --frozen-lockfile --ignore-scripts`:

```bash
pnpm run e2e:local -- --mode offline
pnpm run e2e:local -- --mode smoke
pnpm run e2e:local -- --mode full
```

This is a **thin wrapper around existing checks**, not a new agent or benchmark engine. `offline` runs the existing native-CBM contracts, Hermes Responses/runtime/source/Harbor attribution contracts and Gateway audit without a model send. It **does not claim** a live Hermes/CBM E2E. `smoke`/`full` first run the same offline checks and `preflight:feedback-loop` against the configured Hermes OAuth and Bifröst subscription route; neither calls a direct provider endpoint or creates another credential store. Missing setup produces `BLOCKED` (exit 2), an observed test failure produces `FAIL` (exit 1), and only completed required checks yield `PASS` (exit 0).

## Connect an existing authorized local live run

Harbor is executed through the **existing approved k3s/Helm-managed Runner**, never by a new host-side `harbor run`. Point `ACE_E2E_LIVE_RUNNER` to the **absolute path of the existing trusted executable** that starts the prepared local Hermes/Harbor task and collects the real independent verifier evidence. The wrapper itself does not install this executable, provision credentials, build images or authorize provider egress.

```bash
export ACE_E2E_LIVE_RUNNER=/absolute/path/to/your/existing-approved-local-e2e-command
pnpm run e2e:local -- --mode smoke
```

The executable is invoked without a shell with `--mode smoke|full --result /private/run/live-result.json`. It must execute the real allowed task, not replay fixtures, and create its own evidence files **inside the private run directory** next to `live-result.json`. Evidence paths must be flat regular filenames (no directories or symlinks). It writes a JSON report only after the actual independent verifier has run:

```json
{
  "schemaVersion": 1,
  "mode": "smoke",
  "sourceCommit": "<the exact 40-character ACE checkout HEAD>",
  "checks": {
    "hermes_session": {"status": "PASS", "evidence": {"path": "hermes-session-observation.json", "sha256": "<sha256 of file bytes>"}},
    "cbm_tool_call": {"status": "PASS", "evidence": {"path": "native-cbm-call-observation.json", "sha256": "<sha256>"}},
    "bifrost_physical_send": {"status": "PASS", "evidence": {"path": "gateway-physical-attempt-observation.json", "sha256": "<sha256>"}},
    "task_verifier": {"status": "PASS", "evidence": {"path": "harbor-verifier-observation.json", "sha256": "<sha256>"}}
  }
}
```

`full` additionally requires `tool_continuation`, `compaction_resume`, `source_freshness` and `policy_negative_case` with the same `status`/`evidence` shape. A missing check or an explicit `BLOCKED` cannot become PASS. `FAIL` takes precedence. An attested artifact's bytes and SHA-256 are checked locally; an arbitrary JSON assertion is not independent proof of a real model call. The operator's underlying trusted verifier must establish that provenance. Full A/B token savings and production certification are **separate** acceptance gates.

The wrapper emits a minimal console verdict and retains `report.json`, per-step logs, preflight manifest and live evidence under the private `$HOME/.local/state/ace-e2e/run-*` directory (or an operator-owned `--output` directory). Files are created with owner-only permissions; keep raw session exports, OAuth credentials and provider transcripts out of Git. The `report.json` contains no raw command arguments or credential contents. The system never treats a historical CI PASS, offline fixture, missing token usage or an unavailable provider as a successful live test.

## Scope

Use `offline` after ordinary source changes; `smoke` after local runtime changes; `full` when the trusted live runner already covers continuation, compaction, freshness and the negative policy case. `full` is not a D1–D5/SWE-bench quality comparison. This wrapper adds only orchestration and a report format; it neither changes the current supported CBM pin nor deploys the experimental binary.

## CBM D1–D5 benchmark mode (not new authored questions)

```bash
pnpm run e2e:local -- --mode benchmark
# Select the distinct owner-requested medium-reasoning cohort:
pnpm run e2e:local -- --mode benchmark --benchmark-cohort medium
# Re-grade genuine already-collected Harbor pairs, without another model run:
pnpm run e2e:local -- --mode benchmark --benchmark-results /private/harbor/collected
# Or connect the approved existing local k3s/Hermes benchmark launcher:
ACE_E2E_LIVE_RUNNER=/absolute/path/to/approved-runner pnpm run e2e:local -- --mode benchmark
```

The **questions are not synthesized by this runner**. It reuses the unchanged public [CBM v0.12.1 TypeScript D1–D5 prompts](../../benchmarks/cbm-savings/typescript-d1-d5.json) from [the upstream working evaluation plan](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/EVALUATION_PLAN.md), the original [tRPC source oracle v2](../../benchmarks/cbm-savings/trpc-05ad118-oracle-v2.json) and [preregistered order](../../benchmarks/cbm-savings/native-d1-d5-preregistration.json). The independently reviewed and merged [D5 correction PR #605](https://github.com/chris-madsen/Hybrid-RAG/pull/605) provides the preferred versioned v3 source oracle and v2 preregistration; the runner selects them automatically. Older checkouts with only D5-v2 remain diagnostic and cannot produce a benchmark PASS. Their exact SHA-256, five questions, three repetitions, original tRPC source SHA and 15 paired trial identities are checked before any numerical verdict. The upstream 120x report is not reproducible from its unavailable raw inputs. The task questions are known, not a held-out unseen dataset.

The default is the historical xhigh protocol. Use the explicit `--benchmark-cohort medium` selector for both execution and re-grading of the separately frozen medium protocol; do not combine results across reasoning efforts. When explicitly selected, the launcher receives the same `--benchmark-cohort` argument. The dataset identity binds the upstream CBM question manifest, while task source revisions bind the pinned tRPC checkout.

The baseline arm is ordinary Hermes **without** native CBM; treatment is identical Hermes/route/model/source **with** upstream CBM tools, skill and hook. The two arms must run as 15 matched pairs / 30 independent sessions via the already-approved Harbor k3s/Helm runtime. Neither this wrapper nor CBM itself can collect physical provider tokens. The existing `scripts/collect-feedback-loop.ts` must produce `metrics.json`, `task-manifest.json` and `manifest.json` in the supplied directory from the real Harbor results and independently graded responses. The benchmark uses those files rather than a new collector or an invented judge. No new Harbor job configurations or task prompts are generated here.

The main outcome is **all model input+output tokens, including failed attempts, divided by independently accepted PASS tasks**, compared between arms. It reports accepted counts, the observed ratio, source/file identities and the 5x target. CBM's published [measurement guide](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/docs/MEASURING_SAVINGS.md) explains the separate full-session versus answering-window metrics; this adaptation uses full-task usage and an accepted-task denominator. Cached-input and reasoning-output subsets are not added a second time. Any quality regression fails. Missing attempts, usage, grading, source bindings, or full provider-acceptance evidence produce BLOCKED rather than a false 5x PASS; below-target savings with accepted evidence produce FAIL. An observed ratio in a BLOCKED report is diagnostic only.

With the approved live launcher, invoke it as `--mode benchmark --result /private/run/benchmark-run-result.json`. It must run the same frozen cohort through existing local Harbor, independently validate task/results, call the existing feedback collector, and write **only** `{"sourceCommit":"<exact current ACE HEAD>","resultDirectory":"/absolute/private/harbor/collected"}` to the result path. The collector inputs remain private. The runner checks source/CBM question hashes again before grading; it does not skip the local OAuth/Bifröst safety checks owned by the approved launcher. No local runner or accepted paired results available means BLOCKED (exit 2), not a green offline benchmark.

## GitOps prerequisite for live Harbor runs

The trusted Harbor Runner is published only from merged main source. The local
Flux target watches infra/k8s/harbor-sandbox; its run queue is intentionally
empty until a reviewed request pins a published Runner digest, frozen task
manifest, unique release/Job name and retained output PVC. The request reaches
the cluster only after merge and Flux reconciliation. Do not import a feature
branch image, run an imperative Helm install, or create a Job directly in the
owner cluster.

The live launcher required by ACE_E2E_LIVE_RUNNER must submit or observe this
reviewed GitOps run and return the independently collected evidence receipt.
No live launcher is currently installed, and a rendered chart does not prove a
GHCR pull or Flux-managed Harbor execution. Follow the post-merge smoke and
paired-run sequence in the Harbor GitOps benchmark plan before using benchmark
results as economic evidence.

The public D1-D5 benchmark returns BLOCKED while independent physical usage and blind quality are unverified, even if a collector manifest self-declares release acceptance. Its observed factor, when available, is diagnostic Harbor-reported session tokens per verifier-pass task, not a certified 5x result. Explicitly invalid Harbor rewards are unknown (recorded exceptions remain failures).

### Serial medium-cohort execution inside the trusted Runner

The medium-only scripts/run_harbor_cbm_cohort.py is the in-container
execution driver, not a host-side GitOps submitter or evidence grader. A
reviewed run may mount the exact driver at /input/run_harbor_cbm_cohort.py
and invoke /opt/harbor/bin/python /input/run_harbor_cbm_cohort.py in the
published Runner, using the existing trusted Runner chart, a fresh work volume
and a unique retained output PVC. The input ConfigMap must contain the reviewed
driver, run-manifest.json, preregistration.json, questions.json,
task-manifest.json, order.json and task.tar.

The run manifest binds the archive, question/task manifests, preregistration,
order, tRPC source, task image, Gateway and treatment. The archive contains
exactly three regular files per frozen task and one single-trial job JSON per
ordered arm. Job names use the global trial sequence (01–30); their paths and
hashes are recorded in the order manifest. Each arm uses a fresh run-local
Hermes profile. The driver validates and preserves results and stops at the
first execution, isolation, artifact or usage failure without retries.

The driver retains a private progress report and per-trial logs under
/output. COMPLETE_REPORTED_ONLY means execution completed with reported
usage and retained artifacts; it is not acceptance, independent blind grading
or physical-provider usage verification. The existing collector and
independent verifier are still required before producing the host-side
benchmark receipt. An offline prepared archive is not permission to queue it.

For a completed serial cohort, pass the retained native-results.json and
ace-results.json indexes as the two aggregate arguments to
scripts/collect-feedback-loop.ts. Each index references the 15 original
Harbor job and trial result.json files by relative path and SHA-256, with\nanswer and native session digests. Do not construct
replacement aggregates or rewrite per-trial rewards. A verifier result with
artifact_integrity=1 is only an artifact check: independent answer quality
remains unknown, and missing admission/physical usage remains unverified.
The original single-aggregate collector behavior is unchanged.

The CBM grader also reports the descriptive full-cohort reportedTokenFactor
and reportedTokenReductionPercent when every trial's reported counters are
available. These are not quality-adjusted or independently verified physical
savings. The existing per-verifier-pass observedFactor and acceptance limits
remain unchanged. The sourceDigest of each fixed-question task must match the
preregistered tRPC archive SHA-256, not merely its Git revision.

Use the existing serial cohort inputs (frozen task-manifest, question and
preregistration bytes, order and task archive) to create a normal GitOps run
directory with the published Runner digest:

    python3 scripts/prepare_harbor_cbm_run.py \
      --candidate "$EVIDENCE/cohort-run-input-candidate" \
      --output "$EVIDENCE/cbm-medium-20261210-r1" \
      --runner-image "$RUNNER_IMAGE" \
      --runner-source "$RUNNER_SOURCE_COMMIT" \
      --runner-publication "$RUNNER_PUBLICATION_URL" \
      --runner-inputs "$RUNNER_INPUTS_JSON" \
      --task-inputs "$TASK_IMAGE_INPUTS_JSON"

Use both exact metadata files from the same attested main-only publication.
The materializer defaults to `--tool-search-mode off`, exposing the native
CBM tools directly. Deferred disclosure (`eager-core-manifest`) is an explicit
experiment and must not silently become the default for a new run. Historical
frozen runs retain their own mode and evidence.
The materializer rebinds the run namespace, current task image, native binary
digest and native source commit in all jobs, preserves the source and pair
order, and recomputes task and job hashes. The serial driver verifies the
publication identities before any model call. It does not launch a trial or change the active queue. Copy the
new directory into the existing runs directory for the ordinary reviewed
queue request; the same trusted chart and retained output claim are used.
