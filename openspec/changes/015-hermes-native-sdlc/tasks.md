# Tasks — Hermes native SDLC

This is the sole proposed phase/AC ledger for change 015. All checkboxes remain open until actual verification and acceptance. The DAG below records integration/acceptance prerequisites; SD01–SD04 offline authoring may overlap on stable common contract. Code dependencies, acceptance and write/resource constraints are distinguished in briefs. Each writable phase has a separate code milestone and a single canonical acceptance milestone. Pre-plan route cards have no phase AC ownership. The owner directed integration before local E2E; merge of the offline candidate is not phase acceptance or runtime activation. Forecasts are not measured LOC. H12 is optional outside this change.

## Dependency DAG and LOC budget

| ID / title | Blocked by | Acceptance IDs | Source / tests / other = total forecast | Observable result |
| --- | --- | --- | --- | --- |
| SD01 — Route policy and stage manifest | none | HSD-001, HSD-002, HSD-003, HSD-004 | 320 / 300 / 120 = 740 | Pure route selection and immutable manifest; no native transition authority. |
| SD02 — Native graph projection | none | HSD-005, HSD-006, HSD-007 | 400 / 450 / 130 = 980 | Native graph publication, typed edges and attempt/card identity; no separate scheduler. |
| SD03 — Protected transition and evidence | none | HSD-008, HSD-009, HSD-010 | 450 / 500 / 150 = 1100 | Fail-closed managed transition and trusted receipts; privilege qualification is separate. |
| SD04 — Worker identity and route isolation | none | HSD-011, HSD-012, HSD-013 | 420 / 470 / 160 = 1050 | Exact native owner-run identity and source/route protection. |
| SD05 — One-slot integrated qualification | SD01, SD02, SD03, SD04 | HSD-014 | 100 / 550 / 150 = 800 | Pinned native offline trial, separate live Skill evidence. |
| SD06 — Parallel native refill and integration | SD05 | HSD-015 | 200 / 550 / 150 = 900 | Actual overlap and next eligible claim without wave barrier. |
| SD07 — Bounded loops and rework | SD03, SD05 | HSD-016, HSD-017 | 300 / 450 / 130 = 880 | Native loop/rework controls, failed checks and learning approval; native token reporting only. |
| SD08 — Independent A/B/C planning | SD05, SD06 | HSD-018 | 150 / 550 / 150 = 850 | Independent planning, same inputs, one canonical synthesis. |
| SD09 — Final acceptance and Harbor | SD06, SD07, SD08 | HSD-019, HSD-020 | 100 / 600 / 220 = 920 | Combined-head negative and positive matrix; separate real-agent/economics proof. |

## Implementation and acceptance

- [ ] SD01 — [Route policy and stage manifest](phases/SD01.md) (H03, A): HSD-001, HSD-002, HSD-003, HSD-004. Reviewable offline code is not acceptance.
- [ ] SD02 — [Native graph projection](phases/SD02.md) (H04, B): HSD-005, HSD-006, HSD-007. Reviewable offline code is not acceptance.
- [ ] SD03 — [Protected transition and evidence](phases/SD03.md) (H05, C): HSD-008, HSD-009, HSD-010. Reviewable offline code is not acceptance.
- [ ] SD04 — [Worker identity and route isolation](phases/SD04.md) (H06, D): HSD-011, HSD-012, HSD-013. Reviewable offline code is not acceptance.
- [ ] SD05 — [One-slot integrated qualification](phases/SD05.md) (H07, D): HSD-014. Reviewable offline code is not acceptance.
- [ ] SD06 — [Parallel native refill and integration](phases/SD06.md) (H08, B/D): HSD-015. Reviewable offline code is not acceptance.
- [ ] SD07 — [Bounded loops and rework](phases/SD07.md) (H09, A/C): HSD-016, HSD-017. Reviewable offline code is not acceptance.
- [ ] SD08 — [Independent A/B/C planning](phases/SD08.md) (H10, A/B): HSD-018. Reviewable offline code is not acceptance.
- [ ] SD09 — [Final acceptance and Harbor](phases/SD09.md) (H11, D/C): HSD-019, HSD-020. Reviewable offline code is not acceptance.
