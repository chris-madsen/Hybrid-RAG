# Local ACE Kubernetes environment

The Linux-only local stack runs the ACE context RPC process as a sidecar in the
pinned upstream Bifrost pod. Both containers share a pod network namespace, so
the context RPC listens only on loopback and has no Kubernetes Service. The ACE
workspace is mounted read-only for workspace binding and policy admission.
The sidecar does not start CBM, build a graph, or inject source into requests.
The original native CBM runs with host Hermes and its native cache. Retained
sidecar state is preserved across upgrades; the init container prepares
owner-private state directories and the main ACE container remains non-root.

The default registration uses the stable ID `ace-local-workspace-v2` and
mounts the ACE checkout read-only at `/workspace/Hybrid-RAG`. For another local
Git checkout, set `ACE_LOCAL_WORKSPACE_ROOT` to its canonical host path and
`ACE_LOCAL_WORKSPACE_ID` to a new stable ID before `make install-local`. The
selected host checkout remains read-only, and the same workspace ID is rendered
into Bifrost and ACE. The default ID keeps its existing /workspace/Hybrid-RAG
container root; another ID receives an isolated /workspace/ace-<id>-<host-root-sha256> root so
persistent workspace records retain their original root binding. An existing
custom ID registered with the previous unscoped container root cannot be reused
under the new root: choose a new stable ID and retain its old state. Reuse an ID
only for the same source root; retained workspace records are not reassigned or
deleted. Hermes activation consumes the same root and ID overrides. Routing
capabilities are derived from the dedicated local key, canonical host root and
primary workspace ID; switching workspaces rejects stale Hermes session proofs.
Reinstall the routing plugin and restart Hermes after deploying this change.
An old unscoped proof is deliberately rejected; no provider fallback is allowed.
The root-only K3s task-shell backend does not create isolated pods per session.
It retains command guards and does not forward profile/skill environment,
SSH agents, user SSH configuration or existing multiplexed connections.
For the root-only frozen benchmark shell, installation records the selected
host checkout, remote root and Git HEAD. The router rejects a dirty or moved
host checkout; each SSH command checks the remote root, HEAD and ordinary Git
worktree cleanliness before executing. The operator must provision the verified
SSH host key in known_hosts; unknown or changed host keys fail closed.
These checks are not a complete filesystem attestation (ignored files and
mount identity are not proved by Git status). Read-only/no-egress guarantees
and exact mounted-source identity must still be verified against the actual
task pod before accepting any new live trial.

The active registration uses the stable ID ace-local-workspace-v2; earlier
deployments registered the project under /workspace. The old registration
remains in the PVC, and the new ID avoids rewriting that persisted root.
Local state uses retained persistent volume claims.

The local image builder runs a disposable rootless BuildKit workload in k3s,
builds ACE and the Bifröst subscriber from committed source,
then imports their exact OCI manifests into the k3s containerd namespace. No
Docker or Podman daemon or socket is used. The Bifröst subscriber and ACE plugin
are built with the Nix-pinned musl compiler to match the upstream Alpine
runtime. The subscriber is dynamically linked so Bifröst can load the ACE Go
plugin at runtime; the host and plugin use the same compiler, CGO mode, module
workspace, build tags, and trim-path options.

The optional Harbor Kubernetes runner is an experimental candidate. Build it only with
`ACE_LOCAL_WITH_HARBOR=1` in the trusted local builder or the independent Harbor CI.
Local image import
does not certify Harbor task execution or promote the candidate to the
supported Harbor runtime.

The Bifrost chart is pinned at
039f8964b3b8312170fbeb01d6fcbf7a556cdccd. The two storage releases consume the
published bjw-s-labs app-template 4.5.0 directly, pinned by OCI digest. The
repository owns only values: a retained ACE claim and the FalkorDB StatefulSet,
ClusterIP service and retained data claim. No local storage chart templates. The local installation
also creates a retained ACE state claim and a Bifrost SQLite claim.

The local install stores a generated ACE-to-Bifrost RPC token with mode 0600
under the operator home and creates a Kubernetes Secret from that file.
Provider OAuth credentials are not copied into the cluster. Graphiti Core
0.32.1 is verified in the locked Nix-managed host Python environment. The
separate explicit reference-tool install retains Harbor 0.24.0; normal local
installation does not install or invoke the host Harbor CLI. FalkorDB provides storage only: ACE Graphiti extraction and recall
remain NOT_READY, and no model-invoked context tool is installed.

make install-local verifies pinned Graphiti Core, installs the ACE-managed k3s
service, and deploys the local state, FalkorDB, and upstream Bifröst Helm
releases. It builds ACE and Bifröst OCI images with the in-cluster BuildKit
workload. Harbor is not required for this installation. It does not require, install, or start Docker or Podman.

make uninstall-local removes the Helm releases and generated RPC token, then
stops and removes the ACE-owned systemd units and kubeconfig. It preserves the
k3s data directory, shared Nix installation, and persistent volume claims.
PVC retention annotations protect ACE and FalkorDB data; Kubernetes retains the
Bifrost StatefulSet claim when the StatefulSet is removed.

The Bifrost service is ClusterIP only. No ingress or NodePort is created.
The existing ACE state release installs an ingress-only NetworkPolicy selecting
the pinned Bifrost server pod labels before the Bifrost release is installed.
With k3s NetworkPolicy enforcement active and no additional allow policy, this
denies direct pod-network ingress while retaining operator port-forward access.
It is not application authentication: Kubernetes node traffic is exempt and
other matching allow policies are additive. The local cluster and operator remain
trusted; future in-cluster agent access needs an explicit separate decision.
Forward it to localhost with:

