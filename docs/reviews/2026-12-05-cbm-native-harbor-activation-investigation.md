# Native CBM / Harbor activation investigation

**Tested ACE revision:** `fb72f55f34e33e4d18a57d260c593cd64edeff70`  
**Governing plan:** `docs/plans/cbm-three-agent-qualification-plan.md`, Agent B **B0** (freeze experiment and repair treatment activation), with bounded native profile evidence for B1/B2.  
**Status:** B0 `BLOCKED`; native profile bootstrap `PARTIAL PASS`; Harbor treatment `NOT RUN`; provider egress `NOT RUN`.
**Deployment impact:** none; this report records local evidence only and changes no image, infrastructure, or runtime behavior.
**PR slice deployment impact:** business-logic; the offline preflight classification/reporting changes, with no deployed workload or image change.

## Finding

The current Harbor adapter does not activate native CBM. `HermesCodexOAuthOptions` has no native-CBM artifact/profile option. `HermesCodexOAuth.run()` configures Hermes for `openai-codex` through Bifröst, writes the Hermes config and registers skills, then invokes `hermes --yolo chat`; it does not stage a CBM executable, run the original CBM/Hermes installer, verify the loaded native profile, or collect a native tools/list result. `scripts/install-hermes-worktree-routing.py --native-cbm` is a separate host-profile installer and is not called by the Harbor adapter.

There is a second delivery gap: `scripts/build-harbor-ace-runtime.mjs` places the pinned CBM executable in an ACE runtime bundle, but the Harbor Kubernetes acceptance path builds a separate Runner image and executes a synthetic task image. The acceptance Job does not mount or otherwise deliver that ACE bundle to the task container. A bundle manifest value such as `retrieval: native_cbm` therefore does not cause Hermes activation in a Harbor task.

This explains why the existing native qualification can pass while a Harbor native-CBM treatment remains unqualified: the native profile probe and the Harbor adapter are separate execution paths, and no existing job wiring bridges them.

## Local pinned-profile probe

Used the exact pins declared by the repository workflow/plan:

- Hermes `5b147ab036d6d19131bff8d20701b5001eab844a` (v0.22.3)
- Python 3.14.0; uv 0.12.3; `uv sync --locked --no-dev --extra mcp`
- CBM 0.12.1, executable SHA-256 `77745491f0a9c346d6da23eed4d92b5feaa31a27a883c9faa4fa9f47c8183705`
- Pinned Nix Git 2.56.0 for the final attempt

The source and dependencies were installed under `/tmp/ace-cbm-native-probe-ilja`; the probe used a private fixture HOME and `sudo unshare --net --pid --fork --mount-proc --kill-child`. No owner Hermes profile, credential store, live workspace, Harbor cluster, Bifröst endpoint, or model was used.

Exact probe command (with the pinned Git on PATH):

```bash
NIXGIT=/nix/store/i2m3w4ly2w6grrmk1j59rb7zp09bssia-git-2.56.0
TMP=/tmp/ace-cbm-native-probe-ilja
sudo unshare --net --pid --fork --mount-proc --kill-child -- \
  runuser -u "$(id -un)" -- env PATH="$NIXGIT/bin:$PATH" \
  "$TMP/hermes/.venv/bin/python" -I -B \
  "$PWD/test/hermes_native_cbm_probe.py" --isolated-fixture \
  --upstream "$TMP/hermes" \
  --native "$TMP/cbm/node_modules/codebase-memory-mcp/bin/codebase-memory-mcp"
```

Observed evidence:

- Baseline native CBM absent: `PASS`.
- Original pinned installer re-run, server registration, skill load and native hook: `PASS`.
- Hermes native discovery/registration and dispatcher path: `PASS`; the probe observed 17 discovered native function names and 13 enabled registered tools (the 12 read tools plus `index_repository`).
- Native pagination (5 graph pages, 4 source pages), long-source recovery and native spill recovery: `PASS` in the fixture.
- Native CBM daemon started in the isolated PID namespace.
- Foreign-project query returned `FOREIGN_QUERY_VISIBLE`; same-UID sibling and shared Git-object visibility were also observed. Source security is `NOT_CERTIFIED` and this profile must not be described as tenant isolation.
- Full Hermes compaction/final-wire and actual Harbor adapter execution: `NOT_RUN`.
- Provider egress: `NOT_RUN`.

The full probe command exited nonzero in its later routing-fixture phase: `verify_runtime_binding()` received exit 129 from `git worktree list --porcelain -z`. Host Git 2.34.1 independently rejects `-z`; a separate Nix Git 2.56.0 subprocess check accepts the option, but repeating the full probe with that Git still produced exit 129 inside the fixture. The remaining failure is therefore recorded as unresolved rather than attributed to CBM or called a pass. It does not erase the earlier emitted native profile observations, but it prevents claiming the complete probe passed.

## Infrastructure boundary

The configured host has an active, non-disposable `k3s.service` and populated shared `ace`/`monitoring` namespaces. The local-environment manager rejects this state as an unrelated k3s service; Harbor's runbook requires a fresh disposable cluster or separately approved sandbox. No existing cluster was stopped, reconfigured, or used for a Harbor task. Consequently no Helm-managed Harbor Job or real adapter/treatment activation was run here.

## Required next B0 work

1. Add an explicit, default-off Harbor treatment path that receives the pinned CBM artifact through a verified Runner-to-task delivery contract; do not infer activation from job flags or the ACE bundle manifest.
2. In the actual Hermes task profile, invoke the original pinned CBM installer/config writer, bind the native root and approved tool set, and fail closed if the artifact, digest, profile, hook consent, or effective config cannot be verified.
3. Keep the matched baseline genuinely without the native MCP server, skill, and hook. Capture effective config identity, actual discovery/list evidence and actual selected native calls for both arms.
4. Run that candidate only in a fresh disposable Harbor/k3s environment. Until then, keep `harborJobs` `not_ready`, do not run paid/provider trials, and do not claim C08 or token savings.

This report is investigative evidence, not an OpenSpec acceptance update or production approval. Canonical G11 C08 / G11-017–020 remain open.
