> **Current architecture note (2026-12-04):** This ADR concerns the retired Hermes-native ACE context bridge. Hermes may use the original upstream CBM tool surface for code discovery, but ACE does not expose a Hermes context tool or automatic injection path. Bifröst remains the sole model-generation route; its local ACE RPC performs unchanged-body policy admission only.

# ADR-016 — Hermes native ContextEngine integration (superseded)

**Status:** Superseded by the explicit owner decision of 2026-11-14.

The Hermes-native context bridge described in the historical experiment is
not an alternative or fallback integration for ACE agents. The only supported model-generation path is the configured Bifröst LLM Gateway. Its local ACE context-v3 service is policy-only admission of the original request, not a Gateway Projection API. Hermes must use the configured provider endpoint and the original upstream CBM tools for code discovery.

ACE policy admission, source/data authorization and final-attempt receipt handling remain. Automatic ACE code retrieval and additive projection are superseded by the native CBM integration. Past Hermes-native
benchmarks are historical evidence and do not certify actual Gateway-to-model
egress. Gateway final-send, retries, streaming and real agent E2E require
separate tests and owner acceptance.

See [ADR-017](ADR-017-bifrost-unified-llm-gateway.md) and
[Gateway-only G02](../plans/2026-11-14-gateway-only-retirement-g02.md).
