# Effect v4 migration (#352)

## Scope and governing design

The owner authorized the dependency migration in a separate branch without live local ACE or model-provider egress. The baseline is [e0ea91ad](https://github.com/chris-madsen/Hybrid-RAG/commit/e0ea91adb75a0c42b31c2281b97c3a898f26bbbc), Effect 3.22.5. The candidate pins Effect 4.1.5, the exact version reviewed in [#347](https://github.com/chris-madsen/Hybrid-RAG/pull/347); TypeScript and TypeSpec remain unchanged. ADR-019 Functional DDD, the public TypeSpec contract, single-Gateway boundary, source verification, archive and send authorization invariants remain normative. No new architecture decision, service, compatibility layer, provider or wire contract is introduced.

## Source evidence and migration

The rejected dependency-only [CI job](https://github.com/chris-madsen/Hybrid-RAG/actions/runs/45465595943/job/138700266060) reported 92 TypeScript diagnostics on the older baseline. Several belonged to the since-retired vector/embedding adapters. The remaining identified active failures are three typed recovery boundaries and the internal host context-command Schema. The first migration-head hosted build additionally identified the current native runtime's newer semaphore constructor. It now uses the upstream [Semaphore.make](https://github.com/Effect-TS/effect/blob/effect%404.1.5/packages/effect/src/Semaphore.ts) with the same single permit and interrupted-transaction drain before release. The exact upstream [error-handling migration](https://github.com/Effect-TS/effect/blob/effect%404.1.5/migration/error-handling.md), [Schema migration](https://github.com/Effect-TS/effect/blob/effect%404.1.5/migration/schema.md) and [Effect API](https://github.com/Effect-TS/effect/blob/effect%404.1.5/packages/effect/src/Effect.ts) establish the native replacements. The migration keeps typed error recovery separate from defects and interruption, changes variadic literal unions to array-based Literals, and uses the four-parameter Codec type to preserve both decoded/encoded types and absence of required services. It does not expose host commands as model tools.

The candidate lock transplants the exact npm-generated Effect 4.1.5 package entry from Dependabot #347 (commit 1ddc178d6232cec4b61be857a024d43d95b6c74c) into the current npm-generated lock and removes only its now-unreferenced dependencies; all other current lock entries are retained. The isolated editing environment cannot reach the npm registry. The existing required CI job must run npm ci and npm package-lock-only regeneration and verify a clean diff; this is not yet a claim that regeneration passed.

## Verification and limitations

- Typed Result success/denial, pure and mixed defects, interruption, exactly-once scope release and permit retention through asynchronous interrupt cleanup: [Effect Result contracts](../../test/effect-result.contracts.test.ts).
- Exact source/format enum acceptance and rejection before workspace/artifact access: [host schema contracts](../../test/context-command-schema.contracts.test.ts).
- Real loopback HTTP interruption and timeout: [HTTP cancellation contracts](../../test/http-cancellation.contracts.test.ts).
- Full deterministic regression and applicable real native CBM/LSP checks in the existing [contracts workflow](../../.github/workflows/ace-contracts.yml) and [CBM workflow](../../.github/workflows/ace-codebase-memory.yml). Exact-head results are pending.

This is a candidate dependency migration, not certification of local ACE installation, Graphiti/Vertex, Hermes physical provider egress or token economics. The older Harbor CommandPort does not accept an AbortSignal; this migration preserves its existing behavior rather than claiming child-process cancellation support. No independent live acceptance criteria are retired.
