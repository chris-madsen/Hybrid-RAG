# Hermes/CBM D1 remote-workspace smoke ? R15

R15 retries the single provisional D1 native-CBM smoke with the Runner fix for Harbor task workspaces that exist only in the task Pod. The trusted Runner must resolve and verify /workspace/trpc through the pinned task-pod proxy.

R14 stopped before model egress with phase=workspace_root_resolution type=FileNotFoundError; its result remains on the retained PVC. R15 uses the same frozen public tRPC task and oracle. It is not a paired benchmark or token-savings result.

- Queue base commit: 00e0b1f59ebf02e599eaaee722cc2e15cc0af983
- Runner source commit: 00e0b1f59ebf02e599eaaee722cc2e15cc0af983
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:0f2f1d95e03330dfd6fb31459fca236d8b64b4d7ce6c23cd74c8b1b58a4298c0
- Runner publication: https://github.com/chris-madsen/Hybrid-RAG/actions/runs/48275976695, including SBOM and provenance attestation
- Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:913b715c54a56a14790a3a807d28c9da95237b9ef61779460f58a19772dada7c
- Task source revision: 05ad118fd697c28a596690cb6b071b6d5cb6dbd5
- Task namespace: ace-harbor-cbm-d1-r15-20261209
- Output PVC: ace-harbor-output-dcf6fc10f21971fe
- Provider route: Bifr?st only

The Harbor Job, task pod, image identity, native-CBM receipt, Bifr?st route and result must be verified before progressing to the paired D1-D5 cohort.

A short-lived artifact-reader Pod is included to collect the failed R15 task result from its retained output PVC. The reader has no environment variables or service-account token and mounts only this PVC read-only. Flux owns its lifecycle; remove it from desired state after copying the result.
