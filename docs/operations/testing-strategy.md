**Active testing strategy** for the [current native-only CBM runtime](current-architecture.md). Older historical runbooks are not executable gates unless their scripts still exist in `package.json`.

# ACE testing strategy

This document describes the operational test loop. Normative capability acceptance still lives in OpenSpec and the architecture fitness contracts.

## Goals

- Keep the development feedback loop short without weakening PR/release confidence.
- Run the **smallest test that can prove the changed invariant**.
- Keep the test suite curated: regression coverage may be consolidated or deleted when it is redundant.
- Separate deterministic developer/PR verification from expensive provider, scale and release evidence.

## Commands

| Command | Purpose | Normal use |
| --- | --- | --- |
| `npm run test:affected` | Select deterministic TypeScript tests affected by the current diff | Inner development loop |
| `npm run test:affected -- --dry-run` | Show selection without executing it | Inspect/debug impact selection |
| `npm run test:affected -- --base origin/main` | Select tests affected by the entire branch | Optional branch-wide check before full verification |
| `npm run test:fast` | Alias for the affected deterministic TypeScript tests | Inner development loop |
| `npm run check` | TypeScript strict typecheck only | Explicit type gate |
| `npm run build` | Emit `dist/`; incremental state is reused locally | Runtime/E2E preparation |
| `npm run verify:pr` | Typecheck + selected affected/limited smoke TS tests + lint + architecture + SDLC preflight | Fast PR/handoff; **not a full acceptance claim** |
| `npm run verify:pr:affected` | Compatibility alias to the bounded `verify:pr` | Legacy local invocations |
| `npm run verify:full` | All deterministic TS/Hermes, lint, build/source provenance, architecture, SDLC and Gateway property tests | Scheduled nightly/manual |

The ACE build, strict source/public-contract checks and generated SDK typecheck use the pinned native TypeScript 7 compiler directly. TypeScript 6 remains only for upstream JavaScript compiler API consumers (typed lint, affected-test selection, Hey API and independent LSP). The [compiler migration record](../research/2026-11-30-typescript-7-compatibility.md) explains the explicit alias and retirement conditions.

A clean CI worker installs dependencies once with:

```bash
npm ci --ignore-scripts
```

Do not run `npm ci` repeatedly inside an already-installed development workspace. It is a clean-install command, not a build command.

For the pinned Ubuntu/WSL toolchain, ACE/Bifrost k3s deployment, Graphiti Core/FalkorDB setup, and native BuildKit OCI packaging (no Docker/Podman host prerequisite), follow the [local Ubuntu Nix runbook](local-ubuntu-nix.md). It separates temporary-root contracts from real host acceptance and documents the PVC and k3s data retained by uninstall.

For host OpenBao, selective GHCR publication, GitHub App digest promotion and Flux adoption of the local k3s target, follow the [pull-based GitOps runbook](gitops-deployment.md). It does not expose a cluster credential to CI; live OpenBao recovery and Flux adoption remain separate acceptance checks.

## Affected-test selection

`scripts/run-affected-tests.mjs`:

1. compares staged, unstaged and untracked work against `HEAD` by default, keeping the edit loop narrow; use `--base origin/main` when you explicitly want branch-wide impact;
2. includes staged, unstaged and untracked files;
3. uses the installed TypeScript parser to build a reverse graph of relative runtime imports across `src/` and `test/`, excluding imports/exports that are entirely type-only;
4. walks that graph from changed source files to dependent tests;
5. selects directly changed test files;
6. for `scripts/` changes, selects tests that directly reference the changed script/name;
7. for broad build/test configuration edits (package, lockfiles or TS/ESLint config), adds a **small explicit smoke set** and any affected tests; never silently invokes the entire suite. This does not assert full transitive dependency coverage.
8. real native CBM/LSP evidence tests are explicitly deferred to the full suite and the selector prints the deferred test path; when zero tests are selected, prints an explicit `NO MATCHING TESTS` limitation; typecheck/lint and the next nightly full run are independent signals, not proof that the changed behavior is tested.

