import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { loadSource } from './loadSource.mjs';
import { markerDocs } from './markerFixtures.mjs';

const { downloadMarkerBundle, markerHttpsFiles } = loadSource('markerHttps.ts');
const { createGeneratedJsCore } = loadSource('core.ts');
const digest = data => createHash('sha256').update(data).digest();
const bundle = Buffer.concat(markerDocs);
const index = Buffer.concat(markerDocs.map(doc => {
  const row = Buffer.alloc(36);
  row.writeUInt32LE(doc.length);
  digest(doc).copy(row, 4);
  return row;
}));
const descriptor = Buffer.alloc(116);
descriptor.set([0xb2, 2]);
descriptor.writeBigUInt64LE(7n, 4);
descriptor.writeUInt32LE(markerDocs.length, 12);
descriptor.writeUInt32LE(bundle.length, 16);
descriptor.fill(7, 20, 52);
digest(index).copy(descriptor, 52);
digest(bundle).copy(descriptor, 84);

function fixture() {
  const saved = new Map(), calls = [], controller = new AbortController();
  let open = false;
  const opts = {
    core: createGeneratedJsCore(),
    admission: { format: 'bota-local-wifi-handover-marked-v1', phase: 'ACTIVE',
      durable: true, descriptor, contextDigest: Buffer.alloc(32, 7),
      prepare: { transport_session_id: '7', upload_session_uuid: Array(16).fill(1),
        recording_uuid: Array(16).fill(2), recording_generation: 3, owner_revision: 5,
        authorization_sha256: Array(32).fill(4) } },
    checkOwner() { if (opts.stale) throw new Error('stale owner'); },
    async readSaved(i) { return saved.get(i) ?? null; },
    async saveAndFlush(i, bytes) { saved.set(i, Buffer.from(bytes)); },
    lease: {
      async open({ path, offset, etag }) {
        assert.equal(open, false);
        const isIndex = path.endsWith('/index');
        assert.equal(path, '/recordings/02020202-0202-0202-0202-020202020202/3/markers' + (isIndex ? '/index' : ''));
        const data = isIndex ? index : bundle;
        assert.equal(etag, '"' + digest(data).toString('hex') + '"');
        calls.push([isIndex ? 'index' : 'bundle', offset]);
        open = true;
        let pos = Number(offset);
        const bytes = isIndex ? index : opts.source ?? bundle;
        if (opts.revoke) opts.stale = true;
        return {
          response: { status: pos ? 206 : 200, content_encoding: null, etag,
            content_length: String(data.length - pos),
            content_range: pos ? 'bytes ' + pos + '-' + (data.length - 1) + '/' + data.length : null,
            ...(!isIndex && opts.override) },
          async read(n) {
            opts.onRead?.(isIndex, pos);
            if (pos >= bytes.length) return null;
            const part = bytes.subarray(pos, pos + Math.min(n, 37));
            pos += part.length;
            if (!isIndex && opts.abort) controller.abort();
            return part;
          },
          async close() { assert.equal(open, true); open = false; },
        };
      },
    },
  };
  const run = () => downloadMarkerBundle(opts, { signal: controller.signal });
  return { run, opts, calls, saved, closed: () => assert.equal(open, false) };
}

test('stored snapshot replay verifies the descriptor, index and bundle before publication', t => {
  const { opts } = fixture();
  t.after(() => opts.core.dispose());
  const invoke = (op, fields) => opts.core.codec('localWifiTransfer', { op, ...fields });
  for (const offset of [null, 52, 84]) {
    const encoded = Buffer.from(descriptor);
    if (offset != null) encoded[offset] ^= 1;
    const plan = invoke('MarkerSnapshotCreate', {
      prepare: opts.admission.prepare, descriptor: [...encoded], context_digest: [...opts.admission.contextDigest],
    });
    const id = Number(plan.id);
    try {
      assert.equal(Number(plan.count), markerDocs.length);
      assert.equal(Number(plan.maximum), 402);
      assert.throws(() => invoke('MarkerSnapshotReadback', { id, bytes: [...markerDocs[1]] }));
      for (const doc of markerDocs) invoke('MarkerSnapshotReadback', { id, bytes: [...doc] });
      if (offset == null) assert.equal(invoke('MarkerSnapshotFinish', { id }), true);
      else assert.throws(() => invoke('MarkerSnapshotFinish', { id }));
    } finally { invoke('MarkerSnapshotFree', { id }); }
    assert.throws(() => invoke('MarkerSnapshotFinish', { id }));
  }
});

