# Tasks: Harbor Hermes OAuth runtime isolation

## Phase 1 - Contracts and OpenBao identity

- [x] 1.1 Add RED/GREEN tests for the terminal UDS protocol, bounded output/request sizes, environment filtering, cancellation and rejection of local-shell fallback.
- [x] 1.2 Add the OpenBao KVv2 Hermes OAuth bootstrap mode, exact Runner Kubernetes-auth role/policy, and safe host-local credential seeding without logging token bytes.
- [x] 1.3 Add target-keyed trusted Runner namespace/RBAC: exact service account, token-review-only ClusterRole, lease operations and host-network exception limited to the trusted Runner.

## Phase 2 - Trusted Hermes runtime

- [x] 2.1 Extend the digest-pinned Harbor Runner image with the exact Hermes source/runtime and ACE task-terminal plugin; verify exact versions and hashes at build time.
- [x] 2.2 Move Hermes setup/chat/session export into the trusted Runner process; remove task-pod OAuth upload/download/delete code and preserve Harbor's native session/ATIF behavior.
- [x] 2.3 Implement OpenBao Kubernetes-auth login, one bounded renewable refresh Lease, memory-only OAuth staging, KV version CAS writeback, token revocation and cleanup on every exit path.
- [x] 2.4 Bind the UDS broker to the exact Harbor environment/task Pod UID; carry timeout, working directory, stdin and cancellation through Harbor's existing Kubernetes `exec` API.
- [x] 2.5 Preserve the original native CBM tools and hook behavior for Harbor by routing native CBM subprocesses to the same task workspace without exposing OAuth to the task pod.

## Phase 3 - Task boundary and acceptance

- [x] 3.1 Separate trusted Runner namespace policy from task namespace policy; tasks receive workspace-only mounts, no credentials/token, and deny-all egress.
- [ ] 3.2 Extend Harbor Kubernetes acceptance to observe Runner/task Pod UIDs and digests, inspect task mounts/env/service account/network, and prove command execution through the trusted broker.
  - Current trial verified the task Pod identity and credential-free spec, but the quota response prevented observing a Hermes terminal call through the trusted broker.
- [x] 3.3 Add deterministic positive/negative integration fixtures for OpenBao outage, stale CAS, competing Lease, lease loss, malformed auth, broker cancellation and cleanup.
- [ ] 3.4 Run an owner-authorized live Harbor trial on the exact active version; verify native Responses/Bifrost final egress and preserve only redacted evidence.
  - At source b2e91dc99ac4482e1a5e6218ce91f6a51993913e, the trusted Runner acquired and released the OpenBao refresh Lease, loaded the OAuth record, and reached the pinned Bifrost Codex route. The provider returned HTTP 429 quota exhausted before Hermes produced a response or invoked terminal. No retry was made. Native CBM and successful task completion remain unverified.

## Phase 4 - Authority and documentation

- [x] 4.1 Amend ADR-015 to supersede the historical task-container credential staging decision; update the Harbor runbook, OpenBao docs and deployment/architecture view.
- [x] 4.2 Run BUILD, ARCH, SEC and PLAN reviews; record exact-head CI and separate infrastructure/provider acceptance.
