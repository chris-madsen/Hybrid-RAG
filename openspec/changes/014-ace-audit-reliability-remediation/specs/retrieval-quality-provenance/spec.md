# retrieval-quality-provenance — Audit Remediation Delta

> **Native CBM scope amendment (2026-12-04):** Hermes invokes original upstream CBM tools; ACE does not query, rank or inject code for each model request. Preserve these quality/provenance obligations for native CBM results and authorized model-bound requests. ACE policy receipts do not prove source provenance, path isolation or retrieval success. Scenarios that mention ACE shortlist, delivered projection or source verification apply only to a currently wired owner; do not infer such an owner from retained adapters or historical projection tests.

## ADDED Requirements

### Requirement: Native ranking preserves source authority

CBM SHALL own native code ranking. ACE SHALL NOT recreate dense/sparse fusion or an external reranker. The agent selects native operations and arguments; ACE SHALL NOT add a relevance planner, fixed shortlist or candidate ranking. Native working-context selection does not bypass source authorization.

#### Scenario: REM-015 — Working-context hint on native candidates
- **WHEN** a native candidate is associated with a focused or dirty path
- **THEN** native discovery and exact verification preserve source identity and do not elevate unrelated or stale evidence
- **AND** absolute quality of final delivered evidence is evaluated on frozen tasks without comparing retired vector providers

### Requirement: Delivered evidence and provider provenance are accurate

Retrieval metrics SHALL distinguish observed native results, model-visible evidence and independently verified source provenance; provider identities SHALL describe the actual active implementation.

#### Scenario: REM-016 — Unverified native result excluded from verified provenance
- **WHEN** a native result has stale/unknown source identity or is not observed in the Hermes model-visible tool loop
- **THEN** it is recorded as unavailable or unverified rather than verified model-visible evidence
- **AND** a tool registration, policy receipt or retrieval trace cannot count as a verified delivered source body

#### Scenario: REM-017 — Selected runtime provider identity
- **WHEN** native CBM or an independently requested semantic provider supplies evidence
- **THEN** trace and receipt carry effective resolved identities where observed
- **AND** retired retrieval stages are explicitly not applicable; unavailable providers never inherit a hard-coded identity

### Requirement: Native graph and structural discovery have verified source provenance

CBM SHALL be the only code retrieval and structural engine. ACE SHALL measure absolute quality and source coverage without rebuilding retired parsers or indexes.

#### Scenario: REM-018 — Multi-file path beyond current native result page
- **WHEN** a relevant path is not returned on the current native CBM result page for a multi-file coding task
- **THEN** the evaluation records the native result boundary and exercises upstream pagination/continuation or another proven CBM operation
- **AND** no unverified derived text substitutes for exact cited source

#### Scenario: REM-019 — Pinned CBM structural source boundaries
- **WHEN** the native outline is unavailable, invalid or disagrees with current source
- **THEN** the result is not described as independently verified and no alternate parser is substituted
- **AND** a line-only outline never claims independent exact identifier-column verification

### Requirement: Cancelled native provider work cannot monopolize subsequent requests

The Hermes/CBM deployment SHALL rely on upstream CBM session and daemon coordination; ACE Gateway admission SHALL remain bounded and shall not synthesize retrieval success. Frontend exit alone SHALL NOT be considered proof of worker or daemon termination.

#### Scenario: REM-020 — Native session timeout and next request
- **WHEN** native indexing or retrieval stalls, is cancelled or times out before a healthy request
- **THEN** recovery lets the next native operation complete under verified current scope or return explicit bounded unavailability
- **AND** stale late output cannot be attributed to a new Hermes turn or CBM operation
