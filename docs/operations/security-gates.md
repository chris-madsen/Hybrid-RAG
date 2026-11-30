# ACE security gates

ACE pull requests use pinned local security tools from `.github/workflows/ace-security.yml`.

## Active PR gates

### Betterleaks — new secret detection

- version: Betterleaks `v1.10.0`;
- installation: verified Linux x64 release archive from `scripts/install-security-tools.sh`;
- input: PR base→head Git commit range via `betterleaks git --log-opts`;
- only the exact `.github/fixtures/security/fake-secret.txt` file is excluded from production input; both PR and scheduled jobs verify its reviewed SHA-256, and adjacent files remain scannable;
- output uses full `--redact`;
- credential validation, analysis and revocation are not enabled;
- a detected new secret is blocking.

The fixture self-test creates a temporary Git repository and verifies both a clean range and a secret-introducing range using the same `betterleaks git --log-opts` interface as production. It also verifies that the synthetic secret is absent from scanner output. Stable Betterleaks v1.10.0 is intentionally invoked through its Git-range interface; ACE does not rely on the newer `stdin --git-diff` flag.

### actionlint — workflow correctness

For changed `.github/workflows/*.yml|yaml` files, actionlint `v1.7.12` checks workflow syntax, expressions and action inputs. Git paths are collected with NUL delimiters so Unicode workflow filenames cannot bypass this selection; ambiguous newline-containing or symlinked workflow paths fail closed.

### zizmor — workflow security

For changed workflows, zizmor `v1.32.0` runs in explicit `--offline` mode with the regular persona. It checks local workflow security properties without a GitHub API token.

The controlled unsafe fixture must produce both `dangerous-triggers` and `template-injection`; the clean fixture must pass actionlint and zizmor.

## Tool pinning

The installer downloads only explicit release artifact URLs and verifies fixed SHA-256 digests before extraction. Binaries are installed under `$RUNNER_TEMP`; nothing downloaded is committed to the repository.

Do not replace these pins with `latest`, unpinned package-manager installation or mutable container tags.

## Scheduled history scan

A weekly/manual Betterleaks history audit is initially **report-only for findings** by using `--exit-code=0`. Tool/install/runtime errors can still fail the job. Only the reviewed synthetic fixture file is excluded from the full-history Git scope so the intentionally fake secret cannot create permanent scheduled noise.

This deliberately separates:

- **new PR-introduced secret:** blocking;
- **unknown legacy history:** visible but not silently promoted to merge-blocking debt.

Provider validation remains disabled in the scheduled audit.

## Controlled fixtures

- `.github/fixtures/security/fake-secret.txt` — harmless deterministic secret-shaped input; must be detected and redacted;
- `.github/fixtures/security/unsafe-workflow.yml` — intentionally insecure workflow; must fail actionlint/zizmor self-tests;
- `.github/fixtures/security/safe-workflow.yml` — clean local workflow; must pass both tools.

Fixture self-tests run when the security workflow, installer or fixture directory changes. Only the exact synthetic-token fixture is excluded from secret scans; the other fixture files are not blanket-excluded. A dedicated history-scope self-test proves the reviewed fixture is excluded while an unreviewed adjacent synthetic secret is detected and redacted.

## Evidence boundaries

A green PR security workflow proves only the configured local/static checks for that source revision. It does not prove that historical secrets are absent, that online-only zizmor audits passed, or that external credentials were validated.

## Dependency update operations

[Dependabot configuration](../../.github/dependabot.yml) schedules weekly version checks for GitHub Actions, the root npm application, the isolated TypeSpec npm project, Python requirements, the Go connector, Rust and the root Docker directory. It becomes active when merged to the default branch. GitHub-hosted security alerts and security updates are separate settings; verify them under repository Settings → Security and quality / Advanced Security. Do not infer their activation from the file alone.

