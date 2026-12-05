# Agent B B0 slice: treatment declarations, not runtime qualification

- Governing plan: `docs/plans/cbm-three-agent-qualification-plan.md`, section 6 **Agent B — local feature qualification and economics**, label **B0 — freeze the experiment and repair treatment activation**.
- Canonical acceptance: C08, `RESP-008` and `G11-017`–`G11-020` in `openspec/changes/013-gateway-g11-production-acceptance/`.
- Branch/base: `codex/cbm-native-economics-qualification`, based on `main@76de436d46dc4a97606708b89decd1e0a28e054f`.
- Slice status: **B0 partial**. This slice only adds an offline treatment-declaration contract and report field.

## Change and invariant

The paired preflight can now accept `--cbm-treatment-manifest` with declarations for a baseline and original native-CBM arm. The pure validator requires matched existing Hermes/Bifröst/task identity, one shared non-CBM runtime digest, distinct profile digests, explicit baseline CBM absence, and native-CBM binary/skill/hook digests plus unique tool IDs. Its immutable result fixes `activationEvidence` to `not-verified` and `executionEligible` to `false`.

The preflight reports `harborTreatmentDeclaration=ready` only for a structurally valid declaration pair. It **still reports `harborJobs=not_ready` with NCBM-A10**, keeps the overall manifest BLOCKED, and emits no runtime identity. Digests and tool IDs are supplied by the manifest and are not independently read or authenticated against a Hermes profile. Job flags/declarations are not activation evidence. No legacy ACE retrieval arm was renamed or reused as native CBM.

## Verification evidence

All commands ran in the registered disposable worktree against the changes based on `76de436d46dc4a97606708b89decd1e0a28e054f`; no source files changed after the final successful checks.

- RED: `pnpm exec tsx --test test/feedback-loop-experiment.contracts.test.ts` failed because the new validator export did not exist.
- GREEN: `pnpm exec tsx --test test/feedback-loop-experiment.contracts.test.ts test/feedback-preflight.contracts.test.ts` — 60/60 passed, including a CLI case where declarations validate but the preflight remains BLOCKED and omits `runtime`.
- Affected portfolio: `pnpm run test:affected` — selector chose four suites, 77/77 passed.
- Build/typecheck: `pnpm exec tsc -p tsconfig.json --noEmit` — exit 0.
- Bounded PR gate: `pnpm run verify:pr` — exit 0 on the final code/test diff and research memo. It covered typecheck, affected tests, lint, gateway-only, architecture, OpenSpec/SDLC checks and closure audits. This review memo was added afterward and checked separately with the PR-docs policy audit.
- The intermediate gateway-only audit failure came from synthetic test tool IDs containing the retired transport token; replacing only those fixture IDs with neutral `cbm.*` identifiers made the unchanged audit pass (`matchingFiles=0`). No audit rule was weakened.
- `node scripts/ace-phase-plan-check.mjs --change 013-gateway-g11-production-acceptance --phase C08 --json`: structural checks PASS, verdict `READY_FOR_PHASE_REVIEW`; G02, owner decision and real provider remain `NOT_VERIFIED_BY_THIS_CHECK` / `NOT_RUN`.
- `node scripts/sdlc-preflight.mjs --tier T2 --stage implement --task-id cbm-native-economics-qualification --plan docs/plans/cbm-three-agent-qualification-plan.md --g02 openspec/changes/013-gateway-g11-production-acceptance/design.md --json`: `REVIEW_REQUIRED`; the plan and crosswalk are present but not approved by this diagnostic. The canonical crosswalk still marks `G11-017`–`G11-020` as G02 review required, with no provider/model/egress approval.

## Four implementation review passes

These are sequential self-reviews by the implementation author, **not independent reviews**.

- **BUILD — PASS (self-review):** exact RED/GREEN, 77 affected tests, typecheck, lint and final `verify:pr` were observed. No provider boundary was called.
- **ARCH — PASS for this offline declaration slice (self-review):** immutable tagged union, pure domain validation, existing paired Harbor identity reused; the legacy experiment arm enum and runtime adapter remain untouched. No new architecture decision or provider was introduced.
- **SEC — PASS for this offline slice (self-review):** no network, credentials, profile mutation, source transfer or provider egress. The declaration cannot authorize execution; the fail-closed A10 blocker remains. Caller-supplied digests are explicitly non-attestation.
- **PLAN — PARTIAL (self-review):** B0's offline pair declaration/negative behavior is implemented. Actual Harbor adapter treatment activation, real profile/tool-list proof, task authorization, usage joins, matched smoke, B1–B4, full C08 acceptance and independent review remain open.

## Evidence stages and limitations

- Contract design: partial candidate, not an accepted new production contract.
- Adapter/runtime implementation: **not done**; this change adds no CBM activation to `HermesCodexOAuth`.
- Real-provider test: **NOT_RUN**.
- Real-agent/Harbor E2E: **NOT_RUN**.
- Benchmark/economics: **NOT_RUN**; no model task or paid call was made.
- G02 approval, owner release approval, and production/benchmark qualification: **unchanged / not established**.

Next B0 work must obtain independently observable activation from the actual Harbor task profile and adapter, then retain attempt-bound authorization/provider/session/usage evidence before any run is eligible. Do not treat this declaration preflight or its test fixtures as that proof.
