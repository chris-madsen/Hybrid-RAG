# Harbor tRPC task-image pull smoke, retry 5

This Flux-managed infrastructure smoke retries R4 after candidate admission rejected its task Pod for missing bounded resources. The task declares 1 CPU, 2048 MB memory, and 1024 MB storage; the Pod run label equals its dedicated namespace. The GitOps contract checks these task resource declarations and the job/archive/manifest hashes.

The run uses the merged attested Runner and digest-pinned tRPC task image, Harbor public task mode, and a dedicated namespace with Flux-managed deny-all NetworkPolicy. No model or provider request is made; this smoke is not CBM token-savings evidence.

Acceptance requires a created task Pod, exact task image ID, applied deny-all policy, Harbor reward, completed Job, and retained Bound PVC. R4's output PVC remains retained.
