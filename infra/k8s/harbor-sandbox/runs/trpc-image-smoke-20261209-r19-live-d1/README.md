# Hermes/CBM D1 diagnostic smoke ? R19

R19 repeats the single D1 integration smoke using the Runner with sanitized native-CBM CLI failure diagnostics retained in Harbor's per-trial logs. R17 failed during native CBM repository indexing before Hermes/model execution; its retained result had null token usage and cost but omitted the CLI stderr diagnosis.

The frozen tRPC source, D1 instructions, question, oracle, and verifier remain unchanged. The task image remains pinned to Codebase Memory 0.12.1. This is one integration smoke, not a paired benchmark or token-savings result.

- Queue base commit: f1b4c0deae610e4b78340ddc8ea4919874b4a14d
- Runner source commit: f1b4c0deae610e4b78340ddc8ea4919874b4a14d
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:f2346f23eb98188797bef608c446a7e19ca8b251d4f56c9af4f297b3eeca6e9a
- Main-only publication: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48294468412 (SBOM and registry provenance succeeded)
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:7be378804573509c73db0fc8a2de1cc9e33c7b32f404e9097413a4b938c07b90
- Task image SBOM and registry provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48294468412
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task archive SHA-256: c7f05629bf2aa3ead6f319c97261792e1300a997d1ba80a00ff7022af57bf1a5
- Task manifest SHA-256: 258726bca0dec754bd46847b07c0b7859f35562544c136744f95387e7e4bf8a3
- Task namespace: ace-harbor-cbm-d1-r19-20261209
- Output PVC: ace-harbor-output-1a17975f9d460e1c
- Provider route: Bifr?st only

Flux owns this run. Verify image IDs, native-CBM activation/search, Bifr?st final Responses egress, Harbor task reward/usage, and Lease cleanup before starting the paired D1-D5 cohort.
