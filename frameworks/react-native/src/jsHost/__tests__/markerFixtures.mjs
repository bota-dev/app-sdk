import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const hash = b => [...createHash('sha256').update(b).digest()];

export function markerDocument(kind, length, requestId) {
  const bytes = Buffer.alloc(length, 7);
  bytes.write('BOTAMRK1');
  bytes.writeUInt16LE(1, 8);
  bytes.writeUInt16LE(kind, 10);
  bytes.writeUInt32LE(length, 12);
  bytes.writeUInt32LE(requestId, 16);
  return bytes;
}

export function markerFrames(prepared, documents) {
  return documents.flatMap((document, index) => {
    const frames = [];
    for (let offset = 0; offset < document.length; offset += 122) {
      const part = document.subarray(offset, offset + 122);
      const frame = Buffer.alloc(60 + part.length);
      prepared.copy(frame, 0, 0, 12);
      frame[0] = 0x4a;
      frame.writeUInt32LE(index, 12);
      frame.writeUInt32LE(documents.length, 16);
      frame.writeUInt16LE(offset, 20);
      frame.writeUInt16LE(document.length, 22);
      frame.writeUInt16LE(part.length, 24);
      frame.set(hash(document), 28);
      frame.set(part, 60);
      frames.push(frame);
    }
    return frames;
  });
}

export const markerDocs = [markerDocument(2, 200, 1), markerDocument(3, 402, 2), markerDocument(3, 218, 3)];

export function markerFiles(port, calls, scenario) {
  const files = new Map();
  const lookup = handle => files.get(handle.id) ?? Buffer.alloc(0);
  const marker = {
    async metadata(handle) { return { durableUnits: String(lookup(handle).length) }; },
    async read(handle, offset, count) {
      const data = lookup(handle).subarray(Number(offset), Number(offset) + count);
      if (data.length) calls.push('marker-readback');
      const value = Uint8Array.from(data);
      if (data.length && scenario === 'bad readback') value[0] ^= 1;
      return value;
    },
    async append(handle, offset, bytes) {
      assert.equal(offset, '0');
      assert.ok(!files.has(handle.id));
      files.set(handle.id, Buffer.from(bytes));
      return { durableUnits: String(bytes.length) };
    },
    async flush() { calls.push('marker-flush'); },
    async remove(handle) {
      assert.ok(files.delete(handle.id));
      calls.push('marker-remove');
    },
  };
  for (const method of Object.keys(marker)) {
    const original = port[method];
    port[method] = (handle, ...args) => handle.id.includes('/marker/')
      ? marker[method](handle, ...args) : original(handle, ...args);
  }
  return files;
}
