# Hermes/CBM D1 diagnostic smoke - R26

R25 is preserved as failed evidence. Its native CBM process indexed the tRPC workspace as workspace-trpc and the representative initTRPC search passed, but Hermes stopped before sending a model request because its effective OAuth endpoint did not resolve through Bifrost. R26 retries the same frozen D1 task using the merged route fix from #732 and the Runner published from main.

The task source, task image, archive, manifest, question, oracle, verifier, and task instructions are the same as R25. This is one integration smoke, not a paired benchmark or token-savings result.

- Queue base commit: abfeb6892712f276c65739e15559c08fe128917f
- Runner source commit: 8f2d6c3508e21d558af4f0305aa152b2ab289a6c
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:70b267b9b5e4954bd69293015641b07e8e6a0fecea1b7ec71e43630a9b5d66ce
- Runner publication, SBOM, and provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48368126759
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task archive SHA-256: 6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0
- Task manifest SHA-256: 4bb46d158acaf53104852f26d918e825b93253c33531ad1320c346e059648c39
- Task namespace: ace-harbor-cbm-d1-r26-20261209
- Output PVC: ace-harbor-output-1323deee412063b2
- Diagnostic reader: artifact-reader-r27, read-only
- Provider route: Bifrost only

Flux owns this run. Keep the failed R25 PVC and this R26 PVC until the result has been inspected. Verify Hermes effective routing, CBM activation/search, final Bifrost Responses egress, Harbor task reward and usage, and OAuth Lease cleanup before starting paired D1-D5 trials.
