import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceRangeFromByteOffsets } from '../src/domain/utf8-range.js';
import { decodeStrictSourceText } from '../src/domain/source-text.js';

test('strict source decoder accepts valid Unicode without replacement', () => {
  const bytes = Buffer.from('export const привет = "данные";\n', 'utf8');
  const decoded = decodeStrictSourceText(bytes);
  assert.equal(decoded._tag, 'Ok');
  if (decoded._tag === 'Ok') assert.equal(decoded.text, 'export const привет = "данные";\n');
});

test('strict source decoder rejects malformed UTF-8 and binary control bytes', () => {
  const malformed = decodeStrictSourceText(new Uint8Array([0x65, 0x78, 0x70, 0xc3, 0x28]));
  assert.deepEqual(malformed, { _tag: 'Err', kind: 'invalid_utf8' });

  const binary = decodeStrictSourceText(new Uint8Array([0x65, 0x78, 0x70, 0x00, 0x6f, 0x72, 0x74]));
  assert.deepEqual(binary, { _tag: 'Err', kind: 'binary_source' });
});

test('structural byte offsets produce byte-accurate indexed ranges at Unicode boundaries', () => {
  const source = Buffer.from('export function caféUser(): string { return "ok"; }\n', 'utf8');
  const start = 0;
  const end = source.indexOf(0x0a);
  assert.deepEqual(sourceRangeFromByteOffsets(source, start, end), {
    startLine: 1,
    startColumn: 1,
    endLine: 1,
    endColumn: end + 1,
  });
});

