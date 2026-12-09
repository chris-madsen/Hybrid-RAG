# Hermes/CBM D1 diagnostic smoke ? R18

R18 repeats the single D1 integration smoke using the Runner with sanitized native-CBM CLI failure diagnostics retained in Harbor's per-trial logs. R17 failed during native CBM repository indexing before Hermes/model execution; its retained result had null token usage and cost but omitted the CLI stderr diagnosis.

The frozen tRPC source, D1 instructions, question, oracle, and verifier remain unchanged. The task image remains pinned to Codebase Memory 0.12.1. This is one integration smoke, not a paired benchmark or token-savings result.

- Queue base commit: 7fe35724b0bc9a1a3fb98778c21575d54ec2bffc
- Runner source commit: 7fe35724b0bc9a1a3fb98778c21575d54ec2bffc
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:bd6ef2a9b96789e3b0e150ac092747d1350cb8fd12d53a9ce0df9e47dba8c98f
- Main-only publication: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48294468412 (SBOM and registry provenance succeeded)
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:51b15e6cc0c77b79d44d9240eec70b1ace7e06ee5e59270c96c83e2313fb99dc
- Task image SBOM and registry provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48294468412
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task archive SHA-256: b01137d8f1035432bb15e44ab5981ff4a72c7f14e5f9da670cb7c35541318c06
- Task manifest SHA-256: 5d4a3b45fd92ff8a85b83222fc7ec0a989e79ad81c5469195d85235c8932e7ed
- Task namespace: ace-harbor-cbm-d1-r18-20261209
- Output PVC: ace-harbor-output-8242254d615e9260
- Provider route: Bifr?st only

Flux owns this run. Verify image IDs, native-CBM activation/search, Bifr?st final Responses egress, Harbor task reward/usage, and Lease cleanup before starting the paired D1-D5 cohort.
