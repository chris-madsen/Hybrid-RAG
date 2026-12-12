# Managed Hermes SDLC — local E2E handoff

The owner directed merging the offline integration before the local agent performs E2E. Do not equate merge, structural tests or native controlled fixtures with production acceptance. OpenSpec 015 remains the sole AC ledger. Keep ordinary native operation unchanged. Exercise managed generation through the existing configured Bifröst subscription route; no additional spending gates.

## Exact source and offline preflight

Use a clean checkout of merged main and a disposable checkout of [the ACE Hermes fork](https://github.com/chris-madsen/hermes-agent) at the exact `hermesRevision` in `infra/k8s/harbor-sandbox/runner-image-inputs.json` (the same base as Harbor). Record actual HEAD, source tree, native version, the pinned native CBM, profile identity, effective configuration and protected path/permission evidence. Do not change the user's dirty worktree or existing running profiles. Reproduce the pinned dependency setup in [the native CI workflow](../../.github/workflows/ace-hermes-task-runtime.yml).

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

With HERMES_SRC pointing at the clean pinned fork checkout and its installed virtual environment, create a separate disposable worktree and run the actual guard/native tests without network egress:

```bash
revision="$(python -c 'import json; print(json.load(open("infra/k8s/harbor-sandbox/runner-image-inputs.json"))["hermesRevision"])')"
test "$(git -C "$HERMES_SRC" rev-parse HEAD)" = "$revision"
trial="$(mktemp -d)"
git -C "$HERMES_SRC" worktree add --detach "$trial/hermes" "$revision"
python integrations/hermes/ace-sdlc-guard/install.py --source "$trial/hermes" --check
python integrations/hermes/ace-sdlc-guard/install.py --source "$trial/hermes"
sudo unshare --net -- runuser -u "$(id -un)" -- env PATH="$HERMES_SRC/.venv/bin:$PATH" \
  "$HERMES_SRC/.venv/bin/python" -B "$PWD/test/hermes_sdlc_native_trial.py" "$trial/hermes"
```

The Guard remains the canonical ACE-owned patch and is installed only into the explicit host worktree; the ordinary Harbor Runner does not gain access to managed board state. The previous upstream pin remains available for rollback, not as the recommended runtime. Inspect the disposable worktree before cleanup. Use the actual workflow commands for the separate guard, graph, pure-policy, namespace/source-view and route-probe tests. Do not use blanket cleanup or reset. If local environment lacks namespace support, report BLOCKED rather than substituting a mocked isolation result.

## Local agent qualification matrix

| Scope | Required observation |
| --- | --- |
| Route entry | Actual selected T0 R/I/V, T1 R/P/I/V, T2 R/S/A/P/X/I/V and bounded hotfix P/I/V; exact selected stage only; escalation and resume without replay. |
| Native authority | Protected owner assignment, claim and review; matching current task/run/claim, checkout branch and frozen inputs; denied stale or forged receipt, wrong actor, dirty tree, missing stage and modified gate. |
| Native refill | Start with one slot; then configurable three slots, observe actual owner-process overlap and next eligible refill before unrelated completion. Verify no duplicate claims and all dependency/write conflicts. |
| Isolation | Actual workers cannot read/write another workspace, private candidate, host Git objects, board/WAL, receipts, keys, protected tests or installed policy; verify subprocess and network boundary, native CBM cache and source separation. Existing namespace fixtures are a lower-bound test only. |
| Rework and usage | Actual command failures, review rejection, rework and crash/recovery; native pause, cancel and retry; confirm existing Hermes token reporting, including unknown usage without preventing a valid claim or request. |
| Independent planning | Two fresh isolated actual candidate sessions on identical frozen inputs, no cross-access, protected collection only after both complete, one canonical C synthesis and independently verified reviews. |
| Native wire and Harbor | Use the existing authorized native Responses via Bifröst; verify unchanged-body and existing per-send authorization including retries and auxiliary calls. Confirm native token display. Matched Harbor comparison is optional, not an E2E startup prerequisite. |

For long managed profile paths, native CBM needs a shorter Unix socket parent. The installer retains the profile-private cache and derives a distinct owner-private `CBM_RUNTIME_DIR` under the root-owned sticky `/tmp` only when the original path exceeds the native socket limit. It does not share daemons, relax directory validation or move graph data. A missing or replaced runtime directory fails closed; if the operating system clears `/tmp`, explicitly reactivate that dedicated profile using the existing installer. Do not remove live runtime directories.

## Run managed generation using existing configuration

The owner explicitly removed additional subscription-spend admission. Reinstall the updated pinned guard and routing plugin into the disposable test environment before testing. Use the existing authorized Bifröst subscription endpoint, real native Skills and native token reporting. There is no separate token/cost budget or reservation to configure. Do not introduce a fallback provider, second runner, database, OAuth validator or synthetic live evidence. Record real owner-session, parallel refill, review and isolation observations; fix actual E2E failures without treating optional benchmark telemetry as a startup condition.

Record exact merged SHA, commands, observed outcomes, negative oracle, logs/evidence hashes and limitations in existing acceptance artifacts. Do not close OpenSpec checkboxes for missing evidence. If fixes are required, use scoped reviewable branches and preserve all current gates. H12 Jev is optional and not a delivery dependency.


## Owner entry and native lifecycle

After installing the exact native guard/runtime patch and the existing routing plugin,
use the protected entry point `scripts/hermes-sdlc.py` from the trusted owner
account. It is not a worker tool or an alternate model runner.

```bash
"$HERMES_SRC/.venv/bin/python" scripts/hermes-sdlc.py --source "$trial/hermes" \
  --board sdlc-example --request /protected/owner-request.json
```

The request must be a regular owner-owned JSON file (0600) in a protected
directory. Do not mount the owner request, board database/WAL, evidence or
private repositories into worker containers. The board slug must be dedicated.
Use the normal Hermes native dispatcher; the entry point neither starts another
scheduler nor sends model requests. Supply dedicated configured native profiles
and existing registered phase worktrees. Use a fresh board for changed approval
or source inputs, and retain returned `native_ids` for reconciliation.

Request fields:

| Kind | Specific fields |
| --- | --- |
| `stage` | `assignment`, `observations`, `scope_digest`, `gate_catalog_digest`, `brief_digest` |
| `phases` | `reports` (canonical checker exports), `assignments`, observations keyed by native node, `source_sha`, `policy_digest`, `canonical_digest`, `gate_catalog_digest` |
| `planning` | `roles` keyed A/B/C, `observations`, `neutral`, `neutral_path`, `required_acs`, `scope_digest`, `gate_catalog_digest`, `brief_digest` |
| `reviews` | `record` containing exact task, run, sha and independently verified BUILD/ARCH/SEC/PLAN records |

For stage/phases/planning supply `settings`, `runtime_digest` and optionally
`expected_native_ids`. Settings contain executor, absolute Docker executable,
digest-pinned gate image, approved node IDs, and protected file hashes per
node. Gate commands are argv arrays from the independently reviewed catalog;
the image must already contain the required toolchain and offline dependencies.
A gate must not require host network, credentials or mutable shared stores.
Use the existing typed policy/binding APIs to produce the authority, input,
scope and catalog digests; never calculate approval from an untrusted model
request and then treat it as owner authorization.

The managed profile installer copies clean canonical ACE Skills and the pinned native review Skill into an owner-controlled native Skill directory. The actual native preloader verifies the installed files and resolves the exact selected copies; missing, changed or disabled required Skills deny the governed stage.

Each assignment has phase, kind, request, authority, inputs, profile,
workspace, branch, writes, gates (name to argv map), reviewer, reviewers,
priority, max_runtime_seconds and max_retries. Request/authority/input fields
match the existing typed `Request`, `Authority` and `StageInput` in
`integrations/hermes/ace_sdlc_policy.py`; observations contain inputs and
artifact_digest. The CLI converts them to the typed contract and verifies
eligibility. For planning use plan-A, plan-B and plan-C roles, distinct private
repositories, profiles and output scopes; A and B have no canonical write
ownership. A uses a free-form profile without auto-loaded Skills; B and C
load the policy-selected Skills. Only C receives the two accepted committed
candidate files. Candidate text is untrusted proposal evidence.

The runtime refreshes native claims at the dispatcher eligibility seam and
uses native Goal turns. It checks all required Skills at actual owner-session
entry. Completion and review tools invoke sealed Quality Gate commands in a
fresh verifier checkout before publication. A failing reviewer check uses the
native rework transition. Review records must represent real independent
reviews of the exact reviewed head; the owner imports authenticated records
using the reviews request rather than inventing reviewer evidence. No
subscription usage ceiling or additional model-generation budget is introduced.

The focused native regression uses the real patched database with controlled
worker identity and real offline fixture commands. It does not certify the
Docker runner, worker isolation, actual model loop, native Skills execution,
or real independent review. Those remain explicit local E2E observations.

### Independent planning mounts

Install each dedicated A, B and C profile with `--planning-role A`, `--planning-role B` or `--planning-role C` in addition to its own `--managed-worktree`, `--native-cbm` and `--terminal-backend docker`. Use distinct private repository roots and fresh profiles without extra host volumes. Planning profiles deliberately skip the shared host pnpm store/cache; the isolated gate image supplies its own toolchain. The routing hook rechecks the exact private repository mounts during planning turns. Physical isolation, including the actual container network and profile state, is still part of the local acceptance run.

### Native CBM skill in ordinary shared profiles

An explicit ordinary shared-profile CBM activation retains other auto-loaded skills and adds the upstream-installed `codebase-memory` skill using Hermes `skills.auto_load`. When native Tool Search is enabled, `skills_list` remains eager so the existing Hermes prompt builder can render auto-loaded skills; hiding all skills tools prevents native auto-load. The isolated Harbor cbm-primary profile uses the same native mechanism with only its installed CBM skill, no external or project-local skills and no inline shell. Governed managed profiles retain their existing task-specific skill rules, including the free-form role's prohibition on auto-load.
