# Flux-managed Harbor benchmark runs

This directory is a bounded GitOps queue. It is empty between runs; queue only one reviewed run at a time. The parent Kustomize target publishes the pinned Runner values ConfigMap and includes only manifests explicitly added to this queue.

A run request copies run-helmrelease.yaml.example to a unique file and fills in a validated run ID, the source commit, the frozen task-manifest SHA-256, and the published Runner image digest. The associated run-specific input ConfigMap is part of the same reviewed Git change. Include the Namespace rendered from run-task-namespace.yaml.example. Include candidate-namespace-resources.yaml in the run-specific namespace overlay with its target namespace set to that task namespace, then copy run-task-pull-secret.yaml.example with the exact namespace. Flux applies all three resources. The task ServiceAccount uses the registry Secret only as an image pull reference; tasks have no Secret mount, environment credential, service-account token, or network egress. A run overlays unique Helm release, Job, input ConfigMap, and output PVC names; the output PVC keeps retain enabled. A digest promotion is reviewed in the same ordinary PR that queues the run.

Keep OAuth and OpenBao tokens in the trusted Runner boundary. Registry pull credentials stay in OpenBao and ESO-created Kubernetes Secrets, referenced only by the task ServiceAccount for kubelet image pulls. Never place credential values in run manifests, task environment or mounts, or retained evidence. Flux owns every queued Helm release. Removing a run manifest may uninstall the release, but retained output claims remain available for evidence collection. Do not start a local or CI feature-branch Runner against the owner cluster.
## Retire completed runs

The GitOps queue tracks pending or running requests, not an archive of completed Jobs. After a run completes and its required evidence is retained, remove its run path from `runs/kustomization.yaml` in an ordinary PR. Flux then prunes the HelmRelease and Job. The run template sets `persistence.output.retain: true`; the live output claim also has `helm.sh/resource-policy: keep`, so retiring the release preserves the bound PVC and its files. Keep each later request under unique release, Job, namespace, and output-claim names.

Do not leave a completed release in the active queue when shared Runner values change. Kubernetes rejects updates to a completed Job's pod template; retire the prior release before promoting shared Runner configuration.

## D1 live-smoke verifier (future runs)

For **new** D1 native-CBM smoke requests, copy [d1-verifier.sh](d1-verifier.sh) exactly into the task's `tests/test.sh` **before** creating `task.tar`, the input ConfigMap or SHA-256 manifests. The verifier binds the reward to a nonempty answer, the exact clean tRPC Git checkout (top-level, HEAD, tree and worktree), and the fixed D1 answer criteria. The GitOps contract rejects a different verifier for any new queued D1 smoke. Do not edit historical R9–R11 archives or already-created Kubernetes Jobs. Live provider/native-CBM evidence still requires separate inspection.
