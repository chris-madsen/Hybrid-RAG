# workspace-snapshot-correctness — Audit Remediation Delta

> **Native CBM scope amendment (2026-12-04):** CBM owns its native index and cache lifecycle; Hermes invokes the upstream tools. ACE policy-only Gateway admission does not publish retrieval results or prove source freshness. Apply the source-observation, race and failure obligations to any currently wired workspace/source owner; historical WorkspaceSync projection tests do not certify native Hermes/CBM behavior.

## ADDED Requirements

### Requirement: Verified freshness for complete source search

A successful complete retrieval SHALL require a trustworthy source observation. Non-Git size/mtime hints alone SHALL NOT prove freshness.

#### Scenario: REM-001 — Same-metadata non-Git mutation
- **WHEN** source bytes change without a size/mtime change, or watcher events are dropped
- **THEN** reconciliation detects the change or represents source coverage as incomplete
- **AND** no empty search is declared verified-current before reconciliation

#### Scenario: REM-002 — Truthful empty native CBM outcome
- **WHEN** an authorized native CBM operation returns no result after its required source/index scope is verified complete and fresh
- **THEN** Hermes may report an empty native result only when CBM operation and source/index status are verified, while the Gateway preserves the original request body exactly
- **AND** stale, denied, partial, failed or unknown results never become a successful empty CBM result or a policy receipt

### Requirement: Native index coordination cannot roll back verified source

CBM SHALL own native index and cache coordination. No ACE Gateway path SHALL publish a competing code index or treat a policy receipt as source-freshness proof. The native Hermes/CBM integration must preserve source scope and report uncertainty; it SHALL NOT implement a second persistent index or writer authority.

#### Scenario: REM-005 — Stale observation after newer source
- **WHEN** an older indexing request races a newer source observation, including independently running frontends using the same upstream daemon
- **THEN** the native integration does not present stale bytes as current or claim verified completeness from the older membership
- **AND** the agent receives current native evidence or an explicit unavailable/partial result; no empty success or policy receipt substitutes

#### Scenario: REM-006 — Failed/restarted native publication
- **WHEN** a native frontend, daemon or worker fails or restarts, or incompatible cache roots or builds compete
- **THEN** the native integration cannot expose a partial or rolled-back index as complete
- **AND** upstream coordination and current source are checked before a new result is treated as current
- **AND** frontend termination is never mistaken for confirmed daemon or worker termination
