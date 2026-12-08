# Harbor tRPC task-image pull smoke, retry 2

This Flux-managed retry validates that the trusted Harbor Runner can launch a task Pod from the private, digest-pinned tRPC image. Harbor uses its local Oracle agent; no model or provider request is made, and this is not CBM token-savings evidence.

Attempt 1 (PR #645) used Harbor task mode `none`, which Harbor 0.27.0 rejected as an invalid enum before creating a task Pod. Attempt 2 (PR #646) used `no-network`; the pinned KubernetesEnvironment requires an egress-control sidecar to enforce that mode, while the candidate admission policy deliberately rejects sidecars and extra containers. Both attempts pulled the exact Runner image, created retained output PVCs, and stopped before task Pod creation or any model/provider request.

This retry uses Harbor's supported `public` provider mode without an egress-control sidecar. The task namespace's Flux-managed `deny-all` Kubernetes NetworkPolicy remains the effective network boundary for every task Pod. The regression contract binds the Harbor mode to that policy.

Runner: `ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:2856b8c6fc42c498015643152428ef5f54542ca4c898d71c7208ce7a7408446e`, built from ACE source `dc668b8253cfc241fb935ffc2464cf37f8d367bb` with SPDX SBOM and provenance. Task: `ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df041dd424034bef570147dd47908b60c3cc1d9a0e157ea2b749fae583818bd3`, bound to tRPC commit `05ad118fd697c28a596690cb6b071b6d5cb6dbd5` and tree `ad7627ec2208b0d37965e53c6fba996fe520ef2c`.

The task ServiceAccount can use the OpenBao-backed pull Secret only for kubelet image pulls; the task has no token, Secret mount or credential environment. All previous output PVCs remain retained. The retry reaches the cluster through Flux after this request is reviewed and merged. Record the observed Job/task Pod UIDs, exact runtime image IDs, Harbor reward, completed Job status, applied deny-all policy and retained Bound PVC before treating the smoke as successful.

## Diagnostic output

After Harbor exits, the trusted Runner prints only files matching */agent/oracle.txt from this run. The complete result stays on the retained PVC; other job artifacts are not copied into Runner logs. This Oracle-only smoke makes no model or provider request.
