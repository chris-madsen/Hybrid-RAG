import assert from 'node:assert/strict';
import test from 'node:test';
import { exactUtf8ByteRange, sourceRangeFromByteOffsets } from '../src/domain/utf8-range.js';

test('UTF-8 byte offsets use exact one-based columns across CRLF, Unicode and EOF', () => {
  const source = Buffer.from('αβ\r\nthird😀line\nlast');
  const b = (value: string): number => Buffer.byteLength(value);
  assert.deepEqual(sourceRangeFromByteOffsets(source, 0, b('αβ')), {
    startLine: 1, startColumn: 1, endLine: 1, endColumn: 5,
  });
  assert.deepEqual(sourceRangeFromByteOffsets(source, b('αβ\r\n'), b('αβ\r\nthird😀')), {
    startLine: 2, startColumn: 1, endLine: 2, endColumn: b('third😀') + 1,
  });
  assert.deepEqual(sourceRangeFromByteOffsets(source, b('αβ\r\nthird😀line\n'), source.length), {
    startLine: 3, startColumn: 1, endLine: 3, endColumn: 5,
  });
  assert.equal(sourceRangeFromByteOffsets(source, -1, 2), undefined);
  assert.equal(sourceRangeFromByteOffsets(source, 2, 2), undefined);
  assert.equal(sourceRangeFromByteOffsets(source, 0, source.length + 1), undefined);
});

test('many large-file symbol offsets preserve exact line identity', () => {
  const line = 'export const value = 1;\n';
  const lines = 2000;
  const bytes = Buffer.from(line.repeat(lines));
  for (let index = 0; index < lines; index += 47) {
    const start = index * Buffer.byteLength(line);
    const range = sourceRangeFromByteOffsets(bytes, start, start + Buffer.byteLength('export'));
    assert.deepEqual(range, {
      startLine: index + 1, startColumn: 1, endLine: index + 1, endColumn: 7,
    });
  }
});


test('absolute byte ranges reject split codepoints and positions inside CRLF', () => {
  const source = Buffer.from('é\r\n😀\r\n');
  assert.equal(sourceRangeFromByteOffsets(source, 1, 2), undefined);
  assert.equal(sourceRangeFromByteOffsets(source, 0, 1), undefined);
  assert.equal(sourceRangeFromByteOffsets(source, 0, 3), undefined);
  assert.equal(sourceRangeFromByteOffsets(source, 3, 4), undefined);
  assert.equal(sourceRangeFromByteOffsets(source, 4, 5), undefined);
  const range = sourceRangeFromByteOffsets(source, 2, 4);
  assert.ok(range);
  assert.deepEqual(exactUtf8ByteRange(source, range), { offset: 2, length: 2 });
});
