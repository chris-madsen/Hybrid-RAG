# Hermes/CBM D1 live integration smoke — corrected R11 oracle

This single-arm D1 smoke reuses the pinned tRPC source, upstream CBM v0.12.1, Hermes gpt-6-luna (xhigh), Bifröst Responses route, and immutable Runner/task image digests from R10.

Runner: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:7d304c8fa05307679160b7a5eeb9d98f70ea9f4d9bf936e4375bbedf4196fa55
Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:a67e24b45cebf318d4b13d8fb6bffadb7727e40143034f45baa2a2ee30ed6ac4
Source: b529f30699b77a6a756ce108744abf958a7f3f78
Queue base: 92aa33eed845f5bd2cf22401741bde2c168ca357

## Why a new run is necessary

R10's oracle assigned `status=1` for a missing answer or mismatched Git HEAD/tree, but omitted that status when calculating the Python reward. As a result, keyword-complete text could falsely receive `reward=1` on the wrong source revision. Do not treat the R10 oracle alone as proof of pinned source identity.

R11 passes the shell preflight status into Python and requires zero for reward 1. Its binary task archive, mounted ConfigMap, task manifest and job config are all bound to fresh SHA-256 identities. R10's immutable resources and retained PVC are not edited.

**Do not merge while R10 might still run.** Inspect R10's terminal state and retained output before replacing the sole Flux queue entry. A passing R11 reward still is not proof of actual model-selected native CBM calls or token savings.
