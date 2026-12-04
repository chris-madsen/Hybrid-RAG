import type {
  BundleId,
  ContextBundle,
  ContextDeliveryMetrics,
  EvidenceId,
  EvidenceReceiptId,
  RetrievalEvidence,
} from './retrieval.js';
import { sha256 } from './retrieval-benchmark.js';

/**
 * User-visible retrieval intent is a delivery choice, not a different trust
 * level: source verification/coverage happen BEFORE projection.
 *
 * "locate" is a navigation-first response. "inspect" returns complete
 * verified snippets. The Native Responses route has NO model-callable expansion
 * command; without a reachable reader no source body may be silently dropped
 * in favor of an unresolvable handle.
 */
export type ContextDeliveryIntent = 'locate' | 'inspect';

export const resolveDeliveryIntent = (intent: string | undefined): ContextDeliveryIntent =>
  intent === 'inspect' || intent === 'full' || intent === 'implementation' ? 'inspect' : 'locate';

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).byteLength;

const evidenceContentBytes = (evidence: readonly RetrievalEvidence[]): number =>
  evidence.reduce((total, item) => total + utf8Bytes(item.content), 0);

const uniqueEvidenceContentBytes = (evidence: readonly RetrievalEvidence[]): number => {
  const uniqueContent = new Set<string>();
  let total = 0;
  for (const item of evidence) {
    if (item.content.length === 0 || uniqueContent.has(item.content)) continue;
    uniqueContent.add(item.content);
    total += utf8Bytes(item.content);
  }
  return total;
};

interface DeliveryMetricStages {
  readonly initialEvidence?: readonly RetrievalEvidence[];
  readonly projectedEvidence?: readonly RetrievalEvidence[];
}

export const deliveryMetricsFor = (
  bundle: Omit<ContextBundle, 'deliveryMetrics'>,
  stages: DeliveryMetricStages = {},
): ContextDeliveryMetrics => {
  const initialEvidence = stages.initialEvidence ?? bundle.evidence;
  const projectedEvidence = stages.projectedEvidence ?? bundle.evidence;
  const initialEvidenceBytes = evidenceContentBytes(initialEvidence);
  const projectedEvidenceBytes = evidenceContentBytes(projectedEvidence);
  const newContextBytes = evidenceContentBytes(bundle.evidence);
  const reusedContextBytes = bundle.evidence.reduce((total, item) => total + (item.reusedContentBytes ?? 0), 0);
  const uniqueContentBytes = uniqueEvidenceContentBytes(projectedEvidence);
  const expansionBytesAvailable = bundle.evidence.reduce(
    (total, item) => total + (item.expansionTotalBytes ?? 0),
    0,
  );
  const expansionHandleCount = bundle.evidence.filter((item) => item.expansionHandle !== undefined).length;
  const structuredContentBytes = utf8Bytes(JSON.stringify(bundle));
  return {
    initialEvidenceBytes,
    structuredContentBytes,
    uniqueContentBytes,
    duplicateContentBytes: Math.max(0, projectedEvidenceBytes - uniqueContentBytes),
    projectionBytesAvoided: Math.max(0, initialEvidenceBytes - projectedEvidenceBytes),
    newContextBytes,
    reusedContextBytes,
    duplicateContextBytesAvoided: reusedContextBytes,
    uniqueEvidenceCount: new Set(bundle.evidence.map((item) => item.evidenceId)).size,
    expansionBytesAvailable,
    expansionHandleCount,
  };
};

/** A structural declaration rather than arbitrary substring truncation. */
const declarationLine = (content: string): string =>
  (() => {
    const firstLine = content.split(/\r?\n/u).find((line) => line.trim().length > 0)?.trim() ?? '';
    // A minified one-line body has no useful declaration boundary. Expose its
    // exact expansion handle, not megabytes of opaque source as a "summary".
    return firstLine.length <= 512 ? firstLine : '';
  })();

const structuralOutline = (item: RetrievalEvidence): string | undefined => {
  const name = item.structuralName?.trim();
  const kind = item.structuralKind;
  if ((name === undefined || name.length === 0) && kind === undefined) return undefined;
  return [
    item.structuralExported === true ? 'exported' : undefined,
    kind ?? 'symbol',
    name,
    item.structuralLanguage === undefined ? undefined : `[${item.structuralLanguage}]`,
  ].filter((value): value is string => value !== undefined && value.length > 0).join(' ');
};

