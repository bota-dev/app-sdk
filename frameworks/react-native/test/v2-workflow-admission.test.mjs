import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate } from 'node:timers';
import { loadSource } from '../src/jsHost/__tests__/loadSource.mjs';

const { createGeneratedJsCore } = loadSource('core.ts');
const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
const recording = { uuid: '00112233-4455-6677-8899-aabbccddeeff', generation: 1, storageFormat: 3,
  ciphertextLength: '900', ciphertextSha256: 'a'.repeat(64), startedAtMs: '0', durationMs: '0', plaintextLength: '608' };
const tick = () => new Promise(resolve => setImmediate(resolve));
function gate() {
  let enter, release;
  return { entered: new Promise(resolve => { enter = resolve; }), pending: new Promise(resolve => { release = resolve; }),
    enter: () => enter(), release: () => release() };
}
function observe(promise) {
  const result = { settled: false };
  result.promise = promise.finally(() => { result.settled = true; });
  void result.promise.catch(() => {});
  return result;
}

async function fixture(t, localWifi, managedConnection = false, lifecycle) {
  const core = createGeneratedJsCore(), metadata = core.codec('protocolMetadata', {});
  const saved = new Map(), events = [], http = [], scope = new AbortController();
  const values = new Map([
    [metadata.CHAR_SERIAL_NUMBER, Buffer.from('NOTE000001')],
    [metadata.CHAR_MODEL_NUMBER, Buffer.from('Bota Note')],
    [metadata.CHAR_FIRMWARE_REVISION, Buffer.from('1.0.19')],
    [metadata.CHAR_HARDWARE_REVISION, Buffer.from('rev1')],
    [metadata.CHAR_PAIRING_STATE, Uint8Array.of(2)],
    [metadata.CHAR_DEVICE_STATUS, Buffer.from('3200000200000000290004000163', 'hex')],
    [metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_V2, Uint8Array.from([1, 2, 24, 0, 127, 1, 0, 0, 0, 4, 0, 4, 244, 0, 16, 0, 8, 0, 0, 0, 16, 0, 0, 0])],
  ]);
  const f = { core, metadata, saved, events, http, scope, values, statusGate: gate(), httpGate: gate(), holdStatus: false, holdHttp: false, scopeEpoch: 0, fileOpens: 0 };
  const unusedFile = async () => { throw new Error('Unexpected ciphertext IO'); };
  const ports = { localWifi, lifecycle, apiVersion: 1, platform: 'ios', signal: scope.signal,
    checkScope() { if (f.scopeEpoch !== 0) throw new Error('Fixture scope permanently retired'); },
    randomBytes: length => Uint8Array.from({ length }, (_, index) => index + 1),
    files: { async open() { f.fileOpens++; return unusedFile(); }, metadata: unusedFile, append: unusedFile, truncate: unusedFile,
      read: unusedFile, finalize: unusedFile, remove: unusedFile, async flush() {} },
    persistence: { namespace: 'account/project/user', async load(key) { return saved.get(key) ?? null; },
      async save(key, value) { saved.set(key, structuredClone(value)); }, async remove(key) { saved.delete(key); } },
    ble: {
      async scan() { return { async remove() {} }; }, async connect(id) { events.push(['connect', id]); },
      async discoverServices() {}, async disconnect(id) { events.push(['disconnect', id]); }, async getMtu() { return 247; },
      async read(address) {
        events.push(['read', address.characteristicUuid]);
        if (address.characteristicUuid === metadata.CHAR_RECORDING_ACCESS_CHALLENGE ||
            address.characteristicUuid === metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT ||
            (address.characteristicUuid === metadata.CHAR_LOCAL_WIFI_MARKERS && !values.has(address.characteristicUuid))) {
          throw Object.assign(new Error('Optional extension absent'), { code: 'characteristic_not_found', ...address });
        }
        if (address.characteristicUuid === metadata.CHAR_DEVICE_STATUS && f.holdStatus) {
          f.holdStatus = false; f.statusGate.enter(); await f.statusGate.pending;
        }
        const value = values.get(address.characteristicUuid);
        assert(value, 'Fixture value for requested characteristic'); return Uint8Array.from(value);
      },
      async write(address) { events.push(['write', address.characteristicUuid]); },
      async subscribe() { return { async remove() {} }; },
    },
  };
  const runtime = createBotaReactNativeJsRuntime(ports, { backend: { fetch: async (url, request) => {
    http.push({ url, method: request.method, body: JSON.parse(request.body) }); events.push(['http']);
    if (f.holdHttp) { f.httpSignal = request.signal; f.httpGate.enter(); await f.httpGate.pending; }
    return { url, status: 409, async text() { return '{"code":"fixture-conflict"}'; } };
  } }, uploadFile: unusedFile });
  const client = managedConnection ? runtime.client : runtime.sdk;
  await client.configure({ logLevel: 'none' });
  const device = await client.devices.connect({ id: 'selected', name: 'Bota Note', rssi: -50, discoveredAt: new Date(0) });
  const backend = runtime.createEncryptedUploadV2Backend({ baseUrl: 'https://fixture.invalid/v1', scopeKey: 'fixture-account/project',
    accountId: 'fixture-account', projectId: 'fixture-project', endUserId: 'eu_fixture', environment: 'production',
    signal: scope.signal, getAccessToken: async () => 'fixture-token' });
  Object.assign(f, { ports, runtime, device, backend,
    sync: (value = recording, options = {}) => backend.sync(device, value, { deviceId: 'dev_fixture', bindingGeneration: 6, ...options }),
    managed: () => [...saved.entries()].filter(([key]) => key.startsWith('managed-encrypted-v2/')) });
  t.after(async () => {
    f.statusGate.release(); f.httpGate.release();
    try { await backend.dispose(); await client.destroy(); } finally { core.dispose(); }
  });
  return f;
}

