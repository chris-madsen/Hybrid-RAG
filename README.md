# Adaptive Context Engine (ACE)

**Give AI coding agents the right context, not more context.**

ACE is open-source, agent-neutral context engineering infrastructure for AI coding agents. Its current Hermes integration uses the original upstream Codebase Memory tools, skill and hooks for native code discovery. Bifröst remains the sole model-generation route; ACE applies policy to the original request and does not automatically retrieve or inject code. Project-document and temporal-memory delivery remain separate capabilities with their own acceptance gates.

Coding agents are good at reasoning about code, but finding relevant code can be expensive. ACE's current Hermes path gives the agent access to CBM's native structural and graph discovery while keeping indexing, ranking and result continuation in the maintained upstream engine.

- **Explore code relationships:** use native CBM operations to locate symbols, callers, dependencies and implementation paths.
- **Keep source and policy boundaries explicit:** CBM results return through Hermes' native tool loop; Bifröst and ACE enforce request and physical-send policy without injecting code.
- **Ground changes in project requirements:** authorized project-document retrieval is a separate Vertex integration and is not yet combined with native CBM results.
- **Carry knowledge across tasks:** temporal project memory remains a target backed by immutable original records, not an enabled Gateway feature.
- **Keep the native agent loop:** Hermes retains its tools, reasoning, execution and workflow; all model generation goes through Bifröst.

[How it works](#how-it-works) · [Agent compatibility](#agent-compatibility) · [Three layers of context](#three-layers-of-context) · [Token efficiency](#token-efficiency) · [Get started](#local-development)

## How it works

```mermaid
flowchart LR
    A["Hermes agent loop"] <-->|"Original native tools / results"| C["Codebase Memory"]
    A -->|"Native Responses request"| G["Bifröst LLM Gateway"]
    G <-->|"Unchanged-body policy admission"| E["ACE Core + Go connector"]
    G -->|"Per-send authorized request"| L["ChatGPT/Codex subscription"]
    D["Vertex AI RAG<br/>separate authorized documents"] -.-> A
    M["Graphiti + FalkorDB<br/>target memory"] -.-> A
```

Hermes chooses native CBM operations and receives CBM results in its own tool loop. Bifröst sends every model request over the supported subscription route. ACE checks the original request and authorizes each physical provider attempt; it does not query CBM for each request or modify the request body.

ACE is **not another coding agent**, scheduler, second model proxy or generic model-tool server. Bifröst is a component of the ACE system, not a competing system. The target developer-side SDLC integration uses native Hermes Kanban; ACE Core does not own worker dispatch. The native CBM tools are the upstream discovery surface approved for Hermes. Bifröst remains the single model-generation route, while Hermes owns its native tools, reasoning, execution and workflow.

## Agent compatibility

ACE keeps one model-generation boundary through Bifröst. Hermes is the currently integrated agent for native CBM discovery. Other harnesses are compatibility candidates only after their endpoint, protocol, tool behavior and data-policy boundaries are independently verified.

| Agent / harness | Integration direction |
| --- | --- |
| Hermes | Current reference integration: native ChatGPT/Codex Responses through Bifröst, Hermes-owned subscription OAuth, and the original upstream CBM tools/skill/hooks for code discovery. |
| OpenAI Codex | Natural candidate for a compatible native Responses endpoint; separate client verification required. |
| Aider | Candidate via a configurable LLM endpoint and a supported request protocol. |
| OpenCode | Candidate via custom provider configuration and a supported request protocol. |
| Claude Code | Candidate via an Anthropic-compatible gateway endpoint; native Messages context delivery would require additional support. |
| Google Antigravity | Potential integration if the client exposes a supported gateway route; endpoint configurability and protocol compatibility must be established. |

Bifröst supports a wider provider ecosystem than the current ACE integration. ACE's active generation contract is **provider-native Responses only**. Additional native protocols, such as Anthropic Messages, Chat Completions or Gemini, require approved architecture changes and protocol-specific lossless delivery and security tests. No translation or fallback is implied, and the list is a compatibility direction, not a claim of completed end-to-end support.

## Three layers of context

### 1. Code intelligence — understand relationships, not just text

[Codebase Memory](https://github.com/DeusData/codebase-memory-mcp) builds a persistent local knowledge graph from source code using Tree-sitter. Its structural, semantic and lexical discovery can identify relevant symbols, follow call chains, explore dependencies and help assess the impact of changes.

**Example:** ask Hermes to change the connection retry policy without affecting payment retries. Hermes can choose CBM's native graph and source operations to identify the retry implementation, its callers and adjacent dependencies, then inspect files, edit and test using its ordinary local tools.

CBM owns code parsing, indexing, structural/semantic/lexical discovery, ranking and native result continuation. ACE does not build a parallel retrieval planner or inject selected snippets into Responses requests. Workspace binding, source authorization and provider-send policy remain separate constraints; a native tool result or trusted-workspace approval alone does not prove path isolation or production acceptance.

### 2. Project documentation — know what the software is supposed to do

[Google Cloud Vertex AI RAG Engine](https://docs.cloud.google.com/gemini-enterprise-agent-platform/build/rag-engine/rag-overview) provides managed document ingestion, chunking, indexing and relevance-based retrieval. An authorized corpus can contain product requirements, architecture documents, API specifications, operational runbooks and internal engineering guides.

**Example:** an agent implementing a new payment operation needs to understand not only existing code, but also the documented idempotency contract, retry limits and security requirements. In the target combined delivery path, relevant passages from the configured corpus accompany code evidence, so the model can reason about both implementation and intended behavior.

ACE has a Vertex retrieval adapter for an explicitly configured corpus; document ingestion and corpus management use [Vertex's supported facilities](https://docs.cloud.google.com/gemini-enterprise-agent-platform/build/rag-engine/use-data-ingestion). Cloud document retrieval is opt-in and scoped to authorized project documents. It does not authorize uploading private source code, credentials or conversations. **Current scope:** Vertex is not part of the native Hermes/CBM code-discovery flow. Combining authorized document results with the agent's native CBM loop requires a separately designed and accepted integration.

### 3. Persistent project memory — remember why decisions were made

[Graphiti](https://github.com/getzep/graphiti) is a temporal knowledge-graph engine that represents evolving facts and their relationships over time. It can combine information from past conversations and structured records, retain historical relationships and distinguish newer facts from superseded ones. The [Zep research preprint](https://arxiv.org/abs/2501.13956v1) describes the underlying temporal graph architecture; its evaluation is of Zep, not ACE or an independently deployed Graphiti instance. ACE's target uses Graphiti with FalkorDB and a local-first memory policy, backed by immutable original records.

**Example:** a team once evaluated automatic payment retries but rejected them because the provider lacked idempotency guarantees. Months later, an agent proposes the same approach while planning another task. With persistent temporal recall, the agent could respond:

> We already considered this approach. It was rejected because retrying an ambiguous payment response could create duplicate charges. The previous decision requires an idempotency guarantee before revisiting it.

If the provider subsequently adds that guarantee, the memory should preserve the original rationale while allowing the newer evidence to change the decision. Historical records are not automatically current requirements.

The same design can retain architectural decisions and alternatives, lessons from failed implementations, previous investigations and evolving project constraints across tasks, sessions and compatible agents.

**Implementation scope:** ACE has an independent immutable archive; gateway-native Graphiti retrieval is a planned integration, not an enabled runtime feature. See the [readiness matrix](docs/operations/ace-configuration-and-readiness-matrix.md).

## Token efficiency

**Less exploration. More room for reasoning.**

Codebase intelligence changes the economics of agentic development: a dependency query can return a focused set of symbols and relationships instead of flooding the model with entire files. Relevant documentation and historical decisions can also reduce repeated investigation when those sources are available.

Published CBM results illustrate the opportunity:

| Result | Workload and source |
| --- | --- |
| **~120× lower token volume** | Five structural queries: approximately 3,400 vs 412,000 tokens for CBM versus file-by-file grep exploration, as reported in the [historical upstream README, line 311](https://github.com/DeusData/codebase-memory-mcp/blob/4ff6feeab639c4668da0f491930326ed5ec63093/README.md#L311). The original inputs and raw artifacts are required for exact reproduction. |
| **10× fewer tokens per question; 2.1× fewer tool calls** | [Codebase-Memory preprint, §4.1, Table 6](https://arxiv.org/html/2603.27277v1#S4.SS1): about 1,000 vs 10,000 tokens and 2.3 vs 4.8 calls per question, using Claude Opus 4.6 across 31 repositories. Author-graded mean quality scores: 0.83 vs 0.92. See [§5.4](https://arxiv.org/html/2603.27277v1#S5.SS4) for limitations. |
| **~22× fewer retrieval-output tokens** | [Independent analysis by Emre Cavunt, One question, three bills](https://emrecavunt.com/blog/codebase-memory-mcp%2Dtoken-economy#one-question-three-bills): 3,004 vs 67,428 tokens on Google ADK Python, using CBM v0.9.0 and a disciplined grep/file-reading baseline. Counts use the cl100k_base tokenizer on command output, not live model usage; no agent ran in the loop. |

These are component-level exploration results, not ACE-wide task savings. The size of the benefit depends on the task, baseline, context selection and model. ACE combines structural discovery with exact source evidence rather than assuming a graph alone answers every question.

ACE targets a **5× reduction in total model tokens per accepted coding task**, with correctness as the first constraint. The [evaluation protocol](https://github.com/chris-madsen/Hybrid-RAG/issues/171) compares matched agent runs, includes retries and failed attempts, and measures actual provider usage and independently verified outcomes.

## Architecture

The [Architecture Description](docs/architecture/README.md) contains the ISO/IEC/IEEE 42010:2022-aligned views, decisions and traceability. The [current runtime architecture](docs/operations/current-architecture.md) distinguishes implemented components from target capabilities.

ACE is neither an agent scheduler nor a second model proxy. Hermes owns its subscription OAuth, native agent loop and upstream CBM tool interaction; Bifröst forwards the bearer on its existing native subscription route. ACE never authenticates to ChatGPT on Hermes' behalf, chooses billing credentials, generates model responses, or exposes an ACE-owned retrieval tool. No API-key or legacy Chat/Completions fallback is permitted for the subscription path.

The ACE internal interface is TypeSpec-defined `ace.context.v3` HTTP/JSON RPC, with generated TypeScript, OpenAPI, JSON Schema and SDK artifacts. Its four operations are:

| Method | Internal path (prefix: `/internal/ace-context/v3`) |
| --- | --- |
| GET | `/health` |
| GET | `/capabilities` |
| POST | `/project` |
| POST | `/authorize-attempt` |

The Go plugin applies policy to the **same, unchanged** native Responses request. The legacy `project` operation now returns policy-only admission; it does not retrieve or add code. Its receipt is not a CBM result, verified-context receipt or provider-delivery receipt. `PREPARED` is not permission to send: each physical attempt requires fresh single-use authorization bound to the final request bytes, route, model and source/data policy. Unknown or denied attempts fail closed.

See [ADR-021: single Bifröst Gateway](docs/references/ADR-021-bifrost-single-gateway-ace-context-service.md), [ADR-020: native Responses](docs/references/ADR-020-native-responses-only.md), [current architecture](docs/operations/current-architecture.md) and the [Go connector](integrations/bifrost/ace-connector/README.md).

### Source fidelity and privacy

Current source bytes are authoritative for implementation facts. Native CBM discovery and its tool results do not replace exact-source and workspace-policy obligations, and a Gateway policy receipt does not prove the provenance or isolation of a CBM result. Native tool failures, policy denial and provider outages must remain explicit outcomes, never successful empty retrievals.

Code indexing is local by default. Model-bound transmission requires separate data-class and destination authorization. Bifröst checks each protected physical attempt, including retries; a prepared policy receipt alone is not permission to send.

## Project status

ACE is under active development. The native Hermes/CBM integration and policy-only Bifröst admission are present on main as implementation candidates. Native profile activation, source/path isolation, final provider-wire behavior, live agent acceptance and token economics remain separate acceptance gates; Vertex document delivery and Graphiti temporal recall are not combined into the current code-discovery flow. See the [readiness matrix](docs/operations/ace-configuration-and-readiness-matrix.md), [OpenSpec gateway acceptance](openspec/changes/013-gateway-g11-production-acceptance/tasks.md), [integrated migration review](docs/reviews/2026-12-04-ncbm-integrated-review.md) and [reliability acceptance](openspec/changes/014-ace-audit-reliability-remediation/tasks.md) for current status.

## Local development

Node.js/TypeScript and Effect implement the core modular monolith using functional DDD; Go is the Bifröst integration boundary. Python remains available for independent memory, HTTP and evaluation tooling. The #408 candidate uses k3s/containerd and native BuildKit for local deployment and OCI packaging. Full local lifecycle and production Harbor acceptance remain separate gates.

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check
pnpm run lint
pnpm run test:affected
pnpm run verify:pr
# Read-only provider/environment probe
pnpm run probe:providers
npm install --global codebase-memory-mcp@0.13.0
codebase-memory-mcp --version
```

Full deterministic verification includes runtime provenance generation, which is still npm-lock-based. Run `npm ci --ignore-scripts --no-audit --no-fund` followed by `npm run verify:full` in a separate disposable checkout for scheduled/manual release qualification; do not generate npm-based release provenance from the shared pnpm agent-development installation. See [pnpm worktree qualification](docs/operations/pnpm-worktrees.md).

Use the [configuration matrix](docs/operations/ace-configuration-and-readiness-matrix.md) for the supported local setup. Native code discovery uses the original CBM tools, skill and hooks in Hermes; ACE does not run an automatic code retrieval or projection path.

For pull-based deployment to the local k3s target, see the [GitOps/OpenBao runbook](docs/operations/gitops-deployment.md). Nix/systemd manages host OpenBao; Flux reconciles Kubernetes workloads after explicit cluster adoption. Image publication and digest promotion require the repository-scoped GitHub App secrets described in that runbook.

### Local policy RPC and Bifröst

The authenticated loopback context v3 service is an internal policy boundary used by the colocated Bifröst plugin. It admits the original Responses request without changing its body and authorizes physical provider attempts; it is not a Hermes endpoint or a CBM retrieval provider. Supply the process-to-process secret securely and bind the RPC to loopback. Configure Hermes with the Bifröst `/chatgpt_passthrough/backend-api/codex` SDK base prefix, never the ACE RPC or a direct provider endpoint.

Use the [subscription route runbook](docs/operations/gateway-subscription-oauth.md) for current deployment and policy requirements. Deploy the v3 service and plugin together; there is no compatibility alias or silent provider fallback. A policy receipt does not prove CBM source provenance, workspace path isolation, provider delivery or agent success.

Vertex is the selected independent document adapter, not an active provider in the current policy-only Gateway composition. Earlier Vertex activation flags do not enable document retrieval in that runtime. Any independent Vertex use requires explicit cloud-document opt-in, an authorized project/corpus and document-only data policy. `ACE_ENABLE_GRAPHITI=true` intentionally fails Gateway startup until an active context RPC memory provider exists.

### Source-verified OCI image

```bash
BUILDKIT_HOST=unix:///path/to/trusted/buildkit.sock make ace-image ACE_NODE_IMAGE='node:22-bookworm-slim@sha256:<verified-64-hex>' ACE_IMAGE_TAG=docker.io/library/ace:local
```

Build from a clean Git checkout. The Make target compiles ACE before building the image; `dist/runtime-provenance.json` binds the source manifest and runtime executable. The BuildKit context contains only committed inputs and freshly compiled output; stale or missing provenance fails packaging. The OCI archive, metadata and digest are exported under `artifacts/ace-image` (or a new absolute `ACE_IMAGE_OUTPUT` directory). No Docker API is used. This establishes build identity, not live provider delivery.

For the ordinary local installer, the candidate creates a disposable trusted rootless BuildKit namespace on the owned k3s cluster using the pinned shared Helm chart, imports verified ACE/Bifröst images into containerd (Harbor Runner only with explicit `ACE_LOCAL_WITH_HARBOR=1`), then deletes that namespace using its UID. This is separate from task sandbox security. An existing two-unit ACE installation must be uninstalled with its original reviewed manager before upgrading; unrelated host container services and persistent data are not removed. The host Python lock retains Harbor 0.24.0 for explicit historical/reference tools, not as an install-local prerequisite. The native Harbor candidate uses 0.27.0; production task build-to-digest orchestration and full lifecycle acceptance remain open under #408.

## Verification and release

| Scope | Entry point | What it establishes |
| --- | --- | --- |
| Deterministic PR | `pnpm run verify:pr` | Typecheck, affected tests, lint, architecture and SDLC checks |
| Full local (isolated npm release/CI environment) | `npm run verify:full` | Full deterministic suite, build and property tests; not live E2E |
| Native CBM | [Pinned real-CBM CI](.github/workflows/ace-codebase-memory.yml) and [integrated review](docs/reviews/2026-12-04-ncbm-integrated-review.md) | Tested native lifecycle/admission components at their recorded revisions; not actual model-selected Hermes calls or provider egress |
| Bifröst policy-only admission | `pnpm run check:bifrost-context`, Go connector contracts and retained exact-head CI evidence | Single model gateway, unchanged request-body binding and attempt policy; not context injection, source isolation or a real provider response |
| Archive and LSP | `pnpm run test:memory-process`, `pnpm run test:real-same-name`, `pnpm run test:real-non-ts-lsp` | Archive/process and symbol verification within their respective scopes |
| Container | `pnpm run test:ace-container-runtime -- --image <pinned>@sha256:<digest> --bundle <dir>` | Compiled context service liveness |
| Real subscription / Hermes / Harbor | [Native Hermes probe](docs/operations/hermes-task-runtime-probe.md) and [G11 tracker](openspec/changes/013-gateway-g11-production-acceptance/tasks.md) | Separate native CBM activation, exact provider route, final wire, streaming, task quality and economics acceptance |
| Release | `pnpm run release:preflight -- ...` | Evidence-gated release evaluation, not an override for missing proofs |

Evaluate native CBM discovery independently from end-to-end agent behavior. Use Harbor with frozen tasks and matched model/effort, permissions, environment and cache policy; prove that baseline and native-CBM treatments are actually distinct before comparing outcomes. Count retries, failed attempts and total usage; unknown telemetry is not zero. Require independent task correctness before drawing accepted-task token conclusions. See the [testing strategy](docs/operations/testing-strategy.md), [native integration review](docs/reviews/2026-12-04-ncbm-integrated-review.md), and [C08 acceptance specification](openspec/changes/013-gateway-g11-production-acceptance/phases/C08.md).

Local preparation and deterministic checks are distinct from live acceptance. The C08 distinct-treatment gate is currently blocked; no savings or release claim is established.

## AI-assisted SDLC and contribution

Read [AGENTS.md](AGENTS.md) before editing. The repository uses risk-based T0/T1/T2 routing, OpenSpec behavioral contracts, functional DDD/Event Storming, TypeSpec code generation, Meyer Design by Contract and explicit evidence gates. The harness-neutral R/S/A/P/X/I/V process starts at the requested stage and reuses verified prior artifacts, rather than restarting research on every session. New unresolved material T2 architecture choices require owner G02 review; code/CI evidence cannot substitute for that decision.

Parallel-first development is now the policy: split plans into dependency-aware chunks, dispatch ready chunks as slots free up, isolate worktrees, and verify combined changes. T0/T1/T2 and risk-aware Hotfix routes preserve explicit stage/resume, G02, egress and owner merge gates. See the [Hermes-native parallel SDLC roadmap](docs/plans/hermes-native-parallel-sdlc.md) for target implementation and separate acceptance; runtime enforcement is not yet established.

Use the [ACE SDLC skill](.agents/skills/ace-sdlc/SKILL.md) and the [local agent trial](docs/operations/local-agent-sdlc-trial.md):

```bash
pnpm run test:sdlc-preflight
pnpm run sdlc:preflight -- --tier T0 --stage research --json
```

For implementation, supply the explicit task ID, existing plan and applicable G02 evidence. Follow the [operational SDLC](docs/operations/ai-assisted-sdlc.md) and [stage entry/resume](docs/operations/implementation-entry-resume.md). Publish reviewable PRs targeting main and report actual check/evidence states; merge remains the owner's decision. Do not turn deterministic checks into production certification.

## License

ACE is available under the [Apache License 2.0](LICENSE).
