# Harbor tRPC task-image pull smoke, retry 1

This Flux-managed retry validates that the trusted Harbor Runner can launch a task Pod from the private, digest-pinned tRPC image. Harbor uses its local Oracle agent; no model or provider request is made, and this is not CBM token-savings evidence.

The first request, merged in PR #645, pulled the exact Runner image successfully and bound its retained output PVC. Harbor 0.27.0 then rejected the task definition before creating a task Pod because `network_mode = "none"` is not a valid value. No task Pod, Hermes session or model request was started. This retry uses the pinned Harbor schema value `no-network`.

Runner: `ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:2856b8c6fc42c498015643152428ef5f54542ca4c898d71c7208ce7a7408446e`, built from ACE source `dc668b8253cfc241fb935ffc2464cf37f8d367bb` with SPDX SBOM and provenance. Task: `ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df041dd424034bef570147dd47908b60c3cc1d9a0e157ea2b749fae583818bd3`, bound to tRPC commit `05ad118fd697c28a596690cb6b071b6d5cb6dbd5` and tree `ad7627ec2208b0d37965e53c6fba996fe520ef2c`.

The task ServiceAccount can use the OpenBao-backed pull Secret only for kubelet image pulls; the task has no token, Secret mount, credential environment or network egress. The output PVC is retained after completion. The failed attempt's output PVC is also retained under its original name for evidence.

The retry reaches the cluster through Flux after this request is reviewed and merged. Do not start a local Harbor Runner or create the Job imperatively. Record the observed Job/task Pod UIDs, exact runtime image IDs, Harbor reward, completed Job status and retained Bound PVC before treating the smoke as successful.
