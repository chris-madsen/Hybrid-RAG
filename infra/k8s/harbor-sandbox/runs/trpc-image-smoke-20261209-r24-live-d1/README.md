# Hermes/CBM D1 diagnostic smoke - R24

R23 confirmed that Codebase Memory 0.12.1 indexed /workspace/trpc as its native project workspace-trpc. The R23 runner expected trpc-05ad118 and rejected that upstream-owned identity before Hermes or model execution. R24 pins the observed native project identity while keeping the frozen task source and image unchanged.

The frozen tRPC source, D1 instructions, question, oracle, and verifier remain unchanged. The task image remains pinned to Codebase Memory 0.12.1. This is one integration smoke, not a paired benchmark or token-savings result.

- Queue base commit: daaa1072f436c94bd239937f02ea46b733f19971
- Runner source commit: 13347d6720e47a768a8c2ad039e1376a25ebb455
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:38ca2c8909739f80f6635331eb1d625697efdc7e272c4a0b7550a3d29c48f2ac
- Runner publication and provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48332969253
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8
- Task image SBOM and registry provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48314161227
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task archive SHA-256: 6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0
- Task manifest SHA-256: 4bb46d158acaf53104852f26d918e825b93253c33531ad1320c346e059648c39
- Task namespace: ace-harbor-cbm-d1-r24-20261209
- Output PVC: ace-harbor-output-0cddd9cd1ee53763
- Provider route: Bifröst only

Flux owns this run. The supplemental artifact-reader-r25 Pod mounts the retained R24 output PVC read-only for six hours. Verify image IDs, native CBM activation/search, the daemon failure log (if activation fails), Bifröst final Responses egress, Harbor task reward/usage, and Lease cleanup before starting the paired D1-D5 cohort.