Type-only dependency edges are owned by the TypeScript gate rather than runtime tests. Documentation-only changes normally select no TypeScript tests, and CI checks their diff without installing Node dependencies.

The selector has a small built-in self-check:

```bash
npm run test:impact:self
```

## Test portfolio rules

Before adding a test for a defect:

1. identify the invariant that failed;
2. search for the existing test that owns that invariant;
3. add a focused case/table row there when possible;
4. add a new test file only when it owns a genuinely new contract/subsystem;
5. keep high-level/E2E coverage only for behavior that cannot be proven below that layer.

The same edge case should not normally be repeated at unit, contract, process, provider and agent levels. A higher layer should prove its **unique boundary/wiring**, not replay every lower-level input permutation.

It is acceptable for a PR to remove more tests than it adds when equivalent or stronger protection remains.

## Expensive evidence

Real-provider and acceptance commands are not part of the edit-by-edit loop. Run them when the corresponding capability changed or when refreshing acceptance/release evidence.

Typical mapping:

- Native CBM structural/search/graph: run the pinned real-binary tests in `.github/workflows/ace-codebase-memory.yml` (set `ACE_TEST_REAL_CBM=true` locally with CBM v0.12.1 installed).
- Local CBM projection and source/failure integration: `npm run test:real-projection`, `npm run test:real-projection-outage` and the native mutation, recovery, cancellation, worktree, deadline and restart scenarios in the dedicated CBM workflow.
- Exact external LSP verification: `npm run test:real-same-name` and `npm run test:real-non-ts-lsp` if supported language servers are available.
- Gateway local/container runtime: `npm run test:ace-container-runtime -- ...` and TypeSpec/native Responses Go/TS contract tests. These do **not** certify a physical provider send.
- Graphiti / retained memory / outbox: `test:real-graphiti-lifecycle`, `test:real-graphiti-crash`.
- Vertex documentation path: `test:real-vertex-conflict`.
- Harbor / DBC / release: run the relevant gates only for acceptance or release evidence, not after ordinary edits.

Several expensive commands against unchanged source should reuse the same emitted build. TypeScript incremental compilation is enabled so repeated `npm run build` calls do not intentionally perform a clean rebuild.

## Independent benchmark evidence (separate from deterministic regression)

Use upstream Agent Retrieval Bench and ContextBench to score *real retrieval outputs*, CodeGraph Bench to evaluate native graph quality, and Harbor's supported Hermes adapter for end-to-end coding tasks. Freeze task sets, source SHA, model, context budget and agent configuration; report all failures and complete provider usage. Measure absolute native retrieval quality; no competing vector-provider comparison is required. Do not invent a custom scorer, report a mock as E2E, or claim 5× without verified accepted-task economics. Provider-wire trials remain gated by OpenSpec 013 C03–C08. See [current architecture](current-architecture.md).

## CI policy

There are **exactly two automatic verification scopes**: minimal PR and full nightly. Manual dispatch is an explicit additional execution method, not a third automatic scope. Keep required job names stable and unconditionally created; use job-level conditions for scoped work.

**PR minimal/focused** (`pull_request`, not every push to `main`):

