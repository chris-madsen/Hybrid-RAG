# gateway-only-ownership specification

## ADDED Requirements

### Requirement: Sole agent-facing delivery path

Bifröst SHALL be the sole model generation route. Hermes MAY invoke original upstream CBM tools for native code discovery. Automatic ACE code retrieval and code injection, generic model-invoked ACE tool transport and a native agent-specific ACE context bridge SHALL NOT be alternative or fallback paths.

#### Scenario: missing Gateway policy admission
- **WHEN** a supported model request has no valid policy-only preparation receipt and fresh physical-send authorization
- **THEN** the provider attempt is blocked
- **AND** the request is not silently forwarded through another ACE path.

### Requirement: Authenticated local policy admission

The ACE context-v3 policy-admission HTTP endpoint SHALL bind only to loopback and SHALL authenticate the Bifröst connector process using an out-of-band credential.

#### Scenario: missing or wrong RPC credential
- **WHEN** the policy-admission service has no configured shared secret or the caller presents the wrong secret
- **THEN** policy admission is unavailable or unauthorized
- **AND** private request/source context is not returned.

### Requirement: Request-bound physical identity and session correlation

For a supported request the plugin SHALL bind ACE policy admission to a fresh server-minted physical
request ID, normalized coding-harness session correlation, configured workspace, exact inbound
body digest and provider/model identity. Caller-supplied request/session headers SHALL NOT be
treated as authenticated identity.

#### Scenario: transport hook precedes Bifröst Core context population
- **WHEN** the post-auth HTTP transport hook runs before `ConvertToBifrostContext`
- **THEN** the plugin SHALL mint its physical request ID without depending on `BifrostContextKeyRequestID`
- **AND** SHALL resolve session correlation from the supported request headers
- **AND** PreLLM SHALL later cross-check that correlation against Bifröst Core's resolved session.

#### Scenario: missing session correlation or physical-ID entropy
- **WHEN** no valid supported coding-harness session correlation exists or the plugin cannot mint its physical request ID
- **THEN** policy admission returns a fail-closed error
- **AND** no provider attempt is authorized by ACE.

#### Scenario: Bifröst has no coding-host transcript proof
- **WHEN** Gateway v2 binds durable-transcript fields but Bifröst observed only the provider-compatible HTTP request
- **THEN** the connector sets `hostTranscriptAttested=false` and `hostCompactionEpoch="unknown"`
- **AND** any request digest/revision marker is non-authoritative for the coding agent's durable transcript
- **AND** ACE SHALL NOT infer exclusive host-context or no-compaction ownership from those fields.

#### Scenario: unchanged-body admission with unattested host history
- **WHEN** the exact Bifröst-visible Responses request is bound, provider-managed history is visible, and host transcript state is explicitly unattested
- **THEN** Gateway MAY admit the unchanged native request only under the applicable source policy
- **AND** the receipt preserves the unknown host-compaction state
- **AND** no token-savings or exclusive-context claim is implied.

#### Scenario: strict host ownership claim
- **WHEN** a trusted host-side attestor sets `hostTranscriptAttested=true`
- **THEN** unknown or hidden provider-managed history blocks; native host compaction does not by itself establish source authorization or prohibit lossless stateless input
- **AND** only separately retained G11/benchmark evidence may support an exclusive-context claim.

### Requirement: Destination authorization before private-source admission

Gateway SHALL know and authorize the exact LLM provider and applicable source/data policy before admitting the unchanged native request for egress. Automatic provider routing SHALL NOT satisfy this requirement. Gateway SHALL NOT initiate code retrieval; Hermes uses original upstream CBM tools for native code discovery.

#### Scenario: provider is not explicitly identified
- **WHEN** a Gateway Responses request uses an unprefixed model whose provider would be selected later
- **THEN** the connector rejects the request
- **AND** no provider attempt is authorized.

#### Scenario: provider or cloud data class is not authorized
- **WHEN** the explicit provider is absent from the configured Gateway provider allowlist, cloud opt-in is false, or `private_source` is denied by project policy
- **THEN** Gateway returns a BLOCK decision before egress
- **AND** the original request remains unchanged and ACE adds no code context.

#### Scenario: caller declares a lower data class
- **WHEN** the request declares `public` or another class that is less restrictive than the repository code carried in the native agent request
- **THEN** Gateway still authorizes `private_source` for the native source data
- **AND** the caller declaration cannot downgrade repository evidence classification.

#### Scenario: native tool result contains likely secret material
- **WHEN** original request or tool result matches the repository secret-content guard
- **THEN** Gateway blocks before egress.

#### Scenario: original agent request contains likely secret material
- **WHEN** the Bifröst-visible provider request already contains likely secret material
- **THEN** Gateway blocks before admission
- **AND** the secret-bearing request is not authorized for external LLM egress by ACE.

#### Scenario: request references hidden provider-managed continuation state
- **WHEN** the provider body contains a known continuation/thread identifier such as `previous_response_id`, `conversation`, `conversation_id`, or `thread_id`
- **THEN** Gateway returns `PROVIDER_MANAGED_STATE_UNKNOWN` before admission
- **AND** the connector does not claim that the full context is visible.

### Requirement: Protected unchanged-body admission

Native policy-only admission SHALL preserve the complete original provider request bytes. A signed policy-only receipt is distinct from historical verified-context claims. Unknown source provenance is not automatically allowed.

#### Scenario: protected field mutation
- **WHEN** a admitted body changes the model, tools, stream setting, unknown field, or any original message
- **THEN** the connector rejects the changed body
- **AND** no provider attempt is authorized.

### Requirement: Provider attempt binding

The first normalized Bifröst provider attempt SHALL match the ACE-authorized normalized model, explicit provider when present, and exact admitted body. A fallback to another route SHALL NOT be allowed; every physical attempt requires fresh single-use authorization bound to the exact admitted body.

#### Scenario: provider or model drift
- **WHEN** the normalized provider attempt selects a different explicitly requested provider or model
- **THEN** PreLLM short-circuits with fallbacks disabled.

#### Scenario: retry or fallback
- **WHEN** PreLLM is invoked again for the same ingress request
- **THEN** the attempt is blocked pending fresh ACE authorization.

### Requirement: Terminal custom provider guard

A production-certified Bifröst deployment SHALL place the ACE plugin after every other custom
plugin that can mutate the provider-bound request. Repository compile/contract checks SHALL NOT
be treated as proof of live plugin ordering or final upstream bytes.

#### Scenario: later custom mutator is not ruled out
- **WHEN** the loaded Bifröst plugin order and final provider wire have not been observed
- **THEN** structural Gateway checks may pass
- **AND** final provider-wire G11 remains `NOT-RUN` or fails
- **AND** no claim is made that ACE was the last mutating hook.

### Requirement: Honest evidence stages

Repository structural/process closure SHALL remain distinct from real provider and agent acceptance.

#### Scenario: structural closure passes without external E2E
- **WHEN** SDLC/architecture gates and native plugin compilation pass but real agent/provider G11 evidence was not run
- **THEN** structural/process status may be PASS
- **AND** provider/agent E2E remains explicitly NOT-RUN rather than inferred.