/**
 * Bundle identity v2. Domain separation changes old unversioned FNV IDs,
 * so a client holding an old ID receives the exact bytes again rather than
 * an unverified known-reference claim. Wire value remains 64 hex chars.
 * Receipt-v1 SHA-256 identities are unchanged for existing sources.
 */
const bundleIdentity = (bundle: ContextBundle, receiptScope: string | undefined): BundleId =>
  sha256('ace-bundle-v2\0' + JSON.stringify({
    // Whole-bundle reuse is strictly caller scoped. An equal-looking
    // citation in another workspace/session is not proof of prior delivery.
    receiptScope: receiptScope?.trim() ?? null,
    query: bundle.query,
    evidence: bundle.evidence.map((item) => [
      item.evidenceId,
      item.source,
      item.citation,
      item.sourceDigest ?? null,
      item.sourceRevision ?? null,
      item.content,
      item.freshness,
      item.proofClass,
      item.contentDelivery ?? null,
      item.conflictKey ?? null,
      item.conflictValue ?? null,
      item.structuralKind ?? null,
      item.structuralName ?? null,
    ]),
    warnings: [...bundle.warnings].sort(),
    partialSources: [...bundle.partialSources].sort(),
    sourcePlan: bundle.sourcePlan ?? null,
    sourceCoverage: bundle.sourceCoverage ?? null,
    indexCoverage: bundle.indexCoverage ?? null,
    conflicts: bundle.conflicts ?? null,
    complete: bundle.complete,
  })) as BundleId;

export interface ContextReceiptInput {
  readonly knownEvidenceIds?: readonly string[];
  readonly knownBundleId?: string;
  /** Exact visible text in this native request, never inferred host history. */
  readonly visibleNativeInputText?: readonly string[];
  /** Native terminal schema is present; actual source access still belongs to the host. */
  readonly nativeSourceReaderAdvertised?: boolean;
  /** Internal caller scope (workspace and session for transforms); never serialized into the Gateway response. */
  readonly receiptScope?: string;
}

const freshnessWeight = (value: RetrievalEvidence['freshness']): number => {
  switch (value) {
    case 'current': return 4;
    case 'unknown': return 3;
    case 'stale': return 2;
    case 'changed_during_request': return 1;
  }
};

const proofWeight = (value: RetrievalEvidence['proofClass']): number => {
  switch (value) {
    case 'direct': return 3;
    case 'derived': return 2;
    case 'uncertain': return 1;
  }
};

const dedupeKeyFor = (item: RetrievalEvidence): string | undefined => {
  // A source digest is the verification boundary. Without it, equal-looking
  // snippets may come from different revisions and must remain distinct.
  if (item.source !== 'code' || item.sourceDigest === undefined) return undefined;
  return JSON.stringify([
    item.sourceDigest,
    item.citation,
    item.content,
    item.conflictKey ?? null,
    item.conflictValue ?? null,
  ]);
};

const evidenceAliases = (item: RetrievalEvidence): Set<string> => new Set([
  String(item.evidenceId),
  ...(item.equivalentEvidenceIds ?? []).map(String),
]);

const withEvidenceAliases = (
  item: RetrievalEvidence,
  ...others: readonly RetrievalEvidence[]
): RetrievalEvidence => {
  const aliases = new Set<string>();
  for (const candidate of [item, ...others]) {
    for (const id of evidenceAliases(candidate)) aliases.add(id);
  }
  aliases.delete(String(item.evidenceId));
  return aliases.size === 0
    ? item
    : { ...item, equivalentEvidenceIds: [...aliases].map((id) => id as EvidenceId) };
};

const deliveryProjectionFor = (item: RetrievalEvidence, intent: ContextDeliveryIntent): string => [
  intent,
  item.contentDelivery ?? 'inline',
  item.originalSpanLines ?? '',
].join(':');

const receiptIdFor = (
  item: RetrievalEvidence,
  intent: ContextDeliveryIntent,
  scope: string | undefined,
): EvidenceReceiptId | undefined => {
  if (scope === undefined || scope.trim().length === 0) return undefined;
  const bodyDigest = sha256(item.content);
  const identity = [
    'ace-receipt-v1',
    scope.trim(),
    item.source,
    item.citation,
    item.sourceDigest ?? '',
    item.sourceRevision ?? '',
    bodyDigest,
    deliveryProjectionFor(item, intent),
    item.freshness,
    item.proofClass,
  ].join('\0');
  return `receipt-v1-${sha256(identity)}` as EvidenceReceiptId;
};

