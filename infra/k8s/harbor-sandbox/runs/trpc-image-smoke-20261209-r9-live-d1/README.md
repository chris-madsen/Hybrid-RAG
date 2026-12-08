# Hermes/CBM D1 live integration smoke

This one-arm, provisional Harbor run uses the unchanged upstream D1 question and clarification, the pinned tRPC source image, and the preregistered first arm: Hermes with upstream CBM v0.12.1 enabled. It uses gpt-6-luna at xhigh through the in-cluster Bifröst Responses route. The task environment has no network egress; only the trusted Runner reaches Bifröst.

Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:7d304c8fa05307679160b7a5eeb9d98f70ea9f4d9bf936e4375bbedf4196fa55
Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:a67e24b45cebf318d4b13d8fb6bffadb7727e40143034f45baa2a2ee30ed6ac4
ACE source: b529f30699b77a6a756ce108744abf958a7f3f78

The first reconciliation from PR #666 did not create a Runner Job: Helm rejected the release because the Bifröst environment was nested under the container image values. No model request or CBM task ran. PR #667 moves the environment to the app-template container level and adds a regression assertion for that schema boundary.

The corrected release from PR #667 then created a Runner Job, but its Pod stayed in ContainerCreating because the HelmRelease referenced a different input ConfigMap name than the one the run creates. The container never started, so no model request or CBM operation ran. PR #668 aligns the reference and tests that the release mounts the run's actual ConfigMap.

The upstream question text is preserved verbatim; only a harness-level answer-file path is added for deterministic source-oracle checking. This smoke checks the live Hermes, Bifröst, native CBM and task path; it is not a matched pair or token-savings result. A provider failure is retained and ends this attempt without automatically starting the baseline arm. If it passes, the preregistered native baseline can run separately. Raw task/session/usage evidence remains on the retained PVC for the existing collector.


After PR #668 changed the existing HelmRelease, Kubernetes rejected the Job update because its pod template is immutable. No model request or CBM operation ran. PR #669 replaces this provisioning attempt with the fresh R10 run identity and preserves the R9 output claim.
