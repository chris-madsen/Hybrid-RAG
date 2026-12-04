# gateway-attempt-reauthorization — Spec Delta

> **Native CBM architecture (2026-12-04):** The admitted body is the original Hermes/Bifröst request, including any native CBM tool conversation. ACE admission is policy-only and does not add code. A policy receipt never substitutes for a fresh physical-send authorization.

## ADDED Requirements

### Requirement: Authorization belongs to each actual attempt

ACE SHALL authorize every final physical outbound provider attempt independently, with single-use identity, unchanged-payload binding, applicable privacy/egress policy and auditable denial on uncertainty.

#### Scenario: G11-009 — Second attempt after transient failure
- **WHEN** Bifröst intends to retry the same provider/model after an initial attempt
- **THEN** mint or derive a distinct single-use attempt identity and perform fresh ACE authorization against the exact final body before any second send
- **AND** the original ingress policy receipt alone SHALL NOT authorize the retry

#### Scenario: G11-010 — Fallback changes destination or model
- **WHEN** Bifröst proposes a fallback provider/model or data-residency boundary
- **THEN** re-evaluate opt-in, allowed provider, actual data class, unchanged payload, source policy and model-bound request for the new destination
- **AND** reject forbidden or unverified fallbacks with zero new provider egress

### Requirement: Replay prevention and failure transparency

ACE SHALL fail closed when the request, attempt or authorization cannot be correlated to its exact protected bytes and policy.

#### Scenario: G11-011 — Reused, stale, raced or mismatched receipt
- **WHEN** a receipt belongs to a different physical request, attempt number, session correlation, body digest or provider/model, or is consumed twice
- **THEN** deny the attempt with an auditable typed outcome, including concurrent attempts and process restart where applicable
- **AND** do not reuse a permitted decision merely because an inbound digest matches

#### Scenario: G11-012 — Uncertain reauthorization result
- **WHEN** ACE policy admission or attempt authorization times out, returns NOT_READY, detects likely secrets or cannot bind the final attempt
- **THEN** fail closed before dispatch and preserve an honest attempt-level denial record
- **AND** do not interpret a policy receipt as verified source retrieval or as permission to bypass policy during native-tool failure