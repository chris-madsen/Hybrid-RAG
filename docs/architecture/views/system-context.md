# V-01 — System context

**Governing viewpoint:** VP-01 · **Model kinds:** MK-01, MK-09 · **Concerns:** C-01, C-04, C-05.

**Identity/version:** V-01 v1.3; ACE-AD-001 v1.5; 2026-12-04. **Perspectives:** SP-01, SP-02, SP-03. **Aspects:** AS-01, AS-05. **Scope:** current Hermes native code-discovery and Bifröst model-generation boundaries, within the [AD boundary](../architecture-description.md).

## Context model

~~~mermaid
flowchart LR
    User["Developer"] --> Hermes["Hermes agent loop"]
    Hermes <-->|"Original upstream CBM tools / results"| CBM["Codebase Memory"]
    Hermes -->|"Native Responses + subscription bearer"| Bifrost["Bifröst (sole model gateway)"]
    subgraph ACE["ACE integration scope"]
        Connector["Go connector"]
        Core["TypeScript / Effect policy service"]
        Connector <-->|"authenticated loopback policy RPC"| Core
    end
    Bifrost <-->|"unchanged-body admission / attempt authorization"| Connector
    Bifrost -->|"authorized unchanged native request"| Provider["ChatGPT / Codex subscription provider"]
    Vertex["Vertex AI RAG (separately authorized documents)"] -.-> Hermes
    Memory["Graphiti + FalkorDB (target memory)"] -.-> Hermes
~~~

Solid connections describe the implemented integration boundary, not a certified live route. Native CBM tool results return through Hermes' ordinary tool loop. ACE does not retrieve or inject code into model requests. The dotted document and memory links are separate capabilities, not current combined delivery.

## Ownership and boundary table

| Entity | Owns | Does not establish |
|---|---|---|
| Hermes | Subscription OAuth, native agent/tool loop, local execution, compaction and delegation | CBM path isolation or provider delivery merely from profile configuration |
| Codebase Memory | Native code index, discovery, ranking, results and continuation | ACE policy permission or a verified filesystem boundary |
| Bifröst | Model ingress, subscription forwarding, retries, streaming, provider dispatch and usage | ACE source authorization without its required policy decision |
| ACE Go + TypeScript | Internal unchanged-body admission, source/data policy and per-attempt authorization | Code retrieval, additive context injection, agent-tool service or model-provider dispatch |
| Vertex AI RAG | Separately authorized project-document search | Authorization to upload private source/conversations or combined native delivery |
| Graphiti + FalkorDB | Selected local-first temporal-memory target | Active Gateway-native memory retrieval |
| Harbor | Independent agent-task execution and evaluation | Model request transport or task correctness without its verifier |

## Supporting sources and evaluation references

[ADR-021](../../references/ADR-021-bifrost-single-gateway-ace-context-service.md) defines current ownership. [Current architecture](../../operations/current-architecture.md) records implementation and readiness; [CBM integration](../../operations/codebase-memory-provider.md) and [connector documentation](../../../integrations/bifrost/ace-connector/README.md) identify runtime boundaries.

Verify that V-04 uses the same ownership, V-05 has no unauthorized trust crossing, and V-06 keeps the ACE policy service internal (CR-01, CR-03, CR-05). Live provider and native-agent acceptance remain subject to OpenSpec 013.

## Identified view components

| Component / version | Contents in this view | Governing model kind |
|---|---|---|
| VC-01A v1.3 | Native discovery and generation context diagram | MK-01 |
| VC-01B v1.3 | Boundary ownership table | MK-09 |

The [versioned catalog](../viewpoints.md) supplies conventions and interpretation. Correspondence methods: CR-01, CR-03, CR-05.

## Known issues

Live final-provider route, native tool activation and source-path isolation evidence remain open. See the [correspondence results](../correspondences.md).