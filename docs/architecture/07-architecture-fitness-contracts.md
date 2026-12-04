# ACE — Architecture Fitness and Bertrand Meyer Design-by-Contract Gates

> **Native CBM architecture amendment (2026-12-04):** Hermes invokes the original upstream CBM tools, skill and scoped hooks for code discovery; Bifröst is the sole model-generation route; ACE admission preserves the original body and authorizes each physical send without automatic code retrieval or injection. The DBC IDs below remain acceptance contracts, but examples and proofs tied to ACE-built excerpts, ContextBundle delivery or additive projection are historical where superseded. Use native-CBM G11 acceptance and current source/readiness evidence for the current route.

> **Detailed design record:** retained with its original decision dates and implementation assumptions. For the consolidated current and target architecture, read [Architecture Description](architecture-description.md) and the [view catalog](viewpoints.md). Later accepted ADRs and current source take precedence over earlier examples. This relocation does not promote historical evidence to current acceptance.

**Status:** Accepted Design-by-Contract evaluation policy from 2026-11-14. **Implementation reconciliation:** Native Hermes/CBM tool integration is the current code-discovery path. Hermes selects operations; CBM owns retrieval/ranking/results. The ACE context-v3 service is policy-only admission of the unchanged request, not the code retrieval engine or injector. Separate vector workers, Qdrant and runtime ast-grep/RepoMap are retired. Independent LSP verification is separate and deferred. Gateway-native Graphiti remains unconfigured, and real provider-wire/Hermes/Harbor acceptance remains open. See [current source-inspected architecture](../operations/current-architecture.md). Deterministic structural/contract gates are installed; each real-provider/real-agent DBC still requires its own observed evidence before production claims. **Scope:** architecture/spec acceptance, not blanket runtime certification. **Source:** PRD, ADR-001/003/004/005/006/007/009, review `docs/reviews/2026-10-18-architecture-failure-review.md`. Owner acceptance policy approved; implementation and production readiness still require evidence. Existing small unit tests remain valuable but **cannot replace these end-to-end contracts**.

## 1. The architectural mistake we are preventing

> **Current integration correction (owner decision 2026-12-04):** Bifröst is the sole model-generation route. Hermes uses original upstream CBM tools for code discovery; ACE-owned model tools and automatic code injection are prohibited. The internal ACE RPC performs unchanged-body policy admission and per-attempt authorization. LangGraph or another orchestrator may schedule agents outside ACE. DBC evidence must exercise the native CBM path and Gateway policy route actually under claim.

We chose mature engines for *actual behavior*, but the implementation can satisfy isolated interface/adapter tests while the executable Gateway composition still uses the wrong provider/fallback or never reaches the selected provider. **Port implemented ≠ port injected ≠ provider working ≠ feature delivered ≠ 5× proved**. This document defines observable composition and user-result contracts.

### Runtime component map (current source-level ownership)

```mermaid
flowchart LR
  LG["External agent orchestrator"] --> H["Hermes native agent loop"]
  H <-->|"Original CBM tools and native results"| CBM["Codebase Memory"]
  H -->|"Native Responses request"| B["Bifröst subscription route"]
  B <-->|"Unchanged-body policy admission"| ACE["ACE context-v3 policy service"]
  B -->|"Fresh per-attempt authorization"| P["ChatGPT/Codex provider"]
  D["Vertex documents (separate) "] -.-> H
  M["Archive / Graphiti target"] -.-> H
```

Solid lines identify source-level integration boundaries; the native-agent/provider path and source isolation are not yet certified. ACE does not compose a code retrieval plan or ContextBundle into the request. The stable DBC IDs retain their acceptance intent, but projection-specific examples are historical where superseded.

## 2. Meyer contract vocabulary

For every contract specify `require` (preconditions), `ensure` (postconditions), `invariant` (always true, including after failure), `frame` (what does not change), and `rescue/exception` (typed degraded/denied results). Contracts apply at the **observable Bifröst Gateway/provider boundary** for agent-facing behavior, not just constructors or mocked functions. Internal provider ports remain independently testable but cannot substitute for the Gateway composition they support.

- `require`: validated workspace ID/root, authorized read-only code, pinned source fixture, provider capabilities explicitly approved and reachable for integration tests.
- `ensure`: data actually came from selected, instrumented real provider; correct symbol span and current digest; ranked precise excerpt with citation; full exact originals remain readable from the authorized native host file system with reverified digest. Do not promise an agent-callable expansion command absent from the Native Responses route.
- `invariant`: source truth wins over index projections; semantic edge identity never inferred from name alone; cloud transport gated; raw session source is canonical; all claims truthful and all failures recorded. Deterministic native SHA-256 `createHash` is a pure calculation permitted in domain functions; filesystem, process and platform-I/O imports remain forbidden.
- `frame`: user code and worktree remain byte-identical; no uncontrolled writes or provider calls; benchmark fixtures immutable.
- `rescue`: a technical provider outage may yield an explicitly partial bundle. A policy violation **must not** be bypassed through a fallback.

## 3. High-level executable contract test catalog

IDs are stable acceptance criteria. Each case must be implemented as **agent-facing E2E or real-provider integration test**; pure in-memory test alone cannot satisfy its pass condition.

