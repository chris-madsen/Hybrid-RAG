# Harbor OAuth Lease client review

## Scope and source identity

This review covers the trusted Runner Lease client fix in source commit
b2e91dc99ac4482e1a5e6218ce91f6a51993913e, parented on
b7dc1c866a7259e72003b41c33e7f910a599ebf7.

## BUILD review

The Harbor task environment owns a per-environment Kubernetes ApiClient.
The adapter now copies that client's Configuration into a separate client
for CoordinationV1Api. The separate client keeps Lease heartbeats independent
from Harbor's websocket exec transport. OpenBaoOAuthStoreSession releases
the Lease and closes the client during both normal and exceptional cleanup.

The regression tests first failed because the adapter omitted the Harbor API
client and because the Lease lock had no owned-client cleanup. After the fix,
test/hermes-responses-agent-e2e.contracts.test.ts,
test/harbor_oauth_lease_test.py (4/4) and
test/harbor_openbao_oauth_test.py (8/8) passed. pnpm run verify:pr passed
with 69 affected tests and 2 optional upstream/shell checks skipped. The exact
Runner source built and passed its Python, Harbor 0.27.0, Hermes 0.22.3,
Codebase Memory 0.12.1 and runtime-manifest smoke checks.

## ARCH review

The change keeps Kubernetes Lease ownership in the trusted Harbor Runner and
uses the existing Harbor task environment credentials. It adds no service,
credential route or model route. The process-global Kubernetes SDK client is
not used.

## SEC review

The Harbor Configuration is copied in memory into a short-lived client;
the OAuth store, Lease, and Runner service account remain in the trusted
namespace. The new client is closed after Lease release. The observed task Pod
used ace-harbor-task, had token automount disabled, no volumes, no mounts,
no environment variables, and no host networking.

## PLAN review

The runtime boundary and cleanup fixes are implemented. The exact-head hosted
CI for this source commit passed. Live acceptance is partial: the Runner
acquired and released the Lease, read OpenBao OAuth, and reached the pinned
Bifrost Codex route. The provider returned HTTP 429 (quota exhausted) before
Hermes returned a model response or invoked the terminal tool. No retry was
made. A successful Hermes task, terminal command through the broker, and
native CBM trial remain open.

Redacted local runtime evidence is retained under
~/.local/share/ace/evidence/harbor-hermes-oauth-b2e91dc-run1/, including
runner-identity.json, pod-identity.json, and the Harbor result. Raw
credentials and provider request bodies are not included in this report.
