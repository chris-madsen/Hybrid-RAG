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
