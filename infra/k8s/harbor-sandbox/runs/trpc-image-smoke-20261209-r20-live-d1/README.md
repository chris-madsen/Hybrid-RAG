# Hermes/CBM D1 diagnostic smoke - R20

R20 repeats the single D1 integration smoke with the Runner fix that archives sanitized native CBM CLI failure diagnostics from the task cache. R19 failed during native CBM repository indexing before Hermes/model execution with a secure-endpoint coordination error. Its result recorded no reward or model token usage, and the previous Runner did not retain the detailed upstream daemon log.

The frozen tRPC source, D1 instructions, question, oracle, and verifier remain unchanged. The task image remains pinned to Codebase Memory 0.12.1. This is one integration smoke, not a paired benchmark or token-savings result.

- Queue base commit: f736f40298449482d7da0026e47242d0c75dfcec
- Runner source commit: f736f40298449482d7da0026e47242d0c75dfcec
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:1924f7b4a463554fdee03c01900272438ff6df379fb1e53a19e5b5e3108bf4e7
- Main-only publication and provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48314161227
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8
- Task image SBOM and registry provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48314161227
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task archive SHA-256: 6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0
- Task manifest SHA-256: 61bb75b0a874e8540cc0e07a586531e7ed1042535cc167e687f9d882746ee554
- Task namespace: ace-harbor-cbm-d1-r20-20261209
- Output PVC: ace-harbor-output-18fd17c6e3ff627e
- Provider route: Bifröst only

Flux owns this run. The supplemental artifact-reader-r21 Pod mounts the retained R20 output PVC read-only for six hours so diagnostics remain available after the task exits. Verify image IDs, native CBM activation/search, Bifröst final Responses egress, Harbor task reward/usage, and Lease cleanup before starting the paired D1-D5 cohort.
