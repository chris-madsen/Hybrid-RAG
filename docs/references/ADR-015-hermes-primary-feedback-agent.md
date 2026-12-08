> **Current architecture note (2026-12-04):** Bifröst is the sole model-generation route. Hermes may use the original upstream CBM tools for code discovery; ACE has no generic model-facing tool API and its context-v3 operation is policy-only admission of the unchanged request. Historical ACE-tool and automatic-projection descriptions below are superseded where they conflict.

# ADR-015 — Hermes as the primary agent for the Harbor feedback loop

**Status:** Accepted  
**Project:** Agentic Code Intelligence Harness / Adaptive Context Engine (ACE)  
**Date:** 2026-10-23  
**Decision source:** Explicit project-owner decision during PR #157.

## Context

> **Superseded delivery detail (owner decisions 2026-10-23/24):** This ADR retains the historical Hermes-as-benchmark-agent and OAuth decision. **Its ACE-via-native-optional-tool-call injection assumption is obsolete.** ADR-016 documents the implemented request-local Hermes `ContextEngine` / direct JSONL bridge, with the optional tool protocol reserved for explicit tools. ADR-017 selects planned Bifröst → ACE projection for configurable-endpoint agents. Neither a registered optional tool server nor an optional tool call proves model-bound context delivery. LangGraph orchestrates agents outside ACE.

ACE was designed to be agent-neutral, with verified context delivered through a then-planned optional tool-call integration rather than coupling to a particular coding harness. The existing feedback loop centered on Codex, but its actual purpose was to test whether ACE improves an agent's natural use of context. The owner selected Hermes for that evaluation because it offered native optional tool-call support and, at the time, a more suitable context-injection model.

There was no need to replace the underlying GPT model or move to separately billed API usage. Hermes supported the `openai-codex` provider using ChatGPT/Codex OAuth state. Harbor 0.24.0 could run Hermes and forward optional tool servers, but its built-in Hermes adapter did not support that OAuth provider; a thin benchmark adapter was therefore needed.

## Decision (historical)

1. **Hermes is the primary agent for the current Harbor feedback loop.** The native and ACE-optional arms use the same Hermes version, model, reasoning effort, task image, source revision, timeout and single attempt.
2. **Historical OAuth placement (superseded 2026-12-07).** The host Hermes auth.json was previously copied into the ephemeral task container and synchronized back. The accepted current placement is described below: the host file is a one-time seed source, OpenBao is the credential store, and Hermes runs in the trusted Runner.
3. **ACE was connected as a native Hermes optional tool-call server.** The baseline arm received no ACE; the ACE-optional arm received exactly one stdio server named `ace`, using `/ace/scripts/harbor-ace-retired-tool-protocol.sh`.
4. **Harbor 0.24.0 remained selected.** Until upstream supported `openai-codex`, the minimal custom adapter `scripts.harbor_hermes_codex_oauth:HermesCodexOAuth` reused the standard Harbor Hermes runtime.
5. **Pin the Hermes version** in each experiment/job evidence record. The feedback-loop version selected at the time was `v0.22.3`. Any update requires new provenance and evidence, not a silent switch to `latest`.
6. **Do not rewrite historical Codex evidence.** It remains valid only for the runtime that produced it. After changing the primary agent, run a new one-task Hermes smoke before main repetitions or holdout.
7. **Codex remains a comparison and compatibility client.** This does not make ACE Hermes-specific or prohibit matched Codex head-to-head trials.

## Superseding local OAuth boundary (owner decision, 2026-12-07)

The local Harbor runtime keeps Hermes as the primary feedback agent and uses Hermes native openai-codex OAuth through Bifrost. OpenBao is the authority for the dedicated Hermes OAuth chain. Host bootstrap validates and seeds the dedicated mode-0600 Hermes auth file to KVv2 path ace/local/harbor-hermes-oauth; it does not place that file in a task pod.

The Helm-managed Harbor Runner is the only process that authenticates to OpenBao. Its trusted Kubernetes service account uses Kubernetes auth for a short-lived renewable token and a namespaced Lease serializes refresh-token rotation. The Runner stages OAuth at /run/ace/hermes/auth.json on a memory-backed /run/ace volume, runs the pinned Hermes process there, writes rotated state with KVv2 CAS, revokes the token, and removes the file on every exit path. Lease or token-renewal loss terminates Hermes and fails the run closed.

Harbor task pods receive the workspace only. They do not receive auth.json, the OpenBao token, a Kubernetes service-account token, a Kubernetes Secret containing OAuth, or Hermes profile state. Hermes terminal commands cross a mode-0600 Runner UDS broker; the Runner verifies the exact task pod namespace/name/UID and invokes Harbor Kubernetes exec API. Task network egress remains denied. The trusted Runner can reach the host-local OpenBao listener and Kubernetes API within its explicit RBAC. The host OS remains the accepted local trust boundary; this design does not claim resistance to a privileged host compromise.

The trusted Runner image pins Harbor and Hermes source revisions, carries the task-terminal plugin, OpenBao client and CBM proxy, and verifies its runtime manifest before execution. Static contracts are not live cluster or provider acceptance. OpenBao bootstrap, actual Runner/task separation, CAS/renewal behavior, task credential absence, and final Bifrost Responses egress each require evidence for the exact image digest and source revision.

## Historical comparison invariants

- In a paired Hermes run, the sole intentional difference between arms was ACE optional-tool availability.
- Provider, model and reasoning identities match across arms.
- Zero ACE calls means `ACE_NOT_USED`, not ACE-caused savings.
- Missing Hermes/provider usage means `UNKNOWN`, not zero.
- Preserve and correlate Hermes sessions, optional-tool evidence, ACE provider traces and request IDs.
- Do not publish raw source, credentials or private session payloads.

## Consequences

**Benefits:**
- ACE had a natural native optional-tool integration instead of Codex-specific configuration injection.
- The coding harness could change independently of the underlying GPT subscription/model.
- The experimental contract aligned more closely with ACE's agent-neutral intent.

**Costs:**
- Historical cost: the first adapter copied and synchronized Hermes OAuth through the task container. OpenSpec 017 replaces this path with OpenBao-backed trusted Runner execution; live acceptance remains a separate evidence gate.
- Earlier Codex smoke/preflight results were not Hermes E2E proof.
- Token/cache fields depend on actual Hermes/Harbor/provider exports; missing fields remain unknown.

## Reconsideration

Revisit if the owner changes the accepted host trust boundary, the task/Runner credential separation or the Bifrost-only model route, or if matched benchmarks demonstrate that another agent harness better suits the primary feedback loop.

## Related documents

- ADR-001 — agent-neutral retired optional tool-call boundary
- ADR-006 — structured Context Bundle and progressive disclosure
- ADR-009 — Harbor benchmarking (agent-specific Codex clauses superseded here)
- ADR-014 — Hybrid Context Engine
- ADR-016 — implemented native Hermes request-time projection (superseded optional-tool injection)
- ADR-017 — planned Bifröst model-bound gateway for configurable-endpoint agents
- ADR-022 - pull-based GitOps and host-managed OpenBao
- OpenSpec change 017 - Harbor Hermes OAuth runtime isolation
- OpenSpec change `002-harbor-evaluation`
