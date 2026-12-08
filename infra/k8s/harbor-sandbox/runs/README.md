# Flux-managed Harbor benchmark runs

This directory is an intentionally empty GitOps queue. The parent Kustomize target publishes the pinned Runner values ConfigMap and includes only manifests explicitly added to this queue.

A run request copies run-helmrelease.yaml.example to a unique file and fills in a validated run ID, the source commit, the frozen task-manifest SHA-256, and the published Runner image digest. The associated run-specific input ConfigMap is part of the same reviewed Git change. A run overlays unique Helm release, Job, input ConfigMap, and output PVC names; the output PVC keeps retain enabled. A digest promotion is reviewed in the same ordinary PR that queues the run.

Keep OAuth, OpenBao tokens, and registry credentials out of run manifests and task pods. Flux owns every queued Helm release. Removing a run manifest may uninstall the release, but retained output claims remain available for evidence collection. Do not start a local or CI feature-branch Runner against the owner cluster.
