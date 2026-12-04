export interface Utf8ByteRange {
  readonly startLine: number;
  readonly endLine: number;
  /** One-based UTF-8 byte columns; endColumn is exclusive. */
  readonly startColumn?: number;
  readonly endColumn?: number;
}

interface LineBounds {
  readonly start: number;
  /** Exclusive content end; CR/LF terminators are not part of the line. */
  readonly end: number;
}

const validPoint = (value: number | undefined): value is number =>
  value !== undefined && Number.isSafeInteger(value) && value >= 1;

const lineBounds = (bytes: Uint8Array, line: number): LineBounds | undefined => {
  if (!Number.isSafeInteger(line) || line < 1) return undefined;
  let currentLine = 1;
  let start = 0;
  for (let offset = 0; offset < bytes.length; offset += 1) {
    if (bytes[offset] !== 0x0a) continue;
    const end = offset > start && bytes[offset - 1] === 0x0d ? offset - 1 : offset;
    if (currentLine === line) return { start, end };
    currentLine += 1;
    start = offset + 1;
  }
  return currentLine === line
    ? { start, end: bytes.length > start && bytes[bytes.length - 1] === 0x0d ? bytes.length - 1 : bytes.length }
    : undefined;
};

/** Resolve a validated one-based UTF-8 byte range against authoritative bytes. */
export const exactUtf8ByteRange = (
  bytes: Uint8Array,
  range: Utf8ByteRange,
): { readonly offset: number; readonly length: number } | undefined => {
  if (range.startLine > range.endLine || !validPoint(range.startColumn) || !validPoint(range.endColumn)) return undefined;
  const startLine = lineBounds(bytes, range.startLine);
  const endLine = lineBounds(bytes, range.endLine);
  if (startLine === undefined || endLine === undefined) return undefined;
  const from = startLine.start + (range.startColumn - 1);
  const until = endLine.start + (range.endColumn - 1);
  if (from < startLine.start || from >= startLine.end || until < endLine.start || until > endLine.end || until <= from) {
    return undefined;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(from, until));
  } catch {
    return undefined;
  }
  return { offset: from, length: until - from };
};

/** Convert a UTF-8 byte column to the one-based UTF-16 column expected by LSP. */
export const utf16ColumnAtUtf8Byte = (
  bytes: Uint8Array,
  line: number,
  byteColumn: number,
): number | undefined => {
  if (!validPoint(byteColumn)) return undefined;
  const bounds = lineBounds(bytes, line);
  if (bounds === undefined) return undefined;
  const target = bounds.start + byteColumn - 1;
  if (target < bounds.start || target > bounds.end) return undefined;
  try {
    const prefix = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(bounds.start, target));
    return prefix.length + 1;
  } catch {
    return undefined;
  }
};

export const exactUtf8Span = (
  bytes: Uint8Array,
  range: Utf8ByteRange,
): string | undefined => {
  const resolved = exactUtf8ByteRange(bytes, range);
  return resolved === undefined
    ? undefined
    : new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(resolved.offset, resolved.offset + resolved.length));
};

/**
 * Interpret freeze-spec columns as one-based UTF-8 *byte* offsets.
 * Optional startColumn means start of the first line; optional endColumn
 * means the exclusive end of the final line's content (without CR/LF).
 * Supports multi-line selections starting from an empty line.
 */
export const exactUtf8SourceSpan = (
  bytes: Uint8Array,
  range: Utf8ByteRange,
): string | undefined => {
  const first = lineBounds(bytes, range.startLine);
  const last = lineBounds(bytes, range.endLine);
  if (first === undefined || last === undefined || range.startLine > range.endLine) return undefined;
  const startColumn = range.startColumn ?? 1;
  const endColumn = range.endColumn ?? last.end - last.start + 1;
  if (!validPoint(startColumn) || !validPoint(endColumn)) return undefined;
  const from = first.start + startColumn - 1;
  const to = last.start + endColumn - 1;
  if (from < first.start || from > first.end || to < last.start || to > last.end || to <= from) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(from, to));
  } catch {
    return undefined;
  }
};

const sourceLineStarts = (source: Uint8Array): readonly number[] => {
  const starts = [0];
  for (let offset = 0; offset < source.byteLength; offset += 1) {
    if (source[offset] === 10) starts.push(offset + 1);
  }
  return starts;
};

const sourceRangeWithLineStarts = (
  lineStarts: readonly number[], sourceBytes: number,
  startOffset: number, endOffset: number,
): Utf8ByteRange | undefined => {
  if (!Number.isSafeInteger(startOffset) || !Number.isSafeInteger(endOffset)
    || startOffset < 0 || endOffset <= startOffset || endOffset > sourceBytes) return undefined;
  const lineForOffset = (offset: number): number => {
    let low = 0;
    let high = lineStarts.length;
    while (low < high) {
      const mid = low + Math.floor((high - low) / 2);
      if ((lineStarts[mid] ?? Number.POSITIVE_INFINITY) <= offset) low = mid + 1;
      else high = mid;
    }
    return low; // one-based line index; EOF after a trailing LF starts its own line
  };
  const startLine = lineForOffset(startOffset);
  const endLine = lineForOffset(endOffset);
  const startLineOffset = lineStarts[startLine - 1];
  const endLineOffset = lineStarts[endLine - 1];
  if (startLineOffset === undefined || endLineOffset === undefined) return undefined;
  return {
    startLine,
    startColumn: startOffset - startLineOffset + 1,
    endLine,
    endColumn: endOffset - endLineOffset + 1,
  };
};

/** Convert an authoritative absolute UTF-8 byte range to the source range. */
export const sourceRangeFromByteOffsets = (
  source: Uint8Array, startOffset: number, endOffset: number,
): Utf8ByteRange | undefined =>
  sourceRangeWithLineStarts(sourceLineStarts(source), source.byteLength, startOffset, endOffset);

