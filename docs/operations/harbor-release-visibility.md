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

## Inspect a retained single-trial native CBM smoke

After a real local D1 smoke, inspect the exact reviewed run config directory
and its private retained Harbor job output directory (the directory named by
the immutable job's \`job_name\`, not the complete PVC or the raw session file):

\`\`\`bash
node scripts/inspect-harbor-smoke-evidence.mjs \
  infra/k8s/harbor-sandbox/runs/<reviewed-run> \
  /private/harbor-output/jobs/<exact-job-name>
\`\`\`

This offline diagnostic binds the supplied run manifest to the exact job and
task manifest hashes, checks a single finished trial against the declared
task, model, route, namespace and native CBM configuration, and reports
verifier reward independently from the pinned activation receipt and the
native tool call/result names visible in the Hermes export. It does not emit
the raw transcript, task answer, token contents or exception text.

- Exit 1 / \`FAILED\`: the recorded task exception or verifier reward fails.
- Exit 2 / \`BLOCKED\`: identity, required artifact, valid reward or native
  call/result visibility is missing, malformed or inconsistent.
- Exit 0 / \`CANDIDATE\`: the locally recorded verifier, activation and
  session visibility agree. This is **unattested diagnostic evidence**, not
  independent proof of native tool execution, provider delivery or acceptance.

Physical provider usage stays \`UNKNOWN\`, even when Hermes and Harbor
report numeric counters. The existing final-wire and paired benchmark
collectors must independently establish attempt attribution, task quality and
usage completeness. This command never authorizes or starts a model call and
does not gate owner-authorized local trials.
