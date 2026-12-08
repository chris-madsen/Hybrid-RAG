# Harbor tRPC task-image pull smoke, retry 6

R6 reached Harbor but failed before task Pod creation. Runner Pod UID 54c64938-4d89-4beb-a9ec-cf3072216443 used the pinned Runner image sha256:19de4224071d450c3aa3a45abf1c6772067becbc1a773a93041489e695715e47. Runner Job UID 11ff3ee1-66d7-4da5-ab05-b9d903be96e5 recorded one exception. Harbor's rejected task Pod was ace-harbor-trpc-image-smoke-5cf2teu-env; Kubernetes returned HTTP 422 (Audit ID c49913f4-372c-4c10-9e2c-f70f405c15db) with the candidate run-identity denial.

The standalone run job.json correctly labeled ace-harbor-run with namespace ace-harbor-trpc-smoke-r6-20261208, but the mounted input ConfigMap still contained the run name harbor-trpc-image-smoke-r6-20261208. Harbor reads the ConfigMap copy. R7 rebuilds the embedded job config from the reviewed standalone file and hashes the mounted bytes; the regression contract compares both copies.

No task image was pulled, no reward was produced, and no model/provider request or token-savings evidence exists. R6 output PVC ace-harbor-output-0bb0b78956e48ef7 remains Bound (PVC UID b88f4bb1-4684-47c1-b633-1e7b159b4d7f, PV pvc-b88f4bb1-4684-47c1-b633-1e7b159b4d7f). R6 is no longer queued.
