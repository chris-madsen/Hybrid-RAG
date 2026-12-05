---
date: 2026-12-05
repository: chris-madsen/Hybrid-RAG
branch: codex/cbm-native-economics-qualification
commit: 76de436d46dc4a97606708b89decd1e0a28e054f
research_question: Begin Agent B's native CBM qualification and token-efficiency implementation from current main.
status: complete
---

# Research: Agent B native CBM qualification baseline

## Scope and constraints

- Questions answered: What native-CBM Harbor qualification and treatment-activation code exists at the current main revision, what the current paired preflight proves, and what deterministic evidence already covers profile distinction.
- Explicit exclusions: no live Harbor task, model/provider request, Bifröst health request, credential inspection, profile mutation, cluster mutation, or A/C workstream changes.
- Execution environment: clean registered worktree at the source commit above; current workspace is a new branch based on `origin/main`.

## Executive summary

- The merged Agent B plan is present at `docs/plans/cbm-three-agent-qualification-plan.md`. It assigns B the Harbor treatment/measurement scope and explicitly distinguishes native A/B arms from historical ACE retrieval comparators.
- The current Harbor paired preflight does not certify a native-CBM treatment pair. After validating the legacy Hermes job identity, it returns `not_ready` with `NCBM-A10`; the paired-Harbor smoke asserts that identical jobs stay blocked and that no runtime eligibility is published.
- A separate zero-egress native Hermes probe already verifies that the pinned upstream installer changes a disposable profile from no CBM registration/skill/hook to the original native CBM registration/skill/hook. This does not prove that the Harbor adapter activates CBM, that a Harbor model selects a CBM tool, or that a provider task succeeds.
- `scripts/harbor_hermes_codex_oauth.py` configures the Hermes Codex OAuth/Bifröst route and launches `hermes --yolo chat`, but its current run path does not invoke the native CBM installer or emit a native-CBM activation receipt.
- No real-provider, real-Harbor, task-quality, or token-economics run was executed as part of this research.

## Entry points and runtime composition

| Entry | Selected implementation | Path | Evidence limit |
|---|---|---|---|
| Paired Harbor preflight | Reads two job JSON files, validates the legacy matching-job identity, then unconditionally keeps native evaluation not-ready | `scripts/feedback-loop-preflight.ts:208-228` | No Harbor job is executed here; this is preflight status only. |
| Harbor agent | Custom `HermesCodexOAuth` writes the Bifröst provider config, registers configured skills, then invokes Hermes | `scripts/harbor_hermes_codex_oauth.py:274-353` | Source inspection does not prove the actual task image, tool registry, model behavior, or provider call. |
| Native profile installer | Existing installer delegates native profile/configuration work to the selected pinned Hermes environment and the local native bootstrap | `scripts/install-hermes-worktree-routing.py:92-140, 223-250`; `integrations/hermes/ace-workspace-routing/native_bootstrap.py:72-160` | Installer code and a test do not establish Harbor runtime activation. |
| Native Hermes probe | In a dedicated disposable environment, checks absence of native CBM in the baseline profile, then invokes the original installer and checks native configuration, skill and hook | `test/hermes_native_cbm_probe.py:606-727` | This is not a Harbor task, model trial, provider-e2e or isolation certification. |

## Detailed findings

### R-01 — Agent B's declared ownership and current limits

- Claim: Agent B owns new versioned `benchmarks/cbm-savings/` inputs, native Harbor treatment activation/reporting code, related benchmark tests and new evidence reports. B is not authorized to mutate frozen historical artifacts or to claim evidence from another agent.
- Evidence: `docs/plans/cbm-three-agent-qualification-plan.md:205-231,254-281`.
- The plan defines A as no CBM, B as original native CBM, and C as B plus the narrow controller only if it is actually enabled. It requires actual profile/tool activation and prohibits treating a job flag alone as activation evidence (`docs/plans/cbm-three-agent-qualification-plan.md:204-214,254-262`).
- Limits: The plan is an execution plan; it does not independently authorize new provider egress or certify production readiness.

