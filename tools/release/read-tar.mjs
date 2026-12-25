import { gunzipSync } from 'node:zlib';

import { Header, Parser } from 'tar';

const BLOCK_BYTES = 512;
const METADATA_TYPES = new Set([
  'ExtendedHeader',
  'OldExtendedHeader',
  'GlobalExtendedHeader',
  'NextFileHasLongPath',
  'NextFileHasLongLinkpath',
]);

/**
 * Yields every entry of a gzip-compressed tar archive that is already in memory, in order and with its body.
 * Entries of every type are yielded, so the caller decides which types it accepts. Read it to the end: it
 * throws on a damaged archive, on output beyond either limit, and on data after the end marker, which another
 * tar program could read as further entries.
 */
export function* readTarGz(archive, {
  maxMetaEntrySize, maxDecompressionRatio, maxOutputBytes, rejectMetadata = false,
}) {
  const contents = gunzipSync(archive, { maxOutputLength: maxOutputBytes });
  if (rejectMetadata) assertNoMetadata(contents, maxMetaEntrySize);

  const parser = new Parser({ strict: true, maxMetaEntrySize });
  parser.push(contents);
  parser.end();
  let entry;
  let chunks;
  let ended = false;
  for (let event = parser.next(); event; event = parser.next()) {
    if (event.type === 'entry') {
      const { path, type, size, linkpath, ignore } = event.entry;
      entry = { path, type, size, linkpath, body: Buffer.alloc(0) };
      chunks = [];
      // The parser gives no body and no end event for a type it does not know.
      if (ignore) yield entry;
    } else if (event.type === 'body') {
      chunks.push(event.data);
    } else if (event.type === 'entryEnd') {
      entry.body = Buffer.concat(chunks);
      yield entry;
    } else {
      ended = true;
    }
  }
  if (!ended) throw new Error('truncated tar archive');
  if (contents.length > archive.length * maxDecompressionRatio) {
    throw new Error(`archive expands more than ${maxDecompressionRatio} times`);
  }
  if (contents.subarray(parser.offset).some((byte) => byte !== 0)) {
    throw new Error('data after the end of the tar archive');
  }
}

// The parser applies PAX and GNU headers without reporting them, so look for them in the header blocks.
function assertNoMetadata(contents, maxMetaEntrySize) {
  for (let offset = 0; offset + BLOCK_BYTES <= contents.length;) {
    const header = new Header(contents, offset);
    if (header.nullBlock || !header.cksumValid || header.size === undefined) return;
    if (METADATA_TYPES.has(header.type)) {
      throw new Error(header.size > maxMetaEntrySize
        ? `ignored archive entries are not allowed: ${header.type} ${header.path}`
        : 'archive metadata headers are not allowed');
    }
    offset += BLOCK_BYTES + Math.ceil(header.size / BLOCK_BYTES) * BLOCK_BYTES;
  }
}
