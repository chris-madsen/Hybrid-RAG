# Managed Hermes SDLC — local E2E handoff

The owner directed merging the offline integration before the local agent performs E2E. Do not equate merge, structural tests or native controlled fixtures with production acceptance. OpenSpec 015 remains the sole AC ledger. Keep ordinary native operation unchanged and managed production generation disabled until its protected boundary is implemented and qualified.

## Exact source and offline preflight

Use a clean checkout of merged main and a disposable Hermes checkout at upstream commit `5b147ab036d6d19131bff8d20701b5001eab844a` (v0.22.3). Record actual HEAD, source tree, native version, CBM v0.12.1, profile identity, effective configuration and protected path/permission evidence. Do not change the user's dirty worktree or existing running profiles. Reproduce the pinned dependency setup in [the native CI workflow](../../.github/workflows/ace-hermes-task-runtime.yml).

```bash
git status --short
git fetch origin main
# Only from a clean checkout:
git switch main
git pull --ff-only origin main
pnpm install --frozen-lockfile --ignore-scripts
pnpm run verify:pr
for phase in SD01 SD02 SD03 SD04 SD05 SD06 SD07 SD08 SD09; do
  node scripts/ace-phase-plan-check.mjs --change 015-hermes-native-sdlc --phase "$phase" --json --emit-canonical
done
```

With HERMES_SRC pointing at the clean pinned upstream checkout and its installed virtual environment, create a separate disposable worktree and run the actual guard/native tests without network egress:

```bash
test "$(git -C "$HERMES_SRC" rev-parse HEAD)" = 5b147ab036d6d19131bff8d20701b5001eab844a
trial="$(mktemp -d)"
git -C "$HERMES_SRC" worktree add --detach "$trial/hermes" 5b147ab036d6d19131bff8d20701b5001eab844a
python integrations/hermes/ace-sdlc-guard/install.py --source "$trial/hermes" --check
python integrations/hermes/ace-sdlc-guard/install.py --source "$trial/hermes"
sudo unshare --net -- runuser -u "$(id -un)" -- env PATH="$HERMES_SRC/.venv/bin:$PATH" \
  "$HERMES_SRC/.venv/bin/python" -B "$PWD/test/hermes_sdlc_native_trial.py" "$trial/hermes"
```

Inspect the disposable worktree before cleanup. Use the actual workflow commands for the separate guard, graph, pure-policy, namespace/source-view and route-probe tests. Do not use blanket cleanup or reset. If local environment lacks namespace support, report BLOCKED rather than substituting a mocked isolation result.

## Local agent qualification matrix

| Scope | Required observation |
| --- | --- |
| Route entry | Actual selected T0 R/I/V, T1 R/P/I/V, T2 R/S/A/P/X/I/V and bounded hotfix P/I/V; exact selected stage only; escalation and resume without replay. |
| Native authority | Protected owner assignment, claim and review; matching current task/run/claim, checkout branch and frozen inputs; denied stale or forged receipt, wrong actor, dirty tree, missing stage and modified gate. |
| Native refill | Start with one slot; then configurable three slots, observe actual owner-process overlap and next eligible refill before unrelated completion. Verify no duplicate claims and all dependency/write conflicts. |
| Isolation | Actual workers cannot read/write another workspace, private candidate, host Git objects, board/WAL, receipts, keys, protected tests or installed policy; verify subprocess and network boundary, native CBM cache and source separation. Existing namespace fixtures are a lower-bound test only. |
| Rework and budgets | Actual command failures, review rejection, rework and crash/recovery; durable concurrent reservations, exactly-once settlement, unknown usage, cancel and pause; reject stale claim between reservation and dispatch. |
| Independent planning | Two fresh isolated actual candidate sessions on identical frozen inputs, no cross-access, protected collection only after both complete, one canonical C synthesis and independently verified reviews. |
| Native wire and Harbor | Only after separate authorization and actual protected final-send integration: unchanged-body native Responses via Bifröst, exact per-send authorization and settlement including retries and auxiliary calls, complete telemetry for matched skills-only/serial/parallel trials and independent correctness. |

## Hard blocker before any managed generation

The current managed routing boundary returns `ACE_HERMES_MANAGED_PHYSICAL_SEND_NOT_QUALIFIED`. Test that refusal. Do not remove it merely to obtain a green test. Implement and qualify the actual protected final Bifröst physical-send reservation/settlement boundary and real owner-session confinement under the existing security/architecture rules; obtain applicable G02 for any new material trust-boundary choice and separate external-call authorization. Board-local budget reservations do not by themselves enforce a whole-route budget across stage-board epochs. Native Goal/rework control and actual independent review/learning acceptance also require the real owner-side integration. Do not introduce a fallback provider, second runner, database, OAuth validator or synthetic live evidence.

Record exact merged SHA, commands, observed outcomes, negative oracle, logs/evidence hashes and limitations in existing acceptance artifacts. Do not close OpenSpec checkboxes for missing evidence. If fixes are required, use scoped reviewable branches and preserve all current gates. H12 Jev is optional and not a delivery dependency.
