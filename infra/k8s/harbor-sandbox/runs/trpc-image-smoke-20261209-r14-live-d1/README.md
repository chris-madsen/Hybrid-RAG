# Hermes/CBM D1 diagnostic smoke - R14

R14 replaces the failed R13 queue entry with the Runner build that surfaces only the native CBM activation phase and exception type. It remains one provisional D1 ACE arm, not a paired benchmark or token-savings result.

The public tRPC task archive and task image remain pinned to the same upstream source and digest as R13. The Runner artifact is pinned to the exact main publication.

- Queue base commit: fcd60fb7b51024db655b2693b529d127c5b2c01a
- Runner source commit: 94ac4ab36bbbe7fe908900b10f683c58911c92f5
- Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:cf39a95c32b0e2d634df9e157d7869bc8800580fa599b90d1bd6b6370e986f2a
- Task namespace: ace-harbor-cbm-d1-r14-20261209
- Output PVC: ace-harbor-output-a2c004c1e6c2b45e
- Provider route: Bifröst only

A short-lived artifact-reader Pod is included to collect the failed task's diagnostic result from the retained output PVC. The reader has no environment variables or service-account token and mounts only this PVC read-only. Flux owns its lifecycle; remove it from the desired state after copying the result.
