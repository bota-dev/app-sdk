import assert from 'node:assert/strict';
import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { generate } from '../protocol/vectors/local-mode-v1/generate.mjs';

const read = name => JSON.parse(readFileSync(new URL('../protocol/' + name, import.meta.url)));
const fixture = read('vectors/local-mode-v1/vectors.json');
const profile = read('manifest/local-mode-v1-interop.json');
const hex = value => Buffer.from(value, 'hex');

test('the pinned factory proof and both complete RC1 sessions reproduce offline', () => {
  assert.deepEqual(generate(), fixture);
  assert.equal(fixture.revision, profile.revision);
  assert.equal(fixture.bind.longPresses.length, 4);
  assert.equal(new Set(fixture.bind.longPresses).size, 2);
  assert.notEqual(fixture.firstAuth.r, fixture.reconnect.r);
  assert.equal(fixture.failures.authRejected.frame.wire, profile.examples.finishFailure);
});

test('all control writes and indications reassemble byte for byte at MTU 23', () => {
  for (const frame of Object.values(fixture.frames)) {
    const parts = frame.fragments.map(hex);
    const wire = hex(frame.wire);
    let offset = 0;
    for (const part of parts) {
      assert.ok(part.length > 4 && part.length <= 20);
      assert.equal(part.readUInt16LE(), offset);
      assert.equal(part.readUInt16LE(2), wire.length);
      offset += part.length - 4;
    }
    assert.deepEqual(Buffer.concat(parts.map(part => part.subarray(4))), wire);
  }
});

test('protected frames decrypt in sequence with fresh per-direction keys', () => {
  for (const flow of ['firstAuth', 'reconnect']) {
    const auth = fixture[flow];
    const next = { c2d: 0n, d2c: 0n };
    for (const name of auth.flow) {
      const frame = fixture.frames[name];
      if (frame.plaintext === undefined) continue;
      const bytes = hex(frame.wire);
      const header = bytes.subarray(0, 14);
      assert.equal(header[0], 1);
      assert.equal(header.readBigUInt64LE(2), next[frame.direction]++);
      const length = header.readUInt32LE(10);
      assert.equal(bytes.length, length + 30);
      const nonce = Buffer.concat([Buffer.alloc(4), header.subarray(2, 10)]);
      const cipher = createDecipheriv('chacha20-poly1305', hex(auth[frame.direction]), nonce, { authTagLength: 16 });
      cipher.setAAD(Buffer.concat([hex(auth.r), header]), { plaintextLength: length });
      cipher.setAuthTag(bytes.subarray(-16));
      assert.deepEqual(Buffer.concat([cipher.update(bytes.subarray(14, -16)), cipher.final()]), hex(frame.plaintext));
    }
    assert.deepEqual(next, flow === 'firstAuth' ? { c2d: 1n, d2c: 2n } : { c2d: 2n, d2c: 5n });
  }
});
