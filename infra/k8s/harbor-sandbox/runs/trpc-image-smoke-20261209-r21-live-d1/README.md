# Hermes/CBM D1 diagnostic smoke - R21

R21 repeats the single D1 integration smoke using the Runner that now archives the task pod's private CBM daemon log even when native activation fails. R20 failed during native CBM repository indexing before Hermes/model execution; reward was 0 and model token/cost fields were null. Its old Runner did not invoke the daemon-log archiver on that failure path.

The frozen tRPC source, D1 instructions, question, oracle, and verifier remain unchanged. The task image is pinned to Codebase Memory 0.12.1. This is one integration smoke, not a paired benchmark or token-savings result.

- Queue base commit: 25859dc0339b69c631e094fa88644769d0c109fc
- Runner source commit: 25859dc0339b69c631e094fa88644769d0c109fc
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:c441b78f535be1d44cf04001e64965b5e3df89e527fffd30a365b5e698d42ccf
- Main-only publication and provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48323901087
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:3086d030f832156f8280002209277453df75abcd32cf7a03a6b09a2053d81e85
- Task image SBOM and registry provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48323901087
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task archive SHA-256: 41d0c5401a155eb294d90efb3979ac85d73861f003c7b2c540618d5955bf0c5e
- Task manifest SHA-256: 0e30ec446c8d57c36fe3d8638604e011fce0f11ad93074d419a3af1b2c9dd3e0
- Task namespace: ace-harbor-cbm-d1-r21-20261209
- Output PVC: ace-harbor-output-51d3e8a4e470b7b5
- Provider route: Bifröst only

Flux owns this run. The supplemental artifact-reader-r22 Pod mounts the retained R21 output PVC read-only for six hours. Verify image IDs, native CBM activation/search, Bifröst final Responses egress, Harbor task reward/usage, the daemon failure log (if activation fails), and Lease cleanup before starting the paired D1-D5 cohort.