1. Classify changed paths against actual PR base/head, including both sides of renames. No silent full-suite fallback.
2. Docs-only: ordinary non-executable prose findings (terminology, architecture vocabulary and broken links) are advisory, not merge blockers. Keep stable required job names, changed-path classification and secret/security checks; no dependency install, CodeQL or mutation lane for ordinary prose. Active specifications, agent instructions, executable files and mixed code changes retain applicable implementation gates.
3. Source/test/toolchain: one locked npm install and `ACE_TEST_BASE=<PR base SHA> npm run verify:pr`: typecheck, affected deterministic tests, bounded configuration smoke, lint, architecture and SDLC preflight.
4. Go/Bifröst: scoped connector test/vet. The pinned upstream plugin compile is nightly/manual; the stable required job reports skipped on PRs. Keep lightweight Hermes Python/contract tests in the affected deterministic scope; the actual native runtime is not a PR job.
5. Keep secret scanning, workflow security and scoped CodeQL. No automatic PR mutation run.
6. No automatic PR or push-to-main Harbor k3s or rootless BuildKit acceptance, no automatic PR real CBM/provider/container integration, pnpm or Riftri worktree qualification, native Nix profile, real Hermes runtime/SDK probe, full Bifröst server admission build or real LSP E2E. These are full/nightly or explicit manual jobs. Native Hermes SDLC graph/runtime qualification also belongs to this scope; its pure Python fixtures remain in scoped PR CI. Native CBM provisioning and pinned Nix/Flux rendering in the language-contract workflow are full-only. PRs run bounded deployment contracts without fetching Helm charts.
7. Dependency changes retain focused verification, dependency analysis, deterministic CBM contracts and existing compiler identity/TypeSpec codegen checks. Effect major changes retain offline npm lock regeneration; real LSP and compiled provenance qualification belong to the full scope.
8. The implementing agent owns changed-capability E2E and acceptance evidence at the tested head under the applicable SDLC phase. CI does not repeat those expensive checks on every edit. Manual workflow dispatch is available when hosted infrastructure is needed; it is not an extra blanket PR gate.

**Nightly full** (`schedule`, plus explicit `workflow_dispatch`):

1. `npm run verify:full` in `ace-contracts`: all deterministic tests, build/provenance, architecture, preflight and Gateway properties.
2. Real CBM source-index/retrieval, zero-egress container integration and real TypeScript/non-TypeScript LSP. Duplicate generic CBM full regression is manual-only.
3. Complete pnpm and Riftri worktree qualification, both Harbor k3s modes (always Helm and rootless BuildKit; the former changed-path selector is retained only as a standalone diagnostic), pinned Hermes runtime, native SDLC graph and SDK route, pinned full Bifröst server build/admission, pinned Bifröst plugin compile, Nix/Flux rendering and actual Nix profile generation.
4. Go/Bifröst test/vet, CodeQL, targeted critical mutation, Knip and OSV scheduled reports.
5. Failures stay failures. Retain exact tested SHA and evidence. Nightly regression is not a substitute for the implementing agent's acceptance evidence or permission for live provider egress.

**Repository policy (owner decision 2026-11-24):** protect `main` with mandatory pull requests and required scoped CI. This supersedes the previous no-protection policy. Independent G02 architectural decisions, source correctness and relevant provider/release evidence are still required by their accepted contracts.

### Historical secret audit

The scheduled/manual security workflow is report-only for findings, not for scanner or fixture-integrity errors. It emits only rule, file, line and commit metadata, never a raw scan artifact or credential. Review every finding before describing it as a false positive; rotate or revoke any exposed real credential before considering history remediation. A green report-only job is not a clean-history certificate. The known synthetic fixture exclusion requires the exact reviewed content in reachable history.

## Main branch protection

Configure the following baseline in GitHub Settings → Branches (classic rule for `main`), or an equivalent active ruleset. These are intended hosted settings, not a claim that a rule is already active. Verify the actual configuration after saving it.

- Require a pull request before merging; keep required reviewer approvals at zero for the solo maintainer.
- Require the following named GitHub Actions job checks to pass, with the branch up to date before merging. Select the GitHub Actions source where available.
- Apply the rule to administrators; prohibit force pushes and deletion. Do not configure an actor bypass for ordinary merges.