test('marker trial rejects ordinary or uncommitted sessions before opening HTTPS', async () => {
  for (const change of [{ format: 'bota-local-wifi-handover-v1' },
    { phase: 'PRECOMMIT' }, { durable: false }, { contextDigest: Buffer.alloc(32, 8) }]) {
    const f = fixture();
    Object.assign(f.opts.admission, change);
    await assert.rejects(f.run);
    assert.deepEqual(f.calls, []);
  }
});

test('no BLE after commit, half a page resumes at the durable seal, a full cache skips the bundle', async () => {
  const f = fixture();
  f.opts.source = bundle.subarray(0, 350);
  await assert.rejects(f.run);
  f.closed();
  assert.deepEqual([...f.saved.values()], markerDocs.slice(0, 1));
  f.opts.source = bundle;
  await f.run();
  f.closed();
  assert.deepEqual([...f.saved.values()], markerDocs);
  await f.run();
  assert.deepEqual(f.calls, [['index', '0'], ['bundle', '0'], ['index', '0'], ['bundle', '200'], ['index', '0']]);
  f.closed();
});

test('interrupted marker reads recheck ACTIVE, restart the index and resume at the last complete document', async () => {
  for (const interruptIndex of [true, false]) {
    const f = fixture();
    f.opts.onRead = (isIndex, position) => {
      if (interruptIndex !== isIndex || position < (isIndex ? 30 : 240)) return;
      delete f.opts.onRead;
      throw Object.assign(new Error('read interrupted'), {code: 'local_wifi_interrupted'});
    };
    f.opts.verifyActive = async () => {
      f.closed();
      f.calls.push(['status']);
      return performance.now() + 90000;
    };
    await f.run();
    assert.deepEqual([...f.saved.values()], markerDocs);
    assert.deepEqual(f.calls, interruptIndex
      ? [['index','0'], ['status'], ['index','0'], ['bundle','0']]
      : [['index','0'], ['bundle','0'], ['status'], ['index','0'], ['bundle','200']]);
  }
});

test('marker recovery reserves time to close, bounds retries and never retries storage failures', async () => {
  for (const mode of ['expired', 'invalid', 'storage', 'persistent']) {
    const f = fixture();
    const interruption = () => { throw Object.assign(new Error('interrupted'), {code: 'local_wifi_interrupted'}); };
    if (mode === 'storage') f.opts.saveAndFlush = interruption;
    else f.opts.onRead = interruption;
    let probes = 0;
    f.opts.verifyActive = async () => {
      probes++;
      if (mode === 'invalid') return NaN;
      return performance.now() + (mode === 'expired' ? 30000 : 90000);
    };
    await assert.rejects(f.run, {code: mode === 'expired' ? 'timeout' :
      mode === 'invalid' ? 'invalid_response' : 'local_wifi_interrupted'});
    assert.equal(probes, mode === 'storage' ? 0 : mode === 'persistent' ? 2 : 1);
    f.closed();
  }
});

test('a changed marker snapshot cannot inherit a previous partial download', async () => {
  const f = fixture();
  f.opts.admission.descriptor = Buffer.from(descriptor);
  f.opts.onRead = () => { throw {code: 'local_wifi_interrupted'}; };
  f.opts.verifyActive = async () => { f.opts.admission.descriptor[52] ^= 1; return performance.now() + 90000; };
  await assert.rejects(f.run, {code: 'identity_mismatch'});
  assert.deepEqual(f.calls, [['index','0']]);
  f.closed();
});

