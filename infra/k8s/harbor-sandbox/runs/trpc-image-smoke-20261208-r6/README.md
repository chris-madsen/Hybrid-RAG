# Harbor tRPC task-image pull smoke, retry 6

This Flux-managed, model-free smoke retries R5 with separate candidate admission messages. It retains the strict run label, task service account, token, image digest, container count, no-volume, CPU/memory and image-pull constraints. The candidate namespace LimitRange defaults and caps ephemeral storage at 2Gi, matching the pinned Harbor provider, which sends the configured storage request.

This run uses the merged attested Runner and digest-pinned tRPC task image, Harbor public task mode, and a dedicated namespace with Flux-managed deny-all NetworkPolicy. It is not CBM token-savings evidence.

Acceptance requires a created task Pod, exact task image ID, applied deny-all policy, Harbor reward, completed Job, and retained Bound PVC. R5's output PVC remains retained.

The Runner also checks the retained Harbor trial result: Kubernetes Job completion requires one exception-free result with verifier reward 1.0, not merely a successful Harbor CLI exit code.