test('v2 workflow waits behind an admitted status read and precedes later ordinary controls', { timeout: 5000 }, async t => {
  const f = await fixture(t); f.holdStatus = true; f.holdHttp = true;
  const prior = observe(f.runtime.sdk.devices.readStatus()); await f.statusGate.entered;
  const sync = observe(f.sync()), later = observe(f.runtime.sdk.controls.isProvisioned(f.device));
  try {
    await tick();
    assert.equal(sync.settled, false, 'V2 admission must wait rather than reject busy');
    assert.equal(f.managed().length, 0); assert.equal(f.http.length, 0);
    f.statusGate.release(); await prior.promise; await f.httpGate.entered;
    assert.equal(later.settled, false, 'The later ordinary control cannot overtake V2 preparation');
    f.httpGate.release();
    await assert.rejects(sync.promise, { code: 'BOTA_UPLOAD_HTTP_409' }); await later.promise;
    const statusReads = f.events.map((event, index) => event[0] === 'read' && event[1] === f.metadata.CHAR_DEVICE_STATUS ? index : -1).filter(index => index >= 0);
    const createAt = f.events.findIndex(event => event[0] === 'http');
    assert.equal(statusReads.length, 1);
    assert(statusReads[0] < createAt && createAt < f.events.findLastIndex(event => event[1] === f.metadata.CHAR_PAIRING_STATE));
    assert.equal(f.http.length, 1); assert.equal(f.managed().length, 1);
    assert.equal(f.managed()[0][1].phase, 'recording_create_unknown');
  } finally { f.statusGate.release(); f.httpGate.release(); await Promise.allSettled([prior.promise, sync.promise, later.promise]); }
});

test('an active v2 profile owns the lane and refuses unrelated controls and another workflow', { timeout: 5000 }, async t => {
  const f = await fixture(t); f.holdHttp = true;
  const first = observe(f.sync()); await f.httpGate.entered;
  try {
    await assert.rejects(f.runtime.sdk.controls.isProvisioned(f.device), { code: 'operation_in_progress' });
    await assert.rejects(f.runtime.sdk.devices.connect({ id: 'other', name: 'Bota Note', rssi: -40, discoveredAt: new Date(0) }), { code: 'operation_in_progress' });
    await assert.rejects(f.sync({ ...recording, uuid: '11112233-4455-6677-8899-aabbccddeeff' }), { code: 'operation_in_progress' });
    assert.equal(f.http.length, 1); assert.equal(f.managed().length, 1);
  } finally { f.httpGate.release(); await assert.rejects(first.promise, { code: 'BOTA_UPLOAD_HTTP_409' }); }
  await f.runtime.sdk.devices.readStatus();
  assert.equal(f.http.length, 1, 'The terminal failure is not retried by later ordinary reads');
});