### R-02 — C08 is the applicable acceptance contract

- Claim: The current C08 acceptance requires matched native-CBM and baseline treatment identities, exact usage or UNKNOWN, retention of failed trials, and no causal/savings claim without actual activation, provider-wire and holdout evidence.
- Evidence: `openspec/changes/013-gateway-g11-production-acceptance/specs/gateway-real-agent-and-economics/spec.md:29-50`; `openspec/changes/013-gateway-g11-production-acceptance/tasks.md:19-22`.
- The C08 phase brief records the native-CBM amendment and keeps C08 acceptance separate from offline code/tests (`openspec/changes/013-gateway-g11-production-acceptance/phases/C08.md:1-20,54-87`).
- Limits: The phase document's historical file map and earlier plan fingerprints are not evidence that the updated native-CBM qualification has passed.

### R-03 — Existing paired feedback preflight intentionally blocks the old pair

- Claim: `harborJobIdentity` validates the two legacy Hermes job configurations and then returns `not_ready` with the reason that they do not establish distinct baseline and upstream-native CBM treatments.
- Evidence: `scripts/feedback-loop-preflight.ts:208-228`.
- The paired preflight only invokes the verifier when its prerequisite checks, including `harborJobs`, are ready (`scripts/feedback-loop-preflight.ts:461-496`).
- The offline smoke constructs the same treatment for both arms and asserts the exact NCBM-A10 block and absence of an authorized runtime (`scripts/native-holdout-runner-smoke.mjs:26-45`).
- Limits: The smoke's assertions were inspected but not executed during this research. The behavior of any live Harbor deployment is unknown.

### R-04 — Existing job identity and experiment schemas predate native A/B

- Claim: `validateMatchingFeedbackHarborJobs` matches the Hermes/model/reasoning/Bifröst/task identity and rejects direct ACE ContextEngine injection, but the identity has no native-CBM treatment declaration (`src/domain/feedback-harbor-config.ts:1-19,114-139`).
- Claim: The existing feedback experiment reports `FeedbackArm = 'native' | 'ace_optional'`, and its manifest records legacy bridge/plugin digests rather than native-CBM activation evidence (`src/domain/feedback-loop-experiment.ts:22-64,421-499`).
- Limits: These contracts are not evidence that the old ACE-optional arm is a valid native-CBM B arm; the plan explicitly excludes using the legacy projector as B/C.

### R-05 — Harbor Hermes adapter does not activate the native CBM profile

- Claim: The adapter's `run` method validates its Bifröst endpoint and writes the provider config; then it stages Hermes OAuth, exports the session and launches `hermes --yolo chat`. It does not call `scripts/install-hermes-worktree-routing.py` or validate native-CBM profile/tool-list activation.
- Evidence: `scripts/harbor_hermes_codex_oauth.py:274-353`.
- The run method rejects retired direct ACE context injection and configures the native openai-codex provider base through Bifröst (`scripts/harbor_hermes_codex_oauth.py:215-273`).
- Limits: This is a code-path observation, not an observed Harbor execution.

### R-06 — A separate native probe verifies only disposable profile activation

- Claim: The native probe starts with a profile that has no native server, hook, skill, or discovered CBM tools; after invoking the existing installer it verifies the upstream CBM command, native skill and hook, and read-tool activation (`test/hermes_native_cbm_probe.py:647-705,711-727`).
- Claim: The test is designed for an unprivileged user in a loopback-only network and private PID namespace (`test/hermes_native_cbm_probe.py:606-622`); the workflow runs it in that isolated setup (`.github/workflows/ace-hermes-task-runtime.yml:70-95`).
- Limits: This probe does not exercise the Harbor `HermesCodexOAuth` adapter, final Bifröst provider egress, Harbor model selection, accepted task outcomes, or session usage joins.

### R-07 — Historical comparator and experiment inputs

