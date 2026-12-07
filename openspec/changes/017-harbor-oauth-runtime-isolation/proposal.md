# Proposal: Isolate Harbor Hermes OAuth from task pods

## Why

The Harbor Hermes adapter currently uploads the complete Hermes `auth.json` into the Kubernetes task environment, exports refreshed bytes back to the host, then deletes the remote file. During the run, task code and the Hermes process share one task container and user. The task can therefore read the subscription refresh token. The transfer also bypasses OpenBao as the authoritative store and creates concurrent-refresh races between Harbor jobs.

## Scope

- Run the pinned Hermes CLI in the trusted Harbor Runner container.
- Keep Harbor's task pod as the isolated workspace and command-execution environment.
- Route Hermes terminal commands through a private local IPC boundary to the existing Harbor Kubernetes environment adapter.
- Keep Hermes OAuth in OpenBao KV v2; retrieve it into a memory-backed Runner volume, serialize refresh transactions, and write rotated credentials back using CAS.
- Authenticate the trusted Runner to OpenBao with its narrowly bound Kubernetes service account. Do not create a Kubernetes Secret for OAuth.
- Preserve the native Hermes Responses route through Bifr?st, existing per-send ACE policy, `store:false`, Harbor session export and native CBM treatment.

## Non-goals

- Changing the provider, model, OAuth owner, Bifr?st route or ACE per-send policy.
- Introducing KMS, a public domain, a direct provider path, an alternate agent tool server or a new retrieval engine.
- Using `imagePullPolicy: Always`; application images and OCI charts remain digest-pinned with the current target policies.
- Claiming per-subagent pod isolation until Harbor exposes a supported task-environment lifecycle for delegated child sessions.

## Acceptance

A real Harbor Kubernetes trial completes with Hermes running in the trusted Runner, a separate task pod, and the same exact pinned images/charts. The task pod has only its workspace, no OAuth file/environment/volume, no service-account token, and no permitted outbound route. The Runner reads and CAS-updates OAuth through OpenBao without logging or archiving it. The native model request still passes through Bifr?st. Deterministic contracts and the actual Harbor/Kubernetes acceptance prove the boundary separately.
