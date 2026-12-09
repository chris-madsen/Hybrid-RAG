# Hermes/CBM D1 live integration smoke

This is a single preregistered D1 Harbor smoke using the upstream CBM v0.12.1 task, pinned tRPC source, Hermes gpt-6-luna at xhigh, and the in-cluster Bifröst Responses route. The task namespace has deny-all network policy; only the trusted Runner reaches Bifröst.

Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:7d304c8fa05307679160b7a5eeb9d98f70ea9f4d9bf936e4375bbedf4196fa55
Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:a67e24b45cebf318d4b13d8fb6bffadb7727e40143034f45baa2a2ee30ed6ac4
ACE source: b529f30699b77a6a756ce108744abf958a7f3f78
Queue base: 92aa33eed845f5bd2cf22401741bde2c168ca357

The Harbor task package ID is chris-madsen/hybrid-rag-cbm__d1. The upstream D1 question and source oracle are unchanged. This smoke is not a matched pair or token-savings result.

A temporary, Flux-managed read-only artifact reader mounts the retained output PVC for local failure diagnosis. It uses the pinned Runner image, has no service-account token, and runs under the trusted namespace network policy.
