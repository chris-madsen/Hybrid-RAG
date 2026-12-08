# Harbor tRPC task-image pull smoke, retry 4

This Flux-managed infrastructure smoke retries R3 after the Harbor task Pod was denied because its ace-harbor-run label did not match its namespace. R4 sets the label to the exact task namespace and adds a contract that checks this binding and the mounted job configuration SHA.

This run uses the merged, attested Runner and digest-pinned tRPC task image, Harbor's supported public mode, and a dedicated namespace with Flux-managed deny-all NetworkPolicy. No model or provider request is made; this smoke is not CBM token-savings evidence.

The previous R3 output PVC remains retained. R4 has a separate output PVC. Acceptance requires a created task Pod, exact task image ID, applied deny-all policy, Harbor reward, completed Job, and retained Bound PVC.
