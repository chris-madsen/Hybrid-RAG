ACE — State machines and end-to-end workflows

> **Native CBM architecture (2026-12-04):** The workflows below are logical contracts, not proof that ACE retrieves or injects code. Hermes invokes the original upstream CBM tools; Bifröst remains the sole model-generation route; ACE admits the unchanged request and authorizes each physical send. Historical projection-specific sequences are superseded where they conflict.

> **Design model, not an implementation inventory.** This document reconciles the original logical design with the native CBM cutover and the single Bifröst boundary. Identifiers, proposed events and logical consistency boundaries do not imply that corresponding classes, tables or public operations exist. The [original record](https://github.com/chris-madsen/Hybrid-RAG/blob/d19b8ac04ce3861ee0b477fd5253c684edb5136f/docs/architecture/04-fsm-workflows.md) remains in Git history. Current implementation and acceptance are described in [current runtime architecture](../operations/current-architecture.md), the accepted ADRs and applicable OpenSpec.

**Status:** logical workflow models. Use explicit state transitions where ordering protects invariants; do not model ranking or every symbol as a state machine. Labels below are conceptual except where the actual v3 protocol decisions are explicitly named.

## 1. FSM-01: ContextRequest

```mermaid
stateDiagram-v2
    [*] --> Received
    Received --> Authorized: input and source scope valid
    Received --> Blocked: malformed or denied
    Authorized --> Planned
    Planned --> Collecting
    Collecting --> Verifying
    Collecting --> Blocked: required provider unavailable
    Verifying --> Composing: evidence current and coverage satisfied
    Verifying --> Blocked: evidence cannot be verified
    Composing --> Prepared: signed PREPARED
    Composing --> Blocked: incomplete or invalid
    Prepared --> [*]
    Blocked --> [*]
```

PREPARED records policy-only admission of the unchanged request, not the model request result. Bifröst must separately authorize each physical attempt using the bound receipt and actual body/route. An authorization denial stops the send; retries require independent authorization. A permitted send is not a provider acknowledgement, and a provider acknowledgement is not proof of agent task success.

Required-source failure must not yield false complete evidence or a silent passthrough. Internal evidence may be partial, but current policy admission blocks when authorization is missing or uncertain. Resource deadlines protect finite execution, not arbitrary truncation of exact originals.

## 2. FSM-02: Code index observation

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Building: native index/reconcile
    Building --> Validating
    Validating --> Published: verified observation
    Building --> Failed
    Validating --> Failed
    Published --> Stale: changed source or provider loss
    Stale --> Building
    Failed --> Building: bounded recovery
```

These describe logical source validity, not CBM's private database states. CBM owns the native index/cache. An old observation does not become fresh because the process restarted, an index exists or a candidate scored highly. Reconcile source and verify exact bytes; external daemon/cache topology requires separate evidence.

## 3. FSM-03: Session and knowledge extraction

```mermaid
stateDiagram-v2
    [*] --> Captured
    Captured --> Archived: original digest verified
    Archived --> Extracting: authorized derived processing
    Extracting --> Projected
    Extracting --> ExtractionFailed
    ExtractionFailed --> Extracting: idempotent retry
    Projected --> [*]
    Archived --> [*]: archive-only path
```

The archive is independently implemented; derived Graphiti recall through the gateway is a target. Extraction failure cannot corrupt the raw archive. Authorized deletion/tombstone policy governs access and reference-safe cleanup.

## 4. FSM-04: DecisionRecord (logical temporal model)

```mermaid
stateDiagram-v2
    [*] --> Proposed
    Proposed --> Accepted: explicit approval
    Proposed --> Rejected
    Proposed --> Withdrawn
    Accepted --> Superseded: approved replacement
    Accepted --> Revoked
    Superseded --> [*]
    Rejected --> [*]
    Withdrawn --> [*]
    Revoked --> [*]
```

Conflicted is an evidence-quality attribute orthogonal to decision status. Acceptance requires authoritative approval/provenance, not an extraction summary. Supersession preserves the prior decision and rationale.

## 5. FSM-05: BenchmarkRun

```mermaid
stateDiagram-v2
    [*] --> Prepared
    Prepared --> Running
    Running --> Finished
    Running --> Aborted
    Finished --> Grading
    Aborted --> Grading
    Grading --> Recorded: reliable outcome and usage
    Grading --> RecordedIncomplete: missing evidence
    Recorded --> [*]
    RecordedIncomplete --> [*]
```

Include aborted runs in success/cost accounting. Mark missing usage unknown, not zero. Freeze suite identities before evaluation and give reruns distinct run identities.

## 6. End-to-end workflow specifications

### UC-01: Locate a retry implementation and fix its loop

1. Hermes selects an original CBM tool operation; CBM returns native discovery results through Hermes' tool loop.
2. Hermes sends the native Responses request to the configured Bifröst subscription route. ACE receives the original request through its local context-v3 policy RPC.
3. ACE admits only the unchanged request under source/data and destination policy, or returns BLOCK. This path does not query CBM, verify CBM output paths, or append developer context.
4. Bifröst obtains fresh authorization for the exact final body on each physical send and retry, then dispatches only through the configured provider route.
5. Source/index uncertainty, policy denial, a native tool failure or a raced source must not be represented as successful absence or verified delivery.

This is the supported source-level design; external provider and multi-turn agent acceptance remain separate.

### UC-03: Recall an alternative discussed two weeks earlier (target)

An authorized temporal retrieval operation would retrieve Graphiti candidates, resolve original archive episode references, and distinguish the decision status at the requested time from the current status. Conflicting evidence stays explicit; restricted originals cannot be substituted with fabricated quotations. Graphiti is not a configured Gateway provider; the native CBM tool exception does not expose a memory-search tool.

### UC-04: Source changes during retrieval

If the observed source digest D1 no longer matches the current file D2, invalidate the old evidence and re-observe/reverify under a bounded operation. If the race cannot be resolved, return typed failure or incomplete evidence as applicable. Never mark D1 current merely because the index still returns it.

### UC-09: Vertex unavailable or cloud transfer forbidden

For a future combined required-source plan, a technical Vertex failure must be represented as missing coverage; code evidence alone cannot satisfy a required document obligation. A policy denial prevents the external request, not just its result; no unauthorized alternate service. The current native-CBM code-discovery flow does not invoke Vertex.

### UC-long: Agent generates a large patch

The agent owns patch creation, tool output and its own compaction. Hermes owns patch creation, tool output and compaction. ACE policy admission preserves the original provider request; it does not append compact retrieval output. Verify exact original bytes or reassembled ranges with digest comparison. Do not claim a public expansion endpoint that is absent from the current contract.

## 7. Avoid unnecessary state machines

Ranking, native search, candidate scoring and graph traversal are operations, not lifecycle states. Use typed decisions, bounded transitions, property tests and explicit provider failures. Adopt a workflow library only for a demonstrated need. See [current architecture](../operations/current-architecture.md) and [fitness contracts](07-architecture-fitness-contracts.md).
