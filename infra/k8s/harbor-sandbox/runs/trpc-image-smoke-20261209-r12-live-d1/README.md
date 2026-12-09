# Hermes/CBM D1 live integration smoke - R12

This is a fresh single-arm integration smoke using the upstream CBM v0.12.1 task, pinned tRPC source, Hermes gpt-6-luna at xhigh, and the in-cluster Bifrost Responses route. It is not a matched pair or token-savings result.

The prior R11 attempt failed before OpenBao session setup, so it made no model request and no native CBM call. R12 includes the D1 verifier correction: a complete answer earns reward 1 only when both the pinned Git HEAD and tree match. Its task archive and all dependent hashes are regenerated and checked.

Runner image: ghcr.io/chris-madsen/hybrid-rag-harbor-runner@sha256:7d304c8fa05307679160b7a5eeb9d98f70ea9f4d9bf936e4375bbedf4196fa55
Task image: ghcr.io/chris-madsen/hybrid-rag-cbm-trpc-task@sha256:913b715c54a56a14790a3a807d28c9da95237b9ef61779460f58a19772dada7c
ACE source: ff9562dac33fd97ebae46e264f8cf4a143b4c84f
Queue base: 9e123f8d3e5266a5130c6cef70c19c397507231e
Task archive SHA-256: 50445a7cd5c527aaf1c5b77534c70f5347df3a40be99bafc917ca479b272d4cf
Task manifest SHA-256: 57a2c7866ff41205a0d0777681f974c885c38e492e29a1423c949795a00acae0
Job config SHA-256: 311530425daaabfdff0b6b13fe3fb55448c1318d7ead4e3db8d086873f922a20
Output PVC: ace-harbor-output-7b9f9b7f07029e05
