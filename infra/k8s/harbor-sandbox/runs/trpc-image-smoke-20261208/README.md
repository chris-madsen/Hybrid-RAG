# Harbor tRPC task-image pull smoke

This one-shot request validates the Flux-managed Harbor Runner and the private, digest-pinned tRPC task image. Harbor runs its local Oracle agent in a dedicated candidate namespace; it makes no model or provider requests and is not CBM token-savings evidence.

The Runner image is `ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:2856b8c6fc42c498015643152428ef5f54542ca4c898d71c7208ce7a7408446e`, published from ACE source `dc668b8253cfc241fb935ffc2464cf37f8d367bb` with SPDX SBOM and provenance. The task image is `ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df041dd424034bef570147dd47908b60c3cc1d9a0e157ea2b749fae583818bd3`, bound to tRPC commit `05ad118fd697c28a596690cb6b071b6d5cb6dbd5` and tree `ad7627ec2208b0d37965e53c6fba996fe520ef2c`.

The request pins the task archive, Harbor job configuration, input manifest, Runner and task image. The candidate task ServiceAccount can use the OpenBao-backed pull Secret only for kubelet image pulls; the task has no token, Secret mount, credential environment or network egress. The output PVC is retained after completion for evidence collection.

The run must reach the cluster through Flux after this request is reviewed and merged. Do not start a local Harbor Runner or create the Job imperatively. Record the observed Job and task Pod UIDs, exact runtime image IDs, task reward, completed Job status and retained PVC before treating the smoke as successful.
