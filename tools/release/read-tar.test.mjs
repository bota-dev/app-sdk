import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import { Header } from 'tar';

import { readTarGz } from './read-tar.mjs';

const limits = { maxMetaEntrySize: 1024, maxDecompressionRatio: 1000, maxOutputBytes: 1024 * 1024 };
const END = Buffer.alloc(1024);

function entry({ path, type = 'File', body = '' }) {
  const contents = Buffer.from(body);
  const header = Buffer.alloc(512);
  new Header({ path, type, size: contents.length, mode: 0o644, mtime: new Date(0) }).encode(header);
  return Buffer.concat([header, contents, Buffer.alloc((512 - (contents.length % 512)) % 512)]);
}
const readAll = (contents, options) => [...readTarGz(contents, options)];
const archive = (...parts) => gzipSync(Buffer.concat(parts));

test('returns every entry in order with its body', () => {
  const entries = readAll(archive(
    entry({ path: 'a.txt', body: 'first' }), entry({ path: 'empty.txt' }), entry({ path: 'dir', type: 'Directory' }), END,
  ), limits);
  assert.deepEqual(entries.map(({ path, type, size, body }) => [path, type, size, body.toString()]), [
    ['a.txt', 'File', 5, 'first'], ['empty.txt', 'File', 0, ''], ['dir', 'Directory', 0, ''],
  ]);
});

test('refuses entries hidden after a single end block', () => {
  assert.throws(() => readAll(archive(
    entry({ path: 'a.txt', body: 'first' }), Buffer.alloc(512), entry({ path: 'hidden.txt', body: 'x' }), END,
  ), limits), /data after the end of the tar archive/);
});

test('refuses output beyond the size and ratio limits', () => {
  const zeros = archive(entry({ path: 'zeros.bin', body: Buffer.alloc(64 * 1024) }), END);
  assert.throws(() => readAll(zeros, { ...limits, maxOutputBytes: 1024 }), RangeError);
  assert.throws(() => readAll(zeros, { ...limits, maxDecompressionRatio: 2 }), /expands more than 2 times/);
});

test('refuses truncated entries and corrupt headers', () => {
  const file = entry({ path: 'a.txt', body: 'x'.repeat(600) });
  assert.throws(() => readAll(archive(file.subarray(0, 1024)), limits), /Truncated input/);
  const corrupt = Buffer.from(file);
  corrupt[0] ^= 1;
  assert.throws(() => readAll(archive(corrupt, END), limits), /checksum failure/);
});

test('refuses metadata headers only when asked, including one with no entry after it', () => {
  const longName = entry({ path: '././@LongLink', type: 'NextFileHasLongPath', body: 'renamed.txt\0' });
  const file = entry({ path: 'a.txt', body: 'first' });
  assert.equal(readAll(archive(longName, file, END), limits)[0].path, 'renamed.txt');
  for (const parts of [[longName, file, END], [file, longName, END]]) {
    assert.throws(() => readAll(archive(...parts), { ...limits, rejectMetadata: true }), /metadata headers are not allowed/);
  }
});
