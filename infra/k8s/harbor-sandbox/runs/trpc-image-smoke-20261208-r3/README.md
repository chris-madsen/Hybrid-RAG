# Harbor tRPC task-image pull smoke, retry 3

This Flux-managed attempt failed before task Pod creation. Harbor created a runner Job and Runner Pod, but its task Pod was denied by ace-harbor-candidate-pods; therefore no task image pull, task reward, model request, or token-savings evidence was produced. Kubernetes Job Complete records only that the Runner process exited successfully, not that Harbor accepted a task.

The runner Pod used image ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:19de4224071d450c3aa3a45abf1c6772067becbc1a773a93041489e695715e47, Pod UID dae387d0-be03-419d-9a62-9b0bbcb91f4a, and Job UID 99d09c19-5b01-483b-abf2-bd8cd601052e. Harbor 0.27.0 attempted to create a Pod with label ace-harbor-run=harbor-trpc-image-smoke-r3-20261208, but admission requires the label value to equal namespace ace-harbor-trpc-smoke-r3-20261208. The API rejected that mismatch with HTTP 422.

A server-side dry run reproduced the rejection for the mismatched label. Changing only that value to the exact namespace passed the candidate Pod admission checks. No resource was persisted by either dry run. The failed run's output PVC ace-harbor-output-7e88bb39435292e1 remains retained and Bound (PV pvc-11bd1933-1851-4b36-95f6-4ae00d423a6b, PVC UID 11bd1933-1851-4b36-95f6-4ae00d423a6b).

The retry is R4 and binds pod_labels.ace-harbor-run to the exact task namespace. R3 remains a failure record and is no longer queued.
