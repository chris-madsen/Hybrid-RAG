# ACE configuration and readiness matrix

**Source baseline:** `main@3866c67889df6b569d9eac490e155d62def61c7a` after the integrated PR #485. The native Hermes/CBM migration is integrated as an implementation candidate. Configuration, local probes and code presence do not certify a production source boundary, provider route or accepted task outcome. See [current architecture](current-architecture.md) and [ADR-021](../references/ADR-021-bifrost-single-gateway-ace-context-service.md).

## Active capability boundaries

| Capability | Current implementation boundary | What can be claimed |
| --- | --- | --- |
| Native code discovery | Hermes activates the original upstream Codebase Memory server, skill and scoped hooks; CBM owns the native index and discovery behavior | Implementation and tested CBM lifecycle probes only; actual Hermes activation, model-selected calls, full continuation and quality remain separate acceptance |
| ACE model admission | Bifröst invokes the authenticated loopback ACE context v3 service for policy-only admission of the original request | The request body is unchanged; the receipt is not a CBM result, verified context, source-path proof or provider-delivery receipt |
| Physical provider send | Bifröst runs its terminal physical-send guard and obtains fresh ACE authorization for each attempt | Mock/provider-byte tests or local ALLOW do not prove a real provider response; exact route, destination, model, data policy and `store:false` remain required |
| Workspace/source boundary | Hermes workspace routing and CBM scope are configured for the local project | A trusted workspace, `CBM_ALLOWED_ROOT`, HMAC, or shared worktree is not proof of path isolation; shared native source boundary remains unqualified |
| Documentation | Vertex adapter with explicit cloud opt-in and authorized corpus | Separate document retrieval only; not part of the current native CBM code-discovery flow |
| Temporal memory | Immutable archive and reconciliation code exist; Graphiti/FalkorDB is the selected target | Gateway-native Graphiti recall is not configured; setting its retired integration flag fails startup |
| Independent LSP | LSP contracts and adapters retained for research | Native CBM operation does not imply LSP-backed symbol/definition verification; #364 remains deferred |
| Release | Exact source/config, provider, agent, quality and owner evidence | No unconditional READY from configuration, merged code or local tests |

## Model request and source handling

```text
Hermes native CBM operation -> upstream CBM result -> Hermes tool-result loop
Hermes native Responses request -> Bifröst -> ACE policy-only unchanged-body admission
Bifröst final physical attempt -> fresh ACE authorization -> exact approved provider route
```

ACE does not query CBM for every request, add code to the body, or expose an ACE-owned model tool. Native tool failure stays an honest failure/unavailable outcome; it is not evidence that a source is absent or that a successful retrieval occurred. The body seen at the Gateway may contain ordinary Hermes/CBM tool conversation, but its source attribution is not independently proven by a policy receipt.

Require the configured workspace/source policy, exact provider/model/destination, secret checks and approved data classes at transmission time. Every retry or other physical attempt needs a fresh single-use authorization against the exact final body. Keep `store:false` for the supported subscription route. Do not silently downgrade data classification or fall back to another provider. A source-policy decision cannot be inferred from an available index or a valid subscription credential.

The native source boundary is not qualified as multi-tenant filesystem isolation. Verify actual root/child behavior, path escape and symlink behavior, daemon/cache scope, terminal and execution surfaces, hook failure and actual model-visible results before claiming path confinement. Follow the [native-CBM integrated review](../reviews/2026-12-04-ncbm-integrated-review.md); its test evidence is tied to the listed commit and does not close the open source-boundary gate.

## Current runtime configuration

These are the policy-only TypeScript runtime settings at the source baseline, not a promise that every setting is exposed by the local Helm installer. The default local chart does not set the external LLM allowlists. Read the actual installed environment and the matching connector configuration; do not infer egress permission from a successful health check.

| Runtime setting | Meaning / default |
| --- | --- |
| `ACE_WORKSPACE_ROOT`, `ACE_ALLOWED_ROOTS`, `ACE_WORKSPACE_ID` | Required registered root, allowed root list (defaults to that root), optional explicit workspace identity. |
| `ACE_HERMES_WORKTREE_ROOT` | Optional registered Hermes worktree routing root; checked against the primary workspace. |
| `ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE` | Explicit `true` enables trusted-workspace authorization; absent/false supplies no source-access proof. Not verified paths or a multi-tenant boundary. |
| `ACE_CONTEXT_EXTERNAL_LLM_OPT_IN` | Explicit `true` required for external generation; defaults off. |
| `ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON`, `ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON` | Exact approved provider and destination arrays; default empty. |
| `ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON` | Exact model IDs per provider; default empty object. |
| `ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON` | Explicit data classes; default empty. Secrets are never allowed. |
| `ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON` | Explicit provider/model/destination triples, subset of other allowlists; default empty. Subscription passthrough requires this streaming permission. |

