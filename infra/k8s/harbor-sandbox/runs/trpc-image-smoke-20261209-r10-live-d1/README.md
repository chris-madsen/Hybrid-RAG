# Hermes/CBM D1 live integration smoke

This is a single preregistered D1 Harbor smoke using the upstream CBM v0.12.1 task, pinned tRPC source, Hermes gpt-6-luna at xhigh, and the in-cluster Bifröst Responses route. The task namespace has deny-all network policy; only the trusted Runner reaches Bifröst.

Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:7d304c8fa05307679160b7a5eeb9d98f70ea9f4d9bf936e4375bbedf4196fa55
Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:a67e24b45cebf318d4b13d8fb6bffadb7727e40143034f45baa2a2ee30ed6ac4
ACE source: b529f30699b77a6a756ce108744abf958a7f3f78
Queue base: 6538722e0dab516afc64f681da43032ce478f194

This run uses a fresh run, namespace, Job, ConfigMap, and retained output claim after R9 provisioning failures. It preserves the upstream D1 question and answer oracle. A passing result verifies the live Hermes, Bifröst, native CBM and Harbor path; it is not a matched pair or token-savings result.

Harbor package metadata uses the namespaced ID chris-madsen/hybrid-rag-cbm__d1; the upstream question, source oracle, and D1 task content are unchanged.


R10's Harbor Runner started, but Harbor rejected the task before agent execution because its task package ID lacked the required org/name namespace. No model request or CBM operation ran. The task metadata fix is carried by a fresh R11 run identity because the completed Kubernetes Job is immutable.
