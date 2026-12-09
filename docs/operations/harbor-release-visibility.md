# Read-only Git release visibility (ACE, platform, Harbor)

Run from a complete, checked-out repository:

```bash
node infra/deployment/releases/release-visibility.mjs
```

This command reads **Git-tracked configuration only**. It does not connect to
Kubernetes, OpenBao, Bifröst, GitHub Actions, or an external model, and does not
write or deploy anything.

The JSON output intentionally separates three independently validated areas:

- `ace.activeVersionInGit`: Git's promoted release target, **not an observed deployment**.
- `ace.stableVersionInGit`: the last version recorded as stable. A historical
  `deployment-smoke` record is labeled `RECORDED_HISTORICAL_PASS_ONLY`; it is
  **not** a fresh live E2E check, even if active and stable versions match.
- `platform.desiredVersions` and `desiredConfigSha256`: pinned desired platform
  configuration. Live host readiness, controller image IDs and restore proof
  remain `UNKNOWN` without independently collected owner-host evidence.
- `harbor.queuedRun`: the sole Git-backed requested run, bound to the exact
  manifest SHA and OCI digest references. Being queued does not mean the Job
  was reconciled, executed, or accepted. CBM search, model/provider egress,
  token usage, quality and Lease cleanup remain `UNKNOWN`.

The report always has `liveOrBillableRunAuthorized: false`; its only purpose
is to prevent CI and release dashboards from conflating Git state with evidence.

For live acceptance, independently retain the source SHA, Flux revision,
actual running imageIDs, provider-wire receipts, CBM observations, all physical
usage attempts, quality oracle, and Lease cleanup. A 5x reduction cannot be
certified from this Git-only report. See the separate real-cluster E2E and Harbor
experiment procedures for those steps.
