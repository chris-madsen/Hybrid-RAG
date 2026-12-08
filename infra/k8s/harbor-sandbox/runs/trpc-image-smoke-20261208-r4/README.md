# Harbor tRPC task-image pull smoke, retry 4

R4 reached Harbor but failed before task Pod creation. Harbor created Runner Pod UID 79f3b4db-1030-4130-bed6-e214d7a2aadc from image ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:19de4224071d450c3aa3a45abf1c6772067becbc1a773a93041489e695715e47. Runner Job UID e1f96fa7-eb10-4767-b21a-a277cb327685 completed with one Harbor exception; its zero exit status is not a successful task result.

The task Pod ace-harbor-trpc-image-smoke-vahrgtn-env was rejected by ace-harbor-candidate-pods with HTTP 422 (Audit ID c8a3ff41-7ffd-4444-a535-018e3fdc6b13). R4 had the corrected run label, but its task.toml did not declare CPU, memory, or storage. The policy requires CPU, memory, and ephemeral-storage limits. A server-side dry-run Pod with the matching namespace label, pinned image, pull secret, service account, and bounded resources passed admission.

No task image was pulled, no reward was produced, and no model/provider request or token-savings evidence exists. R4 output PVC ace-harbor-output-dc87c8b3fb5fce40 remains Bound (PVC UID 6dfd2503-9b9f-45a5-b190-d50db56e5bac, PV pvc-6dfd2503-9b9f-45a5-b190-d50db56e5bac).

R5 declares 1 CPU, 2048 MB memory, and 1024 MB storage in the Harbor task and checks those values in the GitOps regression contract. R4 remains a failure record and is no longer queued.