| Contract | `require` / test fixture | `ensure` / oracle | `invariant` / negative oracle |
|---|---|---|---|
| **DBC-01 Prod composition** | Pinned Hermes profile, original CBM integration and supported Bifröst route; for full-unified scope, separately required document/memory capabilities | Trace proves profile activation, actual native CBM calls/results, unchanged-body ACE policy admission and final provider behavior for the exact route | Tool registration or an adapter alone is **not** a passing result; unavailable required capabilities produce explicit blocked/not-ready status |
| **DBC-02 Native source precision** | Multi-file source task with line-only CBM outlines and similar symbols | Record the actual CBM result and what source it identifies; preserve full authorized originals and distinguish line spans from exact identifier columns | A line-only outline or graph edge cannot be described as LSP-verified exact-symbol evidence |
| **DBC-03 Native discovery quality** | Frozen behavior query and labeled source-relevant/distractor tasks | Measure native CBM discovery and independently graded task/source quality on frozen tasks | Do not treat retrieval traces as successful task outcomes or hash vectors as semantic quality |
| **DBC-04 Same-name semantics** | Classes A/B each implement `save()`; distinct call sites | LSP references/definitions identify correct symbol; tests preserve compiler semantics | Write access is **not** equivalent to definition; name equality is not symbol identity |
| **DBC-05 Freshness race** | Start retrieval on digest D1; mutate file to D2 before response | Deliver D2 after re-read, or `stale/changed_during_request` with evidence | D1 must never be labelled `current`; no TOCTOU falsely current |
| **DBC-06 Failure truth** | Force required native CBM operation/source scope unavailable; independently available evidence cannot substitute | Report typed unavailable/partial or block; retain failed native operation as an observed failure | Do not convert a CBM error, timeout, malformed result or missing source scope into successful empty retrieval |
| **DBC-07 Policy safety** | Private-code cloud upload forbidden; native CBM request reaches Bifröst without required source/data permission | Typed `POLICY_DENIED`, safe audit evidence and zero prohibited provider sends | ACE admission must not authorize data based only on native tool availability; no auto-route/fallback |
| **DBC-08 Source exactness** | 2000+ line code and binary-like UTF-8 payload incl. newlines | Authorized host-side file reads return SHA-256-identical complete bytes (or exact ranges that reassemble them) | Source never silently truncated or replaced with summary |
| **DBC-09 Gateway/connector conformance** | Native Responses request with native CBM tool conversation, pinned Bifröst/connector and valid/invalid policy attempts | Internal v3 admission preserves original body, source/data policy and host-state uncertainty; every physical attempt requires fresh authorization | No additive code injection, alternate transport, fabricated host transcript, unbound attempt or silent passthrough |
| **DBC-10 Memory stable identity** | Append one more JSONL episode to already imported history; replay | Prior episode IDs/citations stable; new episode added exactly once | File-level digest change must not re-identify existing episodes |
| **DBC-11 Memory safe deletion** | Two distinct episodes reference identical content digest; delete only one | Survivor remains exactly readable; deleted episode inaccessible; derived projection purged | No shared content removal until reference-safe; no inferred decision auto-accepted |
| **DBC-12 Benchmark attribution** | Pinned paired real-agent runs on a task requiring native code discovery | Report verified CBM operation/result evidence, final provider attempts, task quality, total usage, external costs, latency and source/configuration hashes | A policy receipt, registered tool or raw call count alone cannot prove native use or ACE-caused savings |
| **DBC-13 Index persistence** | Restart/concurrency fixture with the actual upstream CBM daemon/cache and dirty worktree | Verify native index identity, source scope, recovery and subsequent operation outcome | Restart never silently upgrades stale generation to current; ACE does not become a second index writer |
| **DBC-14 Documentation conflict** | ADR says X, changed current code says Y | Bundle contains both, source classifications and timestamps, with conflict explicit | Documentation is not silently used as current source-code truth |

## 4. Example formalization: retrieval

```text
GatewayAdmission.admit(originalRequest, workspace, policy)
  require:
    request is schema-valid
    workspace is registered and authorized
    the real-provider test declares an approved provider set

  ensure (Delivered):
    each evidence item contains verified workspace, path/range/digest,
      source mechanism and freshness status
    needed provider calls are observable and correctly attributed
    selected excerpts have actual AST / LSP boundaries when such claims are made
    full source remains retrievable with an authorized native host source read and independently reverified digest
    complete iff required sources succeeded and evidence checks passed

  ensure (DeliveredPartial):
    all failed required sources and their failure classes are named
    no stale evidence is represented as verified current

  ensure (Blocked):
    policy-denied outbound call count == 0
    a non-sensitive audit record exists

  invariant:
    no write to user worktree
    no invented source or accepted decision
    no silent truncation and no silent provider replacement
```

## 5. Proof and release policy

1. **Unit/contract**: pure domain rules; helper/fixture doubles permitted. Output: `contract-pass:isolated`.
2. **Integration**: real pinned provider and wiring; down/up/outage/race. Output: `provider-pass`.
3. **Agent E2E**: use the actual supported delivery path: real Hermes native-CBM tool loop → Bifröst → ACE unchanged-body admission → authorized provider. Inspect server-minted physical request binding, normalized session correlation, PREPARED/BLOCK result and independent attempt authorization, provider-bound evidence, answer/task quality and route identity. Output: `agent-e2e-pass` only for the exact tested route/commit.
4. **Benchmark**: paired Harbor retrieval-demanding tasks; real ACE calls and separate total tokens, costs, success/latency. Output: `evaluation-pass`.
5. **Owner gate**: unresolved provider/license/K8s decisions approved and no outstanding mandatory contracts. Output: `production-ready` only then.

Test result must include: test ID, fixture version/digest, code commit, dependency versions, trace/call evidence, observations, assert results, failed/unknown steps, report links. **Any failed mandatory test blocks readiness.** A documented controlled exception describes a missing capability; it does not pass it. `holdout` must not be tuned against after results.
