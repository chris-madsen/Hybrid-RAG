# Harbor Kubernetes candidate runbook (#408)

Status: experimental Kubernetes execution candidate. By owner direction, Harbor task execution in this candidate runs only through Helm-managed Jobs in k3s; do not install or run the Harbor CLI on the host, or use Docker Engine or Podman as its task runtime. The hosted Docker parity arm and Docker reference path have been retired from current acceptance. Historical Docker comparisons below remain provenance only and do not authorize a current Docker run. The current local ACE host lifecycle and image packaging do not require Docker or Podman. This candidate uses the existing contributor's Kubernetes backend, not a local reimplementation; production acceptance remains open. Harbor OAuth is handled only by the trusted Hermes Runner described below.

## Fetch pinned source for the in-cluster Runner image

The reviewed Nix shell fetches the exact contributor and Hermes sources for the Runner OCI image without installing a host Harbor CLI:

    nix develop .#harbor-kubernetes --command bash scripts/fetch-harbor-kubernetes-source.sh "$HARBOR_CHECKOUT"
    nix develop .#harbor-kubernetes --command bash scripts/fetch-hermes-runtime-source.sh "$HERMES_CHECKOUT"


Each helper verifies its pinned source commit. The Runner image builder validates Harbor original uv.lock and writes Hermes pinned build identity into its install stamp.
## Real acceptance

Use only a disposable k3s cluster or an explicitly approved separate sandbox cluster, not a cluster with production workloads. Ensure k3s v1.37.2+k3s1, NetworkPolicy enforcement and kubelet podPidsLimit=256. Before namespace creation the acceptance script reads the effective kubelet configuration of every node and rejects a missing or different PID limit. It uses a private flattened snapshot of the supplied local TLS-verified kubeconfig for all subsequent cluster operations; proxy and dynamic credential overrides are rejected. Install the native admission policy using a reviewed admin kubeconfig. Create it on a fresh cluster. If an operator-created policy with that name already exists, compare its full identity and validation rules to the reviewed manifest and reconcile the stale object before acceptance. The acceptance script verifies the exact trusted controller identity match condition and deny binding; existence by name alone does not qualify.

```bash
kubectl --kubeconfig "$KUBECONFIG" create -f infra/k8s/flux/platform/local-k3s/harbor-candidate-admission.yaml
```

Preload the exact public Ubuntu manifest digest into the node's containerd with the existing k3s CLI. No private source, OAuth credential, model call, or external provider request is needed. The namespace policy denies task network access; cluster node image downloads are preparation only.

```bash
nix develop .#harbor-kubernetes --command bash test/harbor-kubernetes-acceptance.sh \
  "$KUBECONFIG" "$IMAGE_DIGEST" \
  "$PWD/artifacts/harbor-kubernetes-acceptance" "$RUNNER_IMAGE_DIGEST"
```

The runner image must be built from the pinned Harbor checkout and imported into k3s containerd before this command. The job output directory must be new. It retains synthetic trial artifacts, source checksum, pod UID/imageID, and the namespace UID. A scoped service-account token is held outside outputs and removed on exit; the admin credential is never passed to Harbor. The dedicated namespace is created rather than adopted, and cleanup uses the Kubernetes DeleteOptions UID precondition. The native admission policy remains operator-managed. On a hard process kill, use the saved namespace name and UID to recover with the same API precondition; do not delete any existing namespace by name alone.
The candidate ValidatingAdmissionPolicy reports separate failures for run identity, token isolation, Pod shape, image identity, and resource limits. The pinned Harbor Kubernetes provider maps task storage to a request; the per-task namespace LimitRange defaults and caps its storage limit at 2Gi before the CEL validation checks the admitted Pod. The acceptance script verifies the resulting Pod retains that 2Gi limit.

## Trusted Hermes OAuth boundary

The host Hermes OAuth file is only the seed source for OpenBao. Run the owner-local bootstrap after OpenBao and its Kubernetes auth backend are initialized:

    bash scripts/bootstrap-harbor-oauth-local.sh

The bootstrap validates the dedicated owner-only Hermes auth file and writes it with KV CAS-zero to ace/local/harbor-hermes-oauth. It prints neither OAuth bytes nor OpenBao tokens. The trusted Runner chart supplies the loopback OpenBao address, role, KV path and namespace. Its projected service-account JWT is read from the standard mounted path; no static OpenBao token is placed in the Job spec.