for (const format of ['v2', 'legacy']) test(`an active ${format} file sync admits live presence, recording, Find and Stop Find`, { timeout: 8000 }, async t => {
  const f = await fixture(t, undefined, true);
  const { metadata: m, values, device } = f;
  const manager = f.runtime.client.devices;
  const monitors = new Map(), writes = [], fileWritten = gate(), firstFindWrite = gate();
  let recordingActive = false;
  if (format === 'legacy') {
    f.ports.files.open = async (id, kind) => ({ id, kind, scope: f.ports.persistence.namespace });
    f.ports.files.metadata = async () => ({ durableUnits: '0' });
    f.ports.files.truncate = async (_file, length) => assert.equal(length, '0');
    f.ports.files.append = async (_file, offset, bytes) => {
      assert.equal(offset, '0'); assert.deepEqual([...bytes], [0xaa, 0xbb]);
      fileWritten.enter(); return { durableUnits: '2' };
    };
    f.ports.files.finalize = async (_file, checksum) => {
      assert.equal(checksum, 0x49822c98);
      return { durableUnits: '2', localPath: '/fixture/old.ogg' };
    };
  }
  const confirmation = Buffer.alloc(184); confirmation.write('BOTABND1'); confirmation[8] = 1;
  const ack = Buffer.alloc(104); ack.write('BOTABAK1');
  values.set(m.CHAR_AUTH_NONCE, Buffer.alloc(16, 1));
  values.set(m.CHAR_FIND_CHALLENGE, Buffer.alloc(16, 2));
  values.set(m.CHAR_FIND_BINDING_CHALLENGE, Buffer.alloc(16, 3));
  values.set(m.CHAR_FIND_BINDING_ACK, ack);
  values.set(m.CHAR_FIND_CAPABILITIES, Uint8Array.of(2, 31, 30, 10, 1, 0, 0, 0));
  f.ports.ble.subscribe = async (address, callback) => {
    monitors.set(address.characteristicUuid, callback);
    return { async remove() { monitors.delete(address.characteristicUuid); } };
  };
  f.ports.ble.write = async ({ characteristicUuid: char }, value) => {
    writes.push(char);
    if (char === m.CHAR_TRANSFER_CONTROL && value[0] === 2) {
      monitors.get(m.CHAR_RECORDING_TRANSFER)(Uint8Array.of(1, 0, 0, 2, 0, 0xaa, 0xbb));
    }
    if (char === m.CHAR_RECORDING_CONTROL) {
      recordingActive = value[0] === 0x10;
      monitors.get(m.CHAR_RECORDING_STATUS)(Uint8Array.of(Number(recordingActive), 0, 0, 0, 0, 0));
    }
    if (char === m.CHAR_FIND_CONTROL) {
      if (writes.filter(item => item === char).length === 1) { firstFindWrite.enter(); await firstFindWrite.pending; }
      const status = new Uint8Array(24); status[0] = 2;
      if (recordingActive && value[1] === 1) { status[2] = 2; status[3] = 3; }
      else status[1] = Number(value[1] === 1);
      status.set(value.slice(4), 4); monitors.get(m.CHAR_FIND_STATUS)(status);
    }
  };
  const binding = {
    async issue(nonce) { assert.equal(nonce, '03'.repeat(16)); return confirmation.toString('base64'); },
    async acknowledge(value) { assert.equal(value, ack.toString('base64')); },
  };
  const grant = Buffer.alloc(193); grant[0] = 4;
  const findGrant = async nonce => { assert.equal(nonce, '02'.repeat(16)); return grant.toString('base64'); };
  const priorFind = manager.requestFindDevice(device, '04'.repeat(16), findGrant, 10, binding);
  await firstFindWrite.entered;
  f.holdHttp = true;
  const sync = observe(format === 'legacy'
    ? f.runtime.sdk.recordings.syncRecording(device, { uuid: recording.uuid, startedAt: new Date(0), durationMs: 100, fileSizeBytes: 2, codec: 'ogg' })
    : f.sync());
  try {
    await tick(); assert.equal(sync.settled, false);
    firstFindWrite.release(); assert.equal((await priorFind).active, true);
    await Promise.race([
      format === 'legacy' ? fileWritten.entered : f.httpGate.entered,
      sync.promise.then(() => assert.fail('file transfer completed before reaching the held phase')),
    ]);
    assert.equal(writes.filter(char => char === m.CHAR_FIND_CONTROL).length, 1, 'starting sync must not issue a Stop Find');
    const stopped = await manager.requestStopFindDevice(device, '05'.repeat(16), findGrant, binding);
    assert.equal(stopped.success, true); assert.equal(stopped.active, false);
    assert.equal((await manager.getStatus(device)).batteryLevel, 50);
    const presence = await manager.clientPresence.nextReport(device.id);
    assert.equal(presence.platform, 'ios');
    assert.ok(presence.sequence > 0);
    assert.equal((await manager.requestStartRecording(device, async nonce => {
      assert.equal(nonce, '01'.repeat(16)); return Buffer.alloc(171).toString('base64');
    })).success, true);
    const refused = await manager.requestFindDevice(device, '03'.repeat(16), findGrant, 10, binding);
    assert.equal(refused.success, false); assert.equal(refused.error, 'device_busy'); assert.equal(refused.reason, 'recording');
    assert.equal((await manager.requestStopRecording(device, async () => Buffer.alloc(171).toString('base64'))).success, true);
    const start = await manager.requestFindDevice(device, '01'.repeat(16), findGrant, 10, binding);
    assert.equal(start.active, true);
    const stop = await manager.requestStopFindDevice(device, '02'.repeat(16), findGrant, binding);
    assert.equal(stop.success, true); assert.equal(stop.active, false);
    assert.equal(writes.filter(char => char === m.CHAR_FIND_CONTROL).length, 5);
    assert.equal(sync.settled, false);
    if (format === 'legacy') {
      const notify = monitors.get(m.CHAR_RECORDING_TRANSFER);
      notify(Uint8Array.of(4, ...new Uint8Array(32)));
      notify(Uint8Array.of(2, 1, 0, 0x98, 0x2c, 0x82, 0x49));
      assert.equal((await sync.promise).localPath, '/fixture/old.ogg');
    }
  } finally {
    f.httpGate.release();
    firstFindWrite.release();
    if (format === 'v2') await assert.rejects(sync.promise, { code: 'BOTA_UPLOAD_HTTP_409' });
    else if (!sync.settled) await manager.disconnect(device);
  }
});

