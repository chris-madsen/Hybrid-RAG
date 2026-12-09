# Hermes and native CBM D1 integration smoke — R27

R26 is retained as failed evidence. Native CBM activation and its representative search passed, but Hermes stopped before sending a model request because the OpenBao auth store contained an incomplete stale singleton alongside a valid native OAuth pool entry. PR #736 fixes that handling. R27 retries the same frozen D1 task using the reviewed Runner built from the merged fix.

The task source, task image, archive, manifest, question, oracle, verifier, and task instructions are unchanged. This is one integration smoke, not a paired benchmark or token-savings result.

- Queue base and source commit: f935d99663d2bff74b1facb1c24b2ef6c7c6bfcb
- Runner source commit: c26a760084b9df67f9e77fb83738ed877620166a
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:94ddedf9ad198abbf016ce76010632562731a8137df73ee2a363613d01f4b267
- Runner publication, SBOM, and provenance: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48377517042
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df8fce16cab8fa5bcdcc2e89b2a2b718e72e98c90a8b704e59fcc1e0819485c8
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task archive SHA-256: 6ff672e02a7f2cda52545ce3acda0585d2f4a4ab2016e4c8b3de1ba7443c95e0
- Task manifest SHA-256: 4bb46d158acaf53104852f26d918e825b93253c33531ad1320c346e059648c39
- Task namespace: ace-harbor-cbm-d1-r27-20261209
- Output PVC: ace-harbor-output-f24bac2798b01d90
- Diagnostic reader: artifact-reader-r28, read-only
- Model route: Bifröst only

Flux owns this run. Preserve all earlier PVCs. Verify Hermes effective routing, native CBM activation/search, final Bifröst Responses egress, Harbor task reward and usage, and OAuth Lease cleanup before starting paired D1-D5 trials.