| Required check (exact job name) | Scope |
| --- | --- |
| `no-optional-agent-tools` | Retired-protocol regression audit; ordinary prose findings advisory |
| `bifrost-only` | Single-gateway/context RPC boundary; ordinary prose findings advisory |
| `reviewable-pr` | Reviewable PR state; ordinary prose terminology advisory |
| `pr-secret-scan` | Changed commit-range secret detection |
| `workflow-security` | Scoped workflow security checks |
| `Select affected PR language checks` | Explicit changed-path classification |
| `Focused TypeScript and contracts` | Required Node verification when applicable |
| `docs-links` | Changed Markdown links (advisory findings; scope and checker self-tests remain blocking) |
| `bifrost-connector` | Go connector tests and vet when applicable |
| `Build pinned Bifröst ACE plugin` | Stable job; skipped on PR, pinned build nightly/manual |

The architecture audits create a check on every PR. Ordinary prose-only changes audit only their changed documentation; unrelated pre-existing implementation findings do not block them. Mixed changes retain the full implementation audits. The other listed jobs belong to workflows that run on every ordinary PR; language-specific jobs use job-level conditions and may legitimately be skipped when the successful scope classifier determines they are irrelevant. A skipped job is not evidence that its tests ran. A failed scope classifier must block merging.

Do not add a workflow-level path-filtered check as an unconditional required check: a missing status can prevent unrelated PRs from merging. The dedicated native CBM regression, provider E2E, scheduled/manual full and advisory workflows retain their existing scopes. Their applicable failures must be resolved or explicitly reported; they are not part of this initial hosted required-check list. Do not weaken these workflows to obtain a passing merge status.

Record the actual branch protection status and required checks separately from the repository policy. No setting grants production approval or replaces real acceptance evidence.

To run the full scope locally when it is useful, call `npm run verify:full` explicitly. Do not make agent prompts or workflow defaults run it for every PR.

## ESLint toolchain maintenance

The flat `eslint.config.mjs` replaces the archived Airbnb TypeScript preset with the explicitly migrated effective policy. The migration compares 32 active rules in both source and test configurations; the TypeScript-aware rules, their severity/options, typed project, source/test scope and generated exclusions are retained, with removed formatting rules mapped to ESLint Stylistic, import rules to import-x, no-throw-literal to only-throw-error, and no-loss-of-precision to the core rule. Existing disabled rules remain disabled rather than introducing new exemptions. The maintained ESLint 10 line requires Node 22.13 or newer on the Node 22 branch. New rule implementations can identify additional errors; the migration adjusts only reported formatting and one redundant type-only test value, without changing the checked union. Dependency resolution uses npm with normal peer checks, committed lockfile and zero-warning lint. See [issue #333](https://github.com/chris-madsen/Hybrid-RAG/issues/333) for evidence. Future lint upgrades must compare the effective policy, not only dependency versions.

## Dependency changes: scoped verification

Root npm manifest/lock changes execute the Knip report, bounded focused verification and deterministic CBM contracts. Real CBM/provider/container checks run nightly or manually when needed; the generic full suite remains in `ace-contracts` nightly. Real TypeScript LSP runs in the full nightly/manual scope; the agent qualifies relevant compiler/LSP/RPC changes during its SDLC phase. TypeScript compiler identity and TypeSpec codegen checks remain on their package/lock workflows. Python manifest changes select the relevant isolated Python 3.13 dependency install, pip check and offline smoke test; independent Python tooling does not provide a separate code embedding runtime. Python 3.11/3.12 marker compatibility remains a separate check for changes affecting those environments. Knip findings remain advisory; no findings are suppressed by this change. Major migrations and related dependency PRs must be reviewed against their actual integration contracts and refreshed against main after each merge. No CI result certifies real agent/provider acceptance.

The Python provider smoke now covers the retained HTTP/Graphiti dependencies, not retired Python parsers. Native CBM contract and integration tests own structural verification. The ast-grep CLI is a development dependency and its architecture-rule fixtures remain mandatory. The historical Codex benchmark configurations/task images are retained as historical identities; do not use them as current provider setup. See [current architecture](current-architecture.md) and [#363](https://github.com/chris-madsen/Hybrid-RAG/issues/363).