test('cancelling a signed relay after BEGIN stops its frames without cancelling the file transfer', { timeout: 5000 }, async t => {
  const f = await fixture(t, undefined, true);
  const { metadata: m, ports, device } = f;
  const vector = JSON.parse(readFileSync(new URL('../../../protocol/vectors/command-grant-v1.json', import.meta.url), 'utf8'));
  f.values.set(m.CHAR_AUTH_NONCE, Buffer.from(vector.nonceHex, 'hex'));
  f.holdHttp = true;
  const sync = observe(f.sync());
  const begin = gate(), removed = gate(), frames = [];
  const controller = new AbortController();
  try {
    await f.httpGate.entered;
    const subscribe = ports.ble.subscribe;
    let notifyResult;
    ports.ble.subscribe = async (address, notify, ...args) => {
      if (address.characteristicUuid !== m.CHAR_TRANSFER_SIGNED_BLOB_V2) return subscribe(address, notify, ...args);
      notifyResult = notify;
      return { async remove() { removed.enter(); } };
    };
    ports.ble.write = async (address, bytes) => {
      if (address.characteristicUuid !== m.CHAR_TRANSFER_SIGNED_BLOB_V2) return;
      frames.push(bytes[0]);
      if (bytes[0] === 0x60) { begin.enter(); await begin.pending; }
      if (bytes[0] === 0x62) {
        const result = Buffer.alloc(10);
        Buffer.from(bytes).copy(result); result[0] = 0x64; result.writeUInt16LE(0, 8);
        notifyResult(result);
      }
    };
    const relay = f.runtime.client.devices.relayCloudCommand(device, async () => ({
      profile: vector.grant.profile, commandId: vector.grant.command_id, serialNumber: device.serialNumber,
      expiresAt: new Date(Date.now() + 300000).toISOString(), grantBlob: vector.grant.grant_blob,
    }), controller.signal);
    await Promise.race([begin.entered, relay]);
    controller.abort();
    await assert.rejects(relay);
    begin.release();
    await removed.entered;
    assert.deepEqual(frames, [0x60, 0x63]);
    assert.equal(sync.settled, false);
    assert.equal((await f.runtime.client.devices.getStatus(device)).batteryLevel, 50);
  } finally {
    begin.release(); f.httpGate.release();
    await assert.rejects(sync.promise, { code: 'BOTA_UPLOAD_HTTP_409' });
  }
});

test('a transfer nonce reservation excludes another grant but permits a fresh status read', { timeout: 5000 }, async t => {
  const f = await fixture(t, undefined, true), profile = gate(), command = new AbortController();
  const manager = f.runtime.client.devices;
  f.values.set(f.metadata.CHAR_AUTH_NONCE, Buffer.alloc(16, 9));
  const sync = observe(f.runtime.sdk.recordings.syncEncryptedRecordingV2(f.device, recording, async request => {
    assert.equal(await f.runtime.readEncryptedUploadV2AuthNonce(request.operationId), '09'.repeat(16));
    profile.enter(); await profile.pending; throw new Error('test profile retired');
  }));
  let relay, fetched = false;
  try {
    await profile.entered;
    relay = observe(manager.relayCloudCommand(f.device, async () => { fetched = true; throw new Error('unexpected grant'); }, command.signal));
    assert.equal((await manager.getStatus(f.device)).batteryLevel, 50);
    assert.equal(relay.settled, false);
    assert.equal(fetched, false);
    assert.equal(f.events.filter(([kind, char]) => kind === 'read' && char === f.metadata.CHAR_AUTH_NONCE).length, 1);
    command.abort(); await assert.rejects(relay.promise);
  } finally {
    command.abort(); profile.release();
    await Promise.allSettled([sync.promise, relay?.promise]);
  }
  assert.equal(fetched, false);
});

for (const retirement of ['scope', 'disconnect']) test(`${retirement} retires a recording grant during file transfer before a late control can write`, { timeout: 5000 }, async t => {
  const f = await fixture(t, undefined, true), grant = gate(), retired = gate();
  const manager = f.runtime.client.devices;
  f.values.set(f.metadata.CHAR_AUTH_NONCE, Buffer.alloc(16, 1));
  f.holdHttp = true;
  const sync = observe(f.sync());
  let control, disconnect;
  try {
    await f.httpGate.entered;
    control = observe(manager.requestStartRecording(f.device, async (_nonce, signal) => {
      signal.addEventListener('abort', retired.enter, { once: true });
      grant.enter(); await grant.pending; return Buffer.alloc(171).toString('base64');
    }));
    await grant.entered;
    if (retirement === 'scope') f.scope.abort();
    else disconnect = manager.disconnect(f.device);
    await retired.entered;
    f.httpGate.release();
    await assert.rejects(control.promise);
    await assert.rejects(sync.promise);
    if (disconnect) {
      await disconnect;
      const next = await manager.connect({ id: f.device.id, name: 'Bota Note', rssi: -50, discoveredAt: new Date(0) });
      assert.equal(next.id, f.device.id); assert.notEqual(next, f.device);
    }
    grant.release(); await tick();
    assert.equal(f.events.filter(([kind, char]) => kind === 'write' &&
      (char === f.metadata.CHAR_RECORDING_CONTROL || char === f.metadata.CHAR_DEVICE_COMMAND)).length, 0);
  } finally { grant.release(); f.httpGate.release(); await Promise.allSettled([sync.promise, control?.promise, disconnect]); }
});

