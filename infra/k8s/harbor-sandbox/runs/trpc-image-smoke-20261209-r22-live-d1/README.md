# Hermes/CBM D1 diagnostic smoke - R22

R22 repeats the single D1 integration smoke using the Runner that archives the task pod's private CBM daemon log even when native activation fails. R21 stopped before task execution because the node could not reach GHCR to pull its task image. No CBM activation, Hermes execution, or model usage occurred in R21.

The frozen tRPC source, D1 instructions, question, oracle, and verifier remain unchanged. R22 reuses the same Codebase Memory 0.12.1 task image that was pulled and started by R20 before CBM activation failed; its immutable digest has retained SBOM and registry provenance. This is one integration smoke, not a paired benchmark or token-savings result.

- Queue base commit: 25859dc0339b69c631e094fa88644769d0c109fc
- Runner source commit: 25859dc0339b69c631e094fa88644769d0c109fc
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:c441b78f535be1d44cf04001e64965b5e3df89e527fffd30a365b5e698d42ccf
- Runner publication and provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48323901087
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8
- Task image SBOM and registry provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48314161227
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task archive SHA-256: 6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0
- Task manifest SHA-256: 61bb75b0a874e8540cc0e07a586531e7ed1042535cc167e687f9d882746ee554
- Task namespace: ace-harbor-cbm-d1-r22-20261209
- Output PVC: ace-harbor-output-c2ad4e718546d9f0
- Provider route: Bifröst only

Flux owns this run. The supplemental artifact-reader-r23 Pod mounts the retained R22 output PVC read-only for six hours. Verify image IDs, native CBM activation/search, the daemon failure log (if activation fails), Bifröst final Responses egress, Harbor task reward/usage, and Lease cleanup before starting the paired D1-D5 cohort.