/**
 * Only collapse duplicate digest-verified code representations of the same
 * exact span/body. This is intentionally an exact-span rule: nested ranges
 * are not inferred to be redundant because an inner function, claim, or
 * citation can carry independent retrieval value.
 * Cross-source evidence is intentionally preserved even when text matches:
 * independent docs/memory/history provenance is necessary for conflicts and
 * rationale. Input order is the final tie-breaker, preserving retrieval rank.
 */
export const dedupeEvidenceForDelivery = (
  evidence: readonly RetrievalEvidence[],
): readonly RetrievalEvidence[] => {
  const selected: RetrievalEvidence[] = [];
  const codeIndex = new Map<string, number>();
  for (const item of evidence) {
    const key = dedupeKeyFor(item);
    if (key === undefined) {
      selected.push(item);
      continue;
    }
    const priorIndex = codeIndex.get(key);
    if (priorIndex === undefined) {
      codeIndex.set(key, selected.length);
      selected.push(item);
      continue;
    }
    const prior = selected[priorIndex];
    if (prior === undefined) continue;
    const priorWeight = freshnessWeight(prior.freshness) * 10
      + proofWeight(prior.proofClass)
      + (prior.expansionHandle === undefined ? 0 : 1);
    const nextWeight = freshnessWeight(item.freshness) * 10
      + proofWeight(item.proofClass)
      + (item.expansionHandle === undefined ? 0 : 1);
    if (nextWeight > priorWeight) {
      selected[priorIndex] = withEvidenceAliases(item, prior);
    } else {
      selected[priorIndex] = withEvidenceAliases(prior, item);
    }
  }
  return selected;
};

const suppressKnownEvidence = (
  evidence: readonly RetrievalEvidence[],
  knownEvidenceIds: readonly string[],
  receiptMatchesBundle: boolean,
  receiptScope: string | undefined,
): readonly RetrievalEvidence[] => {
  if (!receiptMatchesBundle && (knownEvidenceIds.length === 0 || receiptScope === undefined)) return evidence;
  const known = new Set(knownEvidenceIds);
  return evidence.map((item) => {
    const exactReceiptKnown = receiptScope !== undefined
      && item.receiptId !== undefined
      && known.has(item.receiptId);
    const legacyEvidenceKnown = receiptScope !== undefined && receiptMatchesBundle
      && knownEvidenceIds.length > 0
      && known.has(item.evidenceId);
    const wholeBundleKnown = receiptScope !== undefined
      && receiptMatchesBundle && knownEvidenceIds.length === 0;
    if ((!exactReceiptKnown && !legacyEvidenceKnown && !wholeBundleKnown) || item.content.length === 0) return item;
    return {
      ...item,
      reusedContentBytes: utf8Bytes(item.content),
      content: '',
      contentDelivery: 'known_reference' as const,
    };
  });
};

export const alreadyKnownSourceMarker = '[known source body]';
export const sourceReferenceMarker = '[verified source range; body not included; inspect the cited path/range using your existing source reader if needed]';

const suppressAlreadyVisibleCode = (
  evidence: readonly RetrievalEvidence[],
  visibleNativeInputText: readonly string[],
): readonly RetrievalEvidence[] => {
  if (visibleNativeInputText.length === 0) return evidence;
  return evidence.map((item) => {
    // Retain source identity and independent provenance. Only omit an exact,
    // complete code body from fresh and directly verified source evidence.
    // Fuzzy/semantic matches and concatenated unrelated input items are unsafe.
    if (item.source !== 'code' || item.sourceDigest === undefined
      || item.proofClass !== 'direct' || item.freshness !== 'current'
      || item.content.length === 0 || item.contentDelivery === 'expand' || item.contentDelivery === 'source_reference'
      || utf8Bytes(item.content) <= utf8Bytes(alreadyKnownSourceMarker)
      || !visibleNativeInputText.some((text) => text.includes(item.content))) {
      return item;
    }
    return {
      ...item,
      content: '',
      contentDelivery: 'known_reference' as const,
      reusedContentBytes: utf8Bytes(item.content),
    };
  });
};