test('range, ETag and readback errors block append and close the HTTPS reader', async () => {
  for (const override of [{ status: 200 }, { content_range: 'bytes 1-819/820' }, { etag: '"stale"' }]) {
    const f = fixture();
    f.saved.set(0, markerDocs[0]);
    f.opts.override = override;
    await assert.rejects(f.run);
    f.closed();
    assert.equal(f.saved.size, 1);
  }
  const f = fixture();
  f.opts.readSaved = async i => f.saved.has(i) ? Buffer.alloc(200) : null;
  await assert.rejects(f.run);
  f.closed();
  assert.equal(f.saved.size, 1);
  await assert.rejects(f.run);
  assert.deepEqual(f.calls.at(-1), ['index', '0']);
  f.closed();
});

test('ownership change, cancellation and trailing bytes cannot return success or leak a reader', async () => {
  for (const change of [{ revoke: true }, { abort: true }, { source: Buffer.concat([bundle, Buffer.alloc(1)]) }]) {
    const f = fixture();
    Object.assign(f.opts, change);
    await assert.rejects(f.run);
    f.closed();
    if (!change.source) assert.equal(f.saved.size, 0);
    else assert.equal(f.saved.size, markerDocs.length - 1);
  }
});

test('scoped marker files replay a durable seal, repair a matching torn page, and never replace conflicts', async () => {
  for (const scenario of ['torn', 'conflict', 'wrong scope']) {
    const f = fixture(), flushes = [];
    const context = { operation: 'TransferRecording', signal: new AbortController().signal };
    const files = new Map([[0, markerDocs[0]], [1, scenario === 'conflict' ? Buffer.alloc(14) : markerDocs[1].subarray(0, 14)]]);
    const storage = markerHttpsFiles({
      core: f.opts.core, scope: 'owner', snapshotKey: 'session/marker/snapshot', audioId: 'immutable-audio',
      checkOwner: f.opts.checkOwner,
      files: {
        async open(path, kind) {
          assert.ok(path.startsWith('session/marker/snapshot/'));
          return { id: path.split('/').at(-1), kind, scope: scenario === 'wrong scope' ? 'stale' : 'owner' };
        },
        async metadata(handle) { return { durableUnits: String(files.get(+handle.id)?.length ?? 0) }; },
        async read(handle, offset, length) {
          assert.equal(offset, '0');
          return Buffer.from(files.get(+handle.id) ?? []).subarray(0, length);
        },
        async truncate(handle, length) {
          assert.equal(length, '0');
          assert.equal(scenario, 'torn');
          assert.equal(handle.id, '1');
          files.delete(1);
        },
        async append(handle, offset, bytes) {
          assert.equal(offset, '0');
          assert.equal(files.has(+handle.id), false);
          files.set(+handle.id, Buffer.from(bytes));
          return { durableUnits: String(bytes.length) };
        },
        async flush(handle) { flushes.push(+handle.id); },
      },
    });
    Object.assign(f.opts, storage);
    if (scenario !== 'torn') {
      await assert.rejects(downloadMarkerBundle(f.opts, context));
      assert.deepEqual(flushes, []);
      assert.equal(files.get(1).length, 14);
    } else {
      await downloadMarkerBundle(f.opts, context);
      assert.deepEqual([...files.values()], markerDocs);
      assert.deepEqual(flushes, [1, 2]);
      assert.deepEqual(f.calls, [['index', '0'], ['bundle', '200']]);
    }
    f.closed();
  }
});

