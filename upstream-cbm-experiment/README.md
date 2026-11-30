# Isolated upstream BM25 experiment (#363)

This branch is **not an ACE implementation or merge candidate**. It contains a proposed C patch against the exact upstream CBM source `d5e39e5a4838bbc6988dae487dbdb75fa914b64f` and a production-binary E2E oracle. It is an experiment for maintainer discussion, not approved upstream design or release acceptance. No ACE retrieval, Kubernetes, Hermes or provider settings change. The original source is public MIT-licensed code. Only synthetic test source is indexed.

The proposal retains unlabelled exclusions except for a case-sensitive complete declared Variable name in the existing native token stream. It shares the existing exact-name rank tier, count predicate and full-window path. The full-window path may be more expensive for saturated queries containing common variable names: compare public-corpus ranking and latency before proposing a final upstream change. The E2E oracle distinguishes an observed RED from environmental/test failure; the candidate must meet the same oracle. Full upstream sanitizer tests and lint, human DCO sign-off and maintainer approval remain separate. AI-assisted preparation is disclosed.

Upstream issue publication was attempted but denied by the connected GitHub integration (403). No upstream PR has been submitted. Do not merge this experiment into ACE.
