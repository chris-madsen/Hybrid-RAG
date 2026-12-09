# Hermes/CBM D1 live integration smoke

This is a single preregistered D1 Harbor smoke using the upstream CBM v0.12.1 task, pinned tRPC source, Hermes gpt-6-luna at xhigh, and the in-cluster Bifröst Responses route. The task namespace has deny-all network policy; only the trusted Runner reaches Bifröst.

Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:7d304c8fa05307679160b7a5eeb9d98f70ea9f4d9bf936e4375bbedf4196fa55
Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:a67e24b45cebf318d4b13d8fb6bffadb7727e40143034f45baa2a2ee30ed6ac4
ACE source: b529f30699b77a6a756ce108744abf958a7f3f78
Queue base: 92aa33eed845f5bd2cf22401741bde2c168ca357

The Harbor task package ID is chris-madsen/hybrid-rag-cbm__d1. The upstream D1 question and source oracle are unchanged. This smoke is not a matched pair or token-savings result.

A temporary, Flux-managed read-only artifact reader mounts the retained output PVC for local failure diagnosis. It uses the pinned Runner image, has no service-account token, and runs under the trusted namespace network policy.

## R11 observed result

Flux source revision: 83ccb979d5e2580e6054db767ca139c25b2cceec.
Runner Job UID: d4b30ca7-fc14-4caa-b2bc-094202ba3e35.
Runner Pod UID: e4ea3e7c-122d-4f71-a2a9-f75f3e25e10f.
Observed Runner imageID: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:7d304c8fa05307679160b7a5eeb9d98f70ea9f4d9bf936e4375bbedf4196fa55.
Retained output PVC UID: e637ce99-3355-41f2-be94-317f83885464; claim ace-harbor-output-1ba7926ad628e077 remained Bound.

Harbor prepared task pod d1-uv7qkct-env, then ACE rejected its identity before opening the OpenBao session: RuntimeError: Harbor task pod identity does not match the workspace-only contract. The stack ends in scripts/harbor_kubernetes_exec_proxy.py::_validate_pod. Source tracing found the mismatch: ACE required imagePullPolicy Never, while Harbor v0.27.0 GKEEnvironment.start leaves the field unset for its digest-pinned task container; Kubernetes defaults that image to IfNotPresent. [Harbor source](https://github.com/harbor-framework/harbor/blob/v0.27.0/src/harbor/environments/gke.py) [Kubernetes pull-policy default](https://kubernetes.io/docs/concepts/containers/images/#imagepullpolicy-defaulting). The retained result has null token and cost fields and no rollout details. This pre-send failure occurred before OpenBao session setup, so no Gateway model request or native CBM operation occurred. The trial is not token-savings evidence.

The task pod was deleted by Harbor after the failed trial. The temporary artifact-reader Pod was removed from the Flux desired state after the result was copied; its PVC remains retained.

Follow-up: PR #673 updates the task pod identity validator to accept Kubernetes' `IfNotPresent` default for digest-pinned images while preserving the other identity checks. R11 remains a failed pre-send attempt; a fresh Flux run is required to produce live-provider evidence.
