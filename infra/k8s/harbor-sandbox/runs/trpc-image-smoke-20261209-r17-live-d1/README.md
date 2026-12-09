# Hermes/CBM D1 remote-workspace smoke ? R17

R17 retries the provisional D1 native-CBM smoke with a Runner image that includes and verifies Bash, the executable required by the Flux Job. R16 stopped before Harbor started because the published Runner image lacked /bin/bash; no model request or usage occurred.

The frozen tRPC source, D1 instructions, question, oracle, and verifier remain unchanged. The task image includes the pinned Codebase Memory 0.12.1 executable. This is one integration smoke, not a paired benchmark or token-savings result.

- Queue base commit: 7c796c1a3035150c7172ed11794f5a46b21c70e7
- Runner source commit: 7c796c1a3035150c7172ed11794f5a46b21c70e7
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:6a5269d01f7a99e3458b90987f311e436c79a0394381b6d936855ce5449bd303
- Main-only publication: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48287254925 (SBOM and registry provenance succeeded)
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:fa723936e7358943cfe875845b3393c05e9a994e19b5045753b46c51b256476b
- Task image SBOM and registry provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48287254925
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task archive SHA-256: 24599344dc2a22b22cb0cfc2fdcf08c1813f06002106072f228bd141c1cabfbc
- Task manifest SHA-256: 4cd810f40a34ea9a098d17ad862eaafb3f5f788afb3713d38c43eb6d9ac8c4cd
- Task namespace: ace-harbor-cbm-d1-r17-20261209
- Output PVC: ace-harbor-output-823416c97c0d219d
- Provider route: Bifr?st only

Flux owns this run. Verify exact runtime image IDs, native-CBM activation/search evidence, Bifr?st final Responses egress, result reward, usage, and Lease cleanup before starting the paired D1-D5 cohort.
