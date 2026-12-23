import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadSource } from '../src/jsHost/__tests__/loadSource.mjs';
const { BenchReceiver } = loadSource('../../test/bench/bleBenchmark.ts');
const digest = (b) => createHash('sha256').update(b).digest();
function device(size = 481, w = 16, loss = '') {
  const bytes = Buffer.alloc(size * (w + 1) + 5);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (31 * i + 17) % 256;
  const frame = (op, n) => {
    let b = Buffer.alloc(n);
    b[0] = op;
    b[1] = 2;
    b.writeBigUInt64LE(123n, 4);
    return b;
  };
  function data(i) {
    const off = (i - 1) * size,
      z = bytes.subarray(off, off + size),
      b = frame(65, 28 + z.length);
    b.writeUInt32LE(i, 12);
    b.writeBigUInt64LE(BigInt(off), 16);
    b.writeUInt16LE(z.length, 24);
    z.copy(b, 28);
    return b;
  }
  function end(i) {
    const a = i * w + 1,
      z = i === 0 ? w : w + 2,
      k = Math.min(bytes.length, z * size),
      b = frame(66, 68);
    b.writeUInt32LE(i, 12);
    b.writeUInt32LE(a, 16);
    b.writeUInt32LE(z, 20);
    b.writeBigUInt64LE(BigInt(k), 24);
    digest(bytes.subarray(0, k)).copy(b, 32);
    b.writeUInt32LE(i + 1, 64);
    return b;
  }
  let disk = Buffer.alloc(0),
    journal = '',
    commits = 0;
  const proof = () => ({ durableUnits: String(disk.length), sha256: digest(disk).toString('hex') });
  const io = {
    append: async (o, b) => {
      assert.equal(String(disk.length), o);
      assert.ok(b instanceof Uint8Array);
      disk = Buffer.concat([disk, Buffer.from(b)]);
      return loss === 'hash' ? { ...proof(), sha256: '00'.repeat(32) } : proof();
    },
    inspect: async () => proof(),
    saveAndReadBack: async (s) => {
      if (loss === 'full') throw Error('disk full');
      journal = s;
      commits++;
      return loss === 'readback' ? 'wrong' : journal;
    },
  };
  const input = {
    id: 123,
    payload: size,
    window: w,
    length: bytes.length,
    hash: digest(bytes).toString('hex'),
  };
  return { data, end, io, input, commits: () => commits, disk: () => disk, bytes };
}
for (const size of [216, 467, 481])
  for (const w of [16, 32, 64])
    test('D round-trip and short tail ' + size + ' / ' + w, async () => {
      const d = device(size, w),
        r = new BenchReceiver('D', d.input, d.io, () => performance.now());
      try {
        await r.start();
        for (let i = 1; i <= w; i++) assert.equal(await r.push(d.data(i)), null);
        assert.equal(d.commits(), 0);
        let a = await r.push(d.end(0));
        assert.equal(a.frame[0], 33);
        assert.equal(d.commits(), 1);
        assert.equal(a.offset, w * size);
        for (let i = w + 1; i <= w + 2; i++) await r.push(d.data(i));
        a = await r.push(d.end(1));
        assert.equal(a.offset, d.bytes.length);
        assert.equal(d.commits(), 2);
        assert.equal(r.stats.read().binaryWindowBytes.sum, d.bytes.length);
        await r.verify();
        assert.deepEqual(d.disk(), d.bytes);
      } finally {
        r.close();
      }
    });
for (const f of ['hash', 'full', 'readback', 'identity', 'end'])
  test('No ACK on ' + f, async () => {
    const d = device(481, 16, f),
      r = new BenchReceiver('D', d.input, d.io, () => performance.now());
    try {
      await r.start();
      if (f === 'identity') {
        let b = d.data(1);
        b[4]++;
        await assert.rejects(r.push(b));
        return;
      }
      for (let i = 1; i <= 16; i++) await r.push(d.data(i));
      let b = d.end(0);
      if (f === 'end') b[34]++;
      await assert.rejects(r.push(b));
    } finally {
      r.close();
    }
  });