~~~sh
kubectl --kubeconfig "$HOME/.config/ace/local-kubeconfig" -n ace-local \
  port-forward service/bifrost 8080:8080
~~~

Local builds, chart rendering and shell lifecycle checks do not certify provider
delivery, Graphiti ingestion or recall, agent E2E, or benchmark acceptance.

The local deployment explicitly requires the physical-send ACE plugin and
subscription-only passthrough, disables content logging, and uses the same
workspace ID on both sides of Context RPC. The sidecar probes authenticated
loopback HTTP from inside the container (kubelet TCP probes use the pod IP).
These probes establish RPC liveness only, not provider or task certification.
The startup probe bounds RPC initialization; native CBM indexing is no longer a sidecar readiness dependency.

A retained workspace registry from another deployment must not silently be
reassigned; investigate any identity mismatch before real acceptance.

The chart upstream is [app-template 4.5.0](https://github.com/bjw-s-labs/helm-charts/tree/app-template-4.5.0/charts/other/app-template), Apache-2.0. Existing claim and release names are preserved. An already-deployed historical local FalkorDB StatefulSet may have incompatible immutable selector labels; do not use Helm force replacement or delete its PVC. Verify a separately reviewed controller migration if such a deployment exists. The new chart is checked by real OCI rendering, not evidence of live deployment.

## Hermes native multiple workspaces

The local Helm release enables `hermes-worktrees` mode by default. It mounts the
same checkout at its original host path so Git linked-worktree metadata is
resolvable, and creates a separate mode-0600 routing key. Existing ACE RPC
credentials and subscription OAuth are not reused for workspace selection.

`make install-local` also activates workspace routing if pinned Hermes v0.22.3
is installed. Otherwise install pinned Hermes and run `make enable-hermes-workspaces`.
Restart Hermes from the repository checkout (keep `make local-forward` active).
The installer
uses native Hermes configuration APIs, preserves OAuth/model selection and
enables `delegation.worktree_isolation: true`. The plugin is version-bound to
the inspected native turn and auxiliary relay functions; no upstream source
is modified. Unsigned or incorrectly scoped requests cannot fall back to the
parent. The integration only admits Git-registered linked worktrees under this
checkout, with a bound of 16 simultaneously registered child runtimes. This is
single-operator worktree isolation, not hostile multi-tenant isolation.

Harbor remains optional and may use a separate single-workspace gateway for
frozen evaluation. Local mock and contract tests do not establish live provider
or delegated-agent economics certification.


## Native CBM activation and workspace authorization

The routing installer alone is not native CBM activation. Run the existing
installer with `--native-cbm /absolute/path/to/the/pinned-executable` (or
`make enable-hermes-workspaces ARGS="--native-cbm /absolute/path/to/the/pinned-executable"`).
The installer verifies the executable, installs the original skill and hook,
and selects ephemeral Docker terminal execution by default; Docker must be
available on the Hermes host, or explicitly select `--terminal-backend local`.
This does not change the k3s image builder.

For a deliberately trusted shared checkout, set
`ACE_CONTEXT_NATIVE_TRUSTED_WORKSPACE=true` before `make install-local`.
The default is false and absence of an authorized source view denies admission.
This approval is not independent path isolation or source-history proof.
Provider, model, destination, data-class and streaming-route allowlists and
external-LLM opt-in must still be configured separately on the ACE sidecar.
Trust alone never permits outbound delivery. Health is not provider acceptance.

### Local Responses egress opt-in

The ACE sidecar receives an explicit provider policy from the local Helm
installer. Defaults keep `ACE_CONTEXT_EXTERNAL_LLM_OPT_IN=false` and all
provider, model, destination, data-class, and streaming allowlists empty. A
non-empty allowlist alone does not enable sends. The installer validates the
JSON and requires every streaming route to be contained in the matching
provider, model, and destination allowlists before it changes the deployment.

For an explicitly authorized local trial, set the exact required values before
`make install-local`:

~~~sh
export ACE_CONTEXT_EXTERNAL_LLM_OPT_IN=true
export ACE_CONTEXT_ALLOWED_LLM_PROVIDERS_JSON='["openai"]'
export ACE_CONTEXT_ALLOWED_LLM_MODELS_BY_PROVIDER_JSON='{"openai":["<approved-model>"]}'
export ACE_CONTEXT_ALLOWED_LLM_DESTINATIONS_JSON='["https://chatgpt.com/backend-api/codex/responses"]'
export ACE_CONTEXT_ALLOWED_LLM_DATA_CLASSES_JSON='["private_source","private_conversation"]'
export ACE_CONTEXT_ALLOWED_LLM_STREAMING_ROUTES_JSON='[{"provider":"openai","model":"<approved-model>","destination":"https://chatgpt.com/backend-api/codex/responses"}]'
~~~

The subscription bearer stays in the host Hermes profile. The chart does not
copy OAuth credentials into Kubernetes; Bifröst forwards the configured
subscription request and ACE applies the allowlist on each physical send.
# Deployment ownership

This directory is the shared ACE workload definition. The existing direct
local Helm lifecycle and the `flux-kustomize` strategy both consume these
values and HelmRelease definitions. Select the owner through the registered
deployment target; do not run the direct Helm installer after the Flux
ownership marker is installed. See [the target registry](../../deployment/deployment-targets.json)
and [GitOps runbook](../../../docs/operations/gitops-deployment.md).
