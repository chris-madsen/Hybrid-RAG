# Harbor tRPC task-image pull smoke, retry 8

This Flux-managed infrastructure smoke retries R7 after the mounted run manifest was malformed JSON. The standalone manifest was valid, but the Runner ConfigMap contained the retry reason as a bare line, so the task earned reward 1.0 while the Runner reported one exception and correctly failed the Job. R8 generates all mounted JSON blocks from the reviewed standalone files and binds them with the existing GitOps contract.

The task oracle now checks the full 40-character pinned tRPC commit from `task-manifest.json` before Harbor accepts the task. The image remains digest-pinned; the task runs in a dedicated namespace with Flux-managed deny-all NetworkPolicy and retained output PVC. The Runner requires one exception-free result with verifier reward 1.0. No model or provider request is made; this smoke is not CBM token-savings evidence. R7's output PVC remains retained.
