# NCBM integrated review — 2026-12-04

Reviewed combined candidate #442 and workstreams #439, #440, #441, plus security/lifecycle changes #436. #437 is the superseded automatic projection implementation, not a component of the migration. The authority is [the replacement plan](../plans/2026-12-04-native-cbm-integration-replacement.md), including its owner clarifications. No separate source replicas, alternative semantic retrieval, extra context limits, custom index or orchestration are introduced.

## Acceptance crosswalk

| Gate | Review disposition |
| --- | --- |
| A01 | Combined normative changes reviewed; exact-head structural gates still required. |
| A02 | Upstream native activation, skill and hooks implemented; actual host activation and model-selected calls need qualification. |
| A03 | Workspace identity, scoped routing, receipt and shared-worktree checks implemented. Explicit trusted-workspace approval is not independent path-isolation proof. |
| A04 | Native graph tools and upstream CLI exercised; full real-agent continuation/compaction evidence not established. |
| A05 | Upstream hook/skill default; no additional semantic controller. Do not invent a separate treatment C absent a distinct enabled policy. |
| A06 | Byte-preserving subscription-only admission, provider/model/destination/data/secret authorization and single-use physical-send receipts implemented. Direct local ALLOW is not actual upstream delivery. |
| A07 | Unattested named-call visibility and audit reconciliation; UNKNOWN remains distinct from explicit non-use; no candidate execution provenance invented. |
| A08 | Active automatic projection, semantic planner and duplicate index removed. Independent structural, LSP and historical readers retained. Retired holdout not callable as an active benchmark. |
| A09 | Real compiled admission and native edit/rename/delete probes pass in host CI; zero-egress container, full suite and real subscription/agent loop not yet accepted. |
| A10 | BLOCKED: existing Harbor adapter/preflight do not establish different baseline/native CBM treatments, so old paired jobs must not report READY. No valid token/quality comparison. |
| A11 | BLOCKED: exact-head CI and actual evaluation/release evidence absent. Do not merge/deploy. |

## Integration corrections

- 9a3dc65: repair duplicate Go merge content, native route oracles, source-authorization mutation anchor and unknown evaluation state.
- 14dfd48: Helm passes explicit trusted-workspace configuration, default false; expose original native activation through existing installer. External egress still requires independent allowlists and approval.
- 38acfde: replace the retired compiled projection E2E with actual byte-bound RPC admission and independent upstream CBM lifecycle; exercise replay, mutated body, forged receipt, child worktree and restart checks; update G11 local denial without claiming provider delivery.
- Follow-up: align structural audit with the subscription route, use existing iproute2-equipped diagnostic image and add iproute2 to disposable Harbor fixture images, fail closed for unqualified paired jobs. Move obsolete holdout obstruction after actual native image smoke and expose explicit A10 failure, not a skipped or passing holdout.

## Evidence and remaining work

At 9a3dc65 the full TypeScript test section reported 695 passed, zero failed, eight skipped; lint then failed and was corrected. At 38acfde, GitHub Actions reported success for real CBM v0.12.1 and upstream lifecycle (job 145290695489), pinned Bifröst build, connector, contract codegen, targeted mutations, Linux reflink/overlay and macOS APFS qualification. CI tested the generated merge revision; the host probe emitted both native-admission-pass and native-lifecycle-pass. The zero-egress job failed because ip was unavailable (145290695597), and the full suite failed at an outdated structural route assertion (145290695108); fixes above are pending exact-head verification. The Hermes runtime probe failed to resolve is-number from /usr/local/bin/[eval] in a sibling terminal (145290695235). This and pnpm migration graph/integrity/platform parity remain open. The earlier macOS dirty-worktree failure was not waived; the later qualification passed. Do not infer platform-wide readiness.

The remaining native-agent benchmark needs an explicit, source-bound A/B treatment activation using the original Hermes/CBM installer and equivalent tasks, model, route, compaction, dependency cache and execution environment. Run real tasks and retain complete usage/quality evidence; test tool continuation and actual provider bytes, streaming, retry/cancellation and real denial. Owner-approved trust is not source-history proof. Do not claim C or 5x without evidence. The review did not use live provider credentials, deploy, merge or run paid trials. Local Git checkout was unavailable (DNS); all observed tests above are hosted CI evidence.

## Follow-up cross-PR review

Git compare at d8fad99 proves that the then-current heads of #436, #439, #440 and #441 are ancestors of this integration branch; #437 is divergent and intentionally superseded. The sibling background failure is upstream: pinned Hermes tools/process_registry.py spawn_via_env records the resolved cwd but invokes env.execute without it. The scoped Docker spawn adapter now enters the native-resolved directory in the actual background shell, with quoted path and failure before user command; no process manager or dependency resolution is replaced. Both upstream source seams are pinned. Remove the adapter when the upstream native fix is qualified. The existing real sibling probe additionally asserts the correct branch in the surviving background jobs. Hosted real Docker rerun required; not yet certified.

A01 normative crosswalk: ADR-021/006/007 and decision register now explicitly supersede the old projector; OpenSpec 010 ownership, 013 native Responses and real-agent/economics, and 014 delivery/provenance requirements express the native contract while retaining denial, source and historical evidence invariants. Historical design/phase notes are explicitly scoped; dependent G02 fingerprints need requalification rather than retroactive acceptance. A10 remains blocked, not replaced by historical paired results.

Harbor lifecycle review: configuration and command validation now precede credential staging, and partial staging, run, export and sync failures all enter the credential cleanup path. An incomplete staging operation cannot overwrite the host auth store. Offline contract cases cover those failure branches; hosted results are required. The original frozen tRPC oracle has been restored byte-for-byte; the corrected D2 oracle is separately versioned and must be explicitly pinned for future evaluations. Prior trial outcomes remain historical.

Reconciled the 18 dependent C01-C08 and AR01-AR10 phase briefs with the amended canonical design/spec fingerprints. Each phase has a scoped migration instruction identifying preserved obligations and superseded execution paths; historical records are retained. The existing freshness checker is unchanged. This rebind does not satisfy owner/G02 or live behavioral acceptance. The prior focused and strict checks correctly failed on stale inputs after the normative amendment. Re-run both at the new head.


## CI and shared-store follow-up

At 37799a9, job 145308792655 passed actual Hermes background cwd, sibling lifecycle and reuse of the global pnpm store across container removal and fresh offline worktree install. Job 145308792850 passed project and global layouts, with 142 installed packages and no required version missing or introduced. The zero-egress native job 145308793775 passed all three task image admission/lifecycle probes; its final unconditional A10 exit was a blocker marker rather than a test. Replace that marker with actual zero-egress CLI/preflight regression assertions, and add an actual native discovery baseline before the upstream activation probe. The paired preflight must still exit 2/BLOCKED for identical treatments and cannot emit an authorized runtime. This is a distinction between offline PR CI and release qualification, not an A10 success claim. Actual distinct Harbor activation, source provenance and live matched economics remain unqualified. The separate pnpm strengthening in eda9946 compares installed logical graph shape and all lock identities/integrities/OS-CPU metadata, not npm-vs-pnpm edge equivalence or all-platform release migration. No live provider calls or deployment.
