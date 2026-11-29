# CBM-04 follow-up: native graph versus independent exact semantic navigation (#364)

Date: 2026-11-29. Stage R/V research and scoped provider conformance, T2. Owner directed issue order while local acceptance continues. ACE source baseline `3053841e74082dd7f169ba00b1e7907c546d09b1`. This extends, not overwrites, [the previous consumer audit](2026-11-25-native-cbm-lsp-consumer-audit.md); the historical vector runtime discussed there is now removed.

## Current consumer and normative boundary

- `src/bin/ace-runtime.ts` creates `makeRoutedLspSession([])`. `src/application/responses-projection-service.ts` declares only required code. The current native Context RPC has no semantic navigation request. No active independent LSP process is acquired by that route.
- `src/adapters/native-cbm-context-provider.ts` still has explicitly gated semantic-anchor/documentSymbols/definition branches for requested LSP evidence. `src/application/lsp/routed-semantic.ts` routes definition, references, typeInfo and diagnostics but does not forward documentSymbols. The empty composition does not prove successful LSP calls. `src/application/context-commands.ts` retains a local schema with optional source obligations; no supported agent-facing command is established by its existence. Do not repair or expose that dormant path before the scope decision.
- FR-03 in PRD, OpenSpec 003 semantic-verification, and ADR-004 still retain semantic navigation/freshness requirements; the 2026-11-25 owner decision explicitly defers withdrawal. CBM-06 remains open. This review does not change those requirements or remove dependencies.

## Exact upstream capability matrix

[CBM v0.12.1 README Hybrid LSP](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/README.md#hybrid-lsp) describes an embedded lightweight C type resolver for graph edges, not an external LSP protocol server. The native tool handlers in the linked upstream release expose search_graph, trace_path, query_graph, get_file_outline, get_code_snippet, etc. The outline encoder in handle_get_file_outline emits name, label, inclusive line range and qualified name. ACE's parseCodebaseMemoryFileOutline and cbmOutlineToAnalysis retain line-based source spans, not exact identifier selections.

| Contract | Pinned CBM | Independent language server |
|---|---|---|
| File/qualified declaration and exact original source bytes | Native outline + ACE reread/validation | Also possible, not a reason to run another server |
| Cross-file call graph, import edges, graph trace | Native type-informed best-effort graph, authoritative for discovery only | Position-specific query, not a substitute graph index |
| Definition from a particular document position / exact identifier selection | No equivalent full LSP request/result contract in the pinned native CBM tool API | textDocument/definition and documentSymbol selectionRange |
| References to the selected occurrence | Native CALLS/CALL_REFERENCE/USAGE can be incomplete or ambiguous | textDocument/references; still not runtime completeness |
| Hover/type and compiler diagnostics at an exact snapshot | Internal type inference and index diagnostics are not equivalent to LSP hover/diagnostics | Actual maintained server operations |
| Unicode positions, freshness, cancellation, provider loss | Verified original bytes and native generation fence | Separate document version, UTF-16 request and result positions, explicit mapping to independently known UTF-8 source ranges and failure |

Upstream issues [#3090](https://github.com/DeusData/codebase-memory-mcp/issues/3090) and [#2930](https://github.com/DeusData/codebase-memory-mcp/issues/2930) are open reports explicitly about v0.12.1 interface dispatch and Rust module-qualified resolution. [#2709](https://github.com/DeusData/codebase-memory-mcp/issues/2709) reports older-version constants/fields/type references, and [#1355](https://github.com/DeusData/codebase-memory-mcp/issues/1355) reports older-version erroneous short-name resolution. These are upstream reports, not locally reproduced findings at the ACE pin. ACE must not compensate with another ranker, regex disambiguation, guessed definition columns or graph reconstruction. Fix reproducible native defects upstream, re-pin only after acceptance. No new CBM fork or PR is claimed; an available writable upstream fork was not found.

## Conformance change

Extend the existing native graph contract suite with an isolated, synthetic, real CBM + real maintained TypeScript language-server fixture: same-named declarations in separate files, two explicit import aliases, a non-BMP character preceding one call, distinct qualified identities, absence of fabricated identifier columns from CBM, exact independent LSP documentSymbol and definition locations, UTF-16 reference coordinates checked against independently known UTF-8 source ranges and negative stale/closed-session queries. Reuse existing native CI job; no new runner, production provider, ranker or benchmark. This test does not require CBM to provide unsupported exact LSP operations. It does not evaluate native retrieval quality or change the frozen holdout.

The existing same-name evidence script already uses the maintained external server via a compatibility factory, but it does not explicitly bind the queried semantic session to the resolved provider identity and fixture digest, nor close both native and LSP sessions. Use the existing generic LSP port, pass the identified command/args/version and snapshot digest to each query, and close both providers before deleting the fixture. Historical report bytes remain unchanged; do not commit generated benchmark reports.

Existing test coverage is relevant but separate: test/lsp-semantic.contracts.test.ts exercises real TypeScript definitions, references, hover, diagnostics, changed snapshots and closed sessions; scripts/non-ts-lsp-conformance.ts exercises actual Rust diagnostics and multi-language routing. Do not claim that these independent tests ran in this review unless actual exact-head CI evidence confirms execution.

## Recommendation and owner decision required

Do not start a second LSP for code-only Gateway projection. Keep the existing independent implementation and FR-03 until deciding whether exact user-facing navigation is part of ACE itself. If ACE is only a context engine and the existing agent/IDE owns direct semantic navigation, propose narrowing FR-03 and retiring the unused LSP stack; no replacement parser. If exact semantic navigation remains an ACE requirement, define a specific approved request path and retain only the necessary maintained provider, invoked on demand under the same source/policy boundary; #398 is research, not implicit authorization for that route. CBM graph remains sole discovery authority. In either case, dynamic dispatch is uncertainty, not negative proof; no external LLM egress.

Status: source review and candidate conformance implementation complete; CI pending at publication, non-TypeScript new cross-provider matrix not executed, G02/FR-03 decision and CBM-06 remain open. No production, retrieval-quality or benchmark acceptance change.

First real test execution exposed a test-oracle error: SemanticLocation retains LSP's UTF-16 columns, whereas exactUtf8ByteRange takes UTF-8 bytes. The current native provider already converts structural byte anchors before comparison. The conformance test now checks the returned UTF-16 range using the existing utf16ColumnAtUtf8Byte helper and independently derives the expected original byte span from the synthetic fixture. No runtime coordinate contract or audit gate changed.