export const projectContextForDelivery = (
  bundle: ContextBundle,
  intent: ContextDeliveryIntent,
  receipts: ContextReceiptInput = {},
): ContextBundle => {
  const sourceAwareBundle: ContextBundle = {
    ...bundle,
    evidence: dedupeEvidenceForDelivery(bundle.evidence),
  };
  const initialEvidence = sourceAwareBundle.evidence;
  const projected = intent === 'inspect'
    ? sourceAwareBundle
    : (() => {
      let inlinedCode = 0;
      const evidence: RetrievalEvidence[] = sourceAwareBundle.evidence.map((item) => {
        if (item.source !== 'code') return item;
        const nativeReference = receipts.nativeSourceReaderAdvertised === true
          && item.expansionHandle === undefined && item.sourceDigest !== undefined
          && item.freshness === 'current' && item.proofClass === 'direct';
        if (item.expansionHandle === undefined && !nativeReference) return item;
        inlinedCode += 1;

        // Inline the top two ranked symbol bodies when short enough to be a
        // convenient review unit. For a long symbol, return its declaration and
        // an explicit full-original handle rather than silently slicing source.
        const lines = item.content.split(/\r?\n/u);
        const fullInline = inlinedCode <= 2 && lines.length <= 40 && item.content.length <= 2_048;
        if (fullInline) return item;
        if (nativeReference) {
          // An already-visible exact body is handled by the receipt suppression
          // below, rather than relabeling it as a new navigation reference.
          if (receipts.visibleNativeInputText?.some((text) => text.includes(item.content))) return item;
          return {
            ...item,
            content: structuralOutline(item) ?? '',
            contentDelivery: 'source_reference' as const,
            originalSpanLines: lines.length,
          };
        }
        return {
          ...item,
          content: structuralOutline(item) ?? declarationLine(item.content),
          contentDelivery: 'expand' as const,
          originalSpanLines: lines.length,
        };
      });
      return { ...sourceAwareBundle, evidence };
    })();

  // Recompute from the projected evidence instead of trusting an upstream
  // optional id: a caller may reuse a ContextBundle object after source bytes
  // or delivery projection changed.
  const bundleId = bundleIdentity(projected, receipts.receiptScope);
  const knownEvidenceIds = receipts.knownEvidenceIds ?? [];
  const receiptEvidence = projected.evidence.map((item) => {
    const receiptId = receiptIdFor(item, intent, receipts.receiptScope);
    return {
      ...item,
      ...(receiptId === undefined ? {} : { receiptId }),
    };
  });
  const evidence = suppressAlreadyVisibleCode(suppressKnownEvidence(
    receiptEvidence,
    knownEvidenceIds,
    receipts.knownBundleId !== undefined && receipts.knownBundleId === bundleId,
    receipts.receiptScope,
  ), receipts.visibleNativeInputText ?? []);
  const delivered: ContextBundle = {
    ...projected,
    bundleId,
    evidence,
    ...(receipts.knownBundleId === undefined || receipts.knownBundleId.trim().length === 0
      ? {}
      : { supersedesBundleId: receipts.knownBundleId.trim() as BundleId }),
  };
  return {
    ...delivered,
    deliveryMetrics: deliveryMetricsFor(delivered, {
      initialEvidence,
      projectedEvidence: projected.evidence,
    }),
  };
};

type ContextCarrier = Readonly<Record<string, unknown>>;

export const contextTransportText = (bundle: ContextCarrier): string => {
  const evidence = Array.isArray(bundle.evidence) ? bundle.evidence : [];
  const sources = evidence.flatMap((value): string[] => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
    const item = value as Record<string, unknown>;
    if (typeof item.citation !== 'string') return [];
    const mode = item.contentDelivery === 'expand'
      ? ' [exact body requires a separately authorized host source reader]'
      : item.contentDelivery === 'known_reference'
        ? ' [body already visible in native input or covered by an exact receipt]'
        : item.contentDelivery === 'source_reference'
          ? ' [verified range; body not delivered]'
          : '';
    // The actual verified snippet belongs in structuredContent; the source
    // map must not advertise a retired model-invoked expansion tool.
    return [`- ${item.citation}${mode}`];
  });
  const warnings = Array.isArray(bundle.warnings) ? bundle.warnings : [];
  return [
    `ACE source map: ${evidence.length} cited items, complete=${bundle.complete === true}.`,
    ...sources,
    ...(warnings.length === 0 ? [] : [`Warnings: ${warnings.map(String).join('; ')}`]),
    'Use structuredContent for verified snippets; for additional source use authorized native host file access and reverify the cited path and source digest. No model-invoked ACE expansion tool is installed.',
  ].join('\n');
};