for (const failDisconnect of [false, true]) test(`managed disconnect releases its status watch during V2 and observes OS ${failDisconnect ? 'failure' : 'success'}`, { timeout: 5000 }, async t => {
  const f = await fixture(t, undefined, true);
  const manager = f.runtime.client.devices;
  const watches = [];
  f.ports.ble.subscribe = async address => {
    if (address.characteristicUuid !== f.metadata.CHAR_DEVICE_STATUS) return { async remove() {} };
    watches.push('subscribed');
    return { async remove() { watches.push('removed'); } };
  };
  manager.enableAutoReconnect(f.device.serialNumber);
  await f.runtime.sdk.devices.readStatus();
  assert.deepEqual(watches, ['subscribed']);
  f.holdHttp = true;
  const upload = observe(f.sync());
  await f.httpGate.entered;
  const osFailure = new Error('OS disconnect failed');
  if (failDisconnect) f.ports.ble.disconnect = async id => { f.events.push(['disconnect', id]); throw osFailure; };
  let disconnect;
  try {
    await manager.pauseAutoReconnect();
    assert.deepEqual(watches, ['subscribed', 'removed']);
    await assert.rejects(f.runtime.sdk.controls.isProvisioned(f.device), { code: 'operation_in_progress' });
    disconnect = observe(manager.disconnect(f.device));
    await tick();
    assert.equal(disconnect.settled, false);
    assert.deepEqual(f.events.filter(([kind]) => kind === 'disconnect'), []);
    f.httpGate.release();
    if (failDisconnect) {
      await assert.rejects(disconnect.promise, error => error === osFailure);
      assert.deepEqual(manager.getConnectedDevices(), [f.device]);
      f.ports.ble.disconnect = async () => {};
    } else {
      await disconnect.promise;
      assert.deepEqual(manager.getConnectedDevices(), []);
    }
    await assert.rejects(upload.promise);
    assert.deepEqual(f.events.filter(([kind]) => kind === 'disconnect'), [['disconnect', f.device.id]]);
  } finally { f.httpGate.release(); await Promise.allSettled([upload.promise, disconnect?.promise]); }
});

test('disconnect joins an already submitted status handle removal for the old link', { timeout: 5000 }, async t => {
  const f = await fixture(t, undefined, true);
  const manager = f.runtime.client.devices, removing = gate();
  let removed = 0;
  f.ports.ble.subscribe = async address => ({ async remove() {
    if (address.characteristicUuid === f.metadata.CHAR_DEVICE_STATUS) {
      removing.enter(); await removing.pending; removed++;
    }
  } });
  manager.enableAutoReconnect(f.device.serialNumber);
  await f.runtime.sdk.devices.readStatus();
  f.holdHttp = true;
  const upload = observe(f.sync());
  await f.httpGate.entered;
  const pause = observe(manager.pauseAutoReconnect());
  let disconnect;
  try {
    await removing.entered;
    disconnect = observe(manager.disconnect(f.device));
    f.httpGate.release();
    await assert.rejects(upload.promise);
    await tick();
    assert.equal(disconnect.settled, false);
    assert.deepEqual(f.events.filter(([kind]) => kind === 'disconnect'), []);
    removing.release();
    await Promise.all([pause.promise, disconnect.promise]);
    assert.equal(removed, 1);
    assert.deepEqual(f.events.filter(([kind]) => kind === 'disconnect'), [['disconnect', f.device.id]]);
  } finally { removing.release(); f.httpGate.release(); await Promise.allSettled([pause.promise, upload.promise, disconnect?.promise]); }
});

test('caller cancellation removes a queued v2 admission without journal or HTTP work', { timeout: 5000 }, async t => {
  const f = await fixture(t), caller = new AbortController(); f.holdStatus = true;
  const prior = observe(f.runtime.sdk.devices.readStatus()); await f.statusGate.entered;
  const sync = observe(f.sync(recording, { signal: caller.signal }));
  try {
    await tick(); assert.equal(sync.settled, false);
    caller.abort(); await assert.rejects(sync.promise, /cancelled/);
    assert.equal(f.http.length, 0); assert.equal(f.managed().length, 0);
    f.statusGate.release(); await prior.promise; await f.runtime.sdk.devices.readStatus();
    assert.equal(f.http.length, 0); assert.equal(f.managed().length, 0);
  } finally { f.statusGate.release(); await Promise.allSettled([prior.promise, sync.promise]); }
});

