# gateway-final-wire — Spec Delta

> **Native CBM architecture (2026-12-04):** Hermes invokes the original upstream CBM tools. ACE admits the original Responses request unchanged; it does not retrieve code or insert evidence. A policy-only receipt is not a retrieval or provider-delivery receipt. Bifröst must authorize every final physical attempt.

## ADDED Requirements

### Requirement: Final-send observation, not hook inference

The native Hermes/CBM integration SHALL satisfy the following observable G11 criteria before the named capability is certified. Repository-only and mock-only evidence MUST NOT count as external-provider or real-agent acceptance.

#### Scenario: G11-001 — Exact allowed outbound request
- **WHEN** an authorized provider-native Responses request with explicit `store:false` is admitted and dispatched through pinned Bifröst
- **THEN** capture the actual final provider-bound request after every mutating hook and prove byte-for-byte preservation of the Bifröst ingress body, including model, ordered input items, function/tool calls and results, reasoning/opaque items, stream setting, unknown fields and native CBM tool conversation
- **AND** retain ingress/admission/attempt/final-send digests and report any mutation as failure; a PreLLM PASS or policy receipt alone is insufficient
- **AND** no ACE-generated code or developer message is added to the request

#### Scenario: G11-002 — Later mutation or unverified plugin ordering
- **WHEN** a custom plugin after ACE changes or can change provider-bound bytes, or the loaded plugin order is not established
- **THEN** reject final-wire certification and block an unsafe route before real provider egress whenever enforcement is possible
- **AND** a mock upstream capturing changed bytes MUST expose the violation rather than turning it into PASS

### Requirement: Real provider evidence and truthful capabilities

The native Hermes/CBM integration SHALL satisfy the following observable G11 criteria before the named capability is certified. Repository-only and mock-only evidence MUST NOT count as external-provider or real-agent acceptance.

#### Scenario: G11-003 — Authorized actual provider trial
- **WHEN** an operator explicitly permits a disposable synthetic/public-data trial with a specified provider/model and approved egress policy
- **THEN** observe an instrumented final-send boundary and a correlated real provider response for the exact route and pinned runtime identities
- **AND** keep restricted raw payload local, publish redacted evidence and hashes, and distinguish this from a mock-upstream-only run

#### Scenario: G11-004 — Unsupported or changed route
- **WHEN** a route/protocol/stream mode is untested, the Bifröst or ACE source/config changes, or the capability report still says not_certified
- **THEN** keep ordinary generation unavailable and block unsafe paths, retries, mutation and fallback rather than forwarding without ACE
- **AND** the only pre-certification live call is a separately owner-authorized, disposable PUBLIC C03–C05 test probe under an already verified per-physical-send guard and transmission-time privacy/target policy; a probe does not certify general routing
- **AND** require fresh route-by-route evidence after relevant version/config changes; no blanket Gateway certification