Review [Dependabot update jobs](https://github.com/chris-madsen/Hybrid-RAG/network/updates) after the first scheduled run. Inspect failed resolver jobs and open PRs weekly. Review alerts promptly, and do not assume the absence of PRs proves that dependencies are current. Retain nightly OSV and Knip reporting; neither replaces version update jobs or scoped PR security checks.

- Require ordinary PR review, exact-head scoped CI and the existing protected-main policy. No automatic merge, privileged token or bypass is introduced.
- Keep Actions pinned to upstream release commit SHAs; verify release identity and compatibility before merging. The action runtime can be Node 24 while the ACE build/test runtime remains Node 22.
- Treat TypeSpec compiler updates as a coordinated family; regenerate and review checked-in artifacts and rerun contract checks before merge. Treat lint peer dependencies as a coordinated migration, not forced installation of incompatible versions.
- Python environments, CPU wheel indexes and version markers require separate compatibility review. The pinned external Bifröst checkout, native provider binaries, shell-script tool pins, runtime base-image digests and frozen benchmark fixtures are not guaranteed to be covered by these package-manager jobs. Keep those under the existing explicit pin/release evidence policy.
- CodeQL runs on PRs in its existing scope and on pushes to main; scheduled mutation and remote-link checks retain their prior scopes. A green scan does not establish production security certification.

## Benchmark acquisition and verifier trust boundaries

CodeQL alerts #9–#12 on the 2026-11-24 default-branch scan identified two file-to-network and two network-to-file flows. The benchmark verifier uses operator-configured EVAL_API_KEY (or OPENAI_API_KEY), EVAL_BASE_URL (or OPENAI_API_BASE) and EVAL_MODEL; task declarations must match these values and can reference only the named variables. A task cannot choose an unrelated environment variable or a different destination. The preflight permits HTTPS or numeric loopback HTTP, rejects embedded URL credentials and redirects, and sends no task file data as the authenticated request. This does not approve verifier egress or change Hermes subscription authentication.

RepoBench-R acquisition requires an independently obtained --expected-sha256 in addition to the source revision. Use an unused output directory on an operator-controlled filesystem. The downloader checks HTTPS for each redirect, limits the response to 512 MiB, verifies exact bytes before persistence, and uses exclusive artifact creation. A mismatch or incomplete acquisition is not ready evidence; inspect and retain or remove failed output explicitly. A digest recorded after downloading is not an independent trust anchor. The pickle converter retains its separate explicit trust requirement.

The CodeQL workflow now includes all scripts in its PR trigger, consistent with its existing analysis scope. No query exclusions, severity changes or alert dismissal are introduced. See the [architecture security view](../architecture/views/security.md).

Dependency review hardening: changes to root npm manifests now execute Knip (report semantics unchanged), native CBM and TypeScript LSP checks in the required focused job; Python manifest changes install the corresponding isolated Python 3.13 environment, run pip check and exercise imports/native CPU/parser boundaries. The separate Qdrant and embedding-worker stack was removed in #378; its old projection job is not an active acceptance gate. These checks do not certify remote memory, model quality or external LLM delivery. Review major Effect and TypeScript upgrades separately; the Node declarations are aligned with the supported Node 22 runtime (#362). CodeQL init and analyze must share one immutable full commit pin; verify upstream release identity during review, rather than hard-coding a second stale pin. The protocol audit ignores only canonical SHA-256/SHA-512 integrity fields in the two maintained npm lockfiles, not dependency names or URLs.

Dependency cleanup removes obsolete direct Python parser and language-server-framework packages. The ast-grep architecture linter is development-only, excluded from the pruned runtime image. Native CBM cutover acceptance and independent LSP research remain evidence-gated ([#363](https://github.com/chris-madsen/Hybrid-RAG/issues/363), [#364](https://github.com/chris-madsen/Hybrid-RAG/issues/364)). No security check or policy is disabled.

## 2026-11-30 security remediation

The default-branch [CodeQL analysis](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/46370873968/job/141687144793) reported one medium (6.5) file-to-HTTP signal in the native retrieval holdout runner; no high/critical or extraction failures. The request intentionally contains private benchmark query text and must go only to its own numeric loopback ACE RPC with redirects rejected. A caller-set isolation flag is not proof: require the existing kernel netlink loopback-only namespace oracle before reading holdout/manifest bytes and again before RPC, plus a fixture-specific upstream CBM runtime rendezvous. Hosted smoke runs inside `--network none`; the negative test must reject a network-enabled namespace even when the flag is true. Operator runs must use an isolated Linux network namespace or container with `ip` (iproute2) available, no unrelated CBM daemon, and no model egress. The analysis query is not suppressed; the intentional local IPC may still be reported and must be triaged against real source/namespace evidence.

The [scheduled OSV report](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/46259158128/job/141334614518) identified three high advisories in TypeSpec-only `js-yaml` 4.2.0 (GHSA-2883-xcg3-v3hh, GHSA-52cp-r559-cp3m, GHSA-5p4m-2wfm-xmqj). The current upstream `@hey-api/openapi-ts` 0.99.0 pins parser 1.4.4, which pins that vulnerable version. Use a scoped npm override to 4.3.2 until upstream releases a compatible patched parser; no forced peers. [Native npm resolver evidence](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/46371555871/job/141689324013) changed only the YAML lock entry and produced no generated contract drift. Remove the override once upstream owns the fixed dependency. The dashboard API is not accessible through the review connector; scanner output is not proof of every hosted alert's state.

The existing pinned OSV reusable workflow also reports on dependency-manifest/lock PR heads, including the isolated TypeSpec package and the actual Python uv lock. It remains advisory for repository-wide debt, does not upload duplicate SARIF alerts, and retains scheduled/manual reporting. The TypeSpec codegen job blocks high/critical npm advisories for its isolated dependency set; the existing compiler identity job already verifies reproducible lockfiles with strict peers. No second npm lock-regeneration step or new scanner is needed.