- Claim: The legacy three-arm gate labels native/ACE optional-natural/ACE forced-diagnostic, while the four-arm gate labels native/dense/hybrid/hybrid-delta; the latter hard-codes `providerEgressVerified: false` (`scripts/harbor-three-arm-gate.ts:68-103`; `scripts/harbor-four-arm-gate.ts:153-183`).
- Claim: The current CBM question set and corrected tRPC oracle are already versioned; at this source revision their file hashes are `b7f6f103a9807ec9c7bf7956e630cc3d847bd4e08a6c31633f8d5eaf495cbcbd` and `040439955989d1394747c3cfa3ea4a105a9e2119600631828bf9d521c1089b1d` respectively.
- Evidence: `benchmarks/cbm-savings/README.md`; `benchmarks/cbm-savings/typescript-d1-d5.json`; `benchmarks/cbm-savings/trpc-05ad118-oracle-v2.json`.
- Limits: Existing artifacts do not bind a current native A/B Harbor run or its actual task image/session/provider evidence.

## Data flow and dependency graph

```text
Harbor job JSON A/B
  -> scripts/feedback-loop-preflight.ts
  -> legacy identity validator
  -> NCBM-A10 NOT_READY (no paired task runtime)

Harbor Hermes job
  -> scripts/harbor_hermes_codex_oauth.py
  -> Bifröst endpoint config + OAuth staging
  -> Hermes chat loop
  -> [no native-CBM profile installation in this adapter path]

Separate zero-egress fixture
  -> scripts/install-hermes-worktree-routing.py
  -> existing native_bootstrap.py / upstream Hermes profile writer
  -> test/hermes_native_cbm_probe.py checks profile/tool discovery locally
```

## Test and provider evidence

| Test/evidence | Real or simulated | Command / artifact | Proves | Does not prove |
|---|---|---|---|---|
| `test/native-holdout-runner-smoke.mjs` source | Deterministic isolated fixture | Not run in this research | The checked-in test intends to keep identical legacy treatments blocked | Actual execution at this source revision, real Harbor, model egress, or native-CBM economics |
| `test/hermes_native_cbm_probe.py` source | Pinned Hermes/CBM in an isolated CI fixture | Not run in this research | Existing fixture exercises native profile absence/installation and local native operations | Harbor adapter activation, final provider egress, task quality or savings |
| G11 C08 spec | Normative acceptance | `openspec/changes/013-gateway-g11-production-acceptance/specs/gateway-real-agent-and-economics/spec.md` | Observable C08 acceptance requirements | Current implementation or passing evidence |
| Live provider/Harbor evaluation | NOT RUN | No live command executed | Nothing | Provider route, actual tasks, usage, quality, latency, or economics |

## Unknowns, contradictions and follow-up questions

- Effective local Harbor task image, native CBM binary location, task workspace identity, Bifröst workspace-key provisioning and allowed source/data class were not accessed.
- The current adapter's actual Harbor `tools/list` result, loaded skill/hook state, model-selected CBM calls, and full-session provider usage are unknown.
- C08 provider/model/data-egress authorization and current endpoint readiness were not inferred from the plan or accessed in this research.
- The local Hermes source checkout used for repository integration is pinned by `test/hermes_native_cbm_probe.py` and `.github/workflows/ace-hermes-task-runtime.yml` to `5b147ab036d6d19131bff8d20701b5001eab844a`. The pinned Hermes source file `tools/mcp_tool_discovery.py` and its MIT license were inspected through the exact upstream revision; a local Git clone attempt was interrupted after a fetch disconnect. No upstream implementation was copied.
- The plan refers to `scripts/prepare-harbor-feedback-jobs.ts`, but that path is absent at this revision. Related present entry points include `scripts/feedback-loop-preflight.ts`, `scripts/collect-feedback-loop.ts` and `scripts/harbor_hermes_codex_oauth.py`; absence alone does not establish a product defect.

## Code references

All repository references above are tied to `76de436d46dc4a97606708b89decd1e0a28e054f`. External source inspections used the plan's exact pins for Hermes `5b147ab036d6d19131bff8d20701b5001eab844a` and CBM `a7158ac2f48ca646b4527341b76f930f2aeff87e`. No external provider or private-data request was made.