test('D missing sequence repair retains previous revision', async () => {
  const d = device(),
    r = new BenchReceiver('D', d.input, d.io, () => performance.now());
  try {
    await r.start();
    for (let i = 1; i <= 16; i++) if (i !== 5) await r.push(d.data(i));
    const repair = await r.push(d.end(0));
    assert.ok(repair.repair);
    assert.equal(d.commits(), 0);
    await r.push(d.data(5));
    const good = await r.push(d.end(0));
    assert.equal(good.offset, 481 * 16);
    assert.equal(d.commits(), 1);
  } finally {
    r.close();
  }
});
test('cannot run D with simulated proof', () => {
  assert.throws(() => new BenchReceiver('D', device().input, null, () => 0));
});

for (const [what, tweak] of [
  ['version', (b) => b[1]++],
  ['flags', (b) => b[2]++],
  ['reserved', (b) => b[26]++],
  ['offset', (b) => b.writeBigUInt64LE(999999n, 16)],
  ['out-of-window sequence', (b) => b.writeUInt32LE(17, 12)],
  ['length', (b) => b[24]--],
  ['zero sequence', (b) => b.writeUInt32LE(0, 12)],
])
  test('Binary DATA rejects ' + what + ' without a checkpoint', async () => {
    const d = device(),
      r = new BenchReceiver('D', d.input, d.io, () => performance.now());
    try {
      await r.start();
      const b = d.data(1);
      tweak(b);
      await assert.rejects(r.push(b));
      assert.equal(d.commits(), 0);
      await assert.rejects(r.push(d.data(1)));
    } finally {
      r.close();
    }
  });
test('Binary DATA accepts repeated bytes but rejects a conflict', async () => {
  const d = device(),
    r = new BenchReceiver('D', d.input, d.io, () => performance.now());
  try {
    await r.start();
    const raw = d.data(1);
    const frame = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    assert.equal(await r.push(frame), null);
    assert.deepEqual(raw, d.data(1));
    assert.equal(await r.push(frame), null);
    raw[30]++;
    await assert.rejects(r.push(frame));
    assert.equal(d.commits(), 0);
  } finally {
    r.close();
  }
});
test('Single JSON control and byte ingress emit identical ACKs and count the intended calls', async () => {
  const d = device();
  let reference;
  for (const mode of ['C2S', 'C2', 'C3']) {
    const r = new BenchReceiver(mode, d.input, mode === 'C3' ? d.io : null, () => performance.now());
    const acks = [];
    try {
      await r.start();
      for (let w = 0; w < 2; w++) {
        for (let j = w * 16 + 1; j <= (w ? 18 : 16); j++) await r.push(d.data(j));
        const end = d.end(w);
        acks.push((await r.push(end, mode === 'C3' ? undefined : end.toString('hex', 32, 64))).frame);
      }
      await r.verify();
      const stats = r.stats.read();
      assert.equal(stats.dataDecode, undefined);
      assert.equal(stats[mode === 'C2S' ? 'dataReceiver' : 'dataBinaryReceiver'].count, 18);
      assert.equal(stats[mode === 'C2S' ? 'dataBinaryReceiver' : 'dataReceiver'], undefined);
      if (reference) assert.deepEqual(acks, reference);
      else reference = acks;
    } finally {
      r.close();
    }
  }
});
test('Unknown and retired handles fail closed without consuming control frames', () => {
  const { createGeneratedJsCore } = loadSource('core.ts');
  const core = createGeneratedJsCore(),
    d = device();
  try {
    assert.equal(core.tryReceiveData(88, d.end(0)), null);
    assert.throws(() => core.receiveWindow(88, d.end(0)), /receiver/);
    assert.throws(() => core.receiveWindow(88, d.data(1)), /WINDOW_END/);
    assert.throws(() => core.tryReceiveData(88, d.data(1)), /receiver/);
    for (const id of [0, -1, 1.5, 4294967297]) assert.throws(() => core.tryReceiveData(id, d.data(1)));
  } finally {
    core.dispose();
  }
  assert.throws(() => core.tryReceiveData(1, d.data(1)), /disposed/);
});