At runtime, Hermes runs only in the trusted Runner. Its HERMES_HOME and OAuth file live on the memory-backed /run/ace volume. The Runner holds a renewable OpenBao token for the run. The trusted single-subscription profile stages its native credential pool under the existing shared refresh Lease, then releases the Lease before model execution; each native refresh takes the Lease only for a fresh read, native refresh POST and durable CAS. A pending-refresh fence in the same encrypted KV record prevents reuse after an uncertain rotation; its previous grant is retained for operator recovery, never automatically replayed. A definite native rate-limit rejection restores the unchanged record. A stale observer adopts a peer rotation only for the same native Codex principal. Cleanup merges only native cooldown metadata against the authoritative generation, never writes back stale tokens. Multi-row pools keep the previous serialized path. Each Runner retains its own tmpfs profile, task socket and output. Loss of a required refresh Lease or OpenBao renewal fails closed; the parent revokes its token and removes the private auth file on cleanup. Do not recover an uncertain rotation by restoring the old grant; reauthenticate the subscription or use a verified fresh chain. The Runner validates the task Pod UID before each command and passes terminal requests through a mode-0600 Unix socket to Harbor Kubernetes exec API. For the OAuth refresh Lease, the adapter copies the task environment's Harbor Kubernetes Configuration into a separate ApiClient for CoordinationV1Api. Do not construct that API from the SDK's process-global default: Harbor loads an isolated authenticated client per environment. The separate client also keeps Lease heartbeats independent from Harbor's websocket exec transport. The OAuth session closes the Lease client after release.

Harbor jobs that resolve Hermes OAuth from OpenBao at runtime must set skip_credential_checks: true; Harbor's generic preflight otherwise requires OPENAI_API_KEY before it enters the custom adapter. This setting only defers that generic credential check. The adapter still validates the pinned Bifrost endpoint, Runner runtime, Kubernetes identity, OpenBao policy and OAuth record before starting Hermes.

Task pods receive only their workspace and use ace-harbor-task with service-account token automount disabled. They do not receive Hermes state, auth.json, OpenBao tokens, or an OAuth Kubernetes Secret. The namespace NetworkPolicy denies task egress. This local design trusts the host OS; it is not protection against a privileged host compromise.

The synthetic Oracle acceptance remains provider-free. It verifies Runner/task namespace policy and command execution, but does not by itself prove a live OAuth refresh, task-side credential absence for a real Hermes trial, CAS rotation, Bifrost Responses egress or end-to-end agent behavior. Record those results against the exact Runner digest and source commit before calling the boundary accepted.

## Open acceptance

This slice executes the actual Harbor Oracle and verifier in a Helm-managed Kubernetes Job, verifies the exact artifact, and checks namespace isolation and the task network boundary. Force-build and arbitrary Dockerfile/Compose task semantics, isolated non-root/security profiles, exact OCI platform digest vs node image identity, timeout/cancel and hard-kill recovery matrix, version compatibility with the actual Hermes adapter and #323 receipts, local environment acceptance, and the final supported pin/cutover remain open. Production acceptance is not implied by this synthetic task.

## Helm-managed in-cluster Runner (owner-approved extension)

The Runner and its output PVC are generated by the same pinned upstream bjw-s-labs app-template 4.5.0 as local ACE/FalkorDB, using only `infra/k8s/harbor-sandbox/runner-values.yaml`. The Job is a finite CLI invocation, not a new controller/daemon. The image is built from the exact contributor checkout and its original uv.lock through native BuildKit, using explicit Python/uv base digests. The build script accepts an already provisioned local Unix BuildKit endpoint and writes OCI archive/manifest/build input metadata. It neither starts Docker nor installs a daemon. The Runner input manifest pins the Python 3.14 base required by the pinned Hermes source and the uv base by immutable digest; the build checks the source ".python-version" against that Python pin and checks the interpreter version inside the image. Hermes is installed using its supported editable mode because the pinned source rejects wheel and sdist builds; the image retains the same immutable "/src/hermes" source tree and its install stamp. The build consumes this committed input manifest, not moving base tags. This does not claim bit-for-bit image reproducibility. ACE storage, FalkorDB and Harbor read the single shared app-template.oci-ref file. Do not mount BuildKit, Docker, host kubeconfig or static provider credentials into the Runner. It retrieves Hermes OAuth from OpenBao at runtime with its projected Kubernetes identity.

```bash
# Inside the locked harbor-kubernetes Nix shell, with an approved local BuildKit endpoint:
bash scripts/build-harbor-runner-image.sh "$HARBOR_CHECKOUT" "$HERMES_CHECKOUT" "$OCI_OUTPUT"
# Import the OCI archive with digest references enabled. The tag is also
# present in the archive; `--digests` registers the exact @sha256 reference
# required by the Runner's imagePullPolicy: Never.
k3s ctr --namespace k8s.io images import --digests "$OCI_OUTPUT/runner.oci.tar"
# Bind the exact repository@manifest digest from OCI_OUTPUT/image.txt.
bash test/harbor-kubernetes-acceptance.sh \
  "$KUBECONFIG" "$TASK_IMAGE_DIGEST" "$NEW_OUTPUT" \
  "$(cat "$OCI_OUTPUT/image.txt")"
```

