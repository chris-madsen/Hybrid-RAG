import { Effect, Schema } from 'effect';
import { domainError, type DomainError } from '../domain/errors.js';
import { err, isErr, ok, type Result } from '../domain/result.js';
import { workspaceIdFrom, type WorkspaceServicePorts } from '../application/workspace-service.js';
import type { ArtifactStore, MemorySearchPort } from '../application/ports.js';
const ExpandInput = Schema.Struct({
  handle: Schema.String,
  cursor: Schema.optional(Schema.String),
  max_bytes: Schema.optional(Schema.Number),
  format: Schema.optional(Schema.Literals(['base64', 'utf8'])),
});

const WorkspaceStatusInput = Schema.Struct({ workspace_id: Schema.String });

const MemoryInput = Schema.Struct({
  workspace_id: Schema.String,
  query: Schema.String,
  as_of: Schema.optional(Schema.String),
  include_original: Schema.optional(Schema.Boolean),
});

type ExpandInputValue = Schema.Schema.Type<typeof ExpandInput>;
type WorkspaceStatusInputValue = Schema.Schema.Type<typeof WorkspaceStatusInput>;
type MemoryInputValue = Schema.Schema.Type<typeof MemoryInput>;

export type ContextCommandName = 'context_expand' | 'workspace_status' | 'memory_search';

export interface ContextCommandCall {
  readonly name: string;
  readonly arguments: unknown;
}

export type ContextCommandResult =
  | { readonly status: 'ok'; readonly result: Readonly<Record<string, unknown>> }
  | { readonly status: 'not_ready'; readonly capability: string; readonly code: 'NOT_READY'; readonly detail: string }
  | { readonly status: 'error'; readonly error: DomainError };

export type CapabilityReadinessState = 'ready' | 'degraded' | 'not_ready' | 'disabled';

export interface CapabilityReadiness {
  readonly state: CapabilityReadinessState;
  readonly reason: string;
}

export interface ContextCommandPorts extends WorkspaceServicePorts {
  readonly artifacts: ArtifactStore;
  readonly memory?: MemoryProvider;
  readonly readiness?: () => Readonly<Record<string, CapabilityReadiness>>;
}

export type MemoryProvider = MemorySearchPort;

const decode = <Value>(schema: Schema.Codec<Value, Value, never, never>, input: unknown): Result<Value, DomainError> => {
  try {
    return ok(Schema.decodeUnknownSync(schema)(input));
  } catch {
    return err(domainError('INVALID_INPUT', 'arguments', 'context command arguments do not match the versioned schema'));
  }
};

const responseError = (result: Result<unknown, DomainError>): ContextCommandResult => {
  if (result._tag === 'Ok') return { status: 'ok', result: {} };
  return result.error.code === 'NOT_READY'
    ? { status: 'not_ready', capability: result.error.path, code: 'NOT_READY', detail: result.error.message }
    : { status: 'error', error: result.error };
};

const notReady = (capability: string): ContextCommandResult => ({
  status: 'not_ready',
  capability,
  code: 'NOT_READY',
  detail: `${capability} is not implemented in foundation; no provider success is simulated`,
});

