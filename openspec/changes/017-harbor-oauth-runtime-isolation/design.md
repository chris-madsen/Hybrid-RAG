# Design: Trusted Hermes runtime and workspace-only task pods

## Current implementation

Harbor 0.27.0 creates a Kubernetes environment pod for each trial. The ACE adapter calls `exec_as_agent(environment, ...)` for installation, profile setup, Hermes chat, session export and auth synchronization. `_stage_hermes_auth` uploads the host file to `/tmp/hermes/auth.json` in that pod. The task and Hermes therefore share the same trust boundary. The pinned Harbor Kubernetes environment already uses its in-cluster API client for task-pod creation/exec; the Runner service account is distinct from the task service account.

## Owner-selected decisions

- The host OS is an accepted local trust boundary; OpenBao remains host-managed with the existing static seal.
- OpenBao is the OAuth source of truth. A trusted Hermes runtime reads it and sends only through Bifr?st.
- A Harbor task pod receives only its workspace and has no provider, OpenBao or Kubernetes credential.
- Flux remains the workload reconciler. Nix remains host bootstrap. Target-specific settings are selected by deployment target key.

## Proposed topology

1. A fixed `ace-harbor-trusted` namespace contains the digest-pinned Harbor Runner Job and its exact service account. Only this namespace permits the trusted Runner's `hostNetwork` configuration; the existing admission policy continues to reject that setting on task pods.
2. The Runner uses its projected, audience-bound service-account JWT to authenticate to the loopback-only host OpenBao listener. OpenBao's Kubernetes auth role binds the exact Runner service account and trusted namespace. The Runner receives a short-lived, narrowly scoped token in memory and reads `kv/ace/local/harbor-hermes-oauth`.
3. The Runner holds one Kubernetes `Lease` for the whole token refresh/export transaction. It materializes OAuth only in a memory-backed Runner volume and starts pinned Hermes in the Runner process.
4. A Hermes terminal-environment plugin sends versioned JSON requests over a mode-0600 Unix socket to an adapter-owned server. The server calls Harbor's existing `KubernetesEnvironment.exec` for the task pod. It validates request size/type/timeout, strips provider and OpenBao variables, propagates cancellation and never writes command output to the socket log.
5. The task pod remains in a separate, baseline-security namespace, with `automountServiceAccountToken: false`, deny-all NetworkPolicy, no Secret or hostPath mounts and only the task workspace mount. The Runner can inspect and execute the task through the already scoped Harbor Kubernetes API client.
6. On every exit path, the adapter validates refreshed auth bytes and writes them to OpenBao with the previously read KV version as CAS. A stale version, lease loss, malformed store, OpenBao outage or uncertain write is a failed trial, never a successful no-op. The token is revoked and memory files are removed.

```mermaid
sequenceDiagram
  participant H as Harbor Runner (trusted)
  participant B as OpenBao (host loopback)
  participant P as Harbor task pod (workspace only)
  participant F as Bifr?st
  H->>B: Kubernetes-auth login; acquire refresh Lease
  H->>B: KVv2 read + version
  H->>P: Harbor Kubernetes exec via private UDS broker
  H->>F: Native Hermes Responses request (existing ACE guard)
  F-->>H: Provider response
  H->>B: CAS-write rotated OAuth; release Lease
  Note over P: No OAuth, OpenBao token, service-account token, or outbound network
```

## Security and lifecycle rules

- The Runner Pod is trusted runtime code; model-authored commands execute only through the task pod environment. The Runner process, `/dev/shm` OAuth file, UDS socket, OpenBao token and task transcript are never mounted into task pods.
- OAuth storage updates use KVv2 CAS under a renewable K8s Lease. Lease loss cancels the Hermes process before another token write; expired leases recover after a Runner crash. Do not unlink/recreate a live Lease object to acquire it.
- Only the exact Runner service account can authenticate through the OpenBao role. Its policy can read/update the one OAuth KV path and revoke its own token. It cannot read GHCR, the GitHub App key or other OpenBao paths.
- Runner and task images remain immutable digest references. `IfNotPresent` is correct for digest-pinned application/controller images; Harbor task images remain preloaded and `Never`.

## Failure behavior

- Missing/invalid projected JWT, OpenBao auth/read/CAS failure, expired/lost Lease, UDS version/schema violation, task exec failure, timeout/cancellation, wrong task identity, or provider route drift fails closed with a fixed, token-free diagnostic.
- A partially written or malformed OAuth store is not synchronized. Session artifacts may contain the task transcript but must not contain OAuth, OpenBao tokens, or the UDS request authentication material.
- Runner initialization, task namespace creation, task pod startup, session export, CAS update, lease release and cleanup remain idempotent and UID-bound.

## Verification

- Unit/contract: OpenBao KV payload validation/CAS, lease ownership/renewal/expiry, UDS framing/limits/cancellation, env filtering, and Hermes command/config selection.
- Kubernetes fixture: Runner hostNetwork is limited to the trusted label/namespace; task pods reject hostNetwork, hostPath, Secrets and service-account token mounts; task egress remains denied.
- Real Harbor infrastructure smoke without model egress: observe distinct Runner and task Pod UIDs/images, prove no auth file/env/volume in the task pod, and prove a synthetic shell command executes only in the task pod.
- Owner-authorized provider trial: same pinned Hermes/model and Bifr?st route, with actual final-wire ACE authorization; keep provider acceptance separate from infrastructure smoke.
