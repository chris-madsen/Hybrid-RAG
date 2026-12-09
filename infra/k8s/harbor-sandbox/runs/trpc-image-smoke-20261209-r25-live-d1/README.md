# Hermes/CBM D1 diagnostic smoke - R25

R23 indexed the tRPC workspace under the native Codebase Memory project name `workspace-trpc`; its Harbor job expected `trpc-05ad118` and stopped before Hermes/model execution. R24 corrected that project identity but exposed a second issue: ACE rejected Kubernetes' projected ConfigMap symlink for `run-manifest.json` before CBM activation. R25 uses the Runner with the symlink-safe manifest reader and keeps the observed upstream project name `workspace-trpc`.

The frozen tRPC source, D1 instructions, question, oracle, verifier, task archive and previously pulled task image remain unchanged. This is one integration smoke, not a paired benchmark or token-savings result.

- Queue base commit: 0c0447fa14b11efaa0555c2c3b7dc586877664e2
- Runner source commit: e6bdd7b9488f460cef2d86b96c0706d2ba9ba767
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:ea6c3bcc9e11203b171ede4d8254f9f2841e0aa6dbbca3b7dcae38f2abdc108a
- Runner publication and provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48353528200
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8
- Task image SBOM and registry provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48314161227
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task archive SHA-256: 6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0
- Task manifest SHA-256: 4bb46d158acaf53104852f26d918e825b93253c33531ad1320c346e059648c39
- Task namespace: ace-harbor-cbm-d1-r25-20261209
- Output PVC: ace-harbor-output-6482a98bbf367124
- Provider route: Bifröst only

Flux owns this run. The supplemental artifact-reader-r26 Pod mounts the retained R25 output PVC read-only for six hours. Verify image IDs, native CBM activation/search, Bifröst final Responses egress, Harbor task reward/usage, and Lease cleanup before starting the paired D1-D5 cohort.