Do not set trust or egress flags simply to obtain a successful probe. They are distinct from source isolation, real provider acceptance and release authorization.

## Hermes / Harbor operator configuration and evidence

The Harbor Hermes adapter requires `ACE_AGENT_GATEWAY_BASE_URL` to point to the approved Bifröst `/chatgpt_passthrough/backend-api/codex` base (without `/responses`), validates the `bifrost_endpoint_sha256` experiment pin and uses `ACE_AGENT_GATEWAY_ALLOWED_HOSTS` for explicitly allowed gateway hosts. The Harbor adapter binds the validated endpoint to Hermes `model.provider: openai-codex` and `model.base_url`, passing the agent-neutral setting to the child process. The standalone runtime probe validates the pinned Hermes provider resolver with the same `model.provider: openai-codex` and `model.base_url` configuration. It does not set a provider-specific endpoint environment variable and rejects a stale one. A missing, direct-provider or conflicting endpoint must not be used. Endpoint identity and local preflight readiness do not attest the listener or authorize a physical provider send.

A missing provider-native token counter or context-window value is **UNKNOWN telemetry**, not zero usage, a guessed token ceiling, or a successful economics result. The existing feedback collector writes redacted `agent-loop-evidence.json` as diagnostic/candidate evidence; it does not attest native CBM activation, source scope, host execution or independent task acceptance. Historical feedback treatments must be requalified for distinct native-CBM activation before using them for C08.

Owner-authorized local C03–C08 trials use the existing per-physical-send guard, configured provider/model/destination, source/data policy and `store:false`. PR #485 removed the unconditional NCBM-A10 startup block and added actual native treatment activation; the dedicated OAuth lifecycle is reused for serial local trials. Full C07 and C08 live acceptance remains NOT_RUN for the integrated source. Prove actual treatment distinction and quality/usage during evaluation, not as a prerequisite to attempting the first local smoke. Earlier offline evidence does not establish production acceptance.

## Documents and memory

The independent Vertex adapter requires provider enablement, explicit cloud-document opt-in, an authorized project/corpus and the corresponding data-class policy. The current policy-only Gateway runtime does not compose that adapter; old activation flags alone cannot activate document retrieval. Independent permission covers only the configured documentation source, not source-code or conversation upload, and does not combine Vertex output with native CBM tool results.

Graphiti/FalkorDB remains local-first target architecture. The current runtime rejects the retired Graphiti tool-server setting because no Gateway-native memory provider is configured. Archive CLI and reconciliation evidence do not certify temporal recall.

## G11 status and operational checks

PR #442 and the integrated follow-ups in #485 provide native bootstrap, workspace routing, upstream CBM guidance hooks, byte-bound policy admission and the paired Harbor runner. The additional CBM-first pre/post tool controller is diagnostic-only; the current installer does not activate it. The integrated review records host CI passes for native lifecycle/admission probes at their tested revisions, plus remaining failures and exact-head follow-up work. Re-read hosted checks at the exact source SHA before citing them. Native profile activation, actual model-selected CBM use, complete workspace/path isolation, final provider-wire behavior, live Hermes outcome, streaming/cancellation and distinct-treatment Harbor economics are not all accepted.

C03-C05 provider/source-policy evidence, C06 streaming, C07 live agent behavior and C08 Harbor quality/economics remain distinct acceptance criteria. The historical integrated review predates the #485 activation and startup fixes; keep its observations as historical evidence. Do not block owner-authorized local trials on production certification. No 5x reduction or production readiness is claimed.

For exact commands and current task state, use the [G11 acceptance tracker](../../openspec/changes/013-gateway-g11-production-acceptance/tasks.md), [native integration review](../reviews/2026-12-04-ncbm-integrated-review.md), and [testing strategy](testing-strategy.md). Historical automatic-projection tests and receipts do not certify the native CBM architecture.