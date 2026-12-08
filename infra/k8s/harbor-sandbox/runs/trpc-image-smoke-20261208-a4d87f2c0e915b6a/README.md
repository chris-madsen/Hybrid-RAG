# Harbor tRPC task-image smoke, retry 4

This Flux-managed smoke verifies that the trusted Harbor Runner launches a task Pod from the private, digest-pinned tRPC image and executes the Oracle solution against the expected source revision. It uses no model or provider request and is not CBM token-savings evidence.

## Previous attempts

- PR #645 used Harbor network mode none, which Harbor 0.27.0 rejected before task Pod creation.
- PR #646 used no-network, which requires an egress-control sidecar that the candidate admission policy rejects.
- PR #647 used Harbor public mode with the task namespace deny-all NetworkPolicy; the task Pod started, but Harbor reported a nonzero Oracle exit.
- PR #649 added diagnostic output, but its ConfigMap stored task.tar under data instead of binaryData. Kubernetes mounted the base64 text, so tar rejected it before Harbor started.

This retry stores task.tar as binaryData. Its contract test prevents task archives from being mounted as base64 text again.

## Runtime boundary

The namespace's Flux-managed deny-all NetworkPolicy is the task egress boundary. The task ServiceAccount has no API token; its OpenBao-backed pull Secret is referenced only for kubelet image pulls. The task gets no Secret mount or credential environment.

The Runner logs only files matching */agent/oracle.txt from the task result. The full output PVC remains retained for later inspection. No other task artifacts are copied into Runner logs.

## Pinned artifacts

Runner: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:2856b8c6fc42c498015643152428ef5f54542ca4c898d71c7208ce7a7408446e, built from ACE source dc668b8253cfc241fb935ffc2464cf37f8d367bb with SPDX SBOM and provenance.

Task: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:df041dd424034bef570147dd47908b60c3cc1d9a0e157ea2b749fae583818bd3, bound to tRPC commit 05ad118fd697c28a596690cb6b071b6d5cb6dbd5 and tree ad7627ec2208b0d37965e53c6fba996fe520ef2c.

Before treating the smoke as successful, record Runner and task Pod UIDs, runtime image IDs, Harbor reward, completed Job status, applied deny-all policy, and the retained Bound PVC.
