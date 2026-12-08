# Harbor tRPC task-image smoke, retry 6

This Flux-managed smoke verifies that the trusted Harbor Runner launches a task Pod from the private, digest-pinned tRPC image and executes the Oracle solution against the expected source revision. It uses no model or provider request and is not CBM token-savings evidence.

## Previous attempts

- PR #645 used Harbor network mode none, which Harbor 0.27.0 rejected before task Pod creation.
- PR #646 used no-network, which requires an egress-control sidecar that the candidate admission policy rejects.
- PR #647 used Harbor public mode with the task namespace deny-all NetworkPolicy; the task Pod started, but Harbor reported a nonzero Oracle exit.
- PR #651 fixed the task image ownership that caused Git to reject the frozen workspace when Harbor ran the pod as root.
- PR #652 verified the root-owned checkout, but Harbor reported RewardFileNotFoundError because the fixture verifier did not write /logs/verifier/reward.txt.

This retry uses the corrected binaryData archive, the rebuilt root-owned task image, and a verifier that writes Harbor's standard reward file for both pass and fail outcomes.

## Runtime boundary

The namespace's Flux-managed deny-all NetworkPolicy is the task egress boundary. The task ServiceAccount has no API token; its OpenBao-backed pull Secret is referenced only for kubelet image pulls. The task gets no Secret mount or credential environment.

The Runner logs only files matching */agent/oracle.txt from the task result. The full output PVC remains retained for later inspection. No other task artifacts are copied into Runner logs.

## Pinned artifacts

Runner: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:2939038be7dc53096c8c14221f75c4bee7fdfc030b2939d1d9e3be5c1b383da6, built from ACE source c751690cdb1f6de7113ef2eb4fd7239cae164e8a with SPDX SBOM and provenance.

Task: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:0c0e86bb75c608a453c0eb5116fd9129cb1b24188f9931449943389a83881314, bound to tRPC commit 05ad118fd697c28a596690cb6b071b6d5cb6dbd5 and tree ad7627ec2208b0d37965e53c6fba996fe520ef2c.

Before treating the smoke as successful, record Runner and task Pod UIDs, runtime image IDs, Harbor reward, completed Job status, applied deny-all policy, and the retained Bound PVC.
