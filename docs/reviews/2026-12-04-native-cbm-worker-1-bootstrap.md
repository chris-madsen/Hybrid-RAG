# NCBM worker 1 — disposable native bootstrap qualification

Source: main at `7c04d95fce717a3e641b21e141d5a0b0eca13349`; governing [merged plan](../plans/2026-12-04-native-cbm-integration-replacement.md), NCBM-00 (worker feasibility contribution), NCBM-01 (bootstrap candidate). Owner explicitly requested implementation of worker 1 and a reviewable PR. NCBM-02–04 remain open. No Gateway/legacy-retrieval or shared contract files changed.

## Implementation and upstream evidence

The actual pinned CBM executable owns its original configuration, skill and hook installation. [Upstream cli.c](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/src/cli/cli.c#L11239-L11390) implements client selection and skip-binary installation; lines 11535–11595 distinguish configuration-only activation from replacement/reset requiring account-wide quiescence. Hermes client-specific installation is at lines 10228–10257; the hook at 5204–5245. The probe calls the original installer with --skip-binary --clients=hermes --dir pointing to the existing binary directory, and -y, twice in a disposable profile. It does not duplicate the server protocol or install a production integration. [Hermes shell hooks](https://github.com/NousResearch/hermes-agent/blob/5b147ab036d6d19131bff8d20701b5001eab844a/agent/shell_hooks.py#L838-L843) execute and parse native hook output, and its actual skill tool loads the installed skill. Both are pinned.

The dedicated step in the existing Hermes runtime workflow uses a fresh unprivileged process in isolated network and PID namespaces, clears inherited environment, uses private cache and rendezvous paths, and indexes two public synthetic linked worktrees. It checks same-build config-only reinstall, unrelated fixture preservation, installed hook/skill identity, actual native source lookup and observed foreign-project query under a restricted indexing root. The latter is a diagnostic: an empty or failed query is not proof of authorization. The fixture deliberately demonstrates that a same-UID sibling file is still visible. No deployment, no operator profile, no account credential or LLM call. No new retrieval implementation.

## Initial real hosted failures and repairs

- First hosted run at ac68f83 failed at the unnecessary PyYAML import after the real pinned CBM install. The probe now uses the Hermes native configuration loader (1c60fc2).
- Second hosted run at 1c60fc2 reached native config inspection and found that the original config-only install recorded the default home installation path rather than the package-managed executable location. Supply the original installer's supported --dir parameter with the exact existing binary directory; keep --skip-binary, verify the executable identity and never copy or replace a managed binary. This correction is a candidate until the rerun.
- Pinned Hermes shell-hook serialization uses Path.cwd(), not the task-local terminal cwd. The probe now records a second native hook observation with intentionally different process and task directories. A foreign project in the hook result is a security finding, not a passing isolation oracle. Do not repair by process-wide chdir in a concurrent runtime.

## Gates and outstanding work

- BUILD: hosted test candidate added; local real binaries and network access to GitHub unavailable. CI result pending at publication; do not treat source review as an observed PASS.
- ARCH: original installer and native APIs reused, no new production runtime or second index; test-only source fixture. Existing protected Gateway remains unchanged.
- SEC: disposable public inputs, isolated fixture and no model egress. Runtime source authorization and native client project isolation are NOT_CERTIFIED. No new production native server exposure.
- PLAN: A02 partial candidate (original installer, hook, skill); actual Hermes native tool discovery/dispatch still NOT_RUN, A03 scope proof NOT_RUN, A04/A05 not started. The existing gateway-only lexical audit and current AGENTS/ADR prohibit model-facing native protocol references; the coordinator's scoped NCBM-00 normative/audit handoff is needed for direct native client integration. Do not evade the audit or enable both the projector and native tools. The worker's fixture observation informs that handoff, not a replacement for it. No user decision needed for independent offline verification; material topology choices follow actual evidence.
- Local task worktree commands cannot be run in this hosted connector environment; branch based on exact current main. No operator worktree was accessed. Skill invocation NOT_OBSERVED. No claims of actual source security, release readiness or token savings.

Next: inspect exact-head CI evidence, resolve any fixture failures, obtain the common contract/audit handoff and qualify actual pinned Hermes native tool discovery/dispatch on the same public fixture before NCBM-02 acceptance. Preserve #436 worktree corrections; do not edit the other workers' runtime files.
