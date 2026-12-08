# Harbor tRPC task-image pull smoke, retry 7

This Flux-managed infrastructure smoke retries R6 after Harbor read a stale job config from the input ConfigMap. R7 generates the mounted JSON block from the standalone job.json and records its SHA. The GitOps contract verifies byte identity through the mounted config and the namespace-bound run label.

The candidate policy reports the exact violated invariant, checks CPU/memory/ephemeral-storage limits, and uses the per-run LimitRange to default and cap ephemeral storage at 2Gi. This run uses the merged attested Runner, digest-pinned tRPC task image, Harbor public task mode, and a dedicated namespace with Flux-managed deny-all NetworkPolicy.

The Runner requires one exception-free result with verifier reward 1.0 before the Job can complete successfully. No model or provider request is made; this smoke is not CBM token-savings evidence. R6's output PVC remains retained.