This mode uses an in-cluster scoped service account, no host Harbor CLI or kubeconfig in the Job, no Docker socket, and a dedicated API-only runner egress policy. Task pods remain denied network access and tokens. The Job writes real Harbor outputs to a PVC; an admin-owned read-only reader extracts the synthetic results after the Job has completed. Helm uninstall preserves its claim; the final synthetic namespace cleanup intentionally deletes its disposable data. A real benchmark namespace/output retention policy, task-image builds/Compose, interruption tests and integration with normal install-local/uninstall-local remain open. No provider egress is authorized or exercised. Hosted exact-head acceptance is required for each source update.

The hosted workflow now runs only the Helm Runner and rootless-builder Kubernetes modes. Both stop the preinstalled Docker daemon before setup, preload task images through k3s containerd, and execute Harbor inside a Helm-managed Runner Job. The Helm mode builds/imports the Runner and task images through native BuildKit; the rootless-builder mode exercises the local packaging path and uses that exact Runner image for the same in-cluster acceptance. No host Harbor CLI or Docker reference arm is used.

Historical Docker-parity evidence: [CI run 46308881670](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/46308881670) at 915a1b26 passed both matrix arms. That run predates the owner-directed Kubernetes-only acceptance path and is not part of current CI. Its independently provisioned Helm arm stopped Docker before setup, fetched source only, built/imported the Runner with native BuildKit, executed the upstream-chart Job with an in-cluster service account, verified the Oracle reward of 1.0 and binary artifact from the PVC, and proved the PVC remains Bound after Helm uninstall. These results cover the synthetic prebuilt single-container scope; normal install-local/uninstall-local, arbitrary task builds/Compose, hard-kill recovery and supported runtime migration remain open.

An independent rootless-builder feasibility arm uses the exact upstream BuildKit v0.34.2 rootless Pod contract from its Kubernetes examples, rendered by the same app-template and connected through the native `kube-pod://` helper. This requires a separate trusted build namespace allowing the upstream Unconfined AppArmor/seccomp profiles and `--oci-worker-no-process-sandbox`. It is not an untrusted task builder; it has no API token, privileged container, host mounts or TCP Service. Do not relax the task namespace's baseline policy. The existing proven local Unix builder remains the reference until this independent arm passes. No rootless activation or local Ubuntu compatibility is yet certified.

## Native ACE/Bifrost packaging candidate

The owner-directed scope of #408 is removal of Docker Engine and Podman as prerequisites for ACE's supported local environment, not only Harbor task execution. The existing `scripts/build-local-images.sh` now accepts explicit `ACE_LOCAL_IMAGE_BUILDER=buildkit` inside the locked default Nix shell. Set `BUILDKIT_HOST` to an explicitly provisioned trusted local Unix endpoint or the reviewed rootless builder's native kube-pod endpoint (local kubeconfig). The same existing Dockerfiles and Bifrost server/plugin build are used, with git-archived ACE inputs and newly compiled provenance. BuildKit exports OCI archives and k3s imports them, checking exact named manifest digests; no Docker fallback is allowed on failure. The rootless CI arm exercises both application image builds before retiring its disposable builder. This is a candidate pending exact-head CI and runtime/Helm verification. The existing Docker path and host manager remain temporarily supported; removal requires native packaging, Harbor task build/Compose, installation/update/uninstall and rollback gates. Never remove an unrelated host container runtime or persistent data.

## Native task build conformance (candidate)

The pinned contributor implements `image_builder=buildkit`, `compose_strategy=pods`, and the direct and Compose image-build paths in `src/harbor/environments/kubernetes.py`, `image_builder.py`, and `kubernetes_pods_compose.py`. The new disposable CI arm invokes those exact methods with native BuildKit and a loopback OCI Distribution registry, without Docker/Podman. It builds a runnable direct image and two Compose service images; the direct image is resolved to its registry digest, preloaded into containerd, and executed by the existing isolated Helm Oracle path. This tests the real upstream build boundary, not a substitute backend. It does not certify automatic in-cluster build-and-run, native Compose execution, registry production ownership or tag-to-digest atomicity. The current upstream provider returns mutable tags after builds; the existing task admission policy intentionally rejects them. Do not relax the admission policy to achieve a green trial. The local supported registry and builder lifecycle remain open.

## Rootless packaging reliability

[CI run 46313929036](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/46313929036/job/141506345629) imported ACE and Bifrost successfully, then lost the BuildKit exec transport (exit 137, graceful_stop) during the third image build. The prior logs contain no Kubernetes termination reason; OOM, eviction and probe-triggered restart are not independently established. The bounded trusted builder now has more headroom (4 GiB memory, 8 GiB ephemeral storage), a less aggressive but still active liveness probe, and native cache reclamation after verified imports, restricted to the invocation-owned namespace UID. Imported OCI archives are removed from temporary host storage. Failure diagnostics capture pod termination state, warning events and node pressure before UID-scoped cleanup. The rootless CI arm builds the three images once through the actual local packaging entrypoint and uses that exact Runner digest for the real Helm Oracle trial; no redundant reference Runner is built in that arm. No Docker fallback, task sandbox change, or acceptance bypass. Exact-head CI remains required.