async function nativeMarkerFixture() {
  const { createNativeLocalWifiPort } = loadSource('nativeLocalWifi.ts');
  const f = fixture();
  const context = { operation: 'TransferRecording', operationId: 'op', requestId: '1', cancellationId: 'id',
    generation: '5', signal: new AbortController().signal };
  const io = f.opts.lease, events = [];
  let active = false, reader;
  const audioPath = '/recordings/02020202-0202-0202-0202-020202020202/3';
  const os = {
    async preflight() {},
    async createLease() { return 'lease'; },
    async join() { events.push('join'); },
    async post() { assert.fail('no control operations during GET'); },
    async commitHandover(id) { assert.equal(id, 'lease'); events.push('active'); active = true; },
    async open(id, json) {
      assert.equal(id, 'lease');
      assert.ok(active);
      assert.equal(reader, undefined);
      const req = JSON.parse(json);
      assert.equal(req.spkiHex, '07'.repeat(32));
      const audio = !req.path.includes('/markers');
      events.push(audio ? 'audio' : req.path.endsWith('/index') ? 'index' : 'markers');
      reader = audio ? { response: { status: 200, content_length: '4', etag: req.etag },
        async read() { return Buffer.from('data'); }, async close() {} } : await io.open(req);
      const { status, content_length, etag, content_range } = reader.response;
      return JSON.stringify({ status, headers: { 'content-length': content_length, etag,
        ...(content_range && { 'content-range': content_range }) } });
    },
    async read(id, max) { return (await reader.read(max))?.toString('base64') ?? null; },
    async closeReader() { await reader.close(); reader = undefined; events.push('join-reader'); },
    async closeLease() { events.push('release'); },
  };
  const port = createNativeLocalWifiPort(os, { async assertOwner() { assert.equal(active, false); } });
  await port.preflight('device', context);
  const lease = await port.join({ ssid: 'test', password: Buffer.alloc(32, 65), ipv4: [192, 168, 1, 1],
    port: 8443, expiresInSeconds: 60, tlsSpkiSha256: Buffer.alloc(32, 7), downloadToken: Buffer.alloc(32, 8) }, context);
  return { f, context, lease, events, audioPath };
}

test('native network adapter retains one committed lease for index, marker Range and audio after BLE loss', async () => {
  const { f, context, lease, events, audioPath } = await nativeMarkerFixture();
  await lease.commitHandover(60000, context);
  f.saved.set(0, markerDocs[0]);
  f.opts.lease = lease;
  await downloadMarkerBundle(f.opts, context);
  assert.deepEqual(f.calls, [['index', '0'], ['bundle', '200']]);
  const audio = await lease.open({ path: audioPath, offset: '0', etag: '"audio"' }, context);
  assert.equal(Buffer.from(await audio.read(4, context)).toString(), 'data');
  await audio.close();
  await lease.close();
  assert.deepEqual(events, ['join', 'active', 'index', 'join-reader', 'markers', 'join-reader',
    'audio', 'join-reader', 'release']);
});

test('a mixed batch reuses the committed native lease across a verified marker Range and three audio reads', async () => {
  const { downloadLocalWifiBatch } = loadSource('localWifiBatch.ts');
  const { f, context, lease, events, audioPath } = await nativeMarkerFixture();
  const items = ['01', '02', '03'].map(id => ({
    id, revision: 5, deadline: 61000, marked: id === '02',
    path: audioPath.replaceAll('02', id), etag: '"' + digest('data').toString('hex') + '"',
  }));
  f.saved.set(0, markerDocs[0]);
  const batchId = 'mixed';
  const results = [];
  const owner = {
    batchId, items, deadline: 61000, now: () => 1000,
    async join() { return lease; },
    checkOwner: f.opts.checkOwner,
    async persist(phase) { events.push(phase + '-saved'); },
    onActive() { events.push('ble-off'); },
    control: {
      async takeover() { return { batchId, phase: 'active' }; },
      async select(_, item) { return { ...item, batchId, phase: 'selected' }; },
      async finish(_, item, eof) { return { ...item, batchId, phase: 'finished', eof }; },
      async release(_, action) { events.push(action); },
    },
    async receive(item, reader, ctx) {
      if (item.marked) await downloadMarkerBundle({ ...f.opts, lease: reader }, ctx);
      const audio = await reader.open({ path: item.path, etag: item.etag, offset: '0' }, ctx);
      try { assert.equal(Buffer.from(await audio.read(4, ctx)).toString(), 'data'); }
      finally { await audio.close(); }
      return Buffer.from(item.id);
    },
    async saveEof(item, proof) { assert.equal(proof.toString(), item.id); results.push(item.id); },
  };
  assert.deepEqual(await downloadLocalWifiBatch(owner, context), { completed: ['01', '02', '03'], pending: [] });
  assert.deepEqual(results, ['01', '02', '03']);
  assert.deepEqual(f.calls, [['index', '0'], ['bundle', '200']]);
  assert.deepEqual([...f.saved.values()], markerDocs);
  assert.deepEqual(events, ['join', 'pending-saved', 'active', 'active-saved', 'ble-off',
    'audio', 'join-reader', 'index', 'join-reader', 'markers', 'join-reader',
    'audio', 'join-reader', 'audio', 'join-reader', 'close', 'release']);
});

