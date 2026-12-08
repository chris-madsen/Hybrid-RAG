# Harbor tRPC task-image pull smoke, retry 5

R5 reached Harbor but its task Pod was still denied by ace-harbor-candidate-pods with HTTP 422. The Runner Pod used image ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:19de4224071d450c3aa3a45abf1c6772067becbc1a773a93041489e695715e47, Pod UID 88687678-30b6-4631-ba9c-0ca3fd66778c. Runner Job UID a6b8954a-f904-465f-8b4c-51a65b39da01 completed with one Harbor exception. Rejected task Pod name: ace-harbor-trpc-image-smoke-buaif2b-env. Audit ID: 2ffd05b1-b5fb-4bee-84e3-1eb022272d16.

No task image was pulled, no reward was produced, and no model/provider request or token-savings evidence exists. R5 output PVC ace-harbor-output-48cd96f23aa61d73 remains Bound (PVC UID 0b970e48-450a-4054-9d0e-07c762159bc2, PV pvc-0b970e48-450a-4054-9d0e-07c762159bc2).

The pinned Harbor source maps task storage to an ephemeral-storage request. The candidate namespace LimitRange defaults and caps the storage limit at 2Gi. The VAP now leaves that storage behavior to LimitRange and reports separate messages for run identity, token mount, Pod shape, image and CPU/memory failures. R6 retries through Flux with these diagnostics.