export const makeContextCommands = (ports: ContextCommandPorts) => ({
  handle: (call: ContextCommandCall): Effect.Effect<ContextCommandResult> =>
    Effect.gen(function* () {
      switch (call.name) {
        case 'context_expand': {
          // Retained only for explicit host-side legacy artifact access; the
          // native agent Gateway does not register context_expand as a tool.
          // Qdrant no longer issues new UUID file-artifact handles.
          const input = decode(ExpandInput, call.arguments);
          if (isErr(input)) return responseError(input);
          const range = yield* ports.artifacts.readRange(input.value.handle, input.value.cursor, input.value.max_bytes);
          if (isErr(range)) return responseError(range);
          const format = input.value.format ?? 'base64';
          let content: Readonly<Record<string, unknown>>;
          let nextCursor = range.value.nextCursor;
          if (format === 'utf8') {
            // Byte pagination can split a multibyte code point. Return the
            // largest valid exact UTF-8 prefix inside the requested byte cap;
            // its next cursor is the true consumed byte offset. Do not replace
            // invalid bytes or skip any part of the original source.
            let decoded: string | undefined;
            const bytes = range.value.bytes;
            for (let trim = 0; trim <= Math.min(3, bytes.length - 1); trim += 1) {
              try {
                const prefix = bytes.subarray(0, bytes.length - trim);
                decoded = new TextDecoder('utf-8', { fatal: true }).decode(prefix);
                nextCursor = range.value.offset + prefix.length < range.value.totalBytes
                  ? String(range.value.offset + prefix.length)
                  : undefined;
                break;
              } catch { /* may end inside a UTF-8 code point */ }
            }
            if (decoded === undefined) {
              return responseError(err(domainError(
                'INVALID_INPUT', 'format',
                'byte range is invalid UTF-8 or too short to contain one full code point; use max_bytes >= 4 or base64',
              )));
            }
            content = { encoding: 'utf8', content_utf8: decoded };
          } else {
            content = { encoding: 'base64', content_base64: Buffer.from(range.value.bytes).toString('base64') };
          }
          return {
            status: 'ok',
            result: {
              ...content,
              digest: range.value.digest,
              offset: range.value.offset,
              total_bytes: range.value.totalBytes,
              delivery_metrics: {
                expanded_bytes: range.value.bytes.byteLength,
                total_bytes: range.value.totalBytes,
              },
              ...(nextCursor === undefined ? {} : { next_cursor: nextCursor }),
            },
          };
        }
        case 'workspace_status': {
          const input = decode(WorkspaceStatusInput, call.arguments);
          if (isErr(input)) return responseError(input);
          const workspaceId = workspaceIdFrom(input.value.workspace_id);
          if (isErr(workspaceId)) return responseError(workspaceId);
          const workspace = yield* ports.store.get(workspaceId.value);
          if (isErr(workspace)) return responseError(workspace);
          const capabilities = ports.readiness?.() ?? {
            unified_context: {
              state: 'disabled' as const,
              reason: 'native_agent_owned',
            },
            project_memory: {
              state: ports.memory === undefined ? 'not_ready' as const : 'ready' as const,
              reason: ports.memory === undefined ? 'provider_not_configured' : 'provider_injected',
            },
          };
          const contextStatus = capabilities.unified_context?.state ?? 'not_ready';
          return {
            status: 'ok',
            result: {
              workspace_id: workspace.value.workspaceId,
              observation_epoch: workspace.value.observationEpoch,
              index_status: contextStatus,
              capabilities,
              freshness: workspace.value.lastObservation === undefined ? 'unknown' : 'observed',
              git_status: workspace.value.lastObservation?.gitStatus ?? 'unknown',
            },
          };
        }
        case 'memory_search': {
          const input = decode(MemoryInput, call.arguments);
          if (isErr(input)) return responseError(input);
          const workspaceId = workspaceIdFrom(input.value.workspace_id);
          if (isErr(workspaceId)) return responseError(workspaceId);
          const workspace = yield* ports.store.get(workspaceId.value);
          if (isErr(workspace)) return responseError(workspace);
          if (ports.memory !== undefined) {
            const asOfMs = input.value.as_of === undefined ? undefined : Date.parse(input.value.as_of);
            if (asOfMs !== undefined && !Number.isFinite(asOfMs)) {
              return responseError(err(domainError('INVALID_INPUT', 'as_of', 'as_of must be an ISO date')));
            }
            const result = yield* ports.memory.search({
              workspaceId: workspaceId.value,
              query: input.value.query,
              ...(asOfMs === undefined ? {} : { asOfMs }),
              includeOriginal: input.value.include_original ?? false,
            });
            if (isErr(result)) return responseError(result);
            return { status: 'ok', result: { ...result.value } };
          }
          return notReady('project_memory');
        }
        default:
          return responseError(err(domainError('INVALID_INPUT', 'tool', 'unknown ACE tool')));
      }
    }),
});

export type { ExpandInputValue, MemoryInputValue, WorkspaceStatusInputValue };