test('destroy rejects queued v2 admission and joins the previously submitted ordinary read', { timeout: 5000 }, async t => {
  const f = await fixture(t); f.holdStatus = true;
  const prior = observe(f.runtime.sdk.devices.readStatus()); await f.statusGate.entered;
  const sync = observe(f.sync());
  let destroyed;
  try {
    await tick(); assert.equal(sync.settled, false);
    destroyed = observe(f.runtime.sdk.destroy()); await tick();
    assert.equal(destroyed.settled, false, 'Destroy must join the held OS read');
    await assert.rejects(sync.promise, /cancelled|destroyed/);
    assert.equal(f.http.length, 0); assert.equal(f.managed().length, 0);
    f.statusGate.release(); await Promise.allSettled([prior.promise]); await destroyed.promise;
    assert.equal(f.http.length, 0); assert.equal(f.managed().length, 0);
  } finally { f.statusGate.release(); await Promise.allSettled([prior.promise, sync.promise, destroyed?.promise]); }
});

test('scope abort permanently retires queued v2 work before its profile can run', { timeout: 5000 }, async t => {
  const f = await fixture(t); f.holdStatus = true;
  const prior = observe(f.runtime.sdk.devices.readStatus()); await f.statusGate.entered;
  const sync = observe(f.sync());
  try {
    await tick(); assert.equal(sync.settled, false);
    f.scope.abort(); await assert.rejects(sync.promise, /scope|cancelled/);
    assert.equal(f.http.length, 0); assert.equal(f.managed().length, 0);
    f.statusGate.release(); await Promise.allSettled([prior.promise]);
    await assert.rejects(f.sync(), /scope|cancelled/);
    assert.equal(f.http.length, 0); assert.equal(f.managed().length, 0);
  } finally { f.statusGate.release(); await Promise.allSettled([prior.promise, sync.promise]); }
});

test('a scope A to B to A transition cannot revive an earlier queued v2 intent', { timeout: 5000 }, async t => {
  const f = await fixture(t); f.holdStatus = true;
  const prior = observe(f.runtime.sdk.devices.readStatus()); await f.statusGate.entered;
  const sync = observe(f.sync());
  try {
    await tick(); assert.equal(sync.settled, false);
    f.ports.persistence.namespace = 'account/other/user'; f.scopeEpoch++;
    f.ports.persistence.namespace = 'account/project/user'; f.scopeEpoch++;
    f.statusGate.release(); await Promise.allSettled([prior.promise]);
    await assert.rejects(sync.promise, /scope|cancelled/);
    assert.equal(f.http.length, 0); assert.equal(f.managed().length, 0);
  } finally { f.statusGate.release(); await Promise.allSettled([prior.promise, sync.promise]); }
});

test('a physical A to B to A reconnect cannot revive the old queued v2 intent', { timeout: 5000 }, async t => {
  const f = await fixture(t); f.holdStatus = true;
  const prior = observe(f.runtime.sdk.devices.readStatus()); await f.statusGate.entered;
  const sync = observe(f.sync());
  let disconnecting;
  try {
    await tick(); assert.equal(sync.settled, false);
    disconnecting = observe(f.runtime.sdk.devices.disconnect());
    await assert.rejects(sync.promise, /cancelled|identity|connected/);
    f.statusGate.release(); await Promise.allSettled([prior.promise]); await disconnecting.promise;
    f.values.set(f.metadata.CHAR_SERIAL_NUMBER, Buffer.from('NOTE000002'));
    await f.runtime.sdk.devices.connect({ id: 'replacement', name: 'Bota Note', rssi: -40, discoveredAt: new Date(0) });
    await f.runtime.sdk.devices.disconnect();
    f.values.set(f.metadata.CHAR_SERIAL_NUMBER, Buffer.from('NOTE000001'));
    await f.runtime.sdk.devices.connect({ id: 'selected', name: 'Bota Note', rssi: -40, discoveredAt: new Date(0) });
    await f.runtime.sdk.devices.readStatus();
    assert.equal(f.http.length, 0); assert.equal(f.managed().length, 0);
  } finally { f.statusGate.release(); await Promise.allSettled([prior.promise, sync.promise, disconnecting?.promise]); }
});

