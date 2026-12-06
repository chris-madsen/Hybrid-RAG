# CBM / Hermes local qualification checkpoint — 2026-12-06

**Scope:** Agent B local qualification checkpoint for `docs/plans/cbm-three-agent-qualification-plan.md`, sections B0 (CBM-07) and B1 (CBM-03). This is an offline local R&D record, not production acceptance or a benchmark result.

**Source baseline:** `origin/main` at `06e8e87a230f620afa02d7c479059b165aeee0db`; PR #485 is already merged. The follow-up test fixes are on a branch based on that exact SHA.

## Findings and repairs

1. `test/hermes-responses-agent-e2e.contracts.test.ts` still asserted two phrases removed from the current readiness matrix. The matrix continues to say full live C07/C08 acceptance is NOT_RUN and that C03-C08 are separate criteria. Updated only those stale text oracles; the acceptance meaning is unchanged.
2. The isolated native Hermes probe cleared its inherited PATH and restored only Python, the CBM executable, `/usr/bin`, and `/bin`. That silently selected host Git 2.34.1, which cannot run ACE routing's `git worktree list --porcelain -z`; the probe then failed late with exit 129. The probe now captures the selected Git executable, checks the required format capability before the expensive fixture, and preserves that Git directory in its isolated PATH.

## Local verification

| Check | Result | Evidence |
|---|---|---|
| Locked JS dependencies | PASS | `npm ci --ignore-scripts`; 145 packages, 0 audit vulnerabilities |
| Bounded PR gate | PASS | `npm run verify:pr` on the working diff; typecheck, affected test (11/11), lint, architecture and SDLC gates passed. `test:affected` selected only `test/hermes-responses-agent-e2e.contracts.test.ts`; it does not certify the full probe or live provider behavior. |
| Hermes/Harbor contract suite | PASS | `npm exec -- tsx --test test/hermes-responses-agent-e2e.contracts.test.ts`; 11/11 after the assertion updates |
| CBM policy suite | PASS | `python3 -m pytest -q test/hermes_cbm_policy_test.py`; 27 tests, 70 subtests |
| Activation helper syntax | PASS | `python3 -m py_compile scripts/activate_harbor_native_cbm.py` |
| Pinned native CBM artifact | PASS | Nix build output version `codebase-memory-mcp 0.12.1`, SHA-256 `77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705` |
| Upstream source pins | PASS | Hermes `5b147ab036d6d19131bff8d20701b5001eab844a`; Harbor `33e3a17b639bdb9b34a07f6418a9fe3d68fe7887`; dependencies installed from the pinned Hermes `uv.lock` |
| Full offline NCBM-00/01 native probe | PASS, limited | Exact command: `sudo unshare --net --pid --fork --mount-proc --kill-child -- runuser -u "$(id -un)" -- env PATH="/nix/store/i2m3w4ly2w6grrmk1j59rb7zp09bssia-git-2.56.0/bin:/tmp/ace-cbm-hermes-upstream-5b147ab/.venv/bin:/nix/store/syg3wwk87h6nja76n540d9dxm9aw63w0-codebase-memory-mcp-0.12.1/bin:/usr/bin:/bin" /tmp/ace-cbm-hermes-upstream-5b147ab/.venv/bin/python -I -B "$PWD/test/hermes_native_cbm_probe.py" --isolated-fixture --upstream /tmp/ace-cbm-hermes-upstream-5b147ab --native /nix/store/syg3wwk87h6nja76n540d9dxm9aw63w0-codebase-memory-mcp-0.12.1/bin/codebase-memory-mcp`. Exit `0`. It exercised the original Hermes installer/profile, actual native registry/tool dispatch, hooks, project refresh, pagination and spill recovery using synthetic worktrees only. |
| Feedback-loop preflight | BLOCKED | `npm run preflight:feedback-loop -- --output /tmp/ace-cbm-feedback-preflight-2026-12-06` with gateway endpoint/token env unset; blocked on source checkout, runtime provenance, Bifröst endpoint, ACE k3s gateway and Bifröst health. Manifest SHA-256 `4277e6bfe31b6602f8ec7ee02957ac9054908e13345ad1e42be9cfe670e7e36c`. |

The full probe's raw stdout is retained outside Git at `/tmp/ace-cbm-native-probe-2026-12-06.jsonl`, SHA-256 `3dcf8a616409922f509b030fdc3e11ac98837ac804a32374e03055fe4f1f7152`. Its final observations explicitly say `provider_egress=NOT_RUN`, `full_agent_compaction_final_wire=NOT_RUN`, and `source_security_acceptance=NOT_CERTIFIED`. It observed `FOREIGN_QUERY_VISIBLE` for a synthetic same-UID sibling/shared Git object. That is a source-isolation warning, not proof of leakage across Harbor task pods; the real Harbor boundary remains untested.

## Harbor and economics status

- PR #485 adds the pinned runner artifact, activation helper and Harbor adapter path; the current plan says the implementation remains unqualified until the runner image and a matched live job pass.
- The pinned Harbor source checkout was fetched, and BuildKit 0.34.2 is available in the Nix `harbor-kubernetes` shell. The runner OCI image was **not built**: there is no configured `BUILDKIT_HOST` or BuildKit socket.
- Harbor Kubernetes acceptance was **not run**. The only active cluster is the host `k3s.service`, with existing `ace` and `monitoring` namespaces and stateful Qdrant/FalkorDB/observability workloads. `ace-local-k3s.service` is inactive, the ACE local kubeconfig is absent, and the Harbor candidate runbook requires a disposable or explicitly approved separate sandbox. The existing cluster was not modified.
- No Hermes task using the Harbor adapter, model-selected CBM call, final provider egress, paired native-vs-baseline trial, or token/economics measurement was run. Therefore **there is no current verified CBM savings ratio** and no 5x claim.
- `benchmarks/reports/cbm-savings-confirmatory-d1-r3.json` is a historical ACE-projection attempt, not a native-Hermes-CBM arm, and is explicitly excluded from confirmatory metrics for unverified terminal isolation. Its descriptive totals (62,539 vs 30,254 tokens; candidate/baseline 2.0671) cannot answer the current native-CBM question. The upstream 120x report is not reproducible from its original prompts/raw artifacts, as already documented in `benchmarks/cbm-savings/README.md`.

## Plan status at this source

- **B0 / CBM-07:** PARTIAL. The integrated adapter implementation and offline Hermes-native activation path were exercised; the pinned Harbor image/task and matched authorized smoke remain NOT_RUN.
- **B1 / CBM-03:** PARTIAL. Native result paging/spill recovery passed in the Hermes fixture; model-visible compact-vs-JSON token attribution and full response continuation remain NOT_RUN.
- **B2 / CBM-04:** NOT_RUN. No natural Hermes compaction or long model task was executed.
- **B4 / CBM-07/08/09/10:** NOT_RUN. No paired live usage/quality economics or accepted-task denominator exists.

No production, security-isolation, benchmark, or owner-approval status changed.