test('firmware handoff examples match the generated radio and marked download codecs', async () => {
  const url = new URL('../../../../../tools/local-wifi/local-wifi-extensions.json', import.meta.url);
  const { radio, marked } = JSON.parse(readFileSync(url, 'utf8'));
  const { opts } = fixture();
  const codec = input => opts.core.codec('localWifiTransfer', input);
  const status = hex => codec({ op: 'RadioStatus', bytes: [...Buffer.from(hex, 'hex')] });
  assert.deepEqual(status(radio.hex), radio.decoded);
  assert.throws(() => status(radio.invalid_available_outside_supported));
  const frame = codec({ op: 'MarkerHttpsPrepare', prepare: opts.admission.prepare });
  assert.equal(Buffer.from(frame).toString('hex'), marked.prepare_hex);
  const payload = Buffer.from(marked.bundle_hex, 'hex');
  const context = { signal: new AbortController().signal, operation: 'TransferRecording' };
  for (const { offset, response } of marked.ranges) {
    const saved = new Map();
    let start = 0;
    for (const length of marked.documents) {
      if (start === offset) break;
      saved.set(saved.size, payload.subarray(start, start + length));
      start += length;
    }
    const paths = [];
    await downloadMarkerBundle({ ...opts, admission: { ...opts.admission, descriptor: Buffer.from(marked.descriptor_hex, 'hex') },
      async readSaved(i) { return saved.get(i) ?? null; },
      async saveAndFlush(i, bytes) { saved.set(i, Buffer.from(bytes)); },
      lease: { async open(request) {
        paths.push(request.path);
        const isIndex = request.path === marked.index_path;
        const data = isIndex ? Buffer.from(marked.index_hex, 'hex') : payload;
        const reply = isIndex ? marked.index_response : response;
        assert.equal(request.etag, reply.etag);
        assert.equal(request.offset, String(isIndex ? 0 : offset));
        let pos = Number(request.offset);
        return { response: reply, async close() {}, async read(size) {
          if (pos === data.length) return null;
          const chunk = data.subarray(pos, pos + size);
          pos += chunk.length;
          return chunk;
        } };
      } },
    }, context);
    assert.deepEqual(paths, [marked.index_path, marked.bundle_path]);
    assert.deepEqual(Buffer.concat([...saved.values()]), payload);
  }
});

test('lost Wi-Fi leases during marker reads recheck ACTIVE, restart the index and resume at the last complete document', async () => {
  for (const interruptIndex of [true, false]) {
    const f = fixture();
    f.opts.onRead = (isIndex, position) => {
      if (interruptIndex !== isIndex || position < (isIndex ? 30 : 240)) return;
      delete f.opts.onRead;
      throw Object.assign(new Error('lost during marker'), {code:'local_wifi_lease_lost'});
    };
    let joined = 0;
    f.opts.remainingMs = () => 120000;
    f.opts.lease.rejoinHandover = async budget => {
      f.closed();
      assert.equal(budget, 120000);
      joined++;
    };
    f.opts.verifyActive = async () => {
      assert.equal(joined, 1);
      f.closed();
      f.calls.push(['status']);
      return performance.now() + 90000;
    };
    await f.run();
    assert.deepEqual([...f.saved.values()], markerDocs);
    assert.deepEqual(f.calls, interruptIndex
      ? [['index','0'], ['status'], ['index','0'], ['bundle','0']]
      : [['index','0'], ['bundle','0'], ['status'], ['index','0'], ['bundle','200']]);
  }
});