test('public runtime bounds a draining create with two native waits while JS timers are frozen', { timeout: 5000 }, async t => {
  const clocks = [];
  const f = await fixture(t, undefined, false, {
    current: () => 'foreground', observe: () => ({ async remove() {} }), backgroundExecution: false,
    waitForBlePoll(ms, signal) {
      const clock = gate();
      clocks.push({ ms, signal, ...clock });
      return clock.pending;
    },
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const caller = new AbortController();
  f.holdHttp = true;
  const sync = observe(f.sync(recording, { signal: caller.signal }));
  try {
    await f.httpGate.entered;
    caller.abort();
    assert.deepEqual(clocks.map(c => c.ms), [30000]);
    clocks[0].release();
    await tick();
    assert.equal(f.httpSignal.aborted, false);
    assert.deepEqual(clocks.map(c => c.ms), [30000, 30000]);
    clocks[1].release();
    await tick();
    assert.equal(f.httpSignal.aborted, true);
    assert.equal(sync.settled, false);
    f.httpGate.release();
    await assert.rejects(sync.promise, /cancelled/);
    assert.equal(f.http.length, 1);
    assert.equal(f.managed()[0][1].phase, 'recording_create_unknown');
  } finally { f.httpGate.release(); await Promise.allSettled([sync.promise]); }
});

test('caller abort during active managed preparation joins late HTTP and retains the unknown-create journal', { timeout: 5000 }, async t => {
  const f = await fixture(t), caller = new AbortController(); f.holdHttp = true;
  const sync = observe(f.sync(recording, { signal: caller.signal })); await f.httpGate.entered;
  const journalKey = f.managed()[0][0];
  try {
    assert.equal(f.managed()[0][1].phase, 'recording_create_unknown');
    caller.abort(); await tick();
    assert.equal(sync.settled, false, 'The submitted HTTP attempt must settle before the public operation returns');
    assert.equal(f.fileOpens, 0); assert.equal(f.http.length, 1);
    f.httpGate.release(); await assert.rejects(sync.promise, /cancelled/);
    assert.equal(f.fileOpens, 0); assert.equal(f.saved.get(journalKey).phase, 'recording_create_unknown');
    assert.equal(f.events.filter(event => event[0] === 'write' && event[1] !== f.metadata.CHAR_TIME_SYNC).length, 0);
    await f.runtime.sdk.devices.readStatus();
    assert.equal(f.http.length, 1, 'Cancellation cannot replay create or start session/PUT');
  } finally { f.httpGate.release(); await Promise.allSettled([sync.promise]); }
});

test('destroy during active managed preparation joins late HTTP before releasing the workflow owner', { timeout: 5000 }, async t => {
  const f = await fixture(t); f.holdHttp = true;
  const sync = observe(f.sync()); await f.httpGate.entered;
  const journalKey = f.managed()[0][0];
  let destroyed;
  try {
    destroyed = observe(f.runtime.sdk.destroy()); await tick();
    assert.equal(destroyed.settled, false); assert.equal(sync.settled, false);
    assert.equal(f.fileOpens, 0); assert.equal(f.http.length, 1);
    f.httpGate.release(); await assert.rejects(sync.promise, /cancelled/); await destroyed.promise;
    assert.equal(f.fileOpens, 0); assert.equal(f.saved.get(journalKey).phase, 'recording_create_unknown');
    assert.equal(f.events.filter(event => event[0] === 'write' && event[1] !== f.metadata.CHAR_TIME_SYNC).length, 0);
    assert.equal(f.http.length, 1, 'Destroy cannot start another request after ownership retires');
  } finally { f.httpGate.release(); await Promise.allSettled([sync.promise, destroyed?.promise]); }
});

test('identity nonce sink and the first generated effect retain one workflow owner through joined cancellation', { timeout: 5000 }, async t => {
  const f = await fixture(t), caller = new AbortController(), firstEffect = gate(), contexts = [];
  const read = f.ports.ble.read, load = f.ports.persistence.load;
  let authorizationCalls = 0, cleanupCalls = 0;
  f.values.set(f.metadata.CHAR_AUTH_NONCE, new Uint8Array(16).fill(2));
  f.ports.ble.read = async (address, context) => {
    if (address.characteristicUuid === f.metadata.CHAR_SERIAL_NUMBER) contexts.push(['identity', context]);
    if (address.characteristicUuid === f.metadata.CHAR_AUTH_NONCE) contexts.push(['nonce', context]);
    return read(address, context);
  };
  f.ports.files.open = async (id, kind, context) => {
    f.fileOpens++; contexts.push(['sink', context]);
    return { id, kind, scope: f.ports.persistence.namespace };
  };
  f.ports.persistence.load = async (key, context) => {
    if (key.startsWith('encrypted-upload-v2/') && context.requestId !== '0') {
      contexts.push(['generated-effect', context]); firstEffect.enter(); await firstEffect.pending;
    }
    return load(key, context);
  };
  const operationId = '11112233-4455-6677-8899-aabbccddeeff';
  const sync = observe(f.runtime.sdk.recordings.syncEncryptedRecordingV2(f.device, recording, async request => {
    assert.equal(request.operationId, operationId);
    assert.equal(await f.runtime.readEncryptedUploadV2AuthNonce(operationId), '02'.repeat(16));
    const materialRegistrationId = f.runtime.registerEncryptedUploadV2Material(operationId, {
      async authorization() { authorizationCalls++; throw new Error('Unexpected authorization after cancellation fence'); },
      async stageCiphertext() { throw new Error('Unexpected PUT'); }, async submitManifest() {}, async finalize() {},
      async completionReceipt() { throw new Error('Unexpected receipt'); },
      async cancel(context) { cleanupCalls++; contexts.push(['cleanup', context]); assert.equal(context.signal.aborted, false); },
    });
    return { profile: 'encrypted_upload_v2', uploadSessionId: '22112233-4455-6677-8899-aabbccddeeff',
      ownerRevision: 1, securityPolicy: 'v2_required', materialRegistrationId };
  }, undefined, { operationId, signal: caller.signal }));
  try {
    await firstEffect.entered;
    const phases = contexts.map(([phase]) => phase).filter((phase, index, all) => index === 0 || phase !== all[index - 1]);
    assert.deepEqual(phases, ['identity', 'nonce', 'sink', 'generated-effect']);
    assert.equal(new Set(contexts.map(([, context]) => context.generation)).size, 1);
    assert.equal(new Set(contexts.map(([, context]) => context.operationId)).size, 1);
    assert(contexts.every(([, context]) => context.operationId === operationId && context.operation === 'TransferRecording'));
    await assert.rejects(f.runtime.sdk.controls.isProvisioned(f.device), { code: 'operation_in_progress' });
    caller.abort(); await tick(); assert.equal(sync.settled, false, 'Cancellation must join the submitted generated effect');
    firstEffect.release(); await assert.rejects(sync.promise, /cancelled/);
    assert.equal(f.fileOpens, 1); assert.equal(authorizationCalls, 0); assert.equal(cleanupCalls, 1);
    assert.equal(new Set(contexts.map(([, context]) => context.generation)).size, 1);
    assert.equal(f.http.length, 0);
    await f.runtime.sdk.devices.readStatus();
  } finally { firstEffect.release(); await Promise.allSettled([sync.promise]); }
});


test('local WiFi admission refuses missing or insecure ports before provider and file work', { timeout: 5000 }, async t => {
  const f = await fixture(t);
  await assert.rejects(f.sync(recording, { transport: 'local_wifi' }), { code: 'native_operation_unavailable' });
  assert.equal(f.http.length, 0); assert.equal(f.fileOpens, 0); assert.equal(f.managed().length, 0);
});
test('managed WiFi off stops before cloud or file work and leaves BLE available', async t => {
  const f = await fixture(t, {
    async preflight() { throw Object.assign(new Error('radio off'), { code: 'local_wifi_disabled', retryable: false }); },
    async join() { throw new Error('Unexpected join'); },
  });
  await assert.rejects(f.sync(recording, { transport: 'local_wifi' }), { code: 'local_wifi_disabled', retryable: false });
  assert.equal(f.http.length, 0);
  assert.equal(f.fileOpens, 0);
  assert.equal(f.managed().length, 0);
  // The fixture backend rejects creation. Reaching it proves BLE was not gated.
  await assert.rejects(f.sync(recording), { code: 'BOTA_UPLOAD_HTTP_409' });
  assert.equal(f.http.length, 1);
});

test('local WiFi admission validates secure BLE and actual capabilities before cloud creation', { timeout: 5000 }, async t => {
  let allowed = false, preflights = 0;
  const f = await fixture(t, { async preflight() { preflights++; if (!allowed) throw new Error('Secure link unavailable'); },
    async join() { throw new Error('Must not join during admission'); } });
  const attempt = () => f.sync(recording, { transport: 'local_wifi' });
  await assert.rejects(attempt(), /Secure link unavailable/);
  assert.equal(f.http.length, 0); assert.equal(f.fileOpens, 0); assert.equal(f.managed().length, 0);
  allowed = true;
  f.values.set(f.metadata.CHAR_LOCAL_WIFI_CAPABILITIES, new Uint8Array(16));
  await assert.rejects(attempt()); assert.equal(f.http.length, 0); assert.equal(f.managed().length, 0);
  f.values.set(f.metadata.CHAR_LOCAL_WIFI_CAPABILITIES, Uint8Array.from([2, 2, 16, 0, 31, 0, 0, 0, 3, 0, 185, 0, 182, 0, 182, 0]));
  const markerReads = () => f.events.filter(([action, uuid]) =>
    action === 'read' && uuid === f.metadata.CHAR_LOCAL_WIFI_MARKERS).length;
  assert.equal(markerReads(), 0);
  await assert.rejects(f.sync({ ...recording, markersRequired: true }, { transport: 'local_wifi' }),
    { code: 'BOTA_UPLOAD_WIFI_MARKERS_UNSUPPORTED' });
  assert.equal(preflights, 3);
  assert.equal(markerReads(), 1);
  assert.equal(f.http.length, 0);
  assert.equal(f.managed().length, 0);
  await assert.rejects(attempt(), { code: 'BOTA_UPLOAD_HTTP_409' });
  assert.equal(markerReads(), 1, 'ordinary local WiFi skips the optional marker read');
  assert.equal(preflights, 4); assert.equal(f.http.length, 1);
  assert.equal(f.http[0].body.upload_method, 'unknown');
  assert.equal(f.http[0].body.recording_uuid, recording.uuid);
  assert.equal(f.fileOpens, 0);
  assert.equal(f.events.filter(event => event[0] === 'write' && event[1] !== f.metadata.CHAR_TIME_SYNC).length, 0);
});
