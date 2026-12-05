# Proposal — Hermes-native managed SDLC

## Why

ACE already owns SDLC instructions, OpenSpec and structural checks. Native Hermes at the pinned revision owns Kanban and agent execution, but its ordinary card lifecycle and optional goal/hooks do not establish mandatory ACE stage acceptance. Research in PRs #449, #450, #451 and #453 identifies duplicate creation, post-completion observers, archived-parent release, alternate mutation routes, owner-run/worktree mismatch and auxiliary/source isolation gaps.

## What Changes

- Add a thin developer-side policy adapter and immutable route/intent manifests; reuse existing Skills and structural gates.
- Project canonical tasks into native Kanban; enforce protected stage transitions and evidence before release; qualify actual worker scope, native Responses and CBM.
- Qualify one slot, then configurable parallel refill, bounded rework and independent planning; retain distinct offline, live and release evidence.

## Capabilities

### New Capabilities
- `hermes-managed-sdlc`: mandatory risk-aware native Hermes execution under ACE policy.

### Modified Capabilities

None. 011 owns vendored Skill behavior, 012 owns SDD preparation, 013 owns G11/provider acceptance, 014 owns reliability remediation. Do not copy their task or AC ledgers.

## Impact and scope

Hermes developer-side integration and focused tests, existing OpenSpec and architecture views; no additional scheduler, agent runner, database, model proxy, OAuth validator, retrieval owner or public ACE wire API. No external generation, automatic merge or production acceptance. The owner explicitly directed continued fixes despite missing local tooling. This change is the single provisional canonical planning location, with hosted strict validation and independent synthesis still required. Runtime trust-boundary design decisions remain subject to G02; offline work on already specified route invariants can proceed without claiming that protected execution is qualified.
