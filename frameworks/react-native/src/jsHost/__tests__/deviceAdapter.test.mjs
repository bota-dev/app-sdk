import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { loadSource } from './loadSource.mjs';

const { createGeneratedJsCore } = loadSource('core.ts');
const { createJsDeviceAdapter } = loadSource('deviceAdapter.ts');

function fixture(options = {}) {
  const core = options.core ?? createGeneratedJsCore();
  const metadata = core.codec('protocolMetadata', {});
  const calls = [];
  const saved = new Map();
  const values = new Map([
    [metadata.CHAR_SERIAL_NUMBER, Buffer.from('C8SU2XXWHI')],
    [metadata.CHAR_MODEL_NUMBER, Buffer.from('Bota Note')],
    [metadata.CHAR_FIRMWARE_REVISION, Buffer.from('1.2.3')],
    [metadata.CHAR_HARDWARE_REVISION, Buffer.from('rev1')],
    [metadata.CHAR_PAIRING_STATE, Uint8Array.of(2)],
    [metadata.CHAR_DEVICE_SETTINGS, Uint8Array.of(2, 3, 1, 2, 3, 18, 18, 0, 60, 131, 0, 0)],
  ]);
  const unusedFile = async () => { throw new Error('Unexpected file IO'); };
  const ports = { apiVersion: 1, platform: options.platform ?? 'ios', randomBytes: length => Uint8Array.from({ length }, (_, index) => index + 1),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.files ? { files: { open: unusedFile, metadata: unusedFile, append: unusedFile, truncate: unusedFile,
      read: unusedFile, finalize: unusedFile, remove: unusedFile, ...options.files } } : {}),
    ...(options.network ? { network: options.network } : {}),
    persistence: { namespace: 'account/project/user', async load(key) { return saved.get(key) ?? null; },
      async save(key, value) { saved.set(key, value); }, async remove(key) { saved.delete(key); } },
    ble: {
      async scan() { return { async remove() { calls.push('stop-scan'); } }; },
      async connect(id) { calls.push(['connect', id]); }, async discoverServices(id) { calls.push(['discover', id]); },
      async disconnect(id) { calls.push(['disconnect', id]); }, async getMtu() { return 247; },
      async read(address) { calls.push(['read', address]); const value = values.get(address.characteristicUuid);
        if (!value && [metadata.CHAR_RECORDING_ACCESS_CHALLENGE, metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT, metadata.CHAR_RECORDING_CAPABILITIES, metadata.CHAR_LOCAL_WIFI_MARKERS].includes(address.characteristicUuid)) {
          throw Object.assign(new Error('Optional extension is absent'), { code: 'characteristic_not_found', ...address });
        }
        if (!value) throw new Error(`No fixture for ${address.characteristicUuid}`); return Uint8Array.from(value); },
      async write(address, bytes) { calls.push(['write', address, Array.from(bytes)]); },
      async subscribe() { return { async remove() {} }; },
    },
  };
  options.preparePorts?.(ports);
  return { core, calls, saved, values, metadata, ports, adapter: createJsDeviceAdapter(core, ports, options.adapterOptions) };
}
test('reset HTTPS inactivity aborts a pending TCP open and releases the owner', async t => {
  const { relayResetStream } = loadSource('resetHttps.ts');
  const f = fixture();
  const controller = new AbortController();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let aborted = false;
  f.ports.openResetSocket = ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('cancelled')); });
  });
  try {
    const opening = relayResetStream(f.core, f.ports, { operation: 'ResetHttps', signal: controller.signal },
      {}, work => work(), () => {}, [1,3,64,0], 1, 67, null, () => assert.fail('cleanup'));
    t.mock.timers.tick(30_000);
    await assert.rejects(opening, /cancelled/);
    assert.ok(aborted);
  } finally { await f.adapter.destroy(); f.core.dispose(); }
});

test('reset HTTPS keeps ownership until a late write settles and reports failed teardown', async () => {
  const { relayResetStream } = loadSource('resetHttps.ts');
  const f = fixture();
  const controller = new AbortController();
  let indicate, finishWrite, writing, cleanupError, done = false, closed = false;
  const blocked = new Promise(resolve => { writing = resolve; });
  f.ports.openResetSocket = async () => ({
    async read() { return Uint8Array.of(1); }, async write() {}, async close() { closed = true; },
  });
  f.ports.ble.subscribe = async (_, listener) => {
    indicate = listener;
    return { async remove() { throw new Error('remove failed'); } };
  };
  f.ports.ble.write = async (_, bytes) => {
    const head = bytes.slice(1, 9);
    if (bytes[0] === 1) indicate(Uint8Array.of(2, ...head, ...bytes.slice(9, 12)));
    else {
      indicate(Uint8Array.of(4, ...head, 0));
      await new Promise(resolve => { finishWrite = resolve; writing(); });
    }
  };
  try {
    const transfer = relayResetStream(f.core, f.ports, { operation: 'ResetHttps', signal: controller.signal },
      {}, work => work(), () => {}, [1,3,64,0], 1, 67, null, error => { cleanupError = error; })
      .finally(() => { done = true; });
    await blocked;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(done, false);
    assert.ok(closed);
    finishWrite();
    await assert.rejects(transfer);
    assert.equal(cleanupError.message, 'remove failed');
  } finally { await f.adapter.destroy(); f.core.dispose(); }
});

for (const receipt of [false, true]) {
  test(`reset HTTPS ${receipt ? 'receipt only' : 'claim'} tunnels bytes without legacy operations`, async () => {
    const f = fixture();
    let indicate, removed = false, closed = false, upstream;
    const writes = [];
    const state = receipt ? 3 : 0;
    f.ports.ble.ensureSecure = async () => {};
    f.ports.ble.hasService = async (_id, service) => service === f.metadata.SERVICE_BOTA_RESET_HTTPS;
    f.values.set(f.metadata.CHAR_RESET_HTTPS, Uint8Array.of(1,state,64,0));
    let unblock, unblockClose;
    const closedRead = new Promise(resolve => { unblockClose = resolve; });
    const first = new Promise(resolve => { unblock = resolve; });
    f.ports.openResetSocket = async () => ({
      async write(bytes) { upstream = Array.from(bytes); unblock(Uint8Array.of(21,22)); },
      async read() { return writes.length === 1 ? first : closedRead; },
      async close() { closed = true; unblockClose(new Uint8Array()); },
    });
    const subscribe = f.ports.ble.subscribe;
    f.ports.ble.subscribe = async (endpoint, listener, ...args) => {
      if (endpoint.characteristicUuid !== f.metadata.CHAR_RESET_HTTPS) return subscribe(endpoint, listener, ...args);
      assert.equal(endpoint.subscriptionType, 'indication');
      indicate = listener;
      return { async remove() { removed = true; } };
    };
    try {
      await f.adapter.configure({});
      const device = await f.adapter.connectSelected({ id:'selected', rssi:-50, discoveredAtMs:0 });
      f.ports.ble.write = async (endpoint, bytes, response) => {
        assert.equal(endpoint.characteristicUuid, f.metadata.CHAR_RESET_HTTPS);
        assert.equal(response, true);
        writes.push(bytes);
        const head = bytes.slice(1,9);
        if (writes.length === 1) {
          indicate(Uint8Array.of(2,...head,...bytes.slice(9,12)));
          indicate(Uint8Array.of(3,...head,12,13,14));
        } else indicate(Uint8Array.of(4,...head,0));
      };
      const claim = { id:'cmd_example',session:'12'.repeat(16) };
      const open = f.ports.openResetSocket;
      delete f.ports.openResetSocket;
      await assert.rejects(f.adapter.readResetHttpsState(device));
      f.ports.openResetSocket = open;
      assert.equal(await f.adapter.readResetHttpsState(device),state);
      await assert.rejects(f.adapter.relayResetHttps(device,receipt ? claim : null));
      assert.equal(writes.length,0);
      await f.adapter.relayResetHttps(device,receipt ? null : claim);
      assert.deepEqual(upstream,[12,13,14]);
      assert.equal(writes.length,2);
      assert.equal(writes[0].length,receipt ? 12 : 60);
      assert.equal(writes[0][9],receipt ? 2 : 1);
      if (!receipt) assert.deepEqual([...writes[0].slice(28)], [...createHash('sha256').update('cmd_example').digest()]);
      assert.deepEqual([...writes[1].slice(9)],[21,22]);
      assert.ok(removed && closed);
    } finally { await f.adapter.destroy(); f.core.dispose(); }
  });
}

for (const serialMatches of [true, false]) {
  test(`system-connected nonadvertising candidate ${serialMatches ? 'reconnects after' : 'is rejected by'} Rust serial verification`,
    { timeout: 5000 }, async () => {
      const f = fixture(), expected = 'C8SU2XXWHI', connects = [], reads = [], disconnects = [];
      if (!serialMatches) f.values.set(f.metadata.CHAR_SERIAL_NUMBER, Buffer.from('OTHER00001'));
      const { createBlePlxPort } = loadSource('blePlx.ts');
      const peripheral = { id: 'system-note', name: 'Bota Note', rssi: null, mtu: 247,
        async discoverAllServicesAndCharacteristics() { return this; } };
      f.ports.ble = createBlePlxPort({
        startDeviceScan() {}, stopDeviceScan() {},
        async connectedDevices() { return [peripheral]; },
        async connectToDevice(id) { connects.push(id); return peripheral; },
        async cancelDeviceConnection(id) { disconnects.push(id); return peripheral; },
        async requestMTUForDevice() { return peripheral; },
        async readCharacteristicForDevice(_id, _service, characteristic) {
          reads.push(characteristic);
          const value = f.values.get(characteristic);
          if (!value) throw new Error(`No fixture for ${characteristic}`);
          return { value: Buffer.from(value).toString('base64') };
        },
        async writeCharacteristicWithResponseForDevice() { return {}; },
        onDeviceDisconnected() { return { remove() {} }; },
        monitorCharacteristicForDevice() { return { remove() {} }; },
        cancelTransaction() {},
      });
      try {
        await f.adapter.configure({});
        const reconnecting = f.adapter.reconnect(expected, { scanTimeoutMs: 10, connectionTimeoutMs: 1000 });
        if (serialMatches) {
          const device = await reconnecting;
          assert.equal(device.serialNumber, expected);
          assert.equal(device.id, peripheral.id);
        } else {
          await assert.rejects(reconnecting, error => error.code === 'device_not_found');
          assert.deepEqual(disconnects, [peripheral.id]);
        }
        assert.deepEqual(connects, [peripheral.id]);
        assert.equal(reads[0], f.metadata.CHAR_SERIAL_NUMBER);
      } finally { await f.adapter.destroy(); f.core.dispose(); }
    });
}

const writesBeyondTimeSync = f => f.calls.filter(call => Array.isArray(call) && call[0] === 'write'
  && call[1].characteristicUuid !== f.metadata.CHAR_TIME_SYNC);

test('Android power cycles retire the secure link and reconnect to the paired device without a peripheral event',
  { timeout: 5000 }, async t => {
    const f = controlFixture({ platform: 'android' });
    const { createSecureBlePlxPort } = loadSource('bleSecurity.ts');
    const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
    const peripheral = { id: 'android-pin', mtu: 247,
      async discoverAllServicesAndCharacteristics() { return this; } };
    const connects = [], losses = [], events = [];
    let onPower, bonds = 0, probes = 0, extraMtuRequests = 0;
    f.values.set(f.metadata.CHAR_LINK_SECURITY, Uint8Array.of(1, 1, 16, 0));
    f.ports.ble = createSecureBlePlxPort({
      state: async () => 'PoweredOn', onStateChange(listener) { onPower = listener; return { remove() {} }; },
      onDeviceDisconnected(_id, callback) { losses.push(callback); return { remove() {} }; },
      async connectToDevice(id, options) { connects.push([id, options.autoConnect === true]); return peripheral; },
      async isDeviceConnected() { probes++; return true; },
      async cancelDeviceConnection() { return peripheral; }, async requestMTUForDevice() { extraMtuRequests++; return peripheral; },
      async readCharacteristicForDevice(_id, _service, characteristic) {
        return { value: Buffer.from(f.values.get(characteristic)).toString('base64') };
      },
      async writeCharacteristicWithResponseForDevice() { return {}; },
      monitorCharacteristicForDevice() { return { remove() {} }; }, cancelTransaction() {},
    }, { platform: 'android', bonding: { async ensureBond() { bonds++; }, async cancelBond() {} } });
    const runtime = createBotaReactNativeJsRuntime(f.ports, {
      backgroundBle: { setActive() {}, isAvailable: () => true, canRecover: () => true },
    });
    t.after(async () => { await runtime.client.destroy(); await f.adapter.destroy(); f.core.dispose(); });
    await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
    const manager = runtime.client.devices;
    const first = await manager.connect({ id: peripheral.id, rssi: -60, discoveredAt: new Date(0) });
    manager.enableAutoReconnect(first.serialNumber);
    await manager.getStatus(first);
    manager.on('bluetoothReady', () => events.push('ready'));
    manager.on('deviceDisconnected', () => events.push('lost'));
    onPower('PoweredOff'); onPower('PoweredOff');
    assert.equal(manager.isConnected(first.id), false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(connects.length, 1, 'a powered-off adapter must not start Android autoConnect');
    const restored = new Promise(resolve => manager.once('deviceConnected', resolve));
    onPower('PoweredOn'); onPower('PoweredOn');
    const second = await restored;
    assert.equal(second.serialNumber, first.serialNumber);
    // Android emits an ID only. A late event from before radio-off is routed
    // to the *current* listener of this same MAC by react-native-ble-plx.
    losses[1](null, peripheral);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(probes, 1);
    assert.deepEqual(manager.getConnectedDevices(), [second]);
    assert.deepEqual(connects, [[first.id, false], [first.id, true]]);
    assert.equal(extraMtuRequests, 0, 'both physical links already negotiated MTU during connect');
    assert.equal(first.mtu, 247);
    assert.equal(second.mtu, 247);
    assert.equal(bonds, 2, 'the replacement performs its own link-security admission');
    assert.deepEqual(events, ['lost', 'ready']);
    await manager.pauseAutoReconnect();
    onPower('PoweredOff'); onPower('PoweredOn');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(connects.length, 2, 'explicit pause survives a power cycle');
    assert.deepEqual(manager.getConnectedDevices(), []);
  });

function controlFixture(options = {}) {
  const f = fixture(options);
  f.values.set(f.metadata.CHAR_DEVICE_STATUS, Buffer.from('3200000200000000290004000163', 'hex'));
  const settings = f.core.codec('decodeConnectionSettings', { bytes: [2, 3, 1, 2, 3, 18, 18, 0, 60, 131, 0, 0] });
  const gate = () => {
    let release, enter;
    const entered = new Promise(resolve => { enter = resolve; });
    const pending = new Promise(resolve => { release = resolve; });
    return { entered, pending, release, enter };
  };
  return { ...f, settings, gate };
}

test('a switch checks the current device local WiFi profile without starting a network or upload', async () => {
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const f = controlFixture({ files: { async flush() {} } });
  f.ports.localWifi = { preflight: assert.fail, join: assert.fail };
  const runtime = createBotaReactNativeJsRuntime(f.ports);
  const signal = new AbortController().signal;
  try {
    await runtime.client.configure({ logLevel: 'none' });
    const device = await runtime.client.devices.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
    const capability = f.metadata.CHAR_LOCAL_WIFI_CAPABILITIES;
    const storage = Uint8Array.of(1, 2, 24, 0, 127, 1, 0, 0, 0, 4, 0, 4, 244, 0, 16, 0, 8, 0, 0, 0, 16, 0, 0, 0);
    f.values.set(f.metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT, storage);
    const profile = Uint8Array.of(2, 2, 16, 0, 31, 0, 0, 0, 3, 0, 185, 0, 182, 0, 182, 0);
    f.values.set(capability, profile);
    f.calls.length = 0;
    await assert.rejects(runtime.supportsLocalWifiHandoff({ ...device, id: 'other' }, signal), { code: 'identity_mismatch' });
    await assert.rejects(runtime.supportsLocalWifiHandoff(device, AbortSignal.abort()), { code: 'operation_cancelled' });
    assert.equal(f.calls.length, 0);
    assert.equal(await runtime.supportsLocalWifiHandoff(device, signal), false, 'no signed recovery');
    storage[5] = 3;
    f.calls.length = 0;
    assert.equal(await runtime.supportsLocalWifiHandoff(device, signal), true);
    assert.deepEqual(f.calls, [['read', { peripheralId: device.id,
      serviceUuid: f.metadata.SERVICE_BOTA_UPLOAD_EXTENSIONS,
      characteristicUuid: f.metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT }], ['read', { peripheralId: device.id,
      serviceUuid: f.metadata.SERVICE_BOTA_LOCAL_WIFI, characteristicUuid: capability }]]);
    const extension = f.metadata.CHAR_LOCAL_WIFI_MARKERS;
    assert.equal(extension, 'B07A000B-0004-1000-8000-00805F9B34FB');
    assert.equal(await runtime.supportsLocalWifiHandoff(device, signal, true), false, 'ordinary device');
    for (const bytes of [[], [0], [2], [1, 0], [1]]) {
      f.values.set(extension, Uint8Array.from(bytes));
      assert.equal(await runtime.supportsLocalWifiHandoff(device, signal, true), bytes.length === 1 && bytes[0] === 1);
    }
    profile[0] = 1;
    await assert.rejects(runtime.supportsLocalWifiHandoff(device, signal));
    f.values.delete(capability);
    await assert.rejects(runtime.supportsLocalWifiHandoff(device, signal));
    assert.equal(writesBeyondTimeSync(f).length, 0);
  } finally { await runtime.client.destroy(); f.core.dispose(); }
});

async function factorySession(t, secure = true) {
  const f = controlFixture(), m = f.metadata, writes = [], probes = [];
  const proof = m.CHAR_FACTORY_CHALLENGE, leaf = m.CHAR_DEVICE_CERT, ack = m.CHAR_CERTIFICATE_RECEIPT;
  const first = [1, 0, ...Array(16).fill(0)];
  const state = { page: 0, pending: 0, preflight: first, result: undefined, malformed: false };
  let received = [];
  if (secure) f.ports.ble.ensureSecure = async () => { probes.push('secured'); };
  f.ports.ble.getMtu = async () => 23;
  const read = f.ports.ble.read;
  f.ports.ble.read = async (address, context) => {
    const id = address.characteristicUuid;
    if (id === m.CHAR_FACTORY_SIGNATURE) {
      return Uint8Array.of(state.malformed ? 0 : state.page, 4, ...Array(16).fill(state.page + 1));
    }
    if (id === ack) {
      if (!received.length) return Uint8Array.from(state.preflight);
      if (state.readReceipt) return state.readReceipt(context);
      if (state.pending-- > 0) return Uint8Array.from(first);
      if (state.result) return Uint8Array.from(state.result);
      return Uint8Array.of(1, 1, ...createHash('sha256').update(Buffer.from(received)).digest().subarray(0, 16));
    }
    return read(address, context);
  };
  const write = f.ports.ble.write;
  f.ports.ble.write = async (address, payload, response, context) => {
    const id = address.characteristicUuid;
    if (![proof, leaf].includes(id)) return write(address, payload, response, context);
    assert.equal(response, true);
    assert.equal(address.serviceUuid, m.SERVICE_BOTA_AUTH);
    assert.ok(payload.length <= 20);
    writes.push([...payload]);
    if (id === proof && payload[0] === 3) state.page = payload[1];
    if (id === leaf) received.push(...payload.subarray(2));
    state.onWrite?.();
  };
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const runtime = createBotaReactNativeJsRuntime(f.ports);
  await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
  const manager = runtime.client.devices;
  t.after(async () => {
    await runtime.client.destroy();
    await f.adapter.destroy();
    f.core.dispose();
  });
  const device = await manager.connect({ id: 'pin', rssi: -50, discoveredAt: new Date(0) });
  probes.length = 0;
  return { ...f, device, manager, state, writes, probes, received };
}

for (const purpose of ['bind', 'recover']) {
  test('Online factory proof signs only the selected purpose on a protected link: ' + purpose, async t => {
    const { manager, device, writes, probes } = await factorySession(t);
    const signature = await manager.signFactoryChallenge(device, { purpose, challenge: '0a'.repeat(16) + 'bb'.repeat(16) });
    assert.deepEqual(probes, ['secured']);
    assert.equal(signature, ['01','02','03','04'].map(s => s.repeat(16)).join(''));
    const tag = purpose === 'bind' ? 1 : 2;
    assert.deepEqual(writes, [[tag,0,...Array(16).fill(10)], [tag,1,...Array(16).fill(187)], [3,0], [3,1], [3,2], [3,3]]);
  });
}

test('Online factory proof rejects stale handles and malformed requests before any write', async t => {
  const { manager, device, writes, state } = await factorySession(t);
  const request = { purpose:'bind', challenge:'0a'.repeat(32) };
  await assert.rejects(manager.signFactoryChallenge({ ...device }, request));
  await assert.rejects(manager.writeDeviceCertificateWithReceipt({ ...device }, 'cert', 'key'));
  await assert.rejects(manager.signFactoryChallenge(device, { ...request, challenge:'aa' }));
  await assert.rejects(manager.signFactoryChallenge(device, { ...request, purpose:'other' }));
  assert.equal(writes.length, 0);
  state.malformed = true;
  await assert.rejects(manager.signFactoryChallenge(device, request));
});

test('Online factory proof refuses a basic BLE port without writing any credentials', async t => {
  const { manager, device, writes } = await factorySession(t, false);
  await assert.rejects(manager.signFactoryChallenge(device, { purpose:'bind', challenge:'0a'.repeat(32) }), /ble_security_required/);
  await assert.rejects(manager.writeDeviceCertificateWithReceipt(device, 'cert', 'key'), /ble_security_required/);
  assert.equal(writes.length, 0);
});

test('Online certificate receipt covers exact reassembled bytes including both line feeds', async t => {
  const { manager, device, state, writes, probes, received } = await factorySession(t);
  state.pending = 1;
  await manager.writeDeviceCertificateWithReceipt(device, ' cert data '.repeat(3), ' key\n');
  assert.deepEqual(probes, ['secured']);
  assert.equal(Buffer.from(received).toString(), ' cert data '.repeat(3).trim() + '\nkey\n');
  assert.ok(writes.length > 1);
  writes.forEach((packet, i) => assert.deepEqual(packet.slice(0,2), [i,writes.length]));
});

test('Online certificate preflight rejects incompatible firmware before a write', async t => {
  const { manager, device, state, writes } = await factorySession(t);
  state.preflight = [1, 1];
  await assert.rejects(manager.writeDeviceCertificateWithReceipt(device, 'cert', 'key'));
  assert.equal(writes.length, 0);
});

for (const status of [1,2]) {
  test('Online certificate rejects stale digest or failed storage without replay, status ' + status, async t => {
    const { manager, device, state, writes } = await factorySession(t);
    state.result = [1, status, ...Array(16).fill(255)];
    await assert.rejects(manager.writeDeviceCertificateWithReceipt(device, 'cert', 'key'));
    assert.equal(writes.length, 1);
  });
}

test('Online certificate drops remaining chunks after a scope change', async t => {
  const { manager, device, state, writes, ports } = await factorySession(t);
  state.onWrite = () => { ports.persistence.namespace = 'other-project'; };
  await assert.rejects(manager.writeDeviceCertificateWithReceipt(device, 'cert'.repeat(45), 'key'));
  assert.equal(writes.length, 1);
});

for (const [phase, characteristic, proof, timeout, expectedWrites] of [
  ['serial read', 'CHAR_SERIAL_NUMBER', true, 30_000, 0],
  ['security probe', null, false, 120_000, 0],
  ['challenge write', 'CHAR_FACTORY_CHALLENGE', true, 30_000, 1],
  ['signature read', 'CHAR_FACTORY_SIGNATURE', true, 30_000, 3],
  ['certificate preflight', 'CHAR_CERTIFICATE_RECEIPT', false, 8_000, 0],
  ['credential write', 'CHAR_DEVICE_CERT', false, 120_000, 1],
]) {
  test('Online factory cancels a stalled ' + phase + ' and joins the port before releasing the lane', async t => {
    const { manager, device, ports, metadata, gate, writes, probes } = await factorySession(t);
    const ble = ports.ble, started = gate();
    const method = !characteristic ? 'ensureSecure' : phase.endsWith('write') ? 'write' : 'read';
    const original = ble[method];
    let stalled;
    ble[method] = async (...args) => {
      const result = await original(...args);
      if (!stalled && (!characteristic || args[0].characteristicUuid === metadata[characteristic])) {
        stalled = args.at(-1).signal;
        started.enter();
        await started.pending; // The provider acknowledges cancellation late.
      }
      return result;
    };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const sign = () => manager.signFactoryChallenge(device, { purpose: 'bind', challenge: 'ab'.repeat(32) });
    let settled = false;
    const first = (proof ? sign() : manager.writeDeviceCertificateWithReceipt(device, 'cert'.repeat(30), 'key'))
      .then(() => 'unexpected success', error => error.code).finally(() => { settled = true; });
    await started.entered;
    const before = probes.length;
    const second = sign();
    try {
      t.mock.timers.tick(timeout - 1);
      assert.equal(stalled.aborted, false);
      t.mock.timers.tick(1);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(stalled.aborted, true);
      assert.equal(settled, false);
      assert.equal(probes.length, before);
      assert.equal(writes.length, expectedWrites);
    } finally {
      started.release();
      await second;
    }
    assert.equal(await first, 'timeout');
    assert.equal(writes.length, expectedWrites + 6);
  });
}

for (const proof of [true, false]) {
  test('Online factory discards a late ' + (proof ? 'signature' : 'receipt') + ' before timer dispatch', async t => {
    const { manager, device, ports, metadata, writes } = await factorySession(t);
    let now = 0, pages = 0;
    t.mock.method(performance, 'now', () => now);
    const read = ports.ble.read;
    ports.ble.read = async (address, context) => {
      const value = await read(address, context);
      if (address.characteristicUuid === metadata.CHAR_FACTORY_SIGNATURE && ++pages === 4) now = 30_000;
      if (address.characteristicUuid === metadata.CHAR_CERTIFICATE_RECEIPT && writes.length) now = 8_000;
      return value;
    };
    await assert.rejects(proof
      ? manager.signFactoryChallenge(device, { purpose: 'recover', challenge: 'ab'.repeat(32) })
      : manager.writeDeviceCertificateWithReceipt(device, 'cert', 'key'), { code: 'timeout' });
    assert.equal(writes.length, proof ? 6 : 1);
  });
}

test('Online certificate caps MTU 23 transfers at 255 existing provisioning frames', async t => {
  const { manager, device, writes } = await factorySession(t);
  await assert.rejects(manager.writeDeviceCertificateWithReceipt(device, 'c'.repeat(2039), 'k'.repeat(2040)),
    { code: 'payload_too_large' });
  assert.equal(writes.length, 0);
  await manager.writeDeviceCertificateWithReceipt(device, 'c'.repeat(2039), 'k'.repeat(2039));
  assert.equal(writes.length, 255);
  assert.deepEqual(writes.at(-1).slice(0, 2), [254, 255]);
});

test('Online certificate cancels an overdue receipt read without replay or leaving a live request', async t => {
  const { manager, device, state, writes, gate } = await factorySession(t);
  const started = gate();
  let cancelled = false;
  state.readReceipt = context => new Promise((_, reject) => {
    context.signal.addEventListener('abort', () => { cancelled = true; reject(new Error('cancelled')); }, { once: true });
    started.enter();
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = manager.writeDeviceCertificateWithReceipt(device, 'cert', 'key');
  const rejected = assert.rejects(pending, error => error.code === 'timeout');
  await started.entered;
  t.mock.timers.tick(8000);
  assert.equal(cancelled, true);
  await rejected;
  assert.equal(writes.length, 1);
});

test('Online certificate errors do not echo credentials from a failed write', async t => {
  const { manager, device, state, writes } = await factorySession(t);
  state.onWrite = () => { throw Error('peripheral echoed sensitive-material'); };
  await assert.rejects(manager.writeDeviceCertificateWithReceipt(device, 'cert', 'sensitive-material'),
    error => error.code === 'certificate_installation_unconfirmed' && !error.message.includes('sensitive-material'));
  assert.equal(writes.length, 1);
});

async function connectionOwnershipFixture(t, { samePeripheral = false } = {}) {
  const f = controlFixture(), observers = new Map(), removed = [], statusReads = [];
  const oldSerial = 'PIN0000001', nextSerial = 'NOTE000001';
  const oldId = 'pin', nextId = samePeripheral ? oldId : 'note';
  let selectedSerial = oldSerial;
  const read = f.ports.ble.read;
  f.ports.ble.read = async (address, ...args) => {
    const serial = address.peripheralId === nextId && (!samePeripheral || selectedSerial === nextSerial) ? nextSerial : oldSerial;
    if (address.characteristicUuid === f.metadata.CHAR_SERIAL_NUMBER) return Buffer.from(serial);
    if (address.characteristicUuid === f.metadata.CHAR_MODEL_NUMBER) return Buffer.from(serial === oldSerial ? 'bota_pin' : 'bota_note');
    if (address.characteristicUuid === f.metadata.CHAR_DEVICE_STATUS) {
      const bytes = Buffer.from(f.values.get(f.metadata.CHAR_DEVICE_STATUS));
      bytes[0] = serial === oldSerial ? 23 : 91;
      statusReads.push(address.peripheralId);
      return bytes;
    }
    return read(address, ...args);
  };
  f.ports.ble.observeDisconnect = async (id, listener) => {
    observers.set(id, listener);
    return { async remove() { if (observers.get(id) === listener) observers.delete(id); } };
  };
  f.ports.ble.disconnect = async id => { f.calls.push(['disconnect', id]); observers.get(id)?.(); };
  f.ports.ble.scan = async (_duplicates, candidate) => {
    candidate({ peripheral_id: nextId, name: 'Bota Note', advertised_address: null, rssi: -50 });
    return { async remove() {} };
  };
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const runtime = createBotaReactNativeJsRuntime(f.ports);
  await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
  const manager = runtime.client.devices;
  manager.on('deviceDisconnected', id => removed.push(id));
  t.after(async () => {
    await manager.pauseAutoReconnect().catch(() => {});
    for (const device of manager.getConnectedDevices()) await manager.disconnect(device).catch(() => {});
    await runtime.client.destroy().catch(() => {});
    await f.adapter.destroy().catch(() => {});
    f.core.dispose();
  });
  return { ...f, runtime, manager, observers, removed, statusReads, oldId, nextId, oldSerial, nextSerial,
    connectOld: () => manager.connect({ id: oldId, rssi: -50, discoveredAt: new Date(0) }),
    connectNext: method => {
      selectedSerial = nextSerial;
      return method === 'reconnect' ? manager.reconnect(nextSerial, { scanTimeout: 1_000 })
        : manager.connect({ id: nextId, rssi: -50, discoveredAt: new Date(0) });
    } };
}

for (const method of ['connect', 'reconnect']) {
  test(`real manager ${method} replacement retires the previous link before publishing the new owner`, { timeout: 5000 }, async t => {
    const f = await connectionOwnershipFixture(t), old = await f.connectOld();
    const lateDisconnect = f.observers.get(old.id);
    const current = await f.connectNext(method);
    assert.deepEqual(f.manager.getConnectedDevices(), [current]);
    assert.equal(f.manager.isConnected(old.id), false);
    assert.deepEqual(f.removed, [old.id]);
    const before = f.calls.length;
    await assert.rejects(f.manager.getStatus(old), error => error.code === 'NOT_CONNECTED');
    await assert.rejects(f.manager.disconnect(old), error => error.code === 'NOT_CONNECTED');
    assert.equal(f.calls.length, before, 'stale handles must not read or disconnect the replacement');
    lateDisconnect();
    assert.deepEqual(f.manager.getConnectedDevices(), [current], 'a late old callback cannot retire the replacement');
    assert.equal((await f.manager.getStatus(current)).batteryLevel, 91);
    assert.deepEqual(f.statusReads, [current.id]);
    await f.manager.disconnect(current);
    assert.deepEqual(f.manager.getConnectedDevices(), []);
  });
}

test('real manager rejects a stale serial when a replacement reuses the peripheral ID', { timeout: 5000 }, async t => {
  const f = await connectionOwnershipFixture(t, { samePeripheral: true }), old = await f.connectOld();
  const current = await f.connectNext('connect'), before = f.calls.length;
  await assert.rejects(f.manager.getStatus(old), error => error.code === 'NOT_CONNECTED');
  await assert.rejects(f.manager.disconnect(old), error => error.code === 'NOT_CONNECTED');
  assert.equal(f.calls.length, before);
  assert.deepEqual(f.manager.getConnectedDevices(), [current]);
});

test('failed new adoption leaves the already released previous device retired', { timeout: 5000 }, async t => {
  const f = await connectionOwnershipFixture(t), old = await f.connectOld();
  const connect = f.ports.ble.connect;
  f.ports.ble.connect = async (id, context) => { if (id === f.nextId) throw new Error('synthetic new connection failure'); await connect(id, context); };
  await assert.rejects(f.connectNext('connect'));
  assert.deepEqual(f.manager.getConnectedDevices(), []);
  assert.deepEqual(f.removed, [old.id]);
  await assert.rejects(f.manager.getStatus(old), error => error.code === 'NOT_CONNECTED');
});

test('intentional replacement does not enqueue an automatic reconnect to the departed serial', { timeout: 5000 }, async t => {
  const f = await connectionOwnershipFixture(t);
  await f.connectOld();
  f.manager.enableAutoReconnect(f.oldSerial);
  // An ordinary read joins the actual watchdog setup before replacement starts.
  await f.manager.getStatus(f.manager.getConnectedDevices()[0]);
  const current = await f.connectNext('connect');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(f.manager.getConnectedDevices(), [current]);
  assert.deepEqual(f.calls.filter(value => Array.isArray(value) && value[0] === 'connect').map(value => value[1]), [f.oldId, f.nextId]);
  assert.deepEqual(f.removed, [f.oldId]);
});

test('failed replacement cleanup never publishes a new connection or pretends the previous disconnect succeeded', { timeout: 5000 }, async t => {
  const f = await connectionOwnershipFixture(t), old = await f.connectOld();
  const failure = new Error('synthetic old disconnect failure');
  f.ports.ble.disconnect = async () => { throw failure; };
  await assert.rejects(f.connectNext('connect'));
  assert.deepEqual(f.removed, []);
  assert.deepEqual(f.manager.getConnectedDevices(), [old]);
  assert.equal(f.calls.some(value => Array.isArray(value) && value[0] === 'connect' && value[1] === f.nextId), false);
});

test('manager disconnect rechecks its captured owner after asynchronous subscription removal', async () => {
  const { DeviceManager } = loadSource('../managers/DeviceManager.ts');
  const { withCompatibilityClient, reportCompatibilityDisconnection } = loadSource('../compatibility/runtime.ts');
  const old = { id: 'old', serialNumber: 'OLD0000001', connectionState: 'connected' };
  const next = { id: 'next', serialNumber: 'NEXT000001', connectionState: 'connected' };
  let release, entered, current, disconnects = 0;
  const blocked = new Promise(resolve => { release = resolve; });
  const removing = new Promise(resolve => { entered = resolve; });
  const client = { devices: {
    async connect(device) { if (current) reportCompatibilityDisconnection(client); current = device; return device; },
    async disconnect() { disconnects++; current = undefined; },
    async subscribeToStatus() { return { async remove() { entered(); await blocked; } }; },
  } };
  const manager = withCompatibilityClient(client, () => new DeviceManager());
  try {
    await manager.connect(old);
    manager.subscribeToStatus(old, () => {});
    const disconnecting = manager.disconnect(old);
    const rejected = assert.rejects(disconnecting, error => error.code === 'NOT_CONNECTED');
    await removing;
    await manager.connect(next);
    release(); await rejected;
    assert.equal(disconnects, 0);
    assert.deepEqual(manager.getConnectedDevices(), [next]);
  } finally { release(); manager.destroy(); }
});

test('actual runtime log unsubscribe joins scope-retired STOP and destruction without false cleanup failure', { timeout: 5000 }, async () => {
  const scope = new AbortController(), f = controlFixture({ signal: scope.signal });
  const submitted = f.gate(), removed = f.gate();
  const write = f.ports.ble.write;
  f.ports.ble.write = async (...args) => {
    await write(...args);
    if (args[0].characteristicUuid === f.metadata.CHAR_DEVICE_LOG_CONTROL && args[1][0] === 0) {
      submitted.enter(); await submitted.pending;
    }
  };
  f.ports.ble.subscribe = async address => ({ async remove() {
    if (address.characteristicUuid === f.metadata.CHAR_DEVICE_LOG_DATA) {
      removed.enter(); await removed.pending;
    }
  } });
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const runtime = createBotaReactNativeJsRuntime(f.ports);
  let destruction;
  try {
    await runtime.client.configure({ logLevel: 'none' });
    const device = await runtime.client.devices.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
    const subscription = await runtime.sdk.logs.subscribe(device, () => {});
    const unsubscribing = subscription.remove();
    const cancelled = assert.rejects(unsubscribing, error => ['scope_changed', 'operation_cancelled', 'stale_host_owner'].includes(error.code));
    await submitted.entered;
    scope.abort();
    let settled = false;
    destruction = runtime.client.destroy().finally(() => { settled = true; });
    void destruction.catch(() => {});
    submitted.release(); await removed.entered;
    assert.equal(settled, false, 'destroy must join the captured monitor removal');
    removed.release(); await cancelled; await destruction;
    assert.equal(f.calls.filter(call => Array.isArray(call) && call[0] === 'disconnect').length, 1);
  } finally {
    submitted.release(); removed.release();
    await destruction?.catch(() => {}); await runtime.client.destroy().catch(() => {});
    await f.adapter.destroy(); f.core.dispose();
  }
});

test('real DeviceManager observes retired log removals and preserves genuine cleanup failures', { timeout: 5000 }, async () => {
  for (const mode of ['unsubscribe', 'destroy', 'remove-failure', 'remove-cancelled-failure', 'remove-scope_changed-failure', 'disconnect-failure']) {
    const scope = new AbortController(), f = controlFixture({ signal: scope.signal }), submitted = f.gate();
    const failure = Object.assign(new Error(`synthetic ${mode}`), {
      code: mode === 'remove-cancelled-failure' ? 'cancelled' : mode === 'remove-scope_changed-failure' ? 'scope_changed' : 'cleanup_incomplete' });
    const write = f.ports.ble.write;
    f.ports.ble.write = async (...args) => {
      await write(...args);
      if (args[0].characteristicUuid === f.metadata.CHAR_DEVICE_LOG_CONTROL && args[1][0] === 0) {
        submitted.enter(); await submitted.pending;
      }
    };
    f.ports.ble.subscribe = async address => ({ async remove() {
      if (mode.startsWith('remove-') && address.characteristicUuid === f.metadata.CHAR_DEVICE_LOG_DATA) throw failure;
    } });
    if (mode === 'disconnect-failure') f.ports.ble.disconnect = async () => { throw failure; };
    const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
    const runtime = createBotaReactNativeJsRuntime(f.ports), logs = [];
    let destruction;
    try {
      await runtime.client.configure({ logLevel: 'debug' });
      runtime.client.setLogHandler(entry => logs.push(entry));
      const device = await runtime.client.devices.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
      const unsubscribe = await runtime.client.devices.subscribeToDeviceLogs(device, () => {});
      if (mode !== 'destroy') { unsubscribe(); await submitted.entered; }
      scope.abort();
      destruction = runtime.client.destroy(); void destruction.catch(() => {});
      submitted.release();
      if (mode.endsWith('failure')) await assert.rejects(destruction, error => error === failure);
      else await destruction;
      await new Promise(resolve => setImmediate(resolve));
      if (mode.startsWith('remove-')) assert(logs.some(entry => entry.level === 'error' && entry.message.includes('device log subscription')));
    } finally {
      submitted.release(); await destruction?.catch(() => {}); await runtime.client.destroy().catch(() => {});
      runtime.client.setLogHandler(null); await f.adapter.destroy(); f.core.dispose();
    }
  }
});

test('reconnect joins timed-out late connection IO and exact disconnect before verifying the next candidate', { timeout: 5000 }, async () => {
  for (const holdDisconnect of [false, true]) {
  const f = controlFixture(), connecting = f.gate(), disconnecting = f.gate();
  const submitted = [];
  f.ports.ble.scan = async (_duplicates, candidate) => {
    for (const id of ['timed-out', 'next-probe']) candidate({ peripheral_id: id, name: 'Bota Note', advertised_address: null, rssi: id === 'timed-out' ? -40 : -50 });
    return { async remove() {} };
  };
  const connect = f.ports.ble.connect, disconnect = f.ports.ble.disconnect;
  f.ports.ble.connect = async (...args) => {
    submitted.push(['connect', args[0]]);
    if (args[0] === 'timed-out') { connecting.enter(); await connecting.pending; }
    await connect(...args);
  };
  f.ports.ble.disconnect = async (...args) => {
    submitted.push(['disconnect', args[0]]);
    if (args[0] === 'timed-out') { disconnecting.enter(); if (holdDisconnect) await disconnecting.pending; }
    await disconnect(...args);
  };
  let running;
  try {
    await f.adapter.configure({});
    running = f.adapter.reconnect('C8SU2XXWHI', { scanTimeoutMs: 1, connectionTimeoutMs: 10 });
    void running.catch(() => {});
    await connecting.entered;
    await new Promise(resolve => setTimeout(resolve, 30));
    connecting.release();
    await Promise.race([disconnecting.entered, running]);
    if (holdDisconnect) {
      assert.deepEqual(submitted, [['connect', 'timed-out'], ['disconnect', 'timed-out']]);
      assert.equal(f.saved.has('connection/C8SU2XXWHI'), false);
    }
    disconnecting.release();
    const device = await running;
    assert.equal(device.id, 'next-probe'); assert.equal(device.serialNumber, 'C8SU2XXWHI');
    assert.deepEqual(submitted, [['connect', 'timed-out'], ['disconnect', 'timed-out'], ['connect', 'next-probe']]);
  } finally {
    connecting.release(); disconnecting.release(); await running?.catch(() => {});
    await f.adapter.destroy(); f.core.dispose();
  }
  }
});

test('timed-out reconnect cleanup failure prevents another candidate and retains uncertain teardown', { timeout: 5000 }, async () => {
  const f = controlFixture(), connecting = f.gate(); const submitted = [];
  const failure = Object.assign(new Error('Exact timed-out link cleanup failed'), { code: 'cleanup_incomplete' });
  f.ports.ble.scan = async (_duplicates, candidate) => {
    for (const id of ['timed-out', 'next-probe']) candidate({ peripheral_id: id, name: 'Bota Note', advertised_address: null, rssi: id === 'timed-out' ? -40 : -50 });
    return { async remove() {} };
  };
  f.ports.ble.connect = async id => { submitted.push(id); connecting.enter(); await connecting.pending; };
  f.ports.ble.disconnect = async () => { throw failure; };
  let running;
  try {
    await f.adapter.configure({});
    running = f.adapter.reconnect('C8SU2XXWHI', { scanTimeoutMs: 1, connectionTimeoutMs: 10 });
    const rejected = assert.rejects(running, error => error === failure);
    await connecting.entered;
    await new Promise(resolve => setTimeout(resolve, 30));
    connecting.release(); await rejected;
    assert.deepEqual(submitted, ['timed-out']);
    assert.equal(f.saved.has('connection/C8SU2XXWHI'), false);
    await assert.rejects(f.adapter.syncTime({ id: 'next-probe', serialNumber: 'C8SU2XXWHI' }), { code: 'cleanup_incomplete' });
    await assert.rejects(f.adapter.destroy(), error => error === failure);
  } finally { connecting.release(); await running?.catch(() => {}); await f.adapter.destroy().catch(() => {}); f.core.dispose(); }
});

test('real DeviceManager watchdog startup orders initial reads and settings behind monitor readiness', { timeout: 5000 }, async () => {
  const f = controlFixture();
  const monitor = f.gate();
  const subscribe = f.ports.ble.subscribe;
  f.ports.ble.subscribe = async (...args) => {
    if (args[0].characteristicUuid === f.metadata.CHAR_DEVICE_STATUS) { monitor.enter(); await monitor.pending; }
    return subscribe(...args);
  };
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const runtime = createBotaReactNativeJsRuntime(f.ports);
  let reading, writing;
  try {
    await runtime.client.configure({ logLevel: 'none' });
    const device = await runtime.client.devices.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
    runtime.client.devices.enableAutoReconnect(device.serialNumber);
    await monitor.entered;
    reading = runtime.client.devices.getStatus(device);
    writing = runtime.client.devices.writeConnectionSettings(device, {
      enabled_connections: { wifi: true, cellular: true },
      heartbeat_enabled_connections: { wifi: true, cellular: true },
      upload_network_preference: ['wifi', 'ble', 'cellular'],
      power_management: { cellular_idle_timeout_seconds: 180, wifi_idle_timeout_seconds: 180 },
      streaming_enabled: false, streaming_flush_interval_seconds: 60,
    });
    // Both failures are observed immediately on the preceding single-claim implementation.
    void reading.catch(() => {}); void writing.catch(() => {});
    monitor.release();
    const [status] = await Promise.all([reading, writing]);
    assert.equal(status.batteryLevel, 50);
    assert.equal(writesBeyondTimeSync(f).filter(call => call[1].characteristicUuid === f.metadata.CHAR_DEVICE_SETTINGS).length, 1);
  } finally {
    monitor.release(); await Promise.allSettled([reading, writing]);
    await runtime.client.destroy(); await f.adapter.destroy(); f.core.dispose();
  }
});

test('ordinary control FIFO captures mutation arguments and orders read settings and subscription IO', { timeout: 5000 }, async () => {
  const f = controlFixture();
  const held = f.gate();
  const read = f.ports.ble.read;
  f.ports.ble.read = async (...args) => {
    if (args[0].characteristicUuid === f.metadata.CHAR_DEVICE_STATUS) { held.enter(); await held.pending; }
    return read(...args);
  };
  let reading, writing, watching;
  try {
    await f.adapter.configure({});
    const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
    reading = f.adapter.readStatus(); await held.entered;
    const requested = { ...device }, settings = structuredClone(f.settings);
    writing = f.adapter.writeConnectionSettings(requested, settings);
    watching = f.adapter.startStatusUpdates();
    void writing.catch(() => {}); void watching.catch(() => {});
    requested.id = 'foreign'; requested.serialNumber = 'OTHERDEVICE'; settings.enabledConnections.wifi = false;
    assert.equal(writesBeyondTimeSync(f).length, 0);
    held.release(); await Promise.all([reading, writing, watching]);
    const writes = writesBeyondTimeSync(f).filter(call => call[1].characteristicUuid === f.metadata.CHAR_DEVICE_SETTINGS);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0][2], f.core.codec('encodeConnectionSettings', { settings: f.settings, model: 'note' }));
    assert.equal(writes[0][1].peripheralId, 'selected');
  } finally { held.release(); await Promise.allSettled([reading, writing, watching]); await f.adapter.destroy(); f.core.dispose(); }
});

test('ordinary controls refuse a workflow at submission even when it finishes before the next microtask', { timeout: 5000 }, async () => {
  const f = controlFixture();
  try {
    await f.adapter.configure({});
    const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
    await f.adapter.startScan(10_000, false);
    const rejected = assert.rejects(f.adapter.syncTime(device), { code: 'operation_in_progress' });
    await f.adapter.stopScan(); await rejected;
    assert.equal(f.calls.filter(call => Array.isArray(call) && call[0] === 'write').length, 1);
  } finally { await f.adapter.destroy(); f.core.dispose(); }
});

test('discovery publishes only the structured manufacturer model, never a local-name inference', async () => {
  const f = fixture();
  const devices = [];
  f.ports.ble.advertisementMetadata = id => id === 'note' ? { deviceType: 'bota_note', serialSuffix: '67KP' } : undefined;
  f.ports.ble.scan = async (_duplicates, candidate) => {
    candidate({ peripheral_id: 'note', name: 'Bota Note 67KP', advertised_address: null, rssi: -40 });
    candidate({ peripheral_id: 'legacy-name', name: 'Bota Note FAKE', advertised_address: null, rssi: -50 });
    return { async remove() {} };
  };
  const subscription = f.adapter.onDeviceDiscovered(value => devices.push(value));
  try {
    await f.adapter.configure({});
    await f.adapter.startScan(1_000, false);
    assert.equal(devices[0].deviceType, 'bota_note');
    assert.equal(devices[0].name, 'Bota Note 67KP');
    assert.equal(devices[1].deviceType, undefined);
  } finally {
    await f.adapter.stopScan().catch(() => {});
    subscription.remove();
    await f.adapter.destroy();
    f.core.dispose();
  }
});

test('ordinary controls cannot queue behind connection identity adoption', { timeout: 5000 }, async () => {
  const f = controlFixture(); const held = f.gate(); const write = f.ports.ble.write;
  f.ports.ble.write = async (...args) => {
    if (args[0].characteristicUuid === f.metadata.CHAR_TIME_SYNC) { held.enter(); await held.pending; }
    return write(...args);
  };
  let connecting;
  try {
    await f.adapter.configure({});
    connecting = f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
    await held.entered;
    const rejected = assert.rejects(f.adapter.syncTime({ id: 'selected', serialNumber: 'C8SU2XXWHI' }), { code: 'operation_in_progress' });
    held.release(); await connecting; await rejected;
    assert.equal(f.calls.filter(call => Array.isArray(call) && call[0] === 'write').length, 1);
  } finally { held.release(); await connecting?.catch(() => {}); await f.adapter.destroy(); f.core.dispose(); }
});

test('ordinary control admission bounds pending work while preserving every accepted call', { timeout: 5000 }, async () => {
  const f = controlFixture(); const held = f.gate(); const read = f.ports.ble.read;
  f.ports.ble.read = async (...args) => {
    if (args[0].characteristicUuid === f.metadata.CHAR_DEVICE_STATUS) { held.enter(); await held.pending; }
    return read(...args);
  };
  let reading; const queued = [];
  try {
    await f.adapter.configure({});
    const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
    reading = f.adapter.readStatus(); await held.entered;
    for (let index = 0; index < 32; index++) queued.push(f.adapter.syncTime(device));
    await assert.rejects(f.adapter.syncTime(device), { code: 'operation_in_progress' });
    assert.equal(f.calls.filter(call => Array.isArray(call) && call[0] === 'write').length, 1);
    held.release(); await Promise.all([reading, ...queued]);
    assert.equal(f.calls.filter(call => Array.isArray(call) && call[0] === 'write').length, 33);
  } finally { held.release(); await Promise.allSettled([reading, ...queued]); await f.adapter.destroy(); f.core.dispose(); }
});

test('disconnect destroy and logout reject queued writes and STOP before joining ignored active cancellation', { timeout: 5000 }, async () => {
  for (const mode of ['disconnect', 'destroy', 'logout']) {
    const scope = new AbortController();
    const f = controlFixture({ signal: scope.signal }); const held = f.gate(); const read = f.ports.ble.read;
    f.ports.ble.read = async (...args) => {
      if (args[0].characteristicUuid === f.metadata.CHAR_DEVICE_STATUS) { held.enter(); await held.pending; }
      return read(...args);
    };
    let reading, teardown;
    try {
      await f.adapter.configure({});
      const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
      await f.adapter.startStatusUpdates();
      reading = f.adapter.readStatus(); const readRejected = assert.rejects(reading); await held.entered;
      const code = mode === 'logout' ? 'scope_changed' : 'operation_cancelled';
      const writeRejected = assert.rejects(f.adapter.writeConnectionSettings(device, f.settings), { code });
      const stopRejected = assert.rejects(f.adapter.stopStatusUpdates(), { code });
      let settled = false;
      if (mode === 'logout') scope.abort();
      teardown = (mode === 'disconnect' ? f.adapter.disconnect() : f.adapter.destroy()).then(() => { settled = true; });
      await Promise.all([writeRejected, stopRejected]);
      assert.equal(settled, false, `${mode} must still join the submitted read`);
      assert.equal(writesBeyondTimeSync(f).length, 0);
      held.release(); await teardown; await readRejected;
      assert.equal(settled, true);
    } finally { held.release(); await Promise.allSettled([reading, teardown]); await f.adapter.destroy(); f.core.dispose(); }
  }
});

test('physical generation loss rejects queued mutations before a replacement can reuse the same peripheral', { timeout: 5000 }, async () => {
  const f = controlFixture(); const held = f.gate(); const read = f.ports.ble.read;
  let onDisconnect;
  f.ports.ble.observeDisconnect = async (_id, callback) => { onDisconnect = callback; return { async remove() {} }; };
  f.ports.ble.read = async (...args) => {
    if (args[0].characteristicUuid === f.metadata.CHAR_DEVICE_STATUS) { held.enter(); await held.pending; }
    return read(...args);
  };
  let reading;
  try {
    await f.adapter.configure({});
    const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
    const oldDisconnect = onDisconnect;
    reading = f.adapter.readStatus(); const rejected = assert.rejects(reading); await held.entered;
    const writeRejected = assert.rejects(f.adapter.writeConnectionSettings(device, f.settings), { code: 'operation_cancelled' });
    oldDisconnect(); await writeRejected;
    assert.equal(writesBeyondTimeSync(f).length, 0);
    held.release(); await rejected;
    const replacement = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
    oldDisconnect(); await f.adapter.syncTime(replacement);
    assert.equal(writesBeyondTimeSync(f).length, 0);
  } finally { held.release(); await reading?.catch(() => {}); await f.adapter.destroy(); f.core.dispose(); }
});

test('uncertain ordinary cleanup poisons queued and future controls without replaying mutations', { timeout: 5000 }, async () => {
  const f = controlFixture(); const held = f.gate(); const read = f.ports.ble.read;
  const failure = Object.assign(new Error('Submitted read ownership uncertain'), { code: 'cleanup_incomplete' });
  f.ports.ble.read = async (...args) => {
    if (args[0].characteristicUuid === f.metadata.CHAR_DEVICE_STATUS) { held.enter(); await held.pending; throw failure; }
    return read(...args);
  };
  let reading;
  try {
    await f.adapter.configure({});
    const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
    reading = f.adapter.readStatus(); const rejected = assert.rejects(reading, error => error === failure); await held.entered;
    const queued = assert.rejects(f.adapter.writeConnectionSettings(device, f.settings), { code: 'cleanup_incomplete' });
    held.release(); await Promise.all([rejected, queued]);
    await assert.rejects(f.adapter.syncTime(device), { code: 'cleanup_incomplete' });
    assert.equal(writesBeyondTimeSync(f).length, 0);
    await assert.rejects(f.adapter.destroy(), error => error === failure);
  } finally { held.release(); await reading?.catch(() => {}); await f.adapter.destroy().catch(() => {}); f.core.dispose(); }
});

test('restarted uploads reopen the original shared task/sink UUID and preserve older unmatched files', async () => {
  for (const sharedIdentity of [true, false]) {
    const durableFiles = new Map(), opened = [], uploads = [];
    const sinkId = '11111111-2222-4333-8444-555555555555';
    const taskId = sharedIdentity ? sinkId : 'older-independent-task';
    const options = { fetch: async () => { throw new Error('No cloud completion belongs to this file-only fixture'); },
      uploadFile: async (_target, handle, _context, progress) => { uploads.push(handle.id); progress?.('4', '4'); } };
    const f = fixture({ adapterOptions: options, files: {
      async open(logicalId, kind) {
        opened.push(logicalId);
        if (!durableFiles.has(logicalId)) durableFiles.set(logicalId, new Uint8Array());
        return { id: logicalId, kind, scope: 'account/project/user' };
      },
      async metadata(handle) { return { localPath: `owned-opaque-file:${handle.id}`, durableUnits: String(durableFiles.get(handle.id).length) }; },
      async append(handle, _offset, bytes) { durableFiles.set(handle.id, bytes.slice()); return { durableUnits: String(bytes.length) }; },
      async remove() { throw new Error('Retained files must not be deleted by upload admission'); },
    } });
    let restarted;
    try {
      await f.adapter.configure({ logLevel: 'none' });
      const file = await f.ports.files.open(`recording/${sinkId}`, 'file');
      await f.ports.files.append(file, '0', Uint8Array.of(1, 2, 3, 4));
      const localPath = (await f.ports.files.metadata(file)).localPath;
      await f.adapter.saveCompatibilityUploadQueue(JSON.stringify([{ id: taskId, recordingId: 'rec_existing', deviceId: 'ble-selected',
        recordingUuid: '11111111-0000-0000-0000-000000000000', localPath, fileSizeBytes: 4, status: 'pending', retryCount: 0,
        createdAt: '2026-10-15T17:00:00Z', updatedAt: '2026-10-15T17:00:00Z' }]));
      const queueBefore = await f.adapter.loadCompatibilityUploadQueue();
      await f.adapter.destroy();
      restarted = createJsDeviceAdapter(f.core, f.ports, options);
      await restarted.configure({ logLevel: 'none' });
      const request = { taskId: `${taskId}_attempt`, recordingId: 'rec_existing', deviceId: 'ble-selected', localPath,
        fileSizeBytes: 4, uploadUrl: 'https://storage.example.test/owned-file' };
      if (sharedIdentity) {
        await restarted.uploadRecordingFile(request);
        assert.deepEqual(uploads, [`recording/${sinkId}`]);
        assert.deepEqual(opened, [`recording/${sinkId}`, `recording/${sinkId}`]);
      } else {
        await assert.rejects(restarted.uploadRecordingFile(request), error => error.code === 'foreign_file_handle');
        assert.equal(uploads.length, 0);
        assert.equal(durableFiles.get(`recording/${taskId}`).length, 0);
      }
      assert.deepEqual(durableFiles.get(`recording/${sinkId}`), Uint8Array.of(1, 2, 3, 4));
      assert.equal(await restarted.loadCompatibilityUploadQueue(), queueBefore);
    } finally { await restarted?.destroy(); await f.adapter.destroy(); f.core.dispose(); }
  }
});

test('generated adoption joins automatic UTC time sync before publishing the public connection', { timeout: 5000 }, async () => {
  const f = fixture();
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const runtime = createBotaReactNativeJsRuntime(f.ports);
  let start, release;
  const started = new Promise(resolve => { start = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const write = f.ports.ble.write;
  f.ports.ble.write = async (address, bytes, response, context) => {
    await write(address, bytes, response, context);
    if (address.characteristicUuid === f.metadata.CHAR_TIME_SYNC) { start(); await gate; }
  };
  let connected = 0, connecting;
  try {
    await runtime.client.configure({ logLevel: 'none' });
    runtime.client.devices.on('deviceConnected', () => { connected++; });
    connecting = runtime.client.devices.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
    await Promise.race([started, connecting]);
    assert.equal(connected, 0);
    assert.equal(f.calls.filter(call => Array.isArray(call) && call[0] === 'write'
      && call[1].characteristicUuid === f.metadata.CHAR_TIME_SYNC).length, 1);
    release();
    await connecting;
    assert.equal(connected, 1);
  } finally { release(); await connecting?.catch(() => {}); await runtime.client.destroy(); await f.adapter.destroy(); f.core.dispose(); }
});

test('generated adoption remains best effort when settled legacy firmware rejects the time write', async () => {
  const f = fixture();
  let attempted = 0;
  f.ports.ble.write = async address => {
    assert.equal(address.characteristicUuid, f.metadata.CHAR_TIME_SYNC);
    attempted++;
    throw new Error('Legacy firmware has no TIME_SYNC characteristic');
  };
  try {
    await f.adapter.configure({ logLevel: 'none' });
    const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
    assert.equal(attempted, 1);
    assert.equal(device.serialNumber, 'C8SU2XXWHI');
    assert.ok(await f.adapter.nextClientPresence('selected'));
  } finally { await f.adapter.destroy(); f.core.dispose(); }
});

test('automatic time sync cannot swallow uncertain cleanup or admit a replacement owner', async () => {
  const f = fixture();
  const failure = Object.assign(new Error('Time write cancellation uncertain'), { code: 'cleanup_incomplete' });
  f.ports.ble.write = async address => {
    assert.equal(address.characteristicUuid, f.metadata.CHAR_TIME_SYNC);
    throw failure;
  };
  await f.adapter.configure({ logLevel: 'none' });
  await assert.rejects(f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 }));
  assert.equal(await f.adapter.nextClientPresence('selected'), null);
  await assert.rejects(f.adapter.syncTime({ id: 'selected', serialNumber: 'C8SU2XXWHI' }), { code: 'cleanup_incomplete' });
  await assert.rejects(f.adapter.destroy(), { code: 'cleanup_incomplete' });
  f.core.dispose();
});

test('scope cancellation during automatic time sync waits for submitted IO and publishes no connection', { timeout: 5000 }, async () => {
  const f = fixture();
  const scope = new AbortController();
  f.ports.signal = scope.signal;
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const runtime = createBotaReactNativeJsRuntime(f.ports);
  let start, release;
  const started = new Promise(resolve => { start = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  f.ports.ble.write = async address => {
    assert.equal(address.characteristicUuid, f.metadata.CHAR_TIME_SYNC);
    start(); await gate;
  };
  let connected = 0, settled = false, connecting;
  try {
    await runtime.client.configure({ logLevel: 'none' });
    runtime.client.devices.on('deviceConnected', () => { connected++; });
    connecting = runtime.client.devices.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
    const rejected = assert.rejects(connecting).then(() => { settled = true; });
    await Promise.race([started, connecting]);
    scope.abort();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    assert.equal(connected, 0);
    release();
    await rejected;
    assert.equal(connected, 0);
    assert.deepEqual(runtime.client.devices.getConnectedDevices(), []);
  } finally { release(); await connecting?.catch(() => {}); await runtime.client.destroy(); await f.adapter.destroy(); f.core.dispose(); }
});

test('real generated connection workflow verifies physical serial and builds native-compatible DTOs', async () => {
  const f = fixture();
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'selected', name: 'Bota spoofable', rssi: -60, discoveredAtMs: 0 });
  assert.deepEqual(device, { id: 'selected', serialNumber: 'C8SU2XXWHI', deviceType: 'bota_note', firmwareVersion: '1.2.3',
    hardwareRevision: 'rev1', isProvisioned: true, connectionState: 'connected', mtu: 247,
    capabilities: { bleSync: true, wifiUpload: false, lteUpload: false, remoteRecord: true } });
  assert.equal(f.saved.get('connection/C8SU2XXWHI').candidate.peripheral_id, 'selected');
  const presence = await f.adapter.nextClientPresence('selected');
  assert.equal(presence.platform, 'ios');
  // The Bota API rejects a client session that is not a dashed UUID.
  assert.equal(presence.sessionId, '01020304-0506-4708-890a-0b0c0d0e0f10');
  assert.equal(await f.adapter.nextClientPresence('other'), null);
  await f.adapter.disconnect();
  assert.equal(await f.adapter.nextClientPresence('selected'), null);
  await f.adapter.destroy();
});

for (const platform of ['android', 'ios']) {
  test(`${platform} uses connected Note identity and refreshes WiFi capability after reconnect`, async () => {
    const f = fixture({ platform });
    const vector = JSON.parse(readFileSync(new URL('../../../../../protocol/wifi-config-v2.vector.json', import.meta.url), 'utf8'));
    const r = vector.response;
    f.values.set(f.metadata.CHAR_SERIAL_NUMBER, Buffer.from(r.serial_number));
    f.values.set(f.metadata.CHAR_AUTH_NONCE, Buffer.from(r.auth_nonce, 'hex'));
    f.values.set(f.metadata.CHAR_WIFI_GRANT, Uint8Array.from([0xb2,2,7,0,253,1,126,0]));
    let wifiPresent = true;
    const probes = [];
    f.ports.ble.hasService = async (id, service) => { probes.push([id, service]); return wifiPresent; };
    f.ports.ble.scan = async (_duplicates, candidate) => {
      candidate({ peripheral_id: 'selected', name: 'Bota Pin', advertised_address: null, rssi: -50 });
      return { async remove() {} };
    };
    const subscribers = new Map();
    f.ports.ble.subscribe = async (address, notify) => {
      subscribers.set(address.characteristicUuid, notify);
      return { async remove() { subscribers.delete(address.characteristicUuid); } };
    };
    const write = f.ports.ble.write;
    f.ports.ble.write = async (...args) => {
      await write(...args);
      if (args[0].characteristicUuid === f.metadata.CHAR_WIFI_CREDENTIAL) {
        assert.equal(f.calls.at(-2)[1].characteristicUuid, f.metadata.CHAR_WIFI_GRANT);
        subscribers.get(f.metadata.CHAR_WIFI_STATUS)(Buffer.from(vector.successHex, 'hex'));
      }
    };
    const { createBotaDeviceSDK } = loadSource('../client.ts');
    const client = createBotaDeviceSDK(f.adapter);
    await client.configure({ logLevel: 'none' });
    try {
      for (const model of ['bota_note', 'Bota Note', 'bota-note']) {
        f.values.set(f.metadata.CHAR_MODEL_NUMBER, Buffer.from(model));
        const device = await client.devices.connect({ id: 'selected', name: 'Bota Pin', deviceType: 'bota_pin',
          firmwareVersion: '', pairingState: 'unpaired', macAddress: null, rssi: -60, discoveredAt: new Date() });
        assert.equal(device.deviceType, 'bota_note');
        assert.equal(device.capabilities.wifiUpload, wifiPresent);
        assert.equal(await client.wifi.readProvisioningVersion(device),2);
        assert.equal(device.capabilities.lteUpload, false);
        assert.deepEqual(await client.wifi.configure(device, { ssid: 'Audit-Network', password: 'Audit-Only-123' },
          { grantBlob: r.envelope_base64, expiresAt: new Date(r.expires_at), format: r.format,
            keyBase64: r.key_base64, requestId: r.request_id, authNonce: r.auth_nonce, action: r.action,
            serialNumber: r.serial_number, bindingGeneration: r.binding_generation }), { success: true });
        await client.devices.disconnect();
      }
      wifiPresent = false;
      const reconnected = await client.devices.reconnect(r.serial_number);
      assert.equal(reconnected.deviceType, 'bota_note');
      assert.equal(reconnected.capabilities.wifiUpload, false, 'a prior connection cannot lend its WiFi capability');
      assert.deepEqual(probes, Array(4).fill(['selected', f.metadata.SERVICE_BOTA_WIFI_CONFIG]));
    } finally { await client.destroy(); f.core.dispose(); }
  });
}

test('unknown connected models do not become Pin and failed service inspection cannot publish a connection', async () => {
  const f = fixture();
  await f.adapter.configure({});
  try {
    for (const model of ['BOTA_DEV', 'bota_pin_pro', 'future-model']) {
      f.values.set(f.metadata.CHAR_MODEL_NUMBER, Buffer.from(model));
      const device = await f.adapter.connectSelected({ id: 'selected', name: 'Bota Pin', rssi: -60, discoveredAtMs: 0 });
      assert.equal(device.deviceType, model);
      assert.equal(device.capabilities.wifiUpload, false);
      await f.adapter.disconnect();
    }
    f.ports.ble.hasService = async () => { throw new Error('service discovery failed'); };
    await assert.rejects(f.adapter.connectSelected({ id: 'selected', rssi: -60, discoveredAtMs: 0 }), /service discovery failed/);
    assert(f.calls.some(call => call[0] === 'disconnect'));
  } finally { await f.adapter.destroy(); f.core.dispose(); }
});

test('incompatible installed ports fail before constructing an engine or acquiring resources', () => {
  let engines = 0;
  assert.throws(() => createJsDeviceAdapter({ createEngine() { engines++; }, codec() { throw new Error('unused'); } },
    { apiVersion: 2 }), { code: 'host_contract_unsupported' });
  assert.equal(engines, 0);
});

test('the generated runtime factory executes public device operations without WebAssembly or NativeModules', async () => {
  const f = fixture();
  const previousWasm = globalThis.WebAssembly, previousNative = globalThis.NativeModules;
  let runtime;
  try {
    globalThis.WebAssembly = undefined;
    globalThis.NativeModules = new Proxy({}, { get() { throw new Error('Full native Bota SDK must not be consulted'); } });
    const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
    runtime = createBotaReactNativeJsRuntime(f.ports);
    await runtime.sdk.configure({ logLevel: 'none' });
    const device = await runtime.sdk.devices.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
    await runtime.sdk.controls.syncTime(device);
    assert.ok(f.calls.some(call => Array.isArray(call) && call[0] === 'write'));
    assert.equal(runtime.supports('syncRecording'), false);
    await runtime.sdk.destroy();
    runtime = undefined;
  } finally {
    await runtime?.sdk.destroy();
    globalThis.WebAssembly = previousWasm;
    globalThis.NativeModules = previousNative;
    await f.adapter.destroy();
    f.core.dispose();
  }
});

for (const extended of [false, true]) test(`a custom public JS provider uses ${extended ? 'extended' : 'legacy'} capabilities and cancellation fences material before device IO`, { timeout: 5000 }, async () => {
  const f = fixture({ files: { async flush() {} } });
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const runtime = createBotaReactNativeJsRuntime(f.ports);
  f.values.set(extended ? f.metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT : f.metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_V2,
    Uint8Array.from([1, 2, 24, 0, 127, extended ? 7 : 1, 0, 0, 0, 4, 0, 4, 244, 0, 16, 0, 8, 0, 0, 0, 16, 0, 0, 0]));
  const controller = new AbortController();
  const operationId = '11112233-4455-6677-8899-aabbccddeeff';
  let registrationId;
  try {
    await runtime.sdk.configure({ logLevel: 'none' });
    const device = await runtime.sdk.devices.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
    await assert.rejects(runtime.sdk.recordings.syncEncryptedRecordingV2(device, {
      uuid: '00112233-4455-6677-8899-aabbccddeeff', generation: 9, ciphertextLength: '330',
      ciphertextSha256: '33'.repeat(32), storageFormat: 3,
    }, async request => {
      assert.equal(request.operationId, operationId);
      registrationId = runtime.registerEncryptedUploadV2Material(operationId, {
        async authorization() { throw new Error('Cancelled material must not be used'); },
        async stageCiphertext() { throw new Error('Cancelled ciphertext must not be uploaded'); },
        async submitManifest() {}, async finalize() {}, async completionReceipt() { throw new Error('No receipt'); },
      });
      controller.abort();
      return { profile: 'encrypted_upload_v2', uploadSessionId: '22112233-4455-6677-8899-aabbccddeeff',
        ownerRevision: 1, securityPolicy: 'v2_required', materialRegistrationId: registrationId };
    }, undefined, { operationId, signal: controller.signal }));
    assert.match(registrationId, /^js-material\//);
    const capabilityReads = f.calls.filter(call => Array.isArray(call) && call[0] === 'read' &&
      [f.metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT, f.metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_V2].includes(call[1].characteristicUuid));
    assert.deepEqual(capabilityReads.map(call => call[1].characteristicUuid), extended
      ? [f.metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT]
      : [f.metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT, f.metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_V2]);
    assert.equal(writesBeyondTimeSync(f).length, 0);
    assert.throws(() => runtime.registerEncryptedUploadV2Material(operationId, {}), { code: 'stale_material_request' });
    await runtime.releaseEncryptedUploadV2Material(registrationId);
  } finally { await runtime.sdk.destroy(); await f.adapter.destroy(); f.core.dispose(); }
});

test('offline compatibility retry reopens the original queued file identity before upload and exact completed cleanup', async () => {
  const opens = [], uploads = [], removes = [];
  const f = fixture({ files: {
    async open(id, kind) { opens.push(id); return { id, kind, scope: 'account/project/user' }; },
    async metadata() { return { durableUnits: '4', localPath: 'owned-file' }; },
    async remove(handle) { removes.push(handle.id); },
  }, adapterOptions: {
    async fetch(url) { return { status: 200, url, async text() { return '{}'; } }; },
    async uploadFile(target, handle, _context, progress) { uploads.push({ target, handle }); progress?.('4', '4'); },
  } });
  const task = { id: 'base-id', recordingId: 'rec_1', deviceId: 'dev_1', localPath: 'owned-file', fileSizeBytes: 4,
    status: 'pending', retryCount: 0, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
  try {
    await f.adapter.configure({ logLevel: 'none' });
    await f.adapter.saveCompatibilityUploadQueue(JSON.stringify([task]));
    await f.adapter.uploadRecordingFile({ taskId: 'base-id_attempt', recordingId: 'rec_1', deviceId: 'dev_1',
      localPath: 'owned-file', fileSizeBytes: 4, uploadUrl: 'https://storage.example.test/object?signature=1' });
    assert.deepEqual(opens, ['recording/base-id']);
    assert.equal(uploads[0].handle.id, 'recording/base-id');
    await assert.rejects(f.adapter.releaseRecordingFile('base-id', 'owned-file'));
    assert.equal(removes.length, 0);
    await f.adapter.saveCompatibilityUploadQueue(JSON.stringify([{ ...task, status: 'completed' }]));
    await f.adapter.releaseRecordingFile('base-id', 'owned-file');
    assert.deepEqual(removes, ['recording/base-id']);
    assert.equal(writesBeyondTimeSync(f).length, 0);
  } finally { await f.adapter.destroy(); f.core.dispose(); }
});

test('destroy closes new device admission while captured file upload cancellation is still draining', { timeout: 5000 }, async () => {
  let entered, sawAbort, release;
  const uploaded = new Promise(resolve => { entered = resolve; });
  const aborted = new Promise(resolve => { sawAbort = resolve; });
  const cleanup = new Promise(resolve => { release = resolve; });
  const f = fixture({ files: {
    async open(id, kind) { return { id, kind, scope: 'account/project/user' }; },
    async metadata() { return { durableUnits: '4', localPath: 'owned-file' }; },
  }, adapterOptions: {
    async fetch(url) { return { status: 200, url, async text() { return '{}'; } }; },
    async uploadFile(_target, _handle, context) {
      context.signal.addEventListener('abort', sawAbort, { once: true });
      entered(); await cleanup;
    },
  } });
  let destruction;
  try {
    await f.adapter.configure({ logLevel: 'none' });
    const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
    await f.adapter.saveCompatibilityUploadQueue(JSON.stringify([{ id: 'base-id', recordingId: 'rec_1',
      deviceId: 'dev_1', localPath: 'owned-file', fileSizeBytes: 4, status: 'pending', retryCount: 0,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }]));
    const upload = f.adapter.uploadRecordingFile({ taskId: 'base-id_attempt', recordingId: 'rec_1', deviceId: 'dev_1',
      localPath: 'owned-file', fileSizeBytes: 4, uploadUrl: 'https://storage.example.test/object?signature=1' });
    const uploadRejected = assert.rejects(upload);
    await uploaded;
    let destroyed = false;
    destruction = f.adapter.destroy().then(() => { destroyed = true; });
    await aborted;
    assert.equal(destroyed, false);
    const calls = f.calls.length;
    await assert.rejects(async () => f.adapter.syncTime(device), error =>
      ['not_configured', 'runtime_destroyed'].includes(error.code));
    await assert.rejects(f.adapter.configure({ logLevel: 'none' }), { code: 'runtime_destroyed' });
    assert.equal(f.calls.length, calls);
    release();
    await Promise.all([destruction, uploadRejected]);
    assert.equal(destroyed, true);
  } finally { release(); await destruction?.catch(() => {}); await f.adapter.destroy(); f.core.dispose(); }
});

const releaseBytes = Uint8Array.of(1, 2, 3);
const releaseHash = createHash('sha256').update(releaseBytes).digest('hex');

function otaFixture(options = {}) {
  const imageBytes = releaseBytes;
  const storage = new Map();
  const registrations = [], unregisters = [], observers = new Map();
  let f, notifyStatus, failStatus, rebooted = false, storedAttempts = 0;
  const files = {
    async open(id, kind) { const handle = { id, kind, scope: 'account/project/user' }; storage.set(id, new Uint8Array()); return handle; },
    async metadata(handle) {
      const content = storage.get(handle.id);
      return { durableUnits: String(content.length), sha256: createHash('sha256').update(content).digest('hex') };
    },
    async read(handle, offset, maximum) { return storage.get(handle.id).slice(Number(offset), Number(offset) + maximum); },
    async append() { throw new Error('Unexpected append'); }, async truncate() {}, async finalize() { throw new Error('Unexpected finalize'); }, async remove() {},
  };
  const network = {
    async registerDownload(id, url, handle, context) { registrations.push({ id, url, handle, context }); await options.register?.(); },
    async unregister(id, context) { unregisters.push({ id, context }); await options.unregister?.(); },
    async download(id, progress) {
      const { handle } = registrations.find(entry => entry.id === id);
      const content = options.downloadBytes ?? imageBytes;
      storage.set(handle.id, content);
      progress(String(content.length), String(content.length));
      const crc = crc32(content);
      if (!options.includeDownloadMetadata) return { crc32: crc };
      return { crc32: crc, file: { fileId: handle.id, ...await files.metadata(handle) } };
    },
    async upload() { throw new Error('Unexpected upload'); },
  };
  f = fixture({ core: options.core, files, network, adapterOptions: options.adapterOptions });
  const start = f.core.codec('encodeFirmwareUploadStart', { size: 3 })[0];
  const verify = f.core.codec('encodeFirmwareVerify', { crc32: crc32(releaseBytes) })[0];
  const data = f.core.codec('encodeFirmwareData', { sequence: 0, payload: [...imageBytes] })[0];
  f.ports.ble.observeDisconnect = async (id, callback) => {
    observers.set(id, callback);
    return { async remove() { f.calls.push(['remove-observer', id]); if (observers.get(id) === callback) observers.delete(id); } };
  };
  f.ports.ble.subscribe = async (address, callback, _context, onError) => {
    assert.equal(address.characteristicUuid, f.metadata.CHAR_TRANSFER_STATUS);
    notifyStatus = callback; failStatus = onError;
    return { async remove() { f.calls.push(['remove-status']); } };
  };
  f.ports.ble.scan = async (_duplicates, candidate) => {
    const id = options.samePeripheral || options.connect ? 'original' : 'rebooted';
    queueMicrotask(() => candidate({ peripheral_id: id, name: 'Bota Note XWHI', advertised_address: null, rssi: -40 }));
    return { async remove() { f.calls.push(['remove-scan']); } };
  };
  f.ports.ble.connect = async id => {
    f.calls.push(['connect', id]);
    if (rebooted && id === 'original') {
      storedAttempts++;
      if (options.connect) await options.connect();
      if (!options.samePeripheral) throw new Error('Stored peripheral no longer available');
    }
  };
  f.ports.ble.discoverServices = async id => {
    f.calls.push(['discover', id]);
    if (rebooted && options.lateOldDisconnect && id === 'original') observers.get('original')?.('delayed old-link disconnect');
  };
  f.ports.ble.write = async (address, bytes) => {
    f.calls.push(['write', address, [...bytes]]);
    if (options.onStorageWrite && address.serviceUuid === f.metadata.SERVICE_BOTA_STORAGE) {
      return options.onStorageWrite(address.characteristicUuid, [...bytes], status => notifyStatus(Uint8Array.from(status)));
    }
    if (address.serviceUuid !== f.metadata.SERVICE_BOTA_STORAGE
      || address.characteristicUuid !== f.metadata.CHAR_TRANSFER_CONTROL) return;
    if (bytes[0] === start) {
      if (options.beforeVerifyDisconnect) observers.get('original')('disconnected before verification');
      else notifyStatus(Uint8Array.from(f.core.codec('encodeOtaStatus', { command: start, result: 0, sequence: null })));
    }
    if (bytes[0] === verify) notifyStatus(Uint8Array.from(f.core.codec('encodeOtaStatus', { command: verify, result: 0, sequence: null })));
  };
  const reboot = () => {
    if (!rebooted) {
      rebooted = true;
      f.values.set(f.metadata.CHAR_FIRMWARE_REVISION, Buffer.from('9.0.0'));
      if (options.monitorFailure) failStatus(Object.assign(new Error('stream closed for reboot'), { platformCode: -7 }));
      else observers.get('original')();
    }
  };
  f.adapter.onFirmwareUpdateProgress(value => {
    if (value.phase === 'rebooting' && !options.keepLink) reboot();
  });
  return { ...f, registrations, unregisters, observers, image: { version: '9.0.0', sizeUnits: 3,
    crc32: 0, url: 'https://firmware.example.test/firmware.bin' }, data,
    reboot, storedAttempts: () => storedAttempts };
}

const firmwareDataWrites = f => f.calls.filter(call => Array.isArray(call) && call[0] === 'write'
  && call[1].serviceUuid === f.metadata.SERVICE_BOTA_STORAGE
  && call[1].characteristicUuid === f.metadata.CHAR_RECORDING_TRANSFER && call[2][0] === f.data);

test('OTA candidate hints cannot turn a generic name, another suffix, or an address conflict into a match', () => {
  const { classifyFirmwareCandidate } = loadSource('firmwareCandidate.ts');
  const verify = { peripheralId: 'original', serial: 'C8SU2XXWHI' };
  const match = (name, id = 'rotated', mac = null, expected) =>
    classifyFirmwareCandidate(verify, expected, { name, peripheral_id: id, advertised_address: mac, rssi: -32 });
  for (const name of [null, 'Bota', 'Bota Pin', 'Bota Note XWHJ', 'Bota xyz XWHI', 'Bota Note xwhi', 'Bota Note YXWHI']) {
    assert.equal(match(name), 'rejected');
  }
  for (const model of ['Bota Pin', 'Bota Pin Pro', 'Bota Pin 4G', 'Bota Note']) {
    assert.equal(match(model + ' XWHI'), 'serial_suffix');
  }
  const address = '02:11:22:33:44:AB';
  assert.equal(match(null, 'original', null, address), 'rejected');
  assert.equal(match(null, 'rotated', '0211223344ab', address), 'bound_address');
  assert.equal(match('Bota Note XWHI', 'rotated', null, address), 'rejected');
  assert.equal(match('Bota Note XWHI', 'original', '0211223344cd', address), 'rejected');
});

test('OTA suffix collision cannot publish the wrong serial or complete the firmware confirmation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1793230112000 });
  const f = otaFixture({ samePeripheral: true });
  t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  const rows = [];
  f.ports.onFirmwareDiagnostic = event => rows.push(event);
  let scans = 0;
  f.ports.ble.scan = async (_, notify) => {
    const id = ++scans === 1 ? 'collision' : 'original';
    notify({ peripheral_id: id, name: 'Bota Note XWHI', advertised_address: null, rssi: -45 });
    return { async remove() {} };
  };
  const read = f.ports.ble.read;
  f.ports.ble.read = async (address, context) => {
    if (address.peripheralId === 'collision') {
      assert.equal(address.characteristicUuid, f.metadata.CHAR_SERIAL_NUMBER);
      return Buffer.from('WRONG0XWHI');
    }
    return read(address, context);
  };
  const update = f.adapter.updateFirmware(device, f.image);
  await new Promise(setImmediate);
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  assert.ok(f.calls.some(c => c[0] === 'disconnect' && c[1] === 'collision'));
  assert.equal(await f.adapter.nextClientPresence('collision'), null);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  assert.equal(scans, 2);
  await update;
  assert.ok(await f.adapter.nextClientPresence('original'));
  assert.deepEqual(rows.filter(r => r.stage === 'ble_connect' && r.phase === 'started')
    .map(row => [row.candidateMatch, row.candidateOrdinal]), [['serial_suffix', 1], ['stored_id', 2]]);
  assert.doesNotMatch(JSON.stringify(rows), /collision|C8SU2XXWHI|WRONG0XWHI/);
});

for (const stale of ['other serial', 'old OS ID']) {
  test('OTA ignores stale address hints from ' + stale, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1793230112000 });
    const f = otaFixture({ samePeripheral: true });
    t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
    await f.adapter.configure({ logLevel: 'none' });
    const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
    const staleAddress = '02:11:22:33:44:CD';
    f.saved.set('connection/' + device.serialNumber, {
      device: stale === 'other serial' ? 'OTHER00001' : device.serialNumber,
      candidate: { peripheral_id: stale === 'old OS ID' ? 'retired' : 'original', advertised_address: staleAddress },
    });
    f.ports.ble.scan = async (_, notify) => {
      notify({ peripheral_id: 'neighbor', name: 'Bota Note', advertised_address: staleAddress, rssi: -10 });
      notify({ peripheral_id: 'original', name: null, advertised_address: '02:11:22:33:44:AB', rssi: -80 });
      return { async remove() {} };
    };
    const update = f.adapter.updateFirmware(device, f.image);
    await new Promise(setImmediate);
    assert.deepEqual(f.calls.filter(c => c[0] === 'connect'), [['connect', 'original'], ['connect', 'original']]);
    await update;
  });
}

test('OTA ignores unscoped neighbors, then scans again and accepts the original OS ID', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1793230112000 });
  const f = otaFixture({ samePeripheral: true });
  t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  let scans = 0, active = 0;
  f.ports.ble.scan = async (_, notify) => {
    assert.equal(active++, 0);
    scans++;
    notify({ peripheral_id: 'neighbor', name: 'Bota Note', advertised_address: null, rssi: -10 });
    notify({ peripheral_id: 'other', name: 'Bota Note XYZZ', advertised_address: null, rssi: -15 });
    if (scans > 1) notify({ peripheral_id: 'original', name: null, advertised_address: null, rssi: -90 });
    return { async remove() { active--; } };
  };
  const update = f.adapter.updateFirmware(device, f.image);
  await new Promise(setImmediate);
  assert.equal(scans, 1);
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  assert.equal(active, 0);
  assert.deepEqual(f.calls.filter(c => c[0] === 'connect'), [['connect', 'original']]);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  assert.equal(scans, 2);
  await update;
  assert.equal(active, 0);
  assert.deepEqual(f.calls.filter(c => c[0] === 'connect'), [['connect', 'original'], ['connect', 'original']]);
  assert.equal(firmwareDataWrites(f).length, 1);
});

test('OTA accepts an OS-retained addressless link only for the original ID with full verification', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1793230112000 });
  const f = otaFixture({ samePeripheral: true, adapterOptions: { resolveBoundDeviceMac: () => '0211223344ab' } });
  t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  f.ports.ble.scan = async (_, notify) => {
    const retained = { systemConnected: true, name: null, advertised_address: null, rssi: -127 };
    notify({ ...retained, peripheral_id: 'neighbor' });
    notify({ ...retained, peripheral_id: 'original' });
    return { async remove() {} };
  };
  f.calls.length = 0;
  const update = f.adapter.updateFirmware(device, f.image);
  await new Promise(setImmediate);
  const connect = f.calls.findIndex(c => c[0] === 'connect');
  assert.ok(connect >= 0);
  assert.equal(f.calls[connect][1], 'original');
  await update;
  const reads = f.calls.slice(connect).filter(c => c[0] === 'read').map(c => c[1].characteristicUuid);
  assert.equal(reads[0], f.metadata.CHAR_SERIAL_NUMBER);
  assert.ok(reads.includes(f.metadata.CHAR_FIRMWARE_REVISION));
});

for (const source of ['binding', 'verified cache']) {
  test('OTA rediscovers a rotated OS ID by ' + source + ' and rejects a conflicting original ID', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1793230112000 });
    const wanted = '02:11:22:33:44:AB', stale = '02:11:22:33:44:CD';
    const f = otaFixture({ samePeripheral: true, adapterOptions: { resolveBoundDeviceMac: serial =>
      source === 'binding' && serial === 'C8SU2XXWHI' ? '0211223344ab' : null } });
    t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
    await f.adapter.configure({ logLevel: 'none' });
    const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0,
      macAddress: source === 'binding' ? stale : wanted });
    f.ports.ble.scan = async (_, notify) => {
      notify({ peripheral_id: 'original', name: 'Bota Note XWHI', advertised_address: null, rssi: -10 });
      notify({ peripheral_id: 'original', name: 'Bota Note XWHI', advertised_address: stale, rssi: -10 });
      notify({ peripheral_id: 'neighbor', name: 'Bota Note XWHI', advertised_address: null, rssi: -15 });
      notify({ peripheral_id: 'rotated', name: null, advertised_address: wanted, rssi: -90 });
      return { async remove() {} };
    };
    const update = f.adapter.updateFirmware(device, f.image);
    await new Promise(setImmediate);
    assert.deepEqual(f.calls.filter(c => c[0] === 'connect'), [['connect', 'original'], ['connect', 'rotated']]);
    await update;
    assert.ok(await f.adapter.nextClientPresence('rotated'));
  });
}

test('generated OTA repairs a missing tail packet from memory before VERIFY', { timeout: 15000 }, async t => {
  const frames = [];
  let ends = 0;
  const f = otaFixture({
    onStorageWrite(characteristic, bytes, notify) {
      frames.push(bytes);
      if (characteristic === f.metadata.CHAR_TRANSFER_CONTROL) {
        if (bytes[0] === 8) notify([8, 0, 0x57, 2, 16, 2, 0]);
        else if (bytes[0] === 9) notify([9, 0]);
      } else if (characteristic === f.metadata.CHAR_RECORDING_TRANSFER && bytes[0] === 0x22) {
        notify(++ends === 1 ? [0x11, 0, 0, 2, 0, 0, 0] : [0x10, 1, 0, 8]);
      }
    },
  });
  t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
  const reads = [], read = f.ports.files.read;
  f.ports.files.read = async (...args) => { reads.push(args.slice(1, 3)); return read(...args); };
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  await f.adapter.updateFirmware(device, { ...f.image, sha256: releaseHash });
  assert.deepEqual(reads, [['0', 2], ['2', 1]]);
  assert.deepEqual(frames, [
    [8, 3, 0, 0, 0], [0x21, 0, 0, 1, 2], [0x21, 1, 0, 3], [0x22, 0, 0, 2],
    [0x21, 1, 0, 3], [0x22, 0, 0, 2], f.core.codec('encodeFirmwareVerify', { crc32: crc32(releaseBytes) }),
  ]);
  assert.ok(await f.adapter.nextClientPresence('rebooted'));
});

for (const [description, content] of [
  ['empty', Uint8Array.of()], ['truncated', Uint8Array.of(1, 2)], ['modified', Uint8Array.of(1, 2, 4)],
]) {
  test(`generated OTA rejects ${description} downloads before BLE START`, async t => {
    const f = otaFixture({ downloadBytes: content, includeDownloadMetadata: description === 'modified' }), rows = [];
    f.ports.onFirmwareDiagnostic = row => rows.push(row);
    const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
    const runtime = createBotaReactNativeJsRuntime(f.ports);
    t.after(async () => { await runtime.client.destroy(); await f.adapter.destroy(); f.core.dispose(); });
    await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
    const device = await runtime.client.devices.connect({ id: 'original', rssi: -50, discoveredAt: new Date(0) });
    const firmware = { version: f.image.version, size: 3, url: f.image.url, checksum: releaseHash };
    await assert.rejects(runtime.client.ota.performUpdate(device, firmware), { code: 'integrity_failed' });
    const integrity = rows.find(row => row.stage === 'download_integrity');
    assert.equal(integrity.phase, 'failed');
    assert.equal(integrity.expectedSize, 3);
    assert.equal(integrity.fileSize, String(content.length));
    assert.equal(integrity.sha256Matched, false);
    assert.equal(writesBeyondTimeSync(f).length, 0);
    assert.equal(f.unregisters.length, 1);
  });
}

test('public OTA retries a saved transfer with new firmware bytes, CRC and verified completion',
  { timeout: 15000 }, async t => {
    const f = otaFixture({ includeDownloadMetadata: true });
    const rows = [];
    f.ports.onFirmwareDiagnostic = row => rows.push(row);
    const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
    const runtime = createBotaReactNativeJsRuntime(f.ports);
    t.after(async () => { await runtime.client.destroy(); await f.adapter.destroy(); f.core.dispose(); });
    const phases = [], stages = [], completed = [];
    const updateFirmware = runtime.sdk.ota.updateFirmware.bind(runtime.sdk.ota);
    runtime.sdk.ota.updateFirmware = (device, image, onProgress) => updateFirmware(device, image, progress => {
      phases.push(progress.phase);
      onProgress?.(progress);
    });
    await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
    const device = await runtime.client.devices.connect({ id: 'original', rssi: -50, discoveredAt: new Date(0) });
    runtime.client.ota.on('progress', (_id, progress) => {
      stages.push(progress.stage);
      if (progress.stage === 'restarting') f.reboot();
    });
    runtime.client.ota.on('completed', (id, version) => completed.push([id, version]));
    // Stored by the previous firmware attempt; this registration opens an empty file.
    f.saved.set('workflow/firmware', { workflow: 'FirmwareUpdate', operation: 'UpdateFirmware',
      device: device.serialNumber, phase: 'Transferring', completed_units: '2', retry_count: 1,
      last_sequence: 0, firmware_version: f.image.version, recording: null });
    const grant = Buffer.alloc(207, 1); grant[0] = 4;
    await runtime.client.ota.performUpdate(device, {
      version: f.image.version, size: f.image.sizeUnits, url: f.image.url, checksum: releaseHash,
    }, grant.toString('base64'));
    assert.deepEqual([...new Set(phases)], [
      'downloading', 'awaiting_device', 'transferring', 'verifying', 'rebooting', 'reconnecting', 'complete',
    ]);
    assert.deepEqual([...new Set(stages)], [
      'downloading', 'preparing', 'updating', 'verifying', 'restarting', 'completed',
    ]);
    const writes = writesBeyondTimeSync(f);
    const start = writes.findIndex(call => call[1].characteristicUuid === f.metadata.CHAR_TRANSFER_CONTROL && call[2][0] === 0x08);
    assert.ok(start > 0);
    assert.equal(writes[0][1].characteristicUuid, f.metadata.CHAR_DEVICE_COMMAND);
    assert.deepEqual(writes[start][2], [0x08, 3, 0, 0, 0]);
    assert.deepEqual(firmwareDataWrites(f)[0][2], f.core.codec('encodeFirmwareData', { sequence: 0, payload: [...releaseBytes] }));
    assert.ok(writes.some(call => call[1].characteristicUuid === f.metadata.CHAR_TRANSFER_CONTROL
      && Buffer.from(call[2]).equals(Buffer.from(f.core.codec('encodeFirmwareVerify', { crc32: crc32(releaseBytes) })))));
    const integrity = rows.find(row => row.stage === 'download_integrity');
    assert.equal(integrity.crc32, '0x55BC801D');
    assert.equal(integrity.firmwareVersion, f.image.version);
    assert.equal(integrity.checkpointPhase, 'Transferring');
    assert.equal(integrity.sha256Matched, true);
    const writesLogged = rows.filter(row => row.stage === 'verify_write');
    assert.deepEqual(writesLogged.map(row => row.phase), ['started', 'completed']);
    assert.ok(writesLogged.every(row => row.verifyFrameHex === '091D80BC55' &&
      row.requestId === writesLogged[0].requestId && row.attemptId === integrity.attemptId));
    const reply = rows.find(row => row.stage === 'verify_status');
    assert.ok(integrity.attemptId && writesLogged[0].requestId);
    assert.equal(reply.attemptId, integrity.attemptId);
    assert.equal(reply.verifyRequestId, writesLogged[0].requestId);
    assert.equal(reply.statusHeaderHex, '0900');
    assert.deepEqual(completed, [[device.id, f.image.version]]);
    assert.ok(f.calls.some(call => Array.isArray(call) && call[0] === 'read'
      && call[1].peripheralId === 'rebooted' && call[1].characteristicUuid === f.metadata.CHAR_FIRMWARE_REVISION));
  });

for (const failure of ['device rejects VERIFY', 'GATT write fails']) {
  test('firmware CRC diagnostics when ' + failure, async t => {
    const f = otaFixture();
    t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
    const rows = [];
    f.ports.onFirmwareDiagnostic = row => rows.push(row);
    const metadata = f.ports.files.metadata;
    // The effective CRC from file metadata takes precedence, even when zero.
    f.ports.files.metadata = async (...args) => ({ ...await metadata(...args), crc32: 0 });
    let notify;
    const subscribe = f.ports.ble.subscribe;
    f.ports.ble.subscribe = (address, callback, ...rest) => {
      notify = callback;
      return subscribe(address, callback, ...rest);
    };
    const write = f.ports.ble.write;
    f.ports.ble.write = async (address, payload, ...rest) => {
      if (address.characteristicUuid !== f.metadata.CHAR_TRANSFER_CONTROL || payload[0] !== 0x09) {
        return write(address, payload, ...rest);
      }
      assert.deepEqual([...payload], [9, 0, 0, 0, 0]);
      if (failure === 'GATT write fails') throw Object.assign(new Error('test failure'), { platformCode: -7 });
      notify(Uint8Array.of(9, 1));
    };
    await f.adapter.configure({});
    const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
    await assert.rejects(f.adapter.updateFirmware(device, f.image));
    const integrity = rows.find(row => row.stage === 'download_integrity');
    assert.equal(integrity.crc32, '0x00000000');
    const verify = rows.filter(row => row.stage.startsWith('verify_'));
    assert.ok(verify.every(row => row.attemptId === integrity.attemptId));
    assert.equal(verify[0].verifyFrameHex, '0900000000');
    if (failure === 'GATT write fails') {
      assert.deepEqual(verify.map(row => row.phase), ['started', 'failed']);
      assert.equal(verify[1].platformCode, '-7');
    } else {
      assert.deepEqual(verify.map(row => row.phase), ['started', 'failed', 'completed']);
      assert.equal(verify[1].statusHeaderHex, '0901');
      assert.equal(verify[1].verifyRequestId, verify[0].requestId);
    }
  });
}

test('generated OTA rejects an unknown core firmware phase instead of publishing an invalid public value', async t => {
  const generated = createGeneratedJsCore();
  const core = { ...generated, createEngine() {
    const engine = generated.createEngine();
    return { ...engine, request(input) {
      const response = engine.request(input);
      if (response.ok) for (const effect of response.result.effects) {
        const progress = effect.effect.Notify?.FirmwareProgress?.progress;
        if (progress?.phase === 'AwaitingDevice') progress.phase = 'UnexpectedFirmwarePhase';
      }
      return response;
    } };
  } };
  const f = otaFixture({ core });
  t.after(async () => { await f.adapter.destroy(); core.dispose(); });
  const phases = [];
  f.adapter.onFirmwareUpdateProgress(progress => phases.push(progress.phase));
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  await assert.rejects(f.adapter.updateFirmware(device, f.image), { code: 'invalid_core_result', operation: 'UpdateFirmware' });
  assert.deepEqual([...new Set(phases)], ['downloading']);
  assert.equal(firmwareDataWrites(f).length, 0);
});

async function settleSubscriptionWork(promise, label) {
  let watchdog;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(new Error(`Subscription lifecycle did not settle: ${label}`)), 5000);
    })]);
  } finally { clearTimeout(watchdog); }
}

async function subscriptionDrainFixture(t, kind, { failSetup = false, failRemoval = false } = {}) {
  const f = otaFixture(), events = [];
  const gate = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
  const setup = gate(), entered = gate(), removing = gate(), removal = gate();
  const characteristic = kind === 'status' ? f.metadata.CHAR_DEVICE_STATUS
    : kind === 'wifi' ? f.metadata.CHAR_WIFI_STATUS
    : kind === 'recording' ? f.metadata.CHAR_RECORDING_STATUS : f.metadata.CHAR_DEVICE_LOG_DATA;
  f.ports.ble.subscribe = async address => {
    assert.equal(address.characteristicUuid, characteristic);
    events.push('setup'); entered.release(); await setup.promise;
    if (failSetup) throw new Error('Synthetic subscription setup failure');
    return { async remove() {
      events.push('remove'); removing.release(); await removal.promise;
      if (failRemoval) throw new Error('Synthetic subscription removal failure');
      events.push('removed');
    } };
  };
  f.ports.network.download = async () => { throw new Error('Synthetic download stop'); };
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const runtime = createBotaReactNativeJsRuntime(f.ports);
  t.after(async () => {
    setup.release(); removal.release();
    await runtime.client.destroy().catch(() => {}); await f.adapter.destroy(); f.core.dispose();
  });
  await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
  const manager = runtime.client.devices;
  const device = await manager.connect({ id: 'original', rssi: -50, discoveredAt: new Date(0) });
  return { ...f, events, setup, entered, removing, removal, runtime, manager, device };
}

for (const kind of ['status', 'wifi', 'logs', 'recording']) {
  test(`pausing automatic reconnect joins real ${kind} setup and hidden removal before OTA admission`, async t => {
    const f = await subscriptionDrainFixture(t, kind);
    let unsubscribe;
    if (kind === 'logs') {
      const subscribing = f.manager.subscribeToDeviceLogs(f.device, () => {});
      await settleSubscriptionWork(f.entered.promise, 'log setup entered'); f.setup.release();
      unsubscribe = await settleSubscriptionWork(subscribing, 'log subscription setup');
    } else {
      unsubscribe = kind === 'status' ? f.manager.subscribeToStatus(f.device, () => {})
        : kind === 'recording' ? f.manager.subscribeToRecordingState(f.device, () => {})
        : f.manager.subscribeToWiFiStatus(f.device.id, () => {}).remove;
      await settleSubscriptionWork(f.entered.promise, `${kind} setup entered`);
    }
    unsubscribe();
    let paused = false;
    const pause = f.manager.pauseAutoReconnect().then(() => { paused = true; });
    const tick = () => new Promise(resolve => setImmediate(resolve));
    await tick();
    assert.equal(paused, false, 'pause cannot settle while setup/removal is pending outside the subscription map');
    f.setup.release(); await settleSubscriptionWork(f.removing.promise, `${kind} removal entered`); await tick();
    assert.equal(paused, false, 'the submitted OS removal must actually settle');
    f.removal.release(); await settleSubscriptionWork(pause, `${kind} pause`);
    assert.deepEqual(f.events, ['setup', 'remove', 'removed']);
    const grant = Buffer.alloc(207, 1); grant[0] = 4;
    await assert.rejects(settleSubscriptionWork(f.runtime.client.ota.performUpdate(f.device, {
      version: f.image.version, size: f.image.sizeUnits, url: f.image.url, checksum: releaseHash,
    }, grant.toString('base64')), `${kind} OTA admission`), { code: 'download_failed' });
    assert.equal(f.registrations.length, 1, 'Grant and RegisterFirmware may proceed after cleanup');
  });
}

for (const keepCallback of [false, true]) {
  test(`pause joins watchdog setup and ${keepCallback ? 'retains the shared application callback' : 'its own removal'}`, async t => {
    const f = await subscriptionDrainFixture(t, 'status');
    f.manager.enableAutoReconnect(f.device.serialNumber);
    await settleSubscriptionWork(f.entered.promise, 'watchdog setup entered');
    const unsubscribe = keepCallback ? f.manager.subscribeToStatus(f.device, () => {}) : undefined;
    let paused = false;
    const pause = f.manager.pauseAutoReconnect().then(() => { paused = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(paused, false);
    f.setup.release();
    if (!keepCallback) {
      await settleSubscriptionWork(f.removing.promise, 'watchdog removal entered');
      assert.equal(paused, false);
      f.removal.release();
    }
    await settleSubscriptionWork(pause, 'watchdog pause');
    assert.equal(f.events.filter(event => event === 'setup').length, 1);
    assert.equal(f.events.includes('remove'), !keepCallback, 'automatic and App status consumers share one owner');
    unsubscribe?.(); f.removal.release();
  });
}

test('pause surfaces an already settled hidden cleanup failure instead of admitting another owner', async t => {
  const f = await subscriptionDrainFixture(t, 'status', { failRemoval: true });
  const unsubscribe = f.manager.subscribeToStatus(f.device, () => {});
  await settleSubscriptionWork(f.entered.promise, 'failing cleanup setup entered'); f.setup.release();
  await new Promise(resolve => setImmediate(resolve));
  unsubscribe(); await settleSubscriptionWork(f.removing.promise, 'failing cleanup entered'); f.removal.release();
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(settleSubscriptionWork(f.manager.pauseAutoReconnect(), 'failed cleanup pause'), /Synthetic subscription removal failure/);
  await assert.rejects(settleSubscriptionWork(f.manager.pauseAutoReconnect(), 'repeated failed cleanup pause'), /Synthetic subscription removal failure/);
});

test('a settled failed setup without an owned subscription does not poison later pauses', async t => {
  const f = await subscriptionDrainFixture(t, 'status', { failSetup: true });
  const unsubscribe = f.manager.subscribeToStatus(f.device, () => {});
  await settleSubscriptionWork(f.entered.promise, 'failing setup entered'); f.setup.release();
  await new Promise(resolve => setImmediate(resolve));
  unsubscribe();
  await settleSubscriptionWork(f.manager.pauseAutoReconnect(), 'failed setup recovery pause');
  assert.deepEqual(f.events, ['setup']);
});

test('compatibility pause joins other submitted cleanup before reporting one removal failure', async () => {
  const { DeviceManager } = loadSource('../managers/DeviceManager.ts');
  const { withCompatibilityClient } = loadSource('../compatibility/runtime.ts');
  const gate = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
  const statusRemoving = gate(), statusRemoval = gate(), wifiRemoving = gate(), wifiRemoval = gate();
  const client = { devices: {
    async connect(device) { return device; },
    async subscribeToStatus() { return { async remove() {
      statusRemoving.release(); await statusRemoval.promise;
      throw new Error('Synthetic subscription removal failure');
    } }; },
  }, wifi: { async subscribeToStatus() { return { async remove() {
    wifiRemoving.release(); await wifiRemoval.promise;
  } }; } } };
  const manager = withCompatibilityClient(client, () => new DeviceManager());
  try {
    const device = await manager.connect({ id: 'synthetic', serialNumber: 'SYNTHETIC1', connectionState: 'connected' });
    const unsubscribeStatus = manager.subscribeToStatus(device, () => {});
    const unsubscribeWiFi = manager.subscribeToWiFiStatus(device.id, () => {}).remove;
    await settleSubscriptionWork(manager.pauseAutoReconnect(), 'parallel subscription setup');
    unsubscribeStatus(); unsubscribeWiFi();
    let paused = false;
    const result = manager.pauseAutoReconnect().then(
      () => { paused = true; return undefined; },
      error => { paused = true; return error; }
    );
    await settleSubscriptionWork(statusRemoving.promise, 'parallel status removal entered');
    await settleSubscriptionWork(wifiRemoving.promise, 'parallel WiFi removal entered');
    statusRemoval.release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(paused, false, 'one failure cannot release the barrier while another cleanup is pending');
    wifiRemoval.release();
    assert.match((await settleSubscriptionWork(result, 'parallel failed cleanup pause'))?.message ?? '', /Synthetic subscription removal failure/);
  } finally { statusRemoval.release(); wifiRemoval.release(); manager.destroy(); }
});

test('generated OTA confirms a later target version on the original link without a disconnect', { timeout: 10000 }, async t => {
  const f = otaFixture({ keepLink: true });
  t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  let verifyingVersion = false, reads = 0;
  f.adapter.onFirmwareUpdateProgress(event => { if (event.phase === 'rebooting') verifyingVersion = true; });
  const read = f.ports.ble.read;
  f.ports.ble.read = (address, context) => {
    if (verifyingVersion && address.characteristicUuid === f.metadata.CHAR_FIRMWARE_REVISION && ++reads === 2) {
      f.values.set(f.metadata.CHAR_FIRMWARE_REVISION, Buffer.from(f.image.version));
    }
    return read(address, context);
  };
  await f.adapter.updateFirmware(device, f.image);
  assert.ok(reads >= 2);
  assert.ok(await f.adapter.nextClientPresence('original'));
  assert.equal(f.calls.filter(call => call[0] === 'connect').length, 1);
  assert.equal(firmwareDataWrites(f).length, 1);
});

test('firmware version confirmation timeout identifies the expired wait', async t => {
  const f = otaFixture({ keepLink: true, adapterOptions: { firmwareRecoveryTimeoutMs: 100 } });
  t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  f.image.sha256 = releaseHash;
  const started = Date.now();
  await assert.rejects(f.adapter.updateFirmware(device, f.image),
    { code: 'timeout', reason: 'firmware_version_confirmation_timeout' });
  assert.equal(firmwareDataWrites(f).length, 1);
  const saved = f.saved.get('workflow/firmware');
  assert.equal(saved.phase, 'Reconnecting');
  assert.equal(saved.package_sha256, releaseHash);
  assert.match(saved.verification_attempt, /^[a-f0-9]{32}$/);
  assert.ok(saved.verified_at_ms >= started && saved.verified_at_ms <= Date.now());
  await assert.rejects(f.adapter.updateFirmware(device, f.image), { reason: 'firmware_restart_required' });
  assert.equal(firmwareDataWrites(f).length, 1);
});

test('generated OTA routes an expected reboot disconnect, adopts a changed peripheral, and never retransmits verified bytes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1793230112000 }); // Both time-sync payloads start with the firmware DATA opcode.
  const f = otaFixture();
  t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
  const progress = [];
  f.adapter.onFirmwareUpdateProgress(value => progress.push(value));
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  const oldObserver = f.observers.get('original');
  await f.adapter.updateFirmware(device, f.image);
  assert.equal(f.storedAttempts(), 0); // Rust discovers candidates before probing stale OS identities.
  assert.equal(firmwareDataWrites(f).length, 1);
  assert.equal(progress.at(-1).phase, 'complete');
  assert.equal(f.unregisters.length, 1);
  assert.equal(f.unregisters[0].context.signal.aborted, false);
  assert.equal(await f.adapter.nextClientPresence('original'), null);
  assert.ok(await f.adapter.nextClientPresence('rebooted'));
  oldObserver('late event for former connection');
  assert.ok(await f.adapter.nextClientPresence('rebooted'));
  await f.adapter.syncTime({ ...device, id: 'rebooted', firmwareVersion: '9.0.0' });
  assert.equal(f.calls.at(-1)[1].peripheralId, 'rebooted');
});

test('a verified status-monitor failure enters the same generated recovery path without cancelling OTA', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1793230112000 });
  const f = otaFixture({ monitorFailure: true });
  t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  await f.adapter.updateFirmware(device, f.image);
  assert.ok(await f.adapter.nextClientPresence('rebooted'));
  assert.equal(firmwareDataWrites(f).length, 1);
});

test('monitor-triggered recovery retires old observers before reconnect reuses the same peripheral ID', async () => {
  const f = otaFixture({ monitorFailure: true, samePeripheral: true, lateOldDisconnect: true });
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  const originalObserver = f.observers.get('original');
  await f.adapter.updateFirmware(device, f.image);
  assert.ok(await f.adapter.nextClientPresence('original'));
  originalObserver('retired generation');
  assert.ok(await f.adapter.nextClientPresence('original'));
  await f.adapter.destroy();
});

test('a disconnect before firmware verification fails without reconnect or a complete event', async () => {
  const f = otaFixture({ beforeVerifyDisconnect: true });
  const progress = [];
  f.adapter.onFirmwareUpdateProgress(value => progress.push(value));
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  await assert.rejects(f.adapter.updateFirmware(device, f.image), { code: 'not_connected' });
  assert.equal(f.calls.filter(call => Array.isArray(call) && call[0] === 'connect').length, 1);
  assert.equal(progress.some(value => value.phase === 'complete' || value.phase === 'reconnecting'), false);
  assert.equal(f.unregisters.length, 1);
  await f.adapter.destroy();
});

test('firmware registration failure joins unregister before settling and leaves no transferable registration', async () => {
  let entered, release;
  const cleaning = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const failure = new Error('register failed after acquiring the request');
  const f = otaFixture({ async register() { throw failure; }, async unregister() { entered(); await gate; } });
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  const running = f.adapter.updateFirmware(device, f.image);
  const rejected = assert.rejects(running, error => error === failure);
  await Promise.race([cleaning, running]);
  await assert.rejects(f.adapter.syncTime(device), { code: 'operation_in_progress' });
  release(); await rejected;
  assert.equal(f.unregisters.length, 1);
  assert.equal(writesBeyondTimeSync(f).length, 0);
  await f.adapter.destroy();
});

test('fresh post-reboot identity mismatch cannot emit complete or retain the replacement connection', async () => {
  const f = otaFixture();
  const read = f.ports.ble.read;
  let firmwareReads = 0;
  f.ports.ble.read = async (address, context) => {
    if (address.peripheralId === 'rebooted' && address.characteristicUuid === f.metadata.CHAR_FIRMWARE_REVISION && ++firmwareReads > 1) {
      return Uint8Array.from(Buffer.from('8.0.0'));
    }
    return read(address, context);
  };
  const progress = [];
  f.adapter.onFirmwareUpdateProgress(value => progress.push(value));
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  await assert.rejects(f.adapter.updateFirmware(device, f.image), { code: 'identity_mismatch' });
  assert.equal(progress.some(value => value.phase === 'complete'), false);
  assert.equal(await f.adapter.nextClientPresence('rebooted'), null);
  assert.ok(f.calls.some(call => Array.isArray(call) && call[0] === 'disconnect' && call[1] === 'rebooted'));
  await f.adapter.destroy();
});

for (const slowPhase of ['download', 'transfer']) {
  test(`long ${slowPhase} does not consume the generated post-verification recovery budget`, { timeout: 5000 }, async t => {
    const clockDescriptor = Object.getOwnPropertyDescriptor(performance, 'now');
    const realNow = performance.now.bind(performance);
    let elapsed = 0;
    Object.defineProperty(performance, 'now', { configurable: true, value: () => realNow() + elapsed });
    t.after(() => { if (clockDescriptor) Object.defineProperty(performance, 'now', clockDescriptor); else delete performance.now; });
    const f = otaFixture({ samePeripheral: true, async connect() { await new Promise(resolve => setTimeout(resolve, 10)); } });
    t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
    const phases = [];
    f.adapter.onFirmwareUpdateProgress(value => phases.push(value.phase));
    if (slowPhase === 'download') {
      const download = f.ports.network.download;
      f.ports.network.download = async (...args) => { elapsed = 369_147; return download(...args); };
    } else {
      const write = f.ports.ble.write;
      f.ports.ble.write = async (address, bytes, ...rest) => {
        if (address.characteristicUuid === f.metadata.CHAR_RECORDING_TRANSFER) elapsed = 369_147;
        return write(address, bytes, ...rest);
      };
    }
    await f.adapter.configure({ logLevel: 'none' });
    const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
    await f.adapter.updateFirmware(device, f.image);
    assert.equal(phases.at(-1), 'complete');
    assert.equal(firmwareDataWrites(f).length, 1, 'recovery must not retransmit the image');
    assert.equal(f.unregisters.length, 1);
  });
}

test('shortened recovery deadline retains ownership until ignored connection cancellation and cleanup settle', { timeout: 5000 }, async () => {
  let entered, release;
  const connecting = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const f = otaFixture({ adapterOptions: { firmwareRecoveryTimeoutMs: 20 }, async connect() { entered(); await gate; } });
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  const running = f.adapter.updateFirmware(device, f.image);
  const rejected = assert.rejects(running, { code: 'timeout' });
  await Promise.race([connecting, running]);
  await new Promise(resolve => setTimeout(resolve, 30));
  await assert.rejects(f.adapter.syncTime(device), { code: 'operation_in_progress' });
  assert.equal(f.unregisters.length, 0);
  release(); await rejected;
  assert.equal(f.unregisters.length, 1);
  assert.equal(firmwareDataWrites(f).length, 1);
  await f.adapter.destroy();
});

test('the generated core and JS controls refuse identity changes before a command write', async () => {
  const f = fixture();
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
  f.values.set(f.metadata.CHAR_SERIAL_NUMBER, Buffer.from('DIFFERENT'));
  await assert.rejects(f.adapter.syncTime(device), error => error.code === 'identity_mismatch');
  assert.equal(writesBeyondTimeSync(f).length, 0);
  await f.adapter.destroy();
});

test('scan startup errors propagate before a public subscription is accepted', async () => {
  const f = fixture();
  await f.adapter.configure({ logLevel: 'none' });
  await assert.rejects(f.adapter.startScan(-1, false));
  assert.equal(f.calls.length, 0);
  await f.adapter.destroy();
});

test('generated provisioning waits for exact application material and subscribes before encrypted writes', async () => {
  const f = fixture();
  f.values.set(f.metadata.CHAR_AUTH_NONCE, new Uint8Array(16).fill(2));
  f.values.set(f.metadata.CHAR_PK_D, new Uint8Array(64).fill(3));
  let notify;
  f.ports.ble.subscribe = async (address, callback) => {
    f.calls.push(['subscribe', address.characteristicUuid]); notify = callback;
    callback(Uint8Array.of(0)); // A startup snapshot cannot complete the provisioning workflow.
    return { async remove() { f.calls.push(['remove-provisioning']); notify = undefined; } };
  };
  const write = f.ports.ble.write;
  f.ports.ble.write = async (address, bytes, response, context) => {
    await write(address, bytes, response, context);
    if (address.characteristicUuid === 'B07A000A-0001-1000-8000-00805F9B34FB' && bytes[0] + 1 === bytes[1]) notify(Uint8Array.of(0));
  };
  const requests = [];
  f.adapter.onProvisioningMaterialRequested(value => {
    requests.push(value);
    void f.adapter.resolveProvisioningMaterial(value.requestId, { apiEndpoint: String.fromCharCode(1), deviceToken: '', credentialEnvelope: Buffer.concat([Buffer.from('BOTATOK1'), Buffer.alloc(222)]).toString('base64url'), mtu: 247 });
  });
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
  await f.adapter.provision(device);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].nonce, '02'.repeat(16));
  assert.equal(requests[0].devicePublicKey, '03'.repeat(64));
  const subset = f.calls.filter(call => Array.isArray(call) && ['subscribe', 'write', 'remove-provisioning'].includes(call[0]) && (call[0] !== 'write' || call[1].characteristicUuid !== f.metadata.CHAR_TIME_SYNC));
  assert.equal(subset[0][0], 'subscribe');
  assert.deepEqual(subset.slice(1, -1).map(call => call[2].slice(0, 2)), [[0, 2], [1, 2]]);
  assert.equal(subset.at(-1)[0], 'remove-provisioning');
  await f.adapter.destroy();
});

for (const [scenario, encrypted, status] of [
  ['provisions encrypted credentials', true, 0],
  ['rejects plaintext credentials', false, 0],
  ...[5, 6, 7].map(status => [
    `preserves status 0${status} as an ordinary token provisioning refusal`, true, status,
  ]),
]) {
  test(`public RN runtime ${scenario} through the client bridge`,
    { timeout: 5000 }, async () => {
      const f = fixture();
      f.values.set(f.metadata.CHAR_AUTH_NONCE, new Uint8Array(16).fill(2));
      f.values.set(f.metadata.CHAR_PK_D, new Uint8Array(64).fill(3));
      const credential = encrypted
        ? Buffer.concat([Buffer.from('BOTATOK1'), Buffer.alloc(222)])
        : Buffer.from('dtok_synthetic_bridge_regression');
      const characteristic = encrypted ? 'B07A000A-0001-1000-8000-00805F9B34FB'
        : f.metadata.CHAR_DEVICE_TOKEN;
      let notify;
      f.ports.ble.subscribe = async (address, callback) => {
        if (address.characteristicUuid === f.metadata.CHAR_PROVISIONING_RESULT) notify = callback;
        return { async remove() { notify = undefined; } };
      };
      const write = f.ports.ble.write;
      f.ports.ble.write = async (address, bytes, response, context) => {
        await write(address, bytes, response, context);
        if (address.characteristicUuid === characteristic && bytes[0] + 1 === bytes[1]) {
          notify(Uint8Array.of(status));
        }
      };
      const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
      const runtime = createBotaReactNativeJsRuntime(f.ports);
      try {
        await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
        const manager = runtime.client.devices;
        const device = await manager.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
        if (!encrypted) {
          await assert.rejects(manager.provision(device, credential.toString('ascii'), 'development'), { code: 'INVALID_TOKEN' });
          assert.deepEqual(writesBeyondTimeSync(f), []);
          return;
        }
        const attempt = manager.provisionEnvelope(device, credential.toString('base64url'), 'development');
        if (status === 0) await attempt;
        else await assert.rejects(attempt, {
          code: 'protocol_rejected', operation: 'provision', protocolStatus: status, retryable: false,
        });
        const writes = writesBeyondTimeSync(f);
        assert.deepEqual(writes.map(call => call[1].characteristicUuid), [characteristic, characteristic]);
        assert.deepEqual(writes[0][2], [0, 2, ...credential.slice(0, 178)]);
        assert.deepEqual(writes[1][2], [1, 2, ...credential.slice(178)]);
      } finally {
        await runtime.client.destroy();
        await f.adapter.destroy();
        f.core.dispose();
      }
    });
}

const bindingVector = JSON.parse(readFileSync(
  new URL('../../../../../protocol/vectors/credential-binding-compatibility.json', import.meta.url), 'utf8'));
const credentialUuid = 'B07A000A-0001-1000-8000-00805F9B34FB';

for (const platform of ['android', 'ios']) {
  for (const { selector: profile, mtu, writeSizes } of bindingVector.profiles) {
    test(`${platform} ${profile}: encrypted first bind, reconnect, factory reset and rebind`,
      { timeout: 10000 }, async t => {
        const f = fixture({ platform });
        const { metadata: m, ports, values } = f;
        const serial = 'C8SU2XXWHI';
        const writes = [], fragments = [], resets = [];
        let report, bound = false, persisted = false;
        const setBound = value => {
          bound = value;
          values.set(m.CHAR_PAIRING_STATE, Uint8Array.of(bound ? 2 : 0));
        };
        setBound(false);
        values.set(m.CHAR_PK_D, new Uint8Array(64).fill(3));
        values.set(m.CHAR_AUTH_NONCE, new Uint8Array(16).fill(2));
        ports.ble.getMtu = async () => mtu;
        ports.ble.scan = async (_duplicates, candidate) => {
          candidate({ peripheral_id: 'note', name: 'Bota Note XWHI', advertised_address: null, rssi: -50 });
          return { async remove() {} };
        };
        ports.ble.subscribe = async (address, callback) => {
          if (address.characteristicUuid === m.CHAR_PROVISIONING_RESULT) report = callback;
          return { async remove() { if (report === callback) report = undefined; } };
        };
        ports.ble.write = async ({ characteristicUuid: id }, bytes, response) => {
          if (id === m.CHAR_TIME_SYNC) return;
          writes.push(id);
          if (id === m.CHAR_API_ENDPOINT && profile === 'ignore-selector') return;
          if (id === m.CHAR_API_ENDPOINT && !bound) throw new Error('unbound selector refused');
          assert.equal(response, true);
          if (id === credentialUuid) {
            assert.equal(bound, false);
            assert.equal(bytes.length, writeSizes[fragments.length]);
            assert.equal(bytes[0], fragments.length);
            assert.equal(bytes[1], writeSizes.length);
            fragments.push(Buffer.from(bytes.slice(2)));
            if (fragments.length === bytes[1]) {
              if (persisted) report(Uint8Array.from(bindingVector.replayedResetReceipt)); // delayed reset receipt
              setBound(true);
              report(Uint8Array.from(bindingVector.success));
            }
            return;
          }
          assert.equal(id, m.CHAR_DEVICE_COMMAND);
          resets.push([...bytes]);
          if (bytes[0] === 6 && bytes.length === 5) {
            assert.equal(bound, true);
            report(Uint8Array.from(bindingVector.replayedResetReceipt));
          }
          if (bytes[0] === 10 && bytes.length === 1) {
            assert.equal(persisted, true);
            setBound(false);
          }
        };
        const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
        const runtime = createBotaReactNativeJsRuntime(ports);
        t.after(async () => { await runtime.client.destroy(); await f.adapter.destroy(); f.core.dispose(); });
        await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
        const manager = runtime.client.devices;
        const bindAndReconnect = async generation => {
          const device = await manager.connect({ id: 'note', rssi: -50, discoveredAt: new Date(0) });
          assert.equal(device.serialNumber, serial);
          assert.equal(device.isProvisioned, false);
          assert.equal(device.mtu, mtu);
          const envelope = Buffer.concat([Buffer.from('BOTATOK1'), Buffer.alloc(bindingVector.envelopeBytes - 8, generation)]);
          fragments.length = 0;
          writes.length = 0;
          await manager.provisionEnvelope(device, envelope.toString('base64url'), 'production');
          assert.deepEqual(writes, writeSizes.map(() => credentialUuid));
          assert.deepEqual(Buffer.concat(fragments), envelope);
          await manager.disconnect(device);
          writes.length = 0;
          const connected = await manager.reconnect(serial, { scanTimeout: 1000 });
          assert.equal(connected.serialNumber, serial);
          assert.equal(connected.isProvisioned, true);
          assert.deepEqual(writes, []);
          return connected;
        };
        const first = await bindAndReconnect(7);
        const grant = Buffer.alloc(179);
        grant.writeUInt32BE(7);
        await runtime.sdk.factoryReset.factoryReset(first, { commandId: 'reset-one', bindingGeneration: 7 },
          async () => grant.toString('base64'), async result => {
            assert.deepEqual(result, { success: true, localRecordingsDeleted: 10 });
            persisted = true;
          });
        assert.deepEqual(resets, [[...grant], [6, 0, 0, 0, 7], [10]]);
        await manager.disconnect(first);
        values.set(m.CHAR_AUTH_NONCE, new Uint8Array(16).fill(4));
        const second = await bindAndReconnect(8);
        await manager.disconnect(second);
        assert.equal(resets.length, 3);
      });
  }

  for (const missing of [true, false]) {
    test(`${platform} fails closed on ${missing ? 'missing encrypted service' : 'malformed bind success'}`,
      { timeout: 5000 }, async t => {
        const f = fixture({ platform });
        f.values.set(f.metadata.CHAR_PAIRING_STATE, Uint8Array.of(0));
        f.values.set(f.metadata.CHAR_PK_D, new Uint8Array(64).fill(3));
        f.values.set(f.metadata.CHAR_AUTH_NONCE, new Uint8Array(16).fill(2));
        let notify;
        f.ports.ble.subscribe = async (address, callback) => {
          if (address.characteristicUuid === f.metadata.CHAR_PROVISIONING_RESULT) notify = callback;
          return { async remove() {} };
        };
        const write = f.ports.ble.write;
        f.ports.ble.write = async (address, bytes, ...args) => {
          await write(address, bytes, ...args);
          if (address.characteristicUuid !== credentialUuid) return;
          if (missing) throw Object.assign(new Error('Missing credential service'), { code: 'service_not_found' });
          if (bytes[0] + 1 === bytes[1]) notify(Uint8Array.from(bindingVector.invalidSuccess));
        };
        const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
        const runtime = createBotaReactNativeJsRuntime(f.ports);
        t.after(async () => { await runtime.client.destroy(); await f.adapter.destroy(); f.core.dispose(); });
        await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
        const manager = runtime.client.devices;
        const device = await manager.connect({ id: 'note', rssi: -50, discoveredAt: new Date(0) });
        const envelope = Buffer.concat([Buffer.from('BOTATOK1'), Buffer.alloc(222)]);
        await assert.rejects(manager.provisionEnvelope(device, envelope.toString('base64url')),
          { operation: 'provision', code: missing ? 'connection_failed' : 'protocol_rejected' });
        assert.deepEqual(writesBeyondTimeSync(f).map(call => call[1].characteristicUuid),
          missing ? [credentialUuid] : [credentialUuid, credentialUuid]);
      });
  }
}

test('cancelling a provisioning callback rejects its late response and emits no protected command', async () => {
  const f = fixture();
  f.values.set(f.metadata.CHAR_AUTH_NONCE, new Uint8Array(16).fill(2));
  f.values.set(f.metadata.CHAR_PK_D, new Uint8Array(64).fill(3));
  let resolve;
  const requested = new Promise(yes => { resolve = yes; });
  f.adapter.onProvisioningMaterialRequested(resolve);
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
  const running = f.adapter.provision(device);
  const rejection = assert.rejects(running);
  const request = await requested;
  await f.adapter.stopAllRecordingOperations();
  await rejection;
  await assert.rejects(f.adapter.resolveProvisioningMaterial(request.requestId,
    { apiEndpoint: String.fromCharCode(1), deviceToken: 'late', mtu: 247 }), { code: 'stale_material_request' });
  assert.equal(writesBeyondTimeSync(f).length, 0);
  await f.adapter.destroy();
});

test('read response subscription errors stop startup before the command and settle exact cleanup', async () => {
  const f = fixture();
  const failure = new Error('disconnected during subscription');
  let removals = 0;
  f.ports.ble.subscribe = async (_address, _callback, _context, onError) => {
    onError(failure); return { async remove() { removals++; } };
  };
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
  await assert.rejects(f.adapter.listRecordings(device), error => error === failure);
  assert.equal(removals, 1);
  assert.equal(writesBeyondTimeSync(f).length, 0);
  await f.adapter.destroy();
});

test('failed response teardown poisons the executor and prevents reuse with zero additional IO', async () => {
  const f = fixture();
  const failure = new Error('unsubscribe failed');
  let notify;
  f.ports.ble.subscribe = async (_address, callback) => { notify = callback; return { async remove() { throw failure; } }; };
  f.ports.ble.write = async () => notify(new Uint8Array());
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
  await assert.rejects(f.adapter.listRecordings(device), error => error === failure);
  const count = f.calls.length;
  await assert.rejects(f.adapter.syncTime(device), { code: 'cleanup_incomplete' });
  assert.equal(f.calls.length, count);
  await assert.rejects(f.adapter.destroy(), error => error === failure);
});

test('profile nonce reads stay inside the captured exclusive lease and cancellation joins provider draining', { timeout: 5000 }, async () => {
  let resolveRequest, resolveDrain, releaseDrain;
  const requested = new Promise(resolve => { resolveRequest = resolve; });
  const draining = new Promise(resolve => { resolveDrain = resolve; });
  const drainGate = new Promise(resolve => { releaseDrain = resolve; });
  let drainCount = 0;
  const f = fixture({ files: { async flush() {} }, adapterOptions: {
    async drainMaterial(operationId, context) {
      drainCount++;
      assert.equal(operationId, 'v2-operation');
      assert.equal(context.signal.aborted, false);
      resolveDrain(); await drainGate;
    },
  } });
  f.values.set(f.metadata.CHAR_AUTH_NONCE, new Uint8Array(16).fill(2));
  f.values.set(f.metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_V2,
    Uint8Array.from([1, 2, 24, 0, 127, 1, 0, 0, 0, 4, 0, 4, 244, 0, 16, 0, 8, 0, 0, 0, 16, 0, 0, 0]));
  f.adapter.onEncryptedUploadV2ProfileRequested(resolveRequest);
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
  const running = f.adapter.syncEncryptedRecordingV2(device, { uuid: '00112233-4455-6677-8899-aabbccddeeff',
    generation: 9, ciphertextLength: '330', ciphertextSha256: '33'.repeat(32), storageFormat: 3 }, 'v2-operation');
  const rejection = assert.rejects(running, { code: 'operation_cancelled' });
  const request = await Promise.race([requested, running]);
  assert.equal(await f.adapter.readNonce('v2-operation'), '02'.repeat(16));
  const lease = f.adapter.context('v2-operation');
  assert.equal(f.adapter.profileContext('v2-operation').generation, lease.generation);
  const count = f.calls.length;
  await assert.rejects(f.adapter.syncTime(device), { code: 'operation_in_progress' });
  assert.equal(f.calls.length, count);
  assert.throws(() => f.adapter.registerMaterial('foreign', {}), { code: 'stale_material_request' });
  const cancelling = f.adapter.cancelEncryptedRecordingV2('v2-operation');
  await draining;
  await assert.rejects(f.adapter.syncTime(device), { code: 'operation_in_progress' });
  await assert.rejects(f.adapter.resolveEncryptedUploadV2Profile(request.requestId, {}), { code: 'stale_material_request' });
  assert.equal(drainCount, 1);
  releaseDrain(); await cancelling; await rejection;
  assert.throws(() => f.adapter.context('v2-operation'), { code: 'stale_material_request' });
  assert.equal(writesBeyondTimeSync(f).length, 0);
  await f.adapter.destroy();
});

test('runtime preserves the operation and status of factory-reset refusals without a wipe receipt', async () => {
  for (const [bytes, code] of [[[5], 'device_busy'], [[5, 9, 8, 7], 'device_busy'], [[1, 9], 'protocol_rejected'],
    [[1, 0, 0], 'protocol_rejected'], [[0x81, 1, 0], 'protocol_rejected']]) {
    const f = fixture();
    f.values.set(f.metadata.CHAR_AUTH_NONCE, new Uint8Array(16).fill(2));
    let notify;
    const writes = [];
    f.ports.ble.subscribe = async (_address, callback) => { notify = callback; return { async remove() {} }; };
    f.ports.ble.write = async (address, value) => {
      if (address.characteristicUuid === f.metadata.CHAR_TIME_SYNC) return;
      writes.push([...value]);
      if (value.length === 5) notify(Uint8Array.from(bytes));
    };
    f.adapter.onFactoryResetGrantRequested(request => {
      const grant = Buffer.alloc(179); grant.writeUInt32BE(request.bindingGeneration);
      void f.adapter.resolveFactoryResetGrant(request.requestId, grant.toString('base64'));
    });
    await f.adapter.configure({ logLevel: 'none' });
    const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
    await assert.rejects(f.adapter.factoryReset(device, 'reset-command', 7, true),
      { code, operation: 'factory_reset', protocolStatus: bytes[0], retryable: false });
    assert.deepEqual(writes.map(value => value.length), [179, 5]);
    assert.equal(f.saved.has(`reset-owner/${device.serialNumber}`), false);
    await f.adapter.destroy();
  }
});

test('generated deprovision returns device_busy while keeping invalid_token distinct', async () => {
  const f = fixture();
  let notify;
  let status = 0x05;
  f.ports.ble.subscribe = async (_address, callback) => {
    notify = callback;
    return { async remove() {} };
  };
  f.ports.ble.write = async (address, value) => {
    if (address.characteristicUuid === f.metadata.CHAR_DEVICE_COMMAND &&
        value.length === 1 && value[0] === 0x05) notify(Uint8Array.of(status));
  };
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
  const grant = Buffer.alloc(171).toString('base64');
  assert.deepEqual(await f.adapter.deprovision(device, grant), { success: false, error: 'device_busy' });
  status = 0x01;
  assert.deepEqual(await f.adapter.deprovision(device, grant), { success: false, error: 'invalid_token' });
  await f.adapter.destroy();
});

test('factory reset saves the exact generation journal and waits for the application before its device receipt', async () => {
  const f = fixture();
  f.values.set(f.metadata.CHAR_AUTH_NONCE, new Uint8Array(16).fill(2));
  let notify, resolvePersistence;
  const persistence = new Promise(resolve => { resolvePersistence = resolve; });
  const writes = [];
  f.ports.ble.subscribe = async (_address, callback) => { notify = callback; return { async remove() { notify = undefined; } }; };
  f.ports.ble.write = async (_address, value) => {
    if (_address.characteristicUuid === f.metadata.CHAR_TIME_SYNC) return;
    writes.push([...value]);
    if (value.length === 5) notify(Uint8Array.of(0, 3, 0));
  };
  f.adapter.onFactoryResetGrantRequested(value => {
    const grant = Buffer.alloc(179); grant.writeUInt32BE(value.bindingGeneration);
    void f.adapter.resolveFactoryResetGrant(value.requestId, grant.toString('base64'));
  });
  f.adapter.onFactoryResetResultPersistenceRequested(resolvePersistence);
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
  const running = f.adapter.factoryReset(device, 'reset-command', 7, true);
  const request = await Promise.race([persistence, running]);
  assert.equal(request.localRecordingsDeleted, 3);
  assert.deepEqual(f.saved.get(`reset-owner/${device.serialNumber}`), { serialNumber: device.serialNumber,
    commandId: 'reset-command', bindingGeneration: '7', result: { result_code: 0, deleted_recording_count: 3 } });
  assert.deepEqual(writes.map(value => value.length), [179, 5]);
  await f.adapter.resolveFactoryResetResultPersistence(request.requestId);
  assert.deepEqual(await running, { commandId: 'reset-command', bindingGeneration: 7 });
  assert.deepEqual(writes.map(value => value.length), [179, 5, 1]);
  assert.equal(f.saved.has(`reset-owner/${device.serialNumber}`), false);
  await f.adapter.destroy();
});

test('factory reset recovery refuses a journal from another binding generation without writes or deletion', async () => {
  const f = fixture();
  const journal = { serialNumber: 'C8SU2XXWHI', commandId: 'old-command', bindingGeneration: '7',
    result: { result_code: 0, deleted_recording_count: 3 } };
  f.saved.set('reset-owner/C8SU2XXWHI', journal);
  await f.adapter.configure({ logLevel: 'none' });
  const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
  await assert.rejects(f.adapter.resumePendingFactoryReset(device, 8, true), { code: 'identity_mismatch' });
  assert.equal(f.saved.get('reset-owner/C8SU2XXWHI'), journal);
  assert.equal(writesBeyondTimeSync(f).length, 0);
  await f.adapter.destroy();
});

test('connection adoption waits for security before identity metadata, time sync and readiness', async () => {
  const f = fixture(); let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  f.ports.ble.ensureSecure = async () => { entered(); await gate; };
  await f.adapter.configure({});
  const pending = f.adapter.connectSelected({ id: 'secure-device', rssi: -45, discoveredAtMs: 0 });
  await waiting;
  assert(f.calls.filter(c => c[0] === 'read').every(c => c[1].characteristicUuid === f.metadata.CHAR_SERIAL_NUMBER));
  assert(!f.calls.some(c => c[0] === 'write'));
  release(); await pending;
  assert(f.calls.some(c => c[0] === 'write'), 'normal initialization resumes after admission');
  await f.adapter.destroy(); f.core.dispose();
});
for (const code of ['ble_pairing_rejected', 'ble_security_firmware_required']) {
  test(`security failure ${code} reaches the App and disconnects without time sync or business writes`, async () => {
    const expected = Object.assign(new Error('Security unavailable'), { code });
    const f = fixture(); f.ports.ble.ensureSecure = async () => { throw expected; };
    await f.adapter.configure({});
    await assert.rejects(f.adapter.connectSelected({ id: 'secure-device', rssi: -45, discoveredAtMs: 0 }), error => error === expected);
    assert(!f.calls.some(c => c[0] === 'write'));
    assert(f.calls.some(c => c[0] === 'disconnect' && c[1] === 'secure-device'));
    await f.adapter.destroy(); f.core.dispose();
  });
}

for (const matches of [true, false]) {
  test(`bound background reconnect verifies serial before adoption (match=${matches})`, async () => {
    const f = fixture();
    const requests = [];
    f.ports.ble.scan = () => assert.fail('known peripheral must not scan');
    f.ports.ble.connect = async (id, _context, mode) => requests.push([id, mode]);
    if (!matches) f.values.set(f.metadata.CHAR_SERIAL_NUMBER, Buffer.from('OTHER00001'));
    await f.adapter.configure();
    try {
      const result = f.adapter.reconnectKnown('C8SU2XXWHI', 'bound-id', new AbortController().signal);
      if (matches) assert.equal((await result).serialNumber, 'C8SU2XXWHI');
      else {
        await assert.rejects(result);
        assert.ok(f.calls.some(call => call[0] === 'disconnect' && call[1] === 'bound-id'));
        assert.equal(f.calls.some(call => call[0] === 'write'), false);
      }
      assert.deepEqual(requests, [['bound-id', 'known']]);
    } finally { await f.adapter.destroy(); f.core.dispose(); }
  });
}

async function cloudRelayFixture(t, mtu = 67) {
  const f = controlFixture();
  f.ports.ble.getMtu = async () => mtu;
  const vector = JSON.parse(readFileSync(new URL('../../../../../protocol/vectors/command-grant-v1.json', import.meta.url), 'utf8'));
  const capabilities = Buffer.from([1,2,24,0,127,0,0,0,0,16,0,4,100,0,4,0,8,0,0,0,4,0,0,0]);
  f.values.set(f.metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_V2, capabilities);
  f.values.set(f.metadata.CHAR_AUTH_NONCE, Buffer.from(vector.nonceHex, 'hex'));
  const frames = [], state = { result: 0, match: true };
  let callback;
  const subscribe = f.ports.ble.subscribe;
  f.ports.ble.subscribe = async (address, notify, ...args) => {
    if (address.characteristicUuid !== f.metadata.CHAR_TRANSFER_SIGNED_BLOB_V2) return subscribe(address, notify, ...args);
    callback = notify;
    return { async remove() {
      if (state.removeGate) { state.removeGate.enter(); await state.removeGate.pending; }
      callback = undefined;
    } };
  };
  const write = f.ports.ble.write;
  f.ports.ble.write = async (address, bytes, ...args) => {
    if (address.characteristicUuid !== f.metadata.CHAR_TRANSFER_SIGNED_BLOB_V2) return write(address, bytes, ...args);
    assert.equal(address.serviceUuid, f.metadata.SERVICE_BOTA_STORAGE);
    frames.push(Buffer.from(bytes));
    if (bytes[0] === 0x60 && state.beginGate) {
      state.beginGate.enter();
      await state.beginGate.pending;
    }
    if (bytes[0] === 0x62) {
      const result = Buffer.alloc(10);
      Buffer.from(bytes).copy(result);
      result[0] = 0x64;
      result.writeUInt16LE(state.result, 8);
      const wrongId = Buffer.from(result); wrongId[4] ^= 0xff; callback(wrongId);
      const wrongKind = Buffer.from(result); wrongKind[2] = 8; callback(wrongKind);
      if (state.match) callback(result);
    }
  };
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const runtime = createBotaReactNativeJsRuntime(f.ports);
  t.after(async () => { await runtime.client.destroy(); await f.adapter.destroy(); f.core.dispose(); });
  await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
  const device = await runtime.client.devices.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
  const delivery = { profile: vector.grant.profile, commandId: vector.grant.command_id, serialNumber: device.serialNumber,
    expiresAt: new Date(Date.now() + 300_000).toISOString(), grantBlob: vector.grant.grant_blob };
  const deliver = (value = delivery) => runtime.client.devices.deliverCloudCommandEnvelope(device, value);
  const readLowLevelNonce = () => runtime.sdk.controls.readAuthNonce(device);
  const nonceReads = () => f.calls.filter(([operation, address]) =>
    operation === 'read' && address.characteristicUuid === f.metadata.CHAR_AUTH_NONCE).length;
  return { f, device, manager: runtime.client.devices, frames, state, vector, delivery, deliver, capabilities,
    readLowLevelNonce, nonceReads };
}

test('runtime keeps a competing low-level nonce read outside grant issuance and signed RESULT', { timeout: 5000 }, async t => {
  const { f, manager, device, delivery, state, frames, vector, readLowLevelNonce, nonceReads } = await cloudRelayFixture(t);
  const grant = f.gate();
  state.removeGate = f.gate();
  const relay = manager.relayCloudCommand(device, async nonce => {
    assert.equal(nonce, vector.nonceHex);
    grant.enter();
    await grant.pending;
    return delivery;
  });
  try {
    await grant.entered;
    const low = readLowLevelNonce();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nonceReads(), 1);
    assert.equal(frames.length, 0);
    grant.release();
    await state.removeGate.entered;
    assert.equal(nonceReads(), 1);
    state.removeGate.release();
    assert.equal(await low, vector.nonceHex);
    await relay;
    assert.equal(nonceReads(), 2);
    assert.equal(frames.at(-1)[0], 0x62);
  } finally {
    grant.release();
    state.removeGate.release();
    await relay.catch(() => {});
  }
});

test('runtime drains cancelled signed BEGIN and removes its subscription before a new nonce read', { timeout: 5000 }, async t => {
  const { f, manager, device, delivery, state, frames, vector, readLowLevelNonce, nonceReads } = await cloudRelayFixture(t);
  state.beginGate = f.gate();
  state.removeGate = f.gate();
  const controller = new AbortController();
  const relay = manager.relayCloudCommand(device, async () => delivery, controller.signal);
  const cancelled = assert.rejects(relay);
  try {
    await state.beginGate.entered;
    controller.abort();
    await cancelled;
    await assert.rejects(readLowLevelNonce(), { code: 'operation_in_progress' });
    const next = manager.relayCloudCommand(device, async nonce => {
      assert.equal(nonce, vector.nonceHex);
      return delivery;
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nonceReads(), 1);
    assert.deepEqual(frames.map(frame => frame[0]), [0x60]);
    state.beginGate.release();
    await state.removeGate.entered;
    assert.equal(nonceReads(), 1);
    assert.ok(frames.every(frame => frame[0] === 0x60 || frame[0] === 0x63));
    state.removeGate.release();
    await next;
    assert.equal(nonceReads(), 2);
    assert.equal(frames.filter(frame => frame[0] === 0x60).length, 2);
    assert.equal(frames.filter(frame => frame[0] === 0x62).length, 1);
  } finally {
    state.beginGate.release();
    state.removeGate.release();
  }
});

test('managed cloud relay preserves exact opaque bytes on signed-blob frames and never writes a manual command', async t => {
  const { f, device, manager, frames, vector, delivery, deliver } = await cloudRelayFixture(t);
  assert.equal(await manager.readAuthNonce(device), vector.nonceHex);
  const ciphertext = Buffer.from(vector.grant.grant_blob, 'base64');
  for (const opaque of [ciphertext, Buffer.alloc(4096, 0x65)]) {
    frames.length = 0;
    assert.equal(await deliver({ ...delivery, grantBlob: opaque.toString('base64') }), undefined);
    const begin = frames[0];
    assert.deepEqual([...begin.subarray(0,4)], [0x60,2,9,0]);
    assert.equal(begin.readUInt16LE(8), opaque.length);
    assert.ok(frames.length > 3);
    assert.ok(frames.every(frame => frame.length <= 64 && frame.readUInt32LE(4) === begin.readUInt32LE(4)));
    assert.deepEqual(Buffer.concat(frames.filter(frame => frame[0] === 0x61).map(frame => frame.subarray(12))), opaque);
    assert.equal(frames.at(-1)[0], 0x62);
  }
  assert.equal(writesBeyondTimeSync(f).length, 0);
  assert.ok([...f.saved.values()].every(value => !String(value).includes(delivery.grantBlob)));
});

test('cloud relay refuses wrong serial, malformed base64, expired metadata, and capacity overflow before BEGIN', async t => {
  const { delivery, deliver, frames, capabilities } = await cloudRelayFixture(t);
  for (const bad of [{ serialNumber:'OTHER' }, { profile:'legacy' }, { commandId:'' }, { expiresAt:'1970-01-01T00:00:00Z' },
    { grantBlob:'YWJj\n' }, { grantBlob:Buffer.alloc(4097).toString('base64') }]) {
    await assert.rejects(deliver({ ...delivery, ...bad }));
  }
  capabilities.writeUInt16LE(512, 8);
  await assert.rejects(deliver());
  assert.equal(frames.length, 0);
});

test('cloud relay caps a 517 ATT MTU at the 512-byte attribute limit', async t => {
  const { delivery, deliver, frames } = await cloudRelayFixture(t, 517);
  await deliver({ ...delivery, grantBlob: Buffer.alloc(1500, 0xc3).toString('base64') });
  assert.equal(Math.max(...frames.map(frame => frame.length)), 512);
});

test('cloud relay refuses a small MTU before BEGIN', async t => {
  const { deliver, frames } = await cloudRelayFixture(t, 66);
  await assert.rejects(deliver());
  assert.equal(frames.length, 0);
});

test('unmatched notifications time out and a device transport rejection aborts without reporting execution', { timeout: 45_000 }, async t => {
  const { deliver, frames, state } = await cloudRelayFixture(t);
  state.result = 5;
  await assert.rejects(deliver());
  assert.equal(frames.at(-1)[0], 0x63);
  state.match = false;
  state.result = 0;
  await assert.rejects(deliver(), {code:'operation_timeout'});
  assert.equal(frames.at(-1)[0], 0x63);
});

for (const scenario of ['retry', 'start-rejected', 'deadline', 'permission', 'powered-off']) {
  test('saved firmware confirmation scan: ' + scenario, { timeout: 9000 }, async t => {
    const f = otaFixture({ samePeripheral: true, adapterOptions: { firmwareRecoveryTimeoutMs: scenario === 'deadline' ? 3600 : 8000 } });
    f.image.version = '1.0.28';
    f.image.sha256 = releaseHash;
    const rows = [];
    f.ports.onFirmwareDiagnostic = row => { rows.push(row); };
    t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
    await f.adapter.configure({ logLevel: 'none' });
    const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
    f.saved.set('workflow/firmware', { workflow: 'FirmwareUpdate', operation: 'UpdateFirmware',
      device: device.serialNumber, phase: 'Reconnecting', completed_units: '3', retry_count: 0,
      last_sequence: null, firmware_version: f.image.version, recording: null,
      verified_at_ms: Date.now(), package_sha256: releaseHash, verification_attempt: 'aa'.repeat(16) });
    let scans = 0, active = 0;
    const code = scenario === 'permission' ? 101 : scenario === 'powered-off' ? 102 : 600;
    const error = Object.assign(new Error('Scan failed'), { errorCode: code, rxScanReason: 6, androidScanCallbackCode: 2 });
    f.ports.ble.scan = async (_dup, candidate, _context, onError) => {
      assert.equal(active, 0, 'previous scan must settle before reacquisition');
      scans++;
      if (scans === 1 && scenario === 'start-rejected') throw error;
      active++;
      if (scans === 1 || scenario === 'deadline') {
        setImmediate(() => { onError(error); onError(error); });
      } else {
        f.values.set(f.metadata.CHAR_FIRMWARE_REVISION, Buffer.from('1.0.28'));
        setImmediate(() => candidate({ peripheral_id: 'original', name: 'Bota Note', advertised_address: null, rssi: -40 }));
      }
      return { async remove() { active--; } };
    };
    const result = f.adapter.updateFirmware(device, f.image);
    if (scenario === 'deadline') {
      await assert.rejects(result, { reason: 'firmware_version_confirmation_timeout' });
      assert.equal(scans, 2);
    } else if (code !== 600) {
      await assert.rejects(result, err => err === error);
      assert.equal(scans, 1);
    } else {
      await result;
      assert.equal(scans, 2);
      assert.equal(await f.adapter.readInstalledFirmwareVersion(device.serialNumber), '1.0.28');
    }
    assert.equal(active, 0);
    assert.equal(firmwareDataWrites(f).length, 0);
    const starts = rows.filter(row => row.stage === 'ble_scan' && row.phase === 'started');
    if (scenario === 'retry') {
      const attempt = rows.filter(row => row.scanAttempt === 2 && row.phase === 'completed');
      const scan = attempt.find(row => row.stage === 'ble_scan');
      assert.deepEqual([scan.observations, scan.storedPeripheralSeen], [1, true]);
      for (const stage of ['ble_connect', 'service_discovery', 'serial_read', 'version_read']) {
        assert.ok(attempt.some(row => row.stage === stage), stage);
      }
      assert.equal(attempt.find(row => row.stage === 'serial_read').serialMatched, true);
      assert.equal(attempt.find(row => row.stage === 'version_read').installedVersion, '1.0.28');
      assert.doesNotMatch(JSON.stringify(attempt), /original|C8SU2XXWHI/);
    }
    assert.equal(starts.length, scans);
    assert.ok(starts.every(row => row.scanOwner === 'UpdateFirmware' && row.attemptId === starts[0].attemptId));
    if (scans > 1) assert.ok(starts[1].remainingMs < starts[0].remainingMs);
    const failure = rows.find(row => row.stage === 'ble_scan' && row.phase === 'failed');
    assert.deepEqual([failure.bleErrorCode, failure.rxScanReason, failure.androidScanCallbackCode], [code, 6, 2]);
  });
}

for (const scenario of ['legacy', 'expired', 'future', 'different image', 'installed', 'foreign device', 'two minutes elapsed']) {
  test('restored OTA confirmation: ' + scenario, async t => {
    const f = otaFixture({ keepLink: true }), rows = [];
    f.values.set(f.metadata.CHAR_FIRMWARE_REVISION, Buffer.from('1.0.20'));
    f.image.version = '1.0.28';
    f.image.sha256 = releaseHash;
    let grants = 0;
    f.image.grantBlob = async () => {
      grants++;
      const blob = Buffer.alloc(207, 1);
      blob[0] = 4;
      return blob.toString('base64');
    };
    f.ports.onFirmwareDiagnostic = row => rows.push(row);
    t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
    await f.adapter.configure({});
    const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
    const now = Date.now();
    const checkpoint = { workflow: 'FirmwareUpdate', operation: 'UpdateFirmware', phase: 'Reconnecting',
      device: scenario === 'foreign device' ? 'OTHER00001' : device.serialNumber,
      completed_units: '3', retry_count: 0, recording: null, last_sequence: null, firmware_version: f.image.version };
    if (scenario !== 'legacy') Object.assign(checkpoint, {
      verified_at_ms: scenario === 'future' ? now + 120000 : now - (scenario === 'expired' ? 300001 : 120000),
      verification_attempt: 'ab'.repeat(16), package_sha256: scenario === 'different image' ? '00'.repeat(32) : releaseHash,
    });
    f.saved.set('workflow/firmware', checkpoint);
    if (scenario === 'installed' || scenario === 'foreign device') {
      f.values.set(f.metadata.CHAR_FIRMWARE_REVISION, Buffer.from(f.image.version));
      await f.adapter.updateFirmware(device, f.image);
      assert.equal(f.saved.has('workflow/firmware'), scenario === 'foreign device');
    } else if (scenario === 'two minutes elapsed') {
      f.adapter.onFirmwareUpdateProgress(event => {
        if (event.phase === 'rebooting') f.values.set(f.metadata.CHAR_FIRMWARE_REVISION, Buffer.from(f.image.version));
      });
      await f.adapter.updateFirmware(device, { ...f.image, restartRequested: true });
      const loaded = rows.find(row => row.stage === 'checkpoint_load');
      assert.equal(loaded.verifiedAtMs, checkpoint.verified_at_ms);
      assert.ok(rows.some(row => row.stage === 'version_read' && row.installedVersion === f.image.version));
      assert.ok(loaded.remainingMs > 177000 && loaded.remainingMs <= 180000);
      assert.equal(f.saved.has('workflow/firmware'), false);
    } else {
      await assert.rejects(f.adapter.updateFirmware(device, f.image), { reason: 'firmware_restart_required' });
      assert.deepEqual(f.saved.get('workflow/firmware'), checkpoint);
      assert.equal(rows.some(row => row.stage === 'ble_scan' || row.stage === 'download_integrity'), false);
      if (scenario === 'legacy') {
        f.adapter.onFirmwareUpdateProgress(event => {
          if (event.phase === 'rebooting') f.values.set(f.metadata.CHAR_FIRMWARE_REVISION, Buffer.from(f.image.version));
        });
        await f.adapter.updateFirmware(device, { ...f.image, restartRequested: true });
        assert.equal(firmwareDataWrites(f).length, 1);
        assert.equal(grants, 1);
        return;
      }
    }
    assert.equal(firmwareDataWrites(f).length, 0);
    assert.equal(grants, 0);
    assert.equal(rows.some(row => row.stage === 'ble_scan'), false);
  });
}

test('successful recovery scans followed by failed version reads share one backoff', { timeout: 10000 }, async t => {
  const f = otaFixture({ keepLink: true, samePeripheral: true, adapterOptions: { firmwareRecoveryTimeoutMs: 6500 } });
  t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
  const scans = [], failures = [];
  f.ports.onFirmwareDiagnostic = row => {
    if (row.stage === 'version_read' && row.phase === 'failed') failures.push(row);
    if (row.stage === 'ble_scan' && row.phase === 'started') scans.push(row.scanStartedAt);
  };
  await f.adapter.configure({});
  const device = await f.adapter.connectSelected({ id: 'original', rssi: -50, discoveredAtMs: 0 });
  f.image.sha256 = releaseHash;
  f.saved.set('workflow/firmware', { workflow: 'FirmwareUpdate', operation: 'UpdateFirmware', device: device.serialNumber,
    phase: 'Reconnecting', completed_units: '3', retry_count: 0, firmware_version: f.image.version, recording: null,
    verified_at_ms: Date.now(), verification_attempt: 'aa'.repeat(16), package_sha256: releaseHash });
  const read = f.ports.ble.read;
  f.ports.ble.read = async (address, context) => {
    if (context.operation === 'UpdateFirmware' && address.characteristicUuid === f.metadata.CHAR_FIRMWARE_REVISION) {
      throw Object.assign(new Error('PRIVATE'), { errorCode: 403, androidErrorCode: 133, attErrorCode: 14 });
    }
    return read(address, context);
  };
  await assert.rejects(f.adapter.updateFirmware(device, f.image), { reason: 'firmware_version_confirmation_timeout' });
  assert.equal(scans.length, 3);
  assert.ok(failures.some(row => row.bleErrorCode === 403 && row.androidErrorCode === 133 && row.attErrorCode === 14));
  assert.ok(scans[1] - scans[0] >= 950 && scans[2] - scans[1] >= 1950);
  assert.equal(firmwareDataWrites(f).length, 0);
});

for (const outcome of ['confirmed', 'fresh transfer', 'pairing rejected', 'probe failed', 'wrong serial', 'deadline during bond']) {
  test('OTA secure readback on a replacement Android link: ' + outcome, { timeout: 9000 }, async t => {
    const f = otaFixture({ keepLink: true, adapterOptions: { firmwareRecoveryTimeoutMs: 4500 } });
    t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
    f.image.sha256 = releaseHash;
    const rows = [], wire = [];
    let generation = 0, disconnected, status, cancelBond;
    const peripheral = { id: 'original', name: 'Bota Note', mtu: 247, rssi: -55,
      async discoverAllServicesAndCharacteristics() { return this; } };
    if (outcome !== 'fresh transfer') f.ports.onFirmwareDiagnostic = row => rows.push(row);
    const { createSecureBlePlxPort } = loadSource('bleSecurity.ts');
    f.ports.ble = createSecureBlePlxPort({
      startDeviceScan(_filter, _opts, found) { setImmediate(() => found(null, peripheral)); },
      stopDeviceScan() {},
      async connectToDevice() { generation++; return peripheral; },
      async requestMTUForDevice() { return peripheral; },
      async cancelDeviceConnection() { return peripheral; },
      onDeviceDisconnected(_id, notify) { disconnected = notify; return { remove() {} }; },
      async readCharacteristicForDevice(_id, _service, characteristic) {
        wire.push([generation, characteristic]);
        if (generation > 1 && outcome === 'probe failed' && characteristic === f.metadata.CHAR_LINK_SECURITY) {
          throw Object.assign(new Error('private native detail'), { errorCode: 403, androidErrorCode: 133, attErrorCode: 5 });
        }
        let value = f.values.get(characteristic);
        if (characteristic === f.metadata.CHAR_LINK_SECURITY) value = [1, 1, 16, 0];
        if (generation > 1 && characteristic === f.metadata.CHAR_FIRMWARE_REVISION) value = f.image.version;
        if (generation > 1 && outcome === 'wrong serial' && characteristic === f.metadata.CHAR_SERIAL_NUMBER) value = 'OTHER00001';
        return { value: Buffer.from(value).toString('base64') };
      },
      monitorCharacteristicForDevice(_id, _service, _characteristic, notify) { status = notify; return { remove() {} }; },
      async writeCharacteristicWithResponseForDevice(_id, _service, characteristic, encoded) {
        if (characteristic === f.metadata.CHAR_TRANSFER_CONTROL) {
          const command = Buffer.from(encoded, 'base64')[0];
          if (command === 8 || command === 9) status(null, { value: Buffer.from([command, 0]).toString('base64') });
        }
        return {};
      },
      async writeCharacteristicWithoutResponseForDevice() { return {}; },
      cancelTransaction() {},
    }, { platform: 'android', bonding: { async ensureBond() {
      wire.push([generation, 'bond']);
      if (generation > 1 && outcome === 'deadline during bond') await new Promise(resolve => { cancelBond = resolve; });
      if (generation > 1 && outcome === 'pairing rejected') {
        throw Object.assign(new Error('private bond detail'), { code: 'ble_pairing_rejected' });
      }
    }, async cancelBond() { cancelBond?.(); } } });
    await f.adapter.configure({});
    const device = await f.adapter.connectSelected({ id: peripheral.id, rssi: -55, discoveredAtMs: 0 });
    const checkpoint = { workflow: 'FirmwareUpdate', operation: 'UpdateFirmware', phase: 'Reconnecting',
      device: device.serialNumber, completed_units: '3', retry_count: 0, recording: null, last_sequence: null,
      firmware_version: f.image.version, verified_at_ms: Date.now(), verification_attempt: 'aa'.repeat(16), package_sha256: releaseHash };
    if (outcome !== 'fresh transfer') f.saved.set('workflow/firmware', checkpoint);
    f.adapter.onFirmwareUpdateProgress(p => { if (p.phase === 'rebooting') disconnected(null, peripheral); });
    const update = f.adapter.updateFirmware(device, f.image);
    if (outcome === 'confirmed' || outcome === 'fresh transfer') {
      await update;
      assert.equal(f.saved.has('workflow/firmware'), false);
      const reads = wire.filter(([g]) => g === 2).map(([, kind]) => kind);
      assert.deepEqual(reads.slice(0, 4), [f.metadata.CHAR_SERIAL_NUMBER, 'bond', f.metadata.CHAR_LINK_SECURITY, f.metadata.CHAR_FIRMWARE_REVISION]);
      if (outcome === 'fresh transfer') return; // Admission also works with the diagnostic observer disabled.
      assert.deepEqual(rows.filter(r => r.scanAttempt === 1 && r.phase === 'completed').map(r => r.stage)
        .filter(s => ['serial_read', 'link_security', 'version_read'].includes(s)), ['serial_read', 'link_security', 'version_read']);
    } else {
      if (outcome === 'pairing rejected') await assert.rejects(update, { code: 'ble_pairing_rejected' });
      else if (outcome === 'deadline during bond') await assert.rejects(update, { reason: 'firmware_version_confirmation_timeout' });
      else await assert.rejects(update);
      assert.deepEqual(f.saved.get('workflow/firmware'), checkpoint);
      assert(!wire.some(([g, kind]) => g > 1 && kind === f.metadata.CHAR_FIRMWARE_REVISION));
      assert(generation >= 2, 'the same OS ID must represent a new physical connection');
      if (outcome === 'wrong serial') {
        assert(rows.some(r => r.stage === 'serial_read' && r.serialMatched === false));
        assert(!wire.some(([g, kind]) => g > 1 && kind === 'bond'));
      } else {
        const failure = rows.find(r => r.stage === 'link_security' && r.phase === 'failed' && r.scanAttempt === 1);
        const expected = { 'pairing rejected': 'ble_pairing_rejected', 'probe failed': 'ble_security_failed', 'deadline during bond': 'cancelled' };
        assert.equal(failure?.errorCode, expected[outcome]);
        assert.equal(failure.securityStep, outcome === 'probe failed' ? 'probe_read' : 'bond');
        if (outcome === 'probe failed') assert.deepEqual([failure.bleErrorCode, failure.androidErrorCode, failure.attErrorCode], [403, 133, 5]);
        if (outcome === 'pairing rejected') assert.equal(wire.filter(([g, kind]) => g > 1 && kind === 'bond').length, 1);
      }
    }
    assert.doesNotMatch(JSON.stringify(rows), /private native|private bond|C8SU2XXWHI|OTHER00001/);
  });
}

async function activityFixture(t, mtu = 247, bleDiagnostics) {
  const f = controlFixture(), watches = [];
  const id = Array.from({ length: 16 }, (_, i) => i + 1);
  const report = (state, duration = 1234, size = 22) => {
    const bytes = Buffer.alloc(size);
    if (state) {
      bytes.set([1, 0, ...id]);
      if (size === 22 || size === 23) bytes.writeUInt32LE(duration, 18);
      if (size === 23) bytes[22] = state === 8 ? 1 : 0;
    }
    f.values.set(f.metadata.CHAR_DEVICE_STATUS, Buffer.from([80, 0, state, ...Array(11).fill(0)]));
    f.values.set(f.metadata.CHAR_RECORDING_STATUS, bytes);
    return bytes;
  };
  report(8);
  f.ports.ble.getMtu = async () => mtu;
  f.ports.ble.subscribe = async (address, notify, _context, fail) => {
    if (address.characteristicUuid !== f.metadata.CHAR_RECORDING_STATUS) return { async remove() {} };
    const watch = { notify, fail, removed: 0 };
    watches.push(watch);
    return { async remove() { watch.removed++; } };
  };
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const runtime = createBotaReactNativeJsRuntime(f.ports, { bleDiagnostics });
  t.after(async () => { await runtime.client.destroy(); await f.adapter.destroy(); f.core.dispose(); });
  await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
  const manager = runtime.client.devices;
  const connect = () => manager.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
  return { ...f, manager, connect, device: await connect(), report, watches };
}

const liveUuid = '0102030405060708090a0b0c0d0e0f10';
const rawGrant = Buffer.alloc(171, 0xa5);
const grant64 = rawGrant.toString('base64');
const okReceipt = Buffer.from([1, 0, 0, 0, 0, 0]);

async function transitionFixture(t, mtu, bleDiagnostics, selectable = false) {
  const f = await activityFixture(t, mtu, bleDiagnostics);
  if (selectable) selectableRecording(f);
  f.values.set(f.metadata.CHAR_AUTH_NONCE, Buffer.alloc(16, 7));
  f.values.set(f.metadata.CHAR_RECORDING_CAPABILITIES, Uint8Array.of(1, 1));
  const report = f.report;
  report(1);
  const write = f.ports.ble.write;
  const onControl = notify => {
    f.ports.ble.write = async (address, ...args) => {
      await write(address, ...args);
      const watch = f.watches.at(-1);
      if (address.characteristicUuid === f.metadata.CHAR_DEVICE_COMMAND) {
        // Even a well-formed stale failure before the control write is unrelated.
        watch.notify(Buffer.from([1, 0, 0, 0, 0, 5]));
      }
      if (address.characteristicUuid === f.metadata.CHAR_RECORDING_CONTROL) notify(watch.notify);
    };
  };
  return { ...f, report, onControl,
    pause: (fetch = async () => grant64, check) => f.manager.requestPauseRecording(f.device, liveUuid, fetch, check),
    resume: (fetch = async () => grant64, check) => f.manager.requestResumeRecording(f.device, liveUuid, fetch, check) };
}

function trackActivityReads(f) {
  const reads = [];
  const read = f.ports.ble.read;
  f.ports.ble.read = (address, ...args) => {
    if ([f.metadata.CHAR_RECORDING_STATUS, f.metadata.CHAR_DEVICE_STATUS, f.metadata.CHAR_RECORDING_CAPABILITIES].includes(address.characteristicUuid)) {
      reads.push(address.characteristicUuid);
    }
    return read(address, ...args);
  };
  return reads;
}

function selectableRecording(f, { ignore = false } = {}) {
  const settings = f.metadata.CHAR_DEVICE_SETTINGS, trace = [];
  const value = Buffer.alloc(12);
  value[0] = 2;
  value[11] = 1;
  f.values.set(settings, value);
  const read = f.ports.ble.read, write = f.ports.ble.write;
  f.ports.ble.read = (address, ...args) => {
    if (address.characteristicUuid === settings) trace.push('read');
    return read(address, ...args);
  };
  f.ports.ble.write = async (address, bytes, response, ...args) => {
    if (address.characteristicUuid === settings) {
      assert.equal(response, true);
      assert.deepEqual([...bytes], [3, 1]);
      trace.push('select');
      if (!ignore) value[11] = 3;
    }
    return write(address, bytes, response, ...args);
  };
  return { trace, value };
}

test('format selection is ordered, shared by concurrent reads, and repeated on a replacement link', async t => {
  const f = await activityFixture(t);
  const { trace, value } = selectableRecording(f);
  f.report(8, 700, 23);
  const observe = device => f.manager.getRecordingActivity(device);
  assert.deepEqual((await Promise.all([observe(f.device), observe(f.device)])).map(a => a?.state), ['paused', 'paused']);
  assert.deepEqual(trace, ['read', 'select', 'read']);
  await f.manager.disconnect(f.device);
  value[11] = 1;
  assert.equal((await observe(await f.connect())).state, 'paused');
  assert.deepEqual(trace.slice(3), ['read', 'select', 'read']);
});

test('an ignored selection stays legacy and an inconsistent selected read cannot confirm activity', async t => {
  for (const ignore of [true, false]) {
    const f = await activityFixture(t);
    const { trace } = selectableRecording(f, { ignore });
    f.report(8, 300, 22);
    const result = await f.manager.getRecordingActivity(f.device);
    assert.equal(result?.state ?? null, ignore ? 'paused' : null);
    assert.deepEqual(trace, ignore ? ['read', 'select', 'read'] : ['read', 'select', 'read', 'read']);
    if (ignore) {
      assert.equal((await f.manager.getRecordingActivity(f.device)).state, 'paused');
      assert.equal(trace.length, 3);
    }
  }
});

test('a present pause capability cannot authorize a grant that will not fit the link', async t => {
  const f = await transitionFixture(t, 173);
  assert.equal((await f.manager.getRecordingActivity(f.device)).pauseSupported, false);
  assert.equal((await f.pause(() => assert.fail('unexpected HTTP grant'))).error, 'unsupported_capability');
  assert.deepEqual(writesBeyondTimeSync(f), []);
});

test('Start and Stop also reject insufficient grant capacity before requesting authorization', async t => {
  const f = await transitionFixture(t, 173);
  for (const method of ['requestStartRecording', 'requestStopRecording']) {
    let requests = 0;
    await assert.rejects(f.manager[method](f.device, async () => { requests++; return grant64; }), { code: 'unsupported_capability' });
    assert.equal(requests, 0);
  }
});

test('an unconfirmed submitted command leaves state observable and fences subsequent grants until reconnect', async t => {
  const f = await transitionFixture(t, 174);
  f.onControl(() => { throw new Error('completion unavailable after control submission'); });
  await assert.rejects(f.pause());
  assert.equal((await f.manager.getRecordingActivity(f.device)).state, 'recording');
  assert.equal((await f.pause(() => assert.fail('unexpected grant'))).error, 'unsupported_capability');
  await assert.rejects(f.manager.requestStopRecording(f.device, () => assert.fail('unexpected grant')), { code: 'unconfirmed_transition' });
  await f.manager.disconnect(f.device);
  assert.equal((await f.manager.getRecordingActivity(await f.connect())).pauseSupported, true);
});

test('an ambiguous selector write or readback requires a fresh link without a second write', async t => {
  for (const failAt of ['write', 'readback']) {
    const f = await activityFixture(t), { trace, value } = selectableRecording(f);
    const read = f.ports.ble.read, write = f.ports.ble.write;
    let fail = true;
    f.ports.ble.read = (a, ...args) => {
      if (fail && failAt === 'readback' && a.characteristicUuid === f.metadata.CHAR_DEVICE_SETTINGS && value[11] === 3) {
        throw new Error('readback lost');
      }
      return read(a, ...args);
    };
    f.ports.ble.write = async (a, ...args) => {
      await write(a, ...args);
      if (fail && failAt === 'write' && a.characteristicUuid === f.metadata.CHAR_DEVICE_SETTINGS) throw new Error('write completion lost');
    };
    f.report(8, 300, 23);
    await assert.rejects(f.manager.getRecordingActivity(f.device));
    await assert.rejects(f.manager.getRecordingActivity(f.device), { code: 'invalid_response' });
    assert.equal(trace.filter(op => op === 'select').length, 1);
    fail = false;
    await f.manager.disconnect(f.device);
    value[11] = 1;
    assert.equal((await f.manager.getRecordingActivity(await f.connect())).state, 'paused');
  }
});

test('a short selected READ falls back only after firmware confirms legacy and supplies fresh bytes', async t => {
  const f = await activityFixture(t, 25), { trace, value } = selectableRecording(f);
  f.report(8, 300, 23);
  assert.equal((await f.manager.getRecordingActivity(f.device)).state, 'paused');
  value[11] = 1;
  const read = f.ports.ble.read;
  let snapshots = 0;
  f.ports.ble.read = (a, ...args) => {
    if (a.characteristicUuid === f.metadata.CHAR_RECORDING_STATUS) f.report(8, ++snapshots === 1 ? 400 : 500, 22);
    return read(a, ...args);
  };
  assert.equal((await f.manager.getRecordingActivity(f.device)).mediaDurationMs, 500);
  assert.equal(snapshots, 3);
  assert.deepEqual(trace, ['read', 'select', 'read', 'read']);
});

test('legacy settings and low MTUs never send a selector, and permission errors do not establish legacy mode', async t => {
  for (const [mtu, version, size, expectedReads] of [[23, 2, 18, 0], [24, 2, 22, 0], [174, 1, 22, 1], [174, 2, 22, 1]]) {
    const f = await activityFixture(t, mtu), { trace, value } = selectableRecording(f);
    value[0] = version;
    if (mtu >= 25) value[11] = 0;
    f.report(8, 400, size);
    assert.equal((await f.manager.getRecordingActivity(f.device)).state, 'paused');
    assert.equal(trace.length, expectedReads);
    assert(!trace.includes('select'));
  }
  const f = await activityFixture(t), { trace } = selectableRecording(f);
  const read = f.ports.ble.read;
  f.ports.ble.read = (address, ...args) => {
    if (address.characteristicUuid === f.metadata.CHAR_DEVICE_SETTINGS) throw new Error('insufficient authorization');
    return read(address, ...args);
  };
  await assert.rejects(f.manager.getRecordingActivity(f.device), /insufficient authorization/);
  f.ports.ble.read = read;
  f.report(8, 300, 23);
  assert.equal((await f.manager.getRecordingActivity(f.device)).state, 'paused');
  assert.deepEqual(trace, ['read', 'select', 'read']);
});

test('atomic Pause and Resume confirm three fresh snapshots and learn capability once per connection', async t => {
  const f = await transitionFixture(t, 247, undefined, true);
  f.report(1, 1300, 23);
  const reads = trackActivityReads(f);
  const recording = f.metadata.CHAR_RECORDING_STATUS, cap = f.metadata.CHAR_RECORDING_CAPABILITIES;
  for (const [command, state, duration, expectedReads] of [
    [f.pause, 8, 1400, [recording, cap, recording, recording]],
    [f.resume, 1, 1400, [recording, recording, recording]],
  ]) {
    f.onControl(notify => {
      const snapshot = f.report(state, duration, 23);
      notify(okReceipt);
      notify(snapshot);
    });
    const result = await command();
    assert.equal(result.success, true);
    assert.equal(result.activity.state, state === 8 ? 'paused' : 'recording');
    assert.equal(result.activity.recordingUuid, liveUuid);
    assert.deepEqual(reads.splice(0), expectedReads);
  }
});

test('22-byte Pause retains two recording reads around a status read at each of the three checkpoints', async t => {
  const f = await transitionFixture(t);
  const reads = trackActivityReads(f);
  f.onControl(notify => {
    f.report(8, 1500, 22);
    notify(okReceipt);
  });
  assert.equal((await f.pause()).success, true);
  const checkpoint = [f.metadata.CHAR_RECORDING_STATUS, f.metadata.CHAR_DEVICE_STATUS, f.metadata.CHAR_RECORDING_STATUS];
  assert.deepEqual(reads, [checkpoint[0], f.metadata.CHAR_RECORDING_CAPABILITIES, ...checkpoint.slice(1), ...checkpoint, ...checkpoint]);
});

test('atomic activity reads its own capability after status and obtains it again on reconnect', async t => {
  const f = await activityFixture(t);
  const { value } = selectableRecording(f);
  const recording = f.metadata.CHAR_RECORDING_STATUS, status = f.metadata.CHAR_DEVICE_STATUS;
  const reads = trackActivityReads(f);
  f.report(8, 500, 23);
  await f.manager.getStatus(f.device);
  f.values.get(status)[2] = 1;
  const paused = await f.manager.getRecordingActivity(f.device);
  assert.deepEqual(paused, { state: 'paused', recordingUuid: liveUuid, mediaDurationMs: 500, pauseSupported: false });
  assert.deepEqual(reads.splice(0), [status, recording, f.metadata.CHAR_RECORDING_CAPABILITIES]);
  f.report(1, 499, 23);
  assert.equal(await f.manager.getRecordingActivity(f.device), null);
  await f.manager.disconnect(f.device);
  value[11] = 1;
  const current = await f.connect();
  f.values.set(f.metadata.CHAR_RECORDING_CAPABILITIES, Uint8Array.of(1, 1));
  reads.length = 0;
  assert.equal((await f.manager.getRecordingActivity(current)).pauseSupported, true);
  assert.deepEqual(reads, [recording, f.metadata.CHAR_RECORDING_CAPABILITIES]);
});

test('MTU 23 stays on legacy snapshots and observes pause with unknown duration', async t => {
  const f = await activityFixture(t, 23);
  const events = [], reads = trackActivityReads(f), { trace } = selectableRecording(f);
  f.report(1, 700, 18);
  const watch = await f.manager.subscribeToRecordingActivity(f.device, value => events.push(value));
  reads.length = 0;
  f.watches[0].notify(f.report(8, 800, 18));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.at(-1).state, 'paused');
  assert.equal(events.at(-1).mediaDurationMs, null);
  assert.deepEqual(trace, []);
  assert.deepEqual(reads, [f.metadata.CHAR_RECORDING_STATUS, f.metadata.CHAR_DEVICE_STATUS, f.metadata.CHAR_RECORDING_STATUS]);
  await watch.remove();
});

test('short hints and full atomic hints reread the snapshot while result frames leave observers alone', async t => {
  const f = await activityFixture(t, 26);
  selectableRecording(f);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  f.report(1, 800, 23);
  const reads = trackActivityReads(f), events = [], legacy = [];
  const release = await f.manager.subscribeToRecordingState(f.device, state => legacy.push(state));
  const watch = await f.manager.subscribeToRecordingActivity(f.device, state => events.push(state));
  reads.length = 0;
  const capture = f.report(8, 900, 23);
  const notify = f.watches[0].notify;
  notify(okReceipt);
  await tick();
  assert.deepEqual(reads, []);
  for (const length of [18, 22, 23]) {
    notify(capture.subarray(0, length));
    await tick();
    assert.equal(events.at(-1).state, 'paused');
    assert.deepEqual(reads.splice(0), [f.metadata.CHAR_RECORDING_STATUS]);
  }
  const previous = legacy.length;
  const invalid = Buffer.from(capture);
  invalid[22] = 2;
  notify(invalid);
  await tick();
  assert.equal(legacy.length, previous);
  notify(capture);
  await tick();
  assert.equal(legacy.length, previous + 1);
  release();
  await watch.remove();
});

test('manual Pause and Resume use fresh grants, exact one-byte writes and verified activity on the shared monitor', async t => {
  const f = await transitionFixture(t);
  const events = [];
  const watch = await f.manager.subscribeToRecordingActivity(f.device, value => events.push(value));
  assert.equal(events.at(-1).pauseSupported, true);
  for (const [send, opcode, state, duration, expected] of [
    [f.pause, 0x12, 8, 1600, 'paused'], [f.resume, 0x13, 1, 1601, 'recording'],
  ]) {
    f.values.set(f.metadata.CHAR_AUTH_NONCE, Buffer.alloc(16, opcode));
    f.onControl(notify => {
      const snapshot = f.report(state, duration);
      notify(okReceipt);
      notify(snapshot);
    });
    const result = await send(async (nonce, signal) => {
      assert.equal(nonce, Buffer.alloc(16, opcode).toString('hex'));
      assert.equal(signal.aborted, false);
      return grant64;
    });
    assert.deepEqual(result, { success: true, activity: {
      state: expected, recordingUuid: liveUuid, mediaDurationMs: duration, pauseSupported: true,
    } });
    assert.deepEqual(writesBeyondTimeSync(f).slice(-2).map(([, address, bytes]) => [address.characteristicUuid, bytes]), [
      [f.metadata.CHAR_DEVICE_COMMAND, [...rawGrant]], [f.metadata.CHAR_RECORDING_CONTROL, [opcode]],
    ]);
    assert.equal(f.watches.length, 1);
    assert.equal(f.watches[0].removed, 0);
  }
  assert.equal(writesBeyondTimeSync(f).length, 4);
  await watch.remove();
});

test('pause admission uses only the connection-scoped recording capability', async t => {
  const f = await transitionFixture(t);
  const cap = f.metadata.CHAR_RECORDING_CAPABILITIES;
  assert.equal(cap.toUpperCase(), 'B07A0002-0006-1000-8000-00805F9B34FB');
  let device = f.device;
  for (const [direct, value, supported] of [
    [0, null, false], [0x80, null, false], [0x90, [1, 0], false],
    [0, [1, 1], true], [0x80, [1, 1], true], [0x80, [2, 1], false], [0, [1], false],
  ]) {
    f.values.get(f.metadata.CHAR_DEVICE_STATUS)[8] = direct;
    if (value) f.values.set(cap, Uint8Array.from(value));
    else f.values.delete(cap);
    const activity = await f.manager.getRecordingActivity(device);
    assert.equal(activity.pauseSupported, supported);
    if (!supported) {
      const denied = await f.manager.requestPauseRecording(device, liveUuid, async () => assert.fail('unexpected grant'));
      assert.equal(denied.error, 'unsupported_capability');
      assert.deepEqual(writesBeyondTimeSync(f), []);
    }
    await f.manager.disconnect(device);
    device = await f.connect();
  }
});

test('a temporary capability read failure is retried on the same physical connection', async t => {
  const f = await transitionFixture(t);
  const read = f.ports.ble.read;
  let attempts = 0;
  f.ports.ble.read = (address, ...args) => {
    if (address.characteristicUuid === f.metadata.CHAR_RECORDING_CAPABILITIES && ++attempts === 1) {
      throw new Error('temporary read error');
    }
    return read(address, ...args);
  };
  await assert.rejects(f.manager.getRecordingActivity(f.device));
  assert.equal((await f.manager.getRecordingActivity(f.device)).pauseSupported, true);
  assert.equal((await f.manager.getRecordingActivity(f.device)).pauseSupported, true);
  assert.equal(attempts, 2);
});

test('manual transitions refuse short snapshots, wrong source, stale handles and absent nonce', async t => {
  const f = await transitionFixture(t);
  let fetched = 0;
  const grant = async () => { fetched++; return grant64; };
  f.report(1, 0, 18);
  assert.equal((await f.pause(grant)).error, 'unsupported_capability');
  f.report(1);
  assert.equal((await f.resume(grant)).error, 'invalid_state');
  assert.equal((await f.manager.requestPauseRecording(f.device, 'ff'.repeat(16), grant)).success, false);
  assert.equal((await f.manager.requestPauseRecording(f.device, '00'.repeat(16), grant)).success, false);
  await assert.rejects(f.manager.requestPauseRecording({ ...f.device }, liveUuid, grant));
  f.values.set(f.metadata.CHAR_AUTH_NONCE, Buffer.alloc(16));
  assert.equal((await f.pause(grant)).error, 'invalid_nonce');
  assert.equal(fetched, 0);
  assert.deepEqual(writesBeyondTimeSync(f), []);
});

test('manual transitions recheck the session and paused clock after fetching the grant', async t => {
  const f = await transitionFixture(t);
  for (const change of [
    () => { f.report(1)[17] ^= 1; },
    () => f.report(8),
  ]) {
    f.report(1);
    assert.equal((await f.pause(async () => { change(); return grant64; })).success, false);
  }
  f.report(8);
  assert.equal((await f.resume(async () => { f.report(8, 1900); return grant64; })).success, false);
  assert.deepEqual(writesBeyondTimeSync(f), []);
});

test('manual transitions ignore snapshot hints and malformed receipts and preserve explicit device rejection', async t => {
  const f = await transitionFixture(t);
  f.onControl(notify => {
    const paused = f.report(8);
    for (const value of [paused, paused.slice(0, 18), [1], [1, 1, 0, 0, 0, 0]]) notify(Buffer.from(value));
    notify(Buffer.from([1, 0, 0, 0, 0, 4]));
    notify(okReceipt);
  });
  assert.deepEqual(await f.pause(), { success: false, error: 'invalid_grant' });
});

const renewedGrant = Buffer.alloc(171, 0xb6).toString('base64');
const grantRejection = code => Buffer.from([1, 0, 0, 0, 0, code]);
const rotateNonce = f => f.values.set(f.metadata.CHAR_AUTH_NONCE, Buffer.alloc(16, 8));
const countNonces = f => f.calls.filter(([op, address]) => op === 'read' &&
  address.characteristicUuid === f.metadata.CHAR_AUTH_NONCE).length;
const unchangedBinding = () => {};
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
const grantForNonce = async nonce => nonce === '07'.repeat(16) ? grant64 : renewedGrant;

test('BLE diagnostics link only the owning recording turn and redact identifiers without affecting results', async t => {
  const rows = [];
  let level = 'off';
  const f = await transitionFixture(t, 247, {
    level: () => level, async onEvent(event) { rows.push(event); throw new Error('observer failure'); },
  });
  assert.deepEqual(rows, []);
  level = 'debug';
  const traceId = 'rec-m12-3-4abcd';
  const wait = Promise.withResolvers();
  f.onControl(notify => { f.report(8, 1500); notify(okReceipt); });
  const pause = f.pause(Object.assign(async () => { await wait.promise; return grant64; }, { recordingTraceId: traceId }));
  await nextTurn();
  const competing = f.manager.getRecordingActivity(f.device);
  await nextTurn();
  wait.resolve();
  assert.equal((await pause).success, true);
  await competing;
  const tagged = rows.filter(row => row.traceId === traceId);
  assert.equal(new Set(tagged.map(row => row.operationId)).size, 1);
  assert(tagged.every(row => row.operation === 'RecordingControl'));
  for (const stage of ['control_queue', 'gatt', 'subscribe', 'first_notification', 'unsubscribe']) {
    assert(tagged.some(row => row.stage === stage), stage);
  }
  assert(tagged.some(row => row.stage === 'read' && row.characteristic === 'CHAR_AUTH_NONCE'));
  assert(tagged.some(row => row.stage === 'write' && row.characteristic === 'CHAR_DEVICE_COMMAND' && row.bytes === 171));
  const queued = rows.find(row => row.stage === 'control_queue' && row.previousOperation === 'RecordingControl');
  assert.equal(queued.previousOperationId, tagged[0].operationId);
  assert.equal(queued.traceId, undefined);
  assert.equal(queued.queueMs, queued.durationMs);
  f.report(1);
  await f.pause(Object.assign(async () => grant64, { recordingTraceId: 'rec-private/device' }));
  assert.doesNotMatch(JSON.stringify(rows), /private|C8SU2XXWHI|0102030405060708090a0b0c0d0e0f10|0707070707070707|selected/);
  assert(!JSON.stringify(rows).includes(grant64));
});

test('a reentrant diagnostic level cannot take the adapter between FIFO admission and ownership', async t => {
  let reenter, competing;
  const f = await transitionFixture(t, 247, {
    level() {
      const next = reenter;
      reenter = undefined;
      next?.();
      return 'debug';
    },
    onEvent() {},
  });
  reenter = () => { competing = f.manager.getRecordingActivity(f.device); };
  const first = await f.manager.getRecordingActivity(f.device);
  assert(competing);
  assert.deepEqual(await competing, first);
});

test('recording timings isolate attempts and match the first receipt even during the write', async t => {
  const f = await transitionFixture(t);
  const events = [];
  const fetch = Object.assign(async nonce => grantForNonce(nonce), {
    onRecordingTiming(event) { events.push(event); throw new Error('observer failed'); },
  });
  const write = f.ports.ble.write;
  let now = 20;
  t.mock.method(performance, 'now', () => now);
  let attempt = 0;
  f.ports.ble.write = async (address, ...args) => {
    await write(address, ...args);
    if (address.characteristicUuid !== f.metadata.CHAR_RECORDING_CONTROL) return;
    attempt++;
    const { notify } = f.watches.at(-1);
    now += 3;
    notify(f.values.get(f.metadata.CHAR_RECORDING_STATUS)); // unrelated activity
    now += 7;
    if (attempt === 1) rotateNonce(f);
    else f.report(8, 1500);
    notify(attempt === 1 ? grantRejection(4) : okReceipt);
    now += 5;
    notify(grantRejection(5)); // duplicate must not change the observed result
  };
  assert.equal((await f.pause(fetch, unchangedBinding)).success, true);
  assert.deepEqual(events.filter(e => e.stage === 'receipt'), [
    { stage: 'receipt', startMs: 20, durationMs: 10, attempt: 1, outcome: 'error', code: 'invalid_grant' },
    { stage: 'receipt', startMs: 35, durationMs: 10, attempt: 2, outcome: 'ok' },
  ]);
  assert.deepEqual(events.filter(e => e.stage === 'opcode_write').map(e => e.durationMs), [15, 15]);
  assert.deepEqual(events.filter(e => e.stage === 'receipt_wait').map(e => e.durationMs), [0, 0]);
  for (const [stage, attempts] of Object.entries({
    auth_queue: [1], gatt_lease: [1], activity_before: [1, 2], nonce_read: [1, 2], activity_authorized: [1, 2],
    subscribe: [1, 2], grant_write: [1, 2], unsubscribe: [1, 2], activity_confirm: [2],
  })) assert.deepEqual(events.filter(e => e.stage === stage).map(e => e.attempt), attempts, stage);
  assert.doesNotMatch(JSON.stringify(events), new RegExp([liveUuid, grant64, '07'.repeat(16), f.device.serialNumber].join('|')));
});

test('Start surfaces battery and storage rejections without another grant or command', async t => {
  const f = await transitionFixture(t);
  for (const [code, error] of [[7, 'low_battery'], [8, 'storage_full']]) {
    let grants = 0, commands = 0;
    f.onControl(notify => {
      commands++;
      notify(Buffer.from([0, 0, 0, 0, 0, code]));
    });
    const result = await f.manager.requestStartRecording(f.device, async () => { grants++; return grant64; });
    assert.equal(result.success, false);
    assert.equal(result.error, error);
    assert.equal(grants, 1);
    assert.equal(commands, 1);
  }
});

test('Start and Stop timing records only the built-in Stop delay and isolates failed observers', async t => {
  const f = await transitionFixture(t);
  f.onControl(notify => notify(grantRejection(5)));
  for (const action of ['requestStartRecording', 'requestStopRecording']) {
    const events = [];
    const fetch = Object.assign(async () => grant64, {
      async onRecordingTiming(event) { events.push(event); throw new Error('observer failed'); },
    });
    assert.equal((await f.manager[action](f.device, fetch)).error, 'grant_expired');
    assert.equal(events.some(e => e.stage === 'stop_delay'), action === 'requestStopRecording');
    assert.equal(events.find(e => e.stage === 'receipt')?.code, 'grant_expired');
  }
});

test('a lost recording receipt closes the timed wait once, without retry or sensitive error details', async t => {
  const f = await transitionFixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const fetch = Object.assign(async () => grant64, { onRecordingTiming: e => events.push(e) });
  const pending = assert.rejects(f.pause(fetch, unchangedBinding), { code: 'timeout' });
  await nextTurn();
  t.mock.timers.tick(f.metadata.operationTimeoutMs + 1);
  await pending;
  assert.equal(countNonces(f), 1);
  assert.deepEqual(events.filter(e => e.code === 'timeout').map(e => e.stage).sort(), ['receipt', 'receipt_wait']);
});

test('a queued command timeout stays separate from the active write and late notifications', async t => {
  const f = await transitionFixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const held = Promise.withResolvers();
  const write = f.ports.ble.write;
  f.ports.ble.write = async (address, ...args) => {
    await write(address, ...args);
    if (address.characteristicUuid === f.metadata.CHAR_RECORDING_CONTROL) await held.promise;
  };
  const active = [], queued = [];
  const observe = rows => Object.assign(async () => grant64, { onRecordingTiming: e => rows.push(e) });
  const first = assert.rejects(f.pause(observe(active)), { code: 'OPERATION_TIMEOUT' });
  await nextTurn();
  const second = assert.rejects(f.pause(observe(queued)), { code: 'OPERATION_TIMEOUT' });
  t.mock.timers.tick(15001);
  await second;
  assert.deepEqual(queued.map(e => [e.stage, e.code]), [['auth_queue', 'timeout']]);
  t.mock.timers.tick(45000);
  await first;
  assert.deepEqual(active.filter(e => e.code === 'timeout').map(e => e.stage).sort(), ['opcode_write', 'receipt']);
  const count = active.length;
  f.watches[0].notify(okReceipt);
  held.resolve();
  await nextTurn();
  assert.equal(active.length, count);
  assert.equal(countNonces(f), 1);
});

for (const [action, source, target, opcode] of [['pause', 1, 8, 0x12], ['resume', 8, 1, 0x13]]) {
  for (const code of [4, 5]) {
    test(`manual ${action} renews once on explicit device rejection ${code} in the same authorization turn`, async t => {
      const f = await transitionFixture(t);
      f.report(source);
      const nonces = [];
      const monitor = await f.manager.subscribeToRecordingActivity(f.device, () => {});
      let competing;
      f.onControl(notify => {
        if (nonces.length === 1) {
          rotateNonce(f);
          competing = f.manager.getRecordingActivity(f.device);
          notify(grantRejection(code));
        } else {
          f.report(target, 1500);
          notify(okReceipt);
        }
      });
      const result = await f[action](async nonce => {
        nonces.push(nonce);
        return grantForNonce(nonce);
      }, unchangedBinding);
      assert.equal(result.success, true);
      assert.equal(result.activity.state, action === 'pause' ? 'paused' : 'recording');
      assert.equal((await competing).state, result.activity.state);
      assert.deepEqual(nonces, ['07'.repeat(16), '08'.repeat(16)]);
      assert.deepEqual(writesBeyondTimeSync(f).map(([, address, bytes]) => [address.characteristicUuid, bytes]), [
        [f.metadata.CHAR_DEVICE_COMMAND, [...rawGrant]], [f.metadata.CHAR_RECORDING_CONTROL, [opcode]],
        [f.metadata.CHAR_DEVICE_COMMAND, [...Buffer.from(renewedGrant, 'base64')]], [f.metadata.CHAR_RECORDING_CONTROL, [opcode]],
      ]);
      await monitor.remove();
    });
  }
}

test('manual retries stop on a second rejection and still require matching readback', async t => {
  for (const [receipt, error] of [[grantRejection(5), 'grant_expired'], [okReceipt, 'unconfirmed_transition']]) {
    const f = await transitionFixture(t);
    f.onControl(notify => { rotateNonce(f); notify(countNonces(f) === 1 ? grantRejection(4) : receipt); });
    assert.deepEqual(await f.pause(grantForNonce, unchangedBinding), { success: false, error });
    assert.equal(countNonces(f), 2);
    assert.equal(writesBeyondTimeSync(f).length, 4);
  }
});

test('manual retries reject reused nonces, reused grants and invalid second grants without a second command', async t => {
  for (const kind of ['same nonce', 'zero nonce', 'same grant', 'short grant', 'HTTP failure']) {
    const f = await transitionFixture(t);
    let grants = 0;
    f.onControl(notify => {
      if (kind !== 'same nonce') rotateNonce(f);
      if (kind === 'zero nonce') f.values.set(f.metadata.CHAR_AUTH_NONCE, Buffer.alloc(16));
      notify(grantRejection(5));
    });
    const result = f.pause(async () => {
      if (++grants === 1) return grant64;
      if (kind === 'HTTP failure') throw new Error('invalid_grant');
      return kind === 'short grant' ? 'AQ==' : grant64;
    }, unchangedBinding);
    if (kind === 'HTTP failure') await assert.rejects(result);
    else assert.equal((await result).success, false);
    assert.equal(countNonces(f), 2);
    assert.equal(grants, kind.endsWith('nonce') ? 1 : 2);
    assert.equal(writesBeyondTimeSync(f).length, 2);
  }
});

test('manual transitions fail closed if the binding guard returns a promise', async t => {
  const f = await transitionFixture(t);
  await assert.rejects(f.pause(grantForNonce, async () => { throw new Error('binding changed'); }), /synchronous/);
  assert.equal(countNonces(f), 0);
  assert.deepEqual(writesBeyondTimeSync(f), []);
});

test('manual retries recheck binding, source, UUID and clock before reading a second nonce', async t => {
  for (const change of ['binding', 'source', 'uuid', 'duration', 'legacy']) {
    const f = await transitionFixture(t);
    f.report(8);
    let current = true;
    f.onControl(notify => {
      rotateNonce(f);
      if (change === 'binding') current = false;
      if (change === 'source') f.report(1);
      if (change === 'uuid') f.report(8)[17] ^= 1;
      if (change === 'duration') f.report(8, 1400);
      if (change === 'legacy') f.report(8, 0, 18);
      notify(grantRejection(4));
    });
    const result = f.resume(grantForNonce, () => { if (!current) throw new Error('binding changed'); });
    if (change === 'binding') await assert.rejects(result, /binding changed/);
    else assert.equal((await result).success, false);
    assert.equal(countNonces(f), 1, change);
    assert.equal(writesBeyondTimeSync(f).length, 2);
  }
});

test('manual retries check the session after HTTP and the binding between grant and control writes', async t => {
  for (const change of ['uuid', 'binding']) {
    const f = await transitionFixture(t);
    f.onControl(notify => { rotateNonce(f); notify(grantRejection(4)); });
    const result = f.pause(async nonce => {
      if (change === 'uuid' && nonce !== '07'.repeat(16)) f.report(1)[17] ^= 1;
      return grantForNonce(nonce);
    }, () => {
      if (change === 'binding' && writesBeyondTimeSync(f).length === 3) throw new Error('binding changed');
    });
    if (change === 'binding') await assert.rejects(result);
    else assert.equal((await result).success, false);
    assert.equal(countNonces(f), 2);
    assert.equal(writesBeyondTimeSync(f).length, change === 'uuid' ? 2 : 3);
  }
});

test('manual retries require a guard and an exact rejection, ignoring malformed receipts and HTTP errors', async t => {
  for (const kind of ['no guard', 'inactive', 'other', 'HTTP']) {
    const f = await transitionFixture(t);
    f.onControl(notify => {
      rotateNonce(f);
      notify(Buffer.alloc(0));
      notify(Buffer.from([4]));
      notify(Buffer.from([1, 1, 0, 0, 0, 4]));
      notify(Buffer.from([1, 0, 0, 0, 0, 5, 0]));
      notify(Buffer.from([2, 0, 0, 0, 0, 4]));
      if (kind === 'inactive') notify(Buffer.from([0, 0, 0, 0, 0, 4]));
      else notify(grantRejection(kind === 'no guard' ? 4 : 6));
    });
    const result = f.pause(async () => {
      if (kind === 'HTTP') throw new Error('grant_expired');
      return grant64;
    }, kind === 'no guard' ? undefined : unchangedBinding);
    if (kind === 'HTTP') await assert.rejects(result);
    else assert.equal((await result).error, kind === 'other' ? 'invalid_state' : 'invalid_grant');
    assert.equal(countNonces(f), 1);
    assert.equal(writesBeyondTimeSync(f).length, kind === 'HTTP' ? 0 : 2);
  }
});

for (const cause of ['timeout', 'disconnect']) {
  test(`manual retry ignores late authorization after ${cause}`, async t => {
    const f = await transitionFixture(t);
    if (cause === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] });
    f.onControl(notify => { rotateNonce(f); notify(grantRejection(4)); });
    const late = Promise.withResolvers();
    let signal;
    const rejected = assert.rejects(f.pause(async (nonce, abort) => {
      if (nonce === '07'.repeat(16)) return grant64;
      signal = abort;
      return late.promise;
    }, unchangedBinding));
    await nextTurn();
    assert.equal(signal?.aborted, false);
    if (cause === 'timeout') t.mock.timers.tick(15001);
    else await f.manager.disconnect(f.device);
    await rejected;
    assert.equal(signal.aborted, true);
    late.resolve(renewedGrant);
    await nextTurn();
    assert.equal(writesBeyondTimeSync(f).length, 2);
  });
}

test('manual transitions ignore an explicit rejection delivered after the first write timed out', async t => {
  const f = await transitionFixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const held = Promise.withResolvers();
  const write = f.ports.ble.write;
  f.ports.ble.write = async (address, ...args) => {
    await write(address, ...args);
    if (address.characteristicUuid === f.metadata.CHAR_RECORDING_CONTROL) await held.promise;
  };
  const rejected = assert.rejects(f.pause(grantForNonce, unchangedBinding));
  await nextTurn();
  assert.equal(writesBeyondTimeSync(f).length, 2);
  t.mock.timers.tick(60001);
  await rejected;
  rotateNonce(f);
  f.watches[0].notify(grantRejection(4));
  held.resolve();
  await nextTurn();
  assert.equal(countNonces(f), 1);
  assert.equal(writesBeyondTimeSync(f).length, 2);
});

test('manual retry retires the original timer and ignores its old notification callback', async t => {
  const f = await transitionFixture(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const write = f.ports.ble.write;
  const held = Promise.withResolvers();
  f.ports.ble.write = async (address, ...args) => {
    await write(address, ...args);
    if (address.characteristicUuid !== f.metadata.CHAR_RECORDING_CONTROL) return;
    if (countNonces(f) === 1) {
      // Elapse most of the original write deadline before the explicit rejection.
      t.mock.timers.tick(55000);
      rotateNonce(f);
      f.watches[0].notify(grantRejection(4));
    } else {
      await held.promise;
      f.watches[0].notify(grantRejection(5));
      f.report(8);
      f.watches[1].notify(okReceipt);
    }
  };
  const pending = f.pause(grantForNonce, unchangedBinding);
  await nextTurn();
  assert.equal(f.watches[0].removed, 1);
  assert.equal(writesBeyondTimeSync(f).length, 4);
  t.mock.timers.tick(16000);
  held.resolve();
  assert.equal((await pending).success, true);
});

test('manual transition success requires the requested state, UUID and monotone duration after the receipt', async t => {
  const f = await transitionFixture(t);
  for (const change of [
    () => f.report(1), () => { f.report(8)[17] ^= 1; }, () => f.report(8, 1200),
    () => f.report(8, 0, 18),
  ]) {
    f.report(1);
    f.onControl(notify => { change(); notify(okReceipt); });
    assert.deepEqual(await f.pause(), { success: false, error: 'unconfirmed_transition' });
  }
});

test('manual transitions never infer success or retry on a missing result, even after a matching notification', async t => {
  const f = await transitionFixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f.onControl(notify => notify(f.report(8)));
  const pending = assert.rejects(f.pause(undefined, unchangedBinding));
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(30001);
  await pending;
  assert.equal(writesBeyondTimeSync(f).length, 2);
  assert.equal(f.watches[0].removed, 1);
});

test('manual transitions fail before writing when the ordinary grant exceeds negotiated capacity', async t => {
  const f = await transitionFixture(t, 23);
  assert.equal((await f.pause(() => assert.fail('unexpected HTTP grant'))).error, 'unsupported_capability');
  assert.deepEqual(writesBeyondTimeSync(f), []);
});

test('recording activity accepts legacy snapshots and rejects mixed sessions and regressing time', async t => {
  const f = await activityFixture(t);
  const read = () => f.manager.getRecordingActivity(f.device);
  assert.equal((await read()).state, 'paused');
  f.report(1, 3000);
  assert.equal((await read()).mediaDurationMs, 3000);
  f.report(8, 2999);
  assert.equal(await read(), null);
  f.report(1, 0, 18);
  assert.equal((await read()).mediaDurationMs, null);
  f.values.set(f.metadata.CHAR_RECORDING_STATUS, Buffer.alloc(6));
  assert.equal(await read(), null, 'a Stop result is not an idle snapshot');
  f.report(0);
  assert.equal((await read()).state, 'idle');
  f.report(8);
  const raw = f.ports.ble.read;
  f.ports.ble.read = async (address, context) => {
    if (address.characteristicUuid === f.metadata.CHAR_DEVICE_STATUS) f.values.get(f.metadata.CHAR_RECORDING_STATUS)[17] ^= 1;
    return raw(address, context);
  };
  assert.equal(await read(), null);
  assert.deepEqual(writesBeyondTimeSync(f), []);
});

test('recording activity shares the legacy monitor at MTU 23 and rereads duration on an 18-byte hint', async t => {
  const f = await activityFixture(t, 23);
  const states = [], events = [];
  const legacy = await f.manager.subscribeToRecordingState(f.device, state => states.push(state));
  const current = await f.manager.subscribeToRecordingActivity(f.device, value => events.push(value));
  assert.equal(f.watches.length, 1);
  f.watches[0].notify(Buffer.alloc(6));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(states.length, 0);
  assert.equal(events.length, 1);
  f.watches[0].notify(f.report(1, 5555).subarray(0, 18));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(states.at(-1).active, true);
  assert.equal(events.at(-1).mediaDurationMs, 5555);
  legacy();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.watches[0].removed, 0);
  f.watches[0].notify(f.report(8, 6000).subarray(0, 18));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.at(-1).state, 'paused');
  await current.remove();
  assert.equal(f.watches[0].removed, 1);
});

test('recording activity shares Start and Stop results without allowing a 22-byte snapshot to settle either', async t => {
  const f = await activityFixture(t);
  const watch = await f.manager.subscribeToRecordingActivity(f.device, () => {});
  const write = f.ports.ble.write;
  let active = true;
  f.ports.ble.write = async (address, ...args) => {
    await write(address, ...args);
    if (address.characteristicUuid !== f.metadata.CHAR_RECORDING_CONTROL) return;
    assert.equal(f.watches.length, 1);
    f.watches[0].notify(f.report(active ? 1 : 0, 1500));
    f.watches[0].notify(Buffer.from([0, 0, 0, 0, 0, 4]));
  };
  const grant = Buffer.from([1]).toString('base64');
  for (active of [true, false]) {
    const result = active ? await f.manager.requestStartRecording(f.device, grant)
      : await f.manager.requestStopRecording(f.device, grant);
    assert.equal(result.success, false);
    assert.equal(result.error, 'invalid_grant');
    assert.equal(f.watches[0].removed, 0);
  }
  await watch.remove();
  assert.equal(f.watches[0].removed, 1);
});

test('recording activity notifications refresh both snapshots, respect admission and retire exact subscriptions', async t => {
  const f = await activityFixture(t);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const events = [];
  let allowed = true;
  const subscribe = () => f.manager.subscribeToRecordingActivity(f.device, value => events.push(value?.state ?? null), () => allowed);
  const first = await subscribe();
  assert.deepEqual(events, ['paused']);
  const delayed = f.report(8);
  f.report(1, 1300);
  f.watches[0].notify(delayed);
  await tick();
  assert.deepEqual(events, ['paused', 'recording']);
  allowed = false;
  const reads = f.calls.length;
  f.watches[0].notify(delayed);
  await tick();
  assert.equal(f.calls.length, reads);
  allowed = true;
  const second = await subscribe();
  await first.remove();
  assert.deepEqual(f.watches.map(w => w.removed), [1, 0]);
  f.watches[0].notify(delayed);
  f.report(0);
  f.watches[1].notify(delayed);
  await tick();
  assert.deepEqual(events, ['paused', 'recording', 'recording', 'idle']);
  f.watches[1].fail(new Error('lost monitor'));
  await tick();
  assert.equal(events.at(-1), null);
  await second.remove();
  await second.remove();
  assert.equal(f.watches[1].removed, 1);
  const third = await subscribe();
  await f.manager.disconnect(f.device);
  const count = events.length;
  await f.connect();
  f.watches[2].notify(delayed);
  await tick();
  assert.equal(events.length, count);
  await third.remove();
  assert.equal(f.watches[2].removed, 1);
});

test('recording activity checks admission again after waiting for the GATT lane', async t => {
  const f = await activityFixture(t);
  let allowed = true;
  const events = [];
  const watch = await f.manager.subscribeToRecordingActivity(f.device, value => events.push(value), () => allowed);
  const gate = f.gate(), read = f.ports.ble.read;
  let reads = 0;
  f.ports.ble.read = async (address, context) => {
    if (address.characteristicUuid === f.metadata.CHAR_RECORDING_STATUS) {
      reads++;
      gate.enter();
      await gate.pending;
    }
    return read(address, context);
  };
  const pending = f.manager.getRecordingActivity(f.device);
  await gate.entered;
  f.watches[0].notify(f.report(1, 1300));
  allowed = false;
  gate.release();
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.equal(events.length, 1);
  await watch.remove();
});

test('DES-005 uses the selected connection, frozen pages and explicit self-test confirmation', async t => {
  const f = controlFixture();
  const { createBotaReactNativeJsRuntime } = loadSource('../runtime.ts');
  const uuid = prefix => prefix+'-ea5f-431e-a833-6a24a9341aa1';
  const profile={service:uuid('b5050000'),request:uuid('b5050001'),response:uuid('b5050002')};
  let attached=false,indicate,removeCount=0,ids=0,run,decided=false,subscribed=false,missing=true;
  const calls=[], packets=new Map();
  Object.assign(f.ports.ble,{
    async ensureSecure(){},
    async hasDiagnosticPair(id,service,request,response){
      assert.deepEqual([id,service,request,response],['selected',profile.service,profile.request,profile.response]);
      return !missing;
    },
    async subscribe(address,notify) {
      if(address.characteristicUuid!==profile.response)return {async remove(){}};
      subscribed=true;indicate=notify;
      return {async remove(){subscribed=false;removeCount++;}};
    },
    async write(address,b,withResponse) {
      assert.equal(address.characteristicUuid,profile.request);
      assert.ok(withResponse && subscribed);attached=true;
      const frame=Buffer.from(b),op=frame[1],tx=frame.readUInt32LE(2),off=frame.readUInt16LE(6),total=frame.readUInt16LE(8);
      const previous=packets.get(tx)??Buffer.alloc(0);assert.equal(off,previous.length);
      const bytes=Buffer.concat([previous,frame.subarray(14)]);packets.set(tx,bytes);
      if(bytes.length!==total)return;
      assert.equal(crc32(bytes),frame.readUInt32LE(10));const args=JSON.parse(bytes);
      calls.push(op);
      const promptId='7'.repeat(32);
      let data;
      switch(op) {
        case 1:data={version:1,challenge:'a'.repeat(32),auth_methods:['local']};break;
        case 2:assert.equal(args.proof,'test-only-bound-proof');data={scopes:args.scopes};break;
        case 3:data={groups:['identity','power','events'],checks:['mic_0','display']};break;
        case 16:data={capture_id:args.capture_id,boot_id:'1'.repeat(16),at_ms:5,pages:2,partial:false};break;
        case 17:data={capture_id:args.capture_id,page:args.page,pages:2,items:args.page?
          [{group:'events',at_ms:5,status:'ok',values:{events:[]}}]:
          [{group:'identity',at_ms:5,status:'ok',values:{model:'bota_pin_pro',serial_number:'PRIVATE-SERIAL'}},
           {group:'power',at_ms:5,status:'ok',values:{temp_centi_c:3260,current_ma:-120}}]};break;
        case 18:data={};break;
        case 32:run=args.run_id;data={run_id:run,state:'running'};break;
        case 33:data={run_id:run,state:decided?'completed':'waiting_user',page:0,pages:1,revision:decided?2:1,
          results:[{check_id:'mic_0',status:'failed',judge:'firmware',duration_ms:10},...(decided?[{check_id:'display',status:'passed'}]:[])],
          ...(!decided?{prompt:{check_id:'display',prompt_id:promptId,instruction:'Confirm red',remaining_ms:9000}}:{})};break;
        case 34:assert.equal(args.prompt_id,promptId);assert.equal(args.decision,'pass');decided=true;data={};break;
        case 48:data={};break;
        default:assert.fail('unexpected operation '+op);
      }
      const reply=Buffer.from(JSON.stringify({ok:true,data}));
      for(let i=0;i<reply.length;i+=6) {
        const out=Buffer.alloc(14);out[0]=1;out[1]=op|128;out.writeUInt32LE(tx,2);out.writeUInt16LE(i,6);
        out.writeUInt16LE(reply.length,8);out.writeUInt32LE(crc32(reply),10);
        const value=Buffer.concat([out,reply.subarray(i,i+6)]);
        indicate(value); if(i===0)indicate(value);
      }
    },
  });
  f.ports.randomBytes=n=>new Uint8Array(n).fill(++ids);
  const runtime=createBotaReactNativeJsRuntime(f.ports);
  t.after(async()=>{await runtime.client.destroy();await f.adapter.destroy();f.core.dispose();});
  await runtime.client.configure({logLevel:'NONE'});
  const device=await runtime.client.devices.connect({id:'selected',rssi:-50,discoveredAt:new Date(0)});
  const access={profile,async authorize(c){assert.equal(c.challenge,'a'.repeat(32));return {method:'local',proof:'test-only-bound-proof'};}};
  const signal=new AbortController();
  await assert.rejects(runtime.openActiveDiagnostics(device,access,signal.signal),{code:'unsupported_firmware'});
  assert.equal(attached,false);missing=false;
  const session=await runtime.openActiveDiagnostics(device,access,signal.signal);
  const snapshot=await session.capture(['identity','power','events']);
  assert.equal(snapshot.partial,false);assert.deepEqual(snapshot.received_pages,[0,1]);
  assert.equal(snapshot.items[0].values.model,'bota_pin_pro');assert.ok(session.removed.has('serial_number'));
  assert.ok(!JSON.stringify(snapshot).includes('PRIVATE-SERIAL'));
  assert.deepEqual(calls,[1,2,3,16,17,17,18]);
  await session.start(['mic_0','display']);await session.readTest();
  assert.equal(decided,false);await assert.rejects(session.confirm('8'.repeat(32),'pass'),{code:'expired_prompt'});
  await session.confirm(session.prompt.prompt_id,'pass');assert.equal((await session.readTest()).overall,'failed');
  await session.close();assert.equal(removeCount,1);assert.equal(calls.at(-1),48);
});

for (const platform of ['android', 'ios']) {
  for (const variant of ['same', 'other ID', 'other serial', 'no prior record', 'malformed', 'read failed']) {
    test(platform + ' known reconnect fills absent advertising hints only for the verified identity: ' + variant,
      { timeout: 5000 }, async t => {
        const f = fixture({ platform });
        t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
        const serial = 'C8SU2XXWHI', id = 'bound-id', key = 'connection/' + serial;
        const name = 'Bota Note XWHI', advertised_address = '12:34:56:78:9A:BC';
        const prior = { device: variant === 'other serial' ? 'OTHER00001' : serial, candidate: {
          peripheral_id: variant === 'other ID' ? 'old-phone-id' : id, name, advertised_address, rssi: -45,
        } };
        if (variant !== 'no prior record') f.saved.set(key, variant === 'malformed' ? { device: serial, candidate: [] } : prior);
        if (variant === 'read failed') f.ports.persistence.load = async () => { throw new Error('storage unavailable'); };
        await f.adapter.configure();
        const result = await f.adapter.reconnectKnown(serial, id, new AbortController().signal);
        assert.equal(result.serialNumber, serial);
        assert.deepEqual(f.saved.get(key), { device: serial, candidate: { peripheral_id: id, rssi: -127,
          name: variant === 'same' ? name : null, advertised_address: variant === 'same' ? advertised_address : null } });
      });
  }

  for (const match of [true, false]) {
    test(platform + ' shortened scan still checks full serial before security, persistence and adoption: ' + match,
      { timeout: 5000 }, async t => {
        const events = [];
        let secure = 0;
        const serial = 'C8SU2XXWHI', key = 'connection/' + serial;
        const initial = { device: serial, candidate: { peripheral_id: 'old', name: 'Bota Note', advertised_address: null } };
        const candidate = { peripheral_id: 'private', name: 'Bota Note XWHI', rssi: -45, advertised_address: '12:34:56:78:9A:BC' };
        const f = fixture({ platform, adapterOptions: { bleDiagnostics: { level: () => 'debug', onEvent: e => events.push(e) } },
          preparePorts(ports) {
            ports.lifecycle = { current: () => 'foreground', backgroundExecution: false, observe: () => ({ async remove() {} }) };
            ports.ble.advertisementMetadata = () => ({ deviceType: 'bota_note', serialSuffix: 'XWHI' });
            ports.ble.ensureSecure = async () => { secure++; };
            ports.ble.scan = async (_, notify) => {
              notify(candidate);
              return { async remove() { f.calls.push('stop-scan'); } };
            };
          } });
        t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
        f.saved.set(key, initial);
        if (!match) f.values.set(f.metadata.CHAR_SERIAL_NUMBER, Buffer.from('OTHER0XWHI'));
        const adapter = f.adapter;
        await adapter.configure();
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const work = adapter.reconnect(serial, { initialAutoReconnect: new AbortController().signal,
          scanTimeoutMs: 5000, connectionTimeoutMs: 10000 });
        const checked = match ? work : assert.rejects(work, { code: 'device_not_found' });
        await new Promise(resolve => setImmediate(resolve));
        t.mock.timers.tick(400);
        const result = await checked;
        assert.equal(f.calls[0], 'stop-scan');
        assert.deepEqual(f.calls[1], ['connect', 'private']);
        assert.equal(secure, match ? 1 : 0);
        if (match) {
          assert.equal(result.serialNumber, serial);
          assert.deepEqual(f.saved.get(key).candidate, candidate);
          for (const stage of ['reconnect_discovery', 'connect', 'discover', 'security', 'reconnect_total']) {
            assert.ok(events.some(e => e.stage === stage && e.outcome === 'ok'), stage);
          }
        } else {
          assert.equal(f.saved.get(key), initial);
          assert.ok(f.calls.some(call => call[0] === 'disconnect' && call[1] === 'private'));
          assert.equal(f.calls.some(call => call[0] === 'write'), false);
        }
      });
  }
}

test('a matching MAC with the wrong serial is released without falling back to a neighbor', async t => {
  const serial = 'C8SU2XXWHI';
  const f = fixture({ adapterOptions: { resolveBoundDeviceMac: () => '0211223344AB' } });
  t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
  f.values.set(f.metadata.CHAR_SERIAL_NUMBER, Buffer.from('OTHER0XWHI'));
  let secured = false;
  f.ports.ble.ensureSecure = async () => { secured = true; };
  f.ports.ble.scan = async (_, notify) => {
    notify({ peripheral_id: 'neighbor', advertised_address: '02:11:22:33:55:CD', name: 'Bota Note', rssi: -20 });
    notify({ peripheral_id: 'matching', advertised_address: '02:11:22:33:44:AB', name: 'Bota Note', rssi: -70 });
    return { async remove() {} };
  };
  await f.adapter.configure();
  await assert.rejects(f.adapter.reconnect(serial, { scanTimeoutMs: 5000, connectionTimeoutMs: 1000 }),
    { code: 'device_not_found' });
  assert.deepEqual(f.calls.filter(c => c[0] === 'connect' || c[0] === 'disconnect'),
    [['connect', 'matching'], ['disconnect', 'matching']]);
  assert.equal(f.saved.has('connection/' + serial), false);
  assert.equal(secured, false);
});

test('known recovery preserves the address for a later rotated OS ID, then fresh fields take precedence',
  { timeout: 5000 }, async t => {
    const f = fixture();
    t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
    const serial = 'C8SU2XXWHI', key = 'connection/' + serial;
    const advertised_address = '12:34:56:78:9A:BC';
    f.saved.set(key, { device: serial, candidate: { peripheral_id: 'old', name: 'Bota Note',
      advertised_address: '123456789abc', rssi: -50 } });
    await f.adapter.configure();
    await f.adapter.reconnectKnown(serial, 'old', new AbortController().signal);
    assert.equal(f.saved.get(key).candidate.advertised_address, advertised_address);
    await f.adapter.disconnect();
    const rotated = { peripheral_id: 'new', name: 'Bota Note XWHI', advertised_address, rssi: -43 };
    f.ports.ble.scan = async (_, notify) => {
      notify(rotated);
      return { async remove() {} };
    };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const result = await f.adapter.reconnect(serial, { scanTimeoutMs: 5000, connectionTimeoutMs: 10000 });
    assert.equal(result.id, 'new', 'address selects the rotated peripheral without ticking a timer');
    assert.deepEqual(f.saved.get(key).candidate, rotated);
    await f.adapter.disconnect();
    const partial = { ...rotated, advertised_address: null, name: 'Bota Note', rssi: -37 };
    f.ports.ble.scan = async (_, notify) => {
      notify({ ...partial, peripheral_id: 'unrelated-system-link', systemConnected: true });
      notify({ ...partial, systemConnected: true });
      return { async remove() {} };
    };
    await f.adapter.reconnect(serial, { scanTimeoutMs: 5000, connectionTimeoutMs: 10000 });
    assert.deepEqual(f.saved.get(key).candidate, { ...partial, advertised_address });
  });

for (const interruption of ['service rejected', 'synchronous bridge failure', 'native retry failed']) {
  test(`Android resumes secure foreground discovery after ${interruption}`, { timeout: 5000 }, async t => {
    const f = controlFixture({ platform: 'android' });
    const { createBotaReactNativeJsRuntime, createBackgroundBleSession } = loadSource('../runtime.ts');
    const serial = 'C8SU2XXWHI', attempts = [], events = [];
    const scanBoosts = [];
    let lose, proofs = 0;
    const session = createBackgroundBleSession('android', {
      setActive(active) {
        if (active && interruption === 'synchronous bridge failure') throw new Error('service unavailable');
        if (active && interruption === 'service rejected') return Promise.reject(new Error('service unavailable'));
        return Promise.resolve();
      },
      async waitToRetryFor() { throw new Error('service lost'); },
      async cancelRetry() {},
    }, () => true, () => {});
    f.ports.lifecycle = {
      current: () => 'foreground', backgroundExecution: false,
      observe: () => ({ async remove() {} }),
    };
    f.ports.ble.scan = async (_duplicates, candidate, context) => {
      scanBoosts.push(context.lowLatencyScan);
      candidate({ peripheral_id: 'note', name: 'Bota Note', advertised_address: null, rssi: -60 });
      return { async remove() {} };
    };
    f.ports.ble.connect = async (_id, _context, mode) => {
      attempts.push(mode ?? 'foreground');
      if (mode === 'known') throw Object.assign(new Error('link dropped'), { code: 'connection_failed', retryable: true });
    };
    f.ports.ble.ensureSecure = async () => { proofs++; };
    f.ports.ble.observeDisconnect = async (_id, listener) => { lose = listener; return { async remove() {} }; };
    const runtime = createBotaReactNativeJsRuntime(f.ports, { backgroundBle: session.backgroundBle });
    t.after(async () => { await runtime.client.destroy(); await f.adapter.destroy(); f.core.dispose(); });
    await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
    const manager = runtime.client.devices;
    manager.on('deviceConnected', () => events.push('up'));
    manager.on('deviceDisconnected', () => events.push('down'));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const finishScan = async () => {
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(5000);
      await new Promise(resolve => setImmediate(resolve));
    };
    manager.enableAutoReconnect(serial);
    await finishScan();
    assert.deepEqual(events, ['up']);
    lose();
    await finishScan();
    assert.deepEqual(events, ['up', 'down', 'up']);
    assert.deepEqual(scanBoosts, [true, true], 'initial and fallback loops each get one boosted foreground scan');
    assert.deepEqual(attempts, interruption === 'native retry failed'
      ? ['foreground', 'known', 'foreground'] : ['foreground', 'foreground']);
    assert.equal(proofs, 2);
    assert.equal(manager.getAutoReconnectState(serial), 'connected');
  });
}

test('selecting a different bound target uses normal reconnect to retire the previous link', async t => {
  const f = await connectionOwnershipFixture(t);
  const first = await f.connectOld();
  f.manager.enableAutoReconnect(first.serialNumber);
  await f.manager.getStatus(first);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f.manager.enableAutoReconnect(f.nextSerial);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(5000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.manager.getConnectedDevices().map(device => device.serialNumber), [f.nextSerial]);
  assert.deepEqual(f.removed, [f.oldId]);
});

for (const fail of [false, true]) {
  test(`radio loss joins queued observer cleanup and propagates native failure=${fail}`, { timeout: 5000 }, async t => {
    const f = controlFixture({ platform: 'android' });
    const held = f.gate(), removing = f.gate(), read = f.ports.ble.read;
    let lose, removed = 0;
    f.ports.ble.observeDisconnect = async (_id, callback) => { lose = callback; return { async remove() {} }; };
    f.ports.ble.subscribe = async () => ({ async remove() {
      removed++;
      removing.enter();
      await removing.pending;
      if (fail) throw Object.assign(new Error('native teardown failed'), { code: 'cleanup_incomplete' });
    } });
    f.ports.ble.read = async (...args) => {
      if (args[0].characteristicUuid === f.metadata.CHAR_DEVICE_STATUS) { held.enter(); await held.pending; }
      return read(...args);
    };
    t.after(async () => {
      held.release(); removing.release(); await f.adapter.destroy().catch(() => {}); f.core.dispose();
    });
    await f.adapter.configure({});
    const peer = { id: 'selected', rssi: -50, discoveredAtMs: 0 };
    const first = await f.adapter.connectSelected(peer);
    await f.adapter.startStatusUpdates();
    const reading = assert.rejects(f.adapter.readStatus());
    await held.entered;
    let settled = false;
    const release = f.adapter.stopStatusUpdates().finally(() => { settled = true; });
    void release.catch(() => {});
    const mutation = assert.rejects(f.adapter.writeConnectionSettings(first, f.settings), { code: 'operation_cancelled' });
    lose();
    await mutation;
    held.release();
    await reading;
    await removing.entered;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, 'the native monitor must be retired first');
    removing.release();
    if (fail) {
      await assert.rejects(release, { code: 'cleanup_incomplete' });
      await assert.rejects(f.adapter.connectSelected(peer));
    } else {
      await release;
      assert.equal(removed, 1);
      assert.equal((await f.adapter.connectSelected(peer)).serialNumber, first.serialNumber);
    }
  });
}

for (const fail of [false, true]) {
  test(`radio loss joins active status removal without hiding native failure=${fail}`, { timeout: 5000 }, async t => {
    const f = controlFixture({ platform: 'android' });
    const removing = f.gate();
    let lose, removed = 0;
    f.ports.ble.observeDisconnect = async (_id, callback) => { lose = callback; return { async remove() {} }; };
    f.ports.ble.subscribe = async () => ({ async remove() {
      removed++;
      removing.enter();
      await removing.pending;
      if (fail) throw Object.assign(new Error('native teardown failed'), { code: 'cleanup_incomplete' });
    } });
    t.after(async () => {
      removing.release(); await f.adapter.destroy().catch(() => {}); f.core.dispose();
    });
    await f.adapter.configure({});
    const peer = { id: 'selected', rssi: -50, discoveredAtMs: 0 };
    const first = await f.adapter.connectSelected(peer);
    await f.adapter.startStatusUpdates();
    let settled = false;
    const release = f.adapter.stopStatusUpdates().finally(() => { settled = true; });
    void release.catch(() => {});
    await removing.entered;
    lose();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    removing.release();
    if (fail) {
      await assert.rejects(release, { code: 'cleanup_incomplete' });
      await assert.rejects(f.adapter.connectSelected(peer));
    } else {
      await release;
      assert.equal(removed, 1);
      assert.equal((await f.adapter.connectSelected(peer)).serialNumber, first.serialNumber);
    }
  });
}

for (const platform of ['android', 'ios']) {
  for (const scenario of ['connected', 'absent', 'refused', 'timeout', 'wrong scope', 'wrong serial', 'changed MAC', 'cancelled', 'link failed']) {
    test(platform + ' retained system GATT on cold start: ' + scenario, { timeout: 4500 }, async t => {
      const serial = 'C8SU2XXWHI', key = 'connection/' + serial;
      const id = platform === 'android' ? '12:34:56:78:9A:BC' : 'CB21E55D-0CEC-4642-99DA-2AF36CD16B08';
      const initial = new AbortController();
      const address = scenario === 'changed MAC' ? '02:11:22:33:44:AB' : '12:34:56:78:9A:BC';
      const events = [];
      const queried = async target => {
        assert.equal(target, id);
        events.push('query');
        if (scenario === 'refused') throw new Error('unavailable');
        if (scenario === 'timeout') return new Promise(() => {});
        if (scenario === 'cancelled') initial.abort();
        return scenario !== 'absent';
      };
      const f = fixture({ platform, adapterOptions: {
        ...(platform === 'android' ? { isGattConnected: queried } : {}),
        resolveBoundDeviceMac: () => scenario === 'changed MAC' ? address : null,
        bleDiagnostics: { level: () => 'debug', onEvent() {} },
      }, preparePorts(ports) {
        ports.lifecycle = { current: () => 'foreground', backgroundExecution: false, observe: () => ({ async remove() {} }) };
        if (platform === 'ios') ports.ble.isSystemConnected = queried;
        ports.ble.ensureSecure = async () => { events.push('security'); };
        ports.ble.scan = async (_, notify) => {
          events.push('scan');
          notify({ peripheral_id: id, advertised_address: address, name: 'Bota Note XWHI', rssi: -42 });
          return { async remove() { events.push('stop'); } };
        };
        ports.ble.connect = async (target, context, mode) => {
          assert.equal(target, id);
          assert.equal(mode, undefined, 'normal bounded link deadline');
          events.push('connect');
          if (scenario === 'link failed' && !events.includes('scan')) throw new Error('link lost');
        };
      } });
      t.after(async () => { await f.adapter.destroy(); f.core.dispose(); });
      const prior = { device: scenario === 'wrong scope' ? 'OTHER00001' : serial,
        candidate: { peripheral_id: id, name: 'Bota Note XWHI', advertised_address: '12:34:56:78:9A:BC', rssi: -45 } };
      f.saved.set(key, prior);
      await f.adapter.configure();
      if (scenario === 'wrong serial') f.values.set(f.metadata.CHAR_SERIAL_NUMBER, Buffer.from('OTHER0XWHI'));
      const opts = { scanTimeoutMs: 1500, connectionTimeoutMs: 1000 };
      const work = f.adapter.reconnect(serial, { ...opts, initialAutoReconnect: initial.signal });
      if (scenario === 'wrong serial') {
        await assert.rejects(work);
        assert.deepEqual(events, ['query', 'connect']);
        assert.deepEqual(f.saved.get(key), prior);
        assert.ok(f.calls.some(c => c[0] === 'disconnect'));
        return;
      }
      if (scenario === 'link failed') {
        await assert.rejects(work);
        assert.deepEqual(events, ['query', 'connect']);
        await f.adapter.reconnect(serial, opts);
        assert.deepEqual(events.slice(2), ['scan', 'stop', 'connect', 'security']);
        return;
      }
      assert.equal((await work).serialNumber, serial);
      assert.deepEqual(events, [...(scenario === 'wrong scope' || scenario === 'changed MAC' ? [] : ['query']),
        ...(scenario === 'connected' ? [] : ['scan','stop']), 'connect','security']);
      if (scenario === 'connected') assert.equal(f.saved.get(key).candidate.name, prior.candidate.name);
    });
  }
}

const archiveFixture = JSON.parse(
  readFileSync(new URL('../../../../../protocol/vectors/firmware-logs-v1.json', import.meta.url), 'utf8')
);
async function archiveHost(t, mtu = 23, bleDiagnostics) {
  const f = controlFixture();
  const frames = archiveFixture.frames.map((hex) => Buffer.from(hex, 'hex'));
  const state = {
    frames,
    writes: [],
    offsets: [],
    data: Buffer.alloc(0),
    removed: 0,
    secured: 0,
    supported: true,
    start: frames[0],
  };
  const file = {
    prepare(size, offset) {
      if (!offset) state.data = Buffer.alloc(0);
      assert.equal(offset, state.data.length);
      state.offsets.push(offset);
    },
    append(offset, chunk) {
      assert.equal(offset, state.data.length);
      state.data = Buffer.concat([state.data, chunk]);
    },
    size: () => state.data.length,
    read: (offset, length) => state.data.subarray(offset, offset + length),
  };
  Object.assign(f.ports.ble, {
    async getMtu() {
      return mtu;
    },
    async observeDisconnect(id, handler) {
      state.disconnect = handler;
      return { async remove() {} };
    },
    async ensureSecure() {
      state.secured++;
    },
    async hasDiagnosticPair(id, service, control, data, context, mode) {
      assert.equal(id, 'selected');
      assert.equal(service, f.metadata.SERVICE_BOTA_DIAGNOSTICS);
      assert.match(control, /^B07A0007-0005/i);
      assert.match(data, /^B07A0007-0006/i);
      assert.equal(mode, 'notification');
      return state.supported;
    },
    async subscribe(address, notify) {
      if (address.characteristicUuid !== f.metadata.CHAR_LOG_ARCHIVE_DATA) return { async remove() {} };
      state.notify = notify;
      if (state.start) notify(state.start);
      return {
        async remove() {
          state.removed++;
        },
      };
    },
    async write(address, value, response, context) {
      assert.equal(address.characteristicUuid, f.metadata.CHAR_LOG_ARCHIVE_CONTROL);
      assert.equal(response, true);
      const packet = Buffer.from(value);
      state.writes.push(packet);
      if (state.onWrite) return state.onWrite(packet, context);
      if (packet[1] === 17) state.send(packet.readUInt32LE(6));
    },
  });
  state.send = (seq) => {
    if (seq === 16) assert.equal(state.data.length, 128);
    for (const part of seq === 0 ? frames.slice(2, 18) : frames.slice(19, 21)) state.notify(part);
  };
  const runtime = loadSource('../runtime.ts').createBotaReactNativeJsRuntime(f.ports, { bleDiagnostics });
  t.after(async () => {
    await runtime.client.destroy();
    await f.adapter.destroy();
    f.core.dispose();
  });
  await runtime.client.configure({ logLevel: 'NONE' });
  state.connect = () =>
    runtime.client.devices.connect({ id: 'selected', rssi: -50, discoveredAt: new Date(0) });
  const device = await state.connect();
  return Object.assign(state, {
    file,
    run: (signal = new AbortController().signal) => runtime.exportFirmwareLogs(device, file, signal),
  });
}
test('firmware ZIP accepts early START, writes each window before request and ACKs verified disk bytes', async (t) => {
  const host = await archiveHost(t);
  await host.run();
  assert.deepEqual(host.writes, [host.frames[1], host.frames[18], host.frames[21]]);
  assert.equal(host.data.toString('hex'), archiveFixture.zip);
  assert.equal(host.removed, 1);
  assert.equal(host.secured, 1);
});
test('firmware ZIP rejects unsupported devices, oversize, NACK and corrupt disk contents', async (t) => {
  const host = await archiveHost(t);
  host.supported = false;
  await assert.rejects(host.run(), { code: 'unsupported_firmware' });
  assert.equal(host.removed, 0);
  host.supported = true;
  host.start = Buffer.from(host.frames[0]);
  host.start.writeUInt32LE(4194305, 6);
  await assert.rejects(host.run(), { code: 'too_large' });
  host.start = Buffer.from([167, 4, 1]);
  await assert.rejects(host.run(), { code: 'no_logs' });
  assert.deepEqual(host.offsets, []);
  assert.deepEqual(host.writes, []);
  host.start = host.frames[0];
  host.file.read = (_, length) => new Uint8Array(length);
  await assert.rejects(host.run(), { code: 'checksum_failed' });
  assert.equal(host.writes.at(-1).toString('hex'), 'a7120403020100');
  assert.equal(host.removed, 3);
});
test('firmware ZIP excludes concurrent exports and drops callbacks after cancellation', async (t) => {
  const host = await archiveHost(t);
  const cancel = new AbortController();
  host.start = null;
  const running = host.run(cancel.signal);
  await assert.rejects(host.run(), { code: 'operation_in_progress' });
  await new Promise((resolve) => setImmediate(resolve));
  cancel.abort();
  await assert.rejects(running);
  host.notify(host.frames[0]);
  assert.equal(host.removed, 1);
  assert.deepEqual(host.writes, []);
});

test('firmware ZIP retries the missing sequence without appending later frames out of order', async (t) => {
  const host = await archiveHost(t);
  host.send = (seq) => {
    assert.ok(seq === 0 || seq === 5);
    if (seq === 5) assert.equal(host.data.length, 40);
    const parts =
      seq === 0
        ? host.frames.slice(2, 18).filter((_, i) => i !== 5)
        : [...host.frames.slice(7, 18), ...host.frames.slice(19, 21)];
    for (const part of parts) host.notify(part);
  };
  await host.run();
  assert.deepEqual(
    host.writes.map((packet) => packet.toString('hex')),
    ['a7110403020100000000', 'a7110403020105000000', 'a7120403020101']
  );
  assert.equal(host.data.toString('hex'), archiveFixture.zip);
});

test(
  'firmware ZIP reconnects only the same transfer and uses the new START session ID',
  { timeout: 5000 },
  async (t) => {
    const host = await archiveHost(t);
    const send = host.send;
    let reconnect;
    host.send = (seq) => {
      if (seq === 0) return send(0);
      assert.equal(seq, 16);
      if (!reconnect) {
        host.disconnect('link lost');
        host.start = Buffer.from(host.frames[0]);
        host.start[2] = 99;
        reconnect = new Promise((resolve) => setTimeout(resolve, 25)).then(host.connect);
        return;
      }
      for (const bytes of host.frames.slice(19, 21)) {
        const next = Buffer.from(bytes);
        next[2] = 99;
        host.notify(next);
      }
    };
    await host.run();
    await reconnect;
    assert.deepEqual(host.offsets, [0, 128]);
    assert.equal(host.writes.at(-2).toString('hex'), 'a7116303020110000000');
    assert.equal(host.writes.at(-1).toString('hex'), 'a7126303020101');
    assert.equal(host.data.toString('hex'), archiveFixture.zip);
    assert.equal(host.removed, 2);
  }
);

test('firmware ZIP retries stalled notifications three times, then unsubscribes', async (t) => {
  const host = await archiveHost(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  host.send = () => {};
  const done = assert.rejects(host.run(), { code: 'timeout' });
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(host.writes.length, i + 1);
    t.mock.timers.tick(10000);
  }
  await done;
  assert.ok(host.writes.every((packet) => packet.equals(host.frames[1])));
  assert.equal(host.removed, 1);
});

test('firmware ZIP cancels a stalled response write before releasing the subscription', async (t) => {
  const host = await archiveHost(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let cancelled = false;
  host.onWrite = (_, context) =>
    new Promise((resolve, reject) => {
      context.signal.addEventListener(
        'abort',
        () => {
          cancelled = true;
          reject(new Error('Native write cancelled'));
        },
        { once: true }
      );
    });
  const done = assert.rejects(host.run(), { code: 'timeout' });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(10000);
  await done;
  assert.ok(cancelled);
  assert.equal(host.removed, 1);
});

test(
  'firmware ZIP does not reuse a corrupt prefix after a lost negative ACK',
  { timeout: 5000 },
  async (t) => {
    const host = await archiveHost(t);
    const read = host.file.read;
    host.file.read = (_, length) => new Uint8Array(length);
    let reconnect;
    host.onWrite = (packet) => {
      if (packet[1] === 17) return host.send(packet.readUInt32LE(6));
      if (packet[6] === 0) {
        host.disconnect('link lost');
        host.file.read = read;
        reconnect = new Promise((resolve) => setTimeout(resolve, 25)).then(host.connect);
        throw new Error('Lost ACK');
      }
    };
    await host.run();
    await reconnect;
    assert.deepEqual(host.offsets, [0, 0]);
    assert.equal(host.removed, 2);
  }
);

test('firmware ZIP admits 4 MiB at MTU 517 with one write per window and bounded readback', async (t) => {
  const events = [];
  const host = await archiveHost(t, 517, { level: () => 'debug', onEvent: event => events.push(event) });
  events.length = 0;
  const size = 4 * 1024 * 1024,
    block = 472,
    count = Math.ceil(size / block);
  let crc = 0,
    written = 0,
    read = 0;
  const zeros = Buffer.alloc(16384);
  for (let offset = 0; offset < size; offset += zeros.length) crc = crc32(zeros, crc);
  const start = Buffer.from(host.frames[0]);
  start.writeUInt32LE(size, 6);
  start.writeUInt16LE(block, 10);
  start.writeUInt32LE(count, 12);
  start.writeUInt32LE(crc, 16);
  host.start = start;
  host.send = (from) => {
    assert.equal(written, from * block);
    for (let seq = from; seq < Math.min(from + 16, count); seq++) {
      const length = Math.min(size - seq * block, block);
      const packet = Buffer.alloc(12 + length);
      start.copy(packet, 0, 0, 6);
      packet[1] = 2;
      packet.writeUInt32LE(seq, 6);
      packet.writeUInt16LE(length, 10);
      host.notify(packet);
    }
    if (from + 16 >= count) {
      const end = Buffer.from(start.subarray(0, 10));
      end[1] = 3;
      end.writeUInt32LE(count, 6);
      host.notify(end);
    }
  };
  Object.assign(host.file, {
    append(offset, bytes) {
      assert.equal(offset, written);
      assert.equal(bytes.length, Math.min(size - written, 7552));
      written += bytes.length;
    },
    size: () => written,
    read(offset, length) {
      assert.equal(offset, read);
      assert.ok(length <= zeros.length);
      read += length;
      return zeros.subarray(0, length);
    },
  });
  await host.run();
  assert.equal(read, size);
  assert.equal(host.writes.length, Math.ceil(count / 16) + 1);
  assert.ok(events.length < 20, `Expected aggregated BLE events, received ${events.length}`);
  assert.equal(events.filter(e => e.stage === 'writes').reduce((n, e) => n + e.count, 0), host.writes.length);
  assert.deepEqual(host.writes.at(-1), host.frames[21]);
});

test('protected catalogs require the link challenge and a matching signed acknowledgment before LIST', async () => {
  const events = [], chunks = [];
  const envelope = Buffer.alloc(657);
  envelope.write('BOTARAC1'); envelope[15] = 1;
  let current = true, notify;
  const f = fixture({ adapterOptions: { async recordingAccess(serial, nonce) {
    events.push('authorize');
    assert.equal(serial, 'C8SU2XXWHI');
    assert.equal(nonce, Buffer.alloc(16, 9).toString('base64'));
    return { envelope: envelope.toString('base64'), deviceId: 'dev_1', bindingGeneration: 5,
      isCurrent: () => current, async acknowledge(signature) {
        assert.equal(signature, '0b'.repeat(64)); events.push('verified'); return 'aa'.repeat(32);
      } };
  } } });
  const challenge = f.metadata.CHAR_RECORDING_ACCESS_CHALLENGE;
  f.values.set(challenge, Buffer.concat([Buffer.from([1]), Buffer.alloc(16, 9)]));
  const stop = new Error('stop before catalog data');
  f.ports.ble.subscribe = async (address, cb) => {
    if (address.characteristicUuid === f.metadata.CHAR_RECORDING_LIST) { events.push('list'); throw stop; }
    assert.equal(address.characteristicUuid, f.metadata.CHAR_TRANSFER_SIGNED_BLOB_V2);
    notify = cb;
    return { async remove() {} };
  };
  const write = f.ports.ble.write;
  f.ports.ble.write = async (address, bytes, ...args) => {
    if (address.characteristicUuid !== f.metadata.CHAR_TRANSFER_SIGNED_BLOB_V2) return write(address, bytes, ...args);
    assert.equal(bytes[2], 10);
    chunks.push(Buffer.from(bytes));
    if (bytes[0] === 0x62) {
      const result = Buffer.alloc(10);
      Buffer.from(bytes).copy(result, 0, 0, 8);
      result[0] = 0x64;
      f.values.set(challenge, Buffer.alloc(64, 11));
      events.push('delivered');
      notify(result);
    }
  };
  try {
    await f.adapter.configure();
    const device = await f.adapter.connectSelected({ id: 'selected', rssi: -50, discoveredAtMs: 0 });
    const before = structuredClone(f.saved);
    await assert.rejects(f.adapter.listPendingRecordings(device), error => error === stop);
    assert.deepEqual(events, ['authorize','delivered','verified','list']);
    assert.ok(chunks.length > 3);
    await assert.rejects(f.adapter.listRecordings(device), error => error === stop);
    assert.deepEqual(events.slice(3), ['list','list']);
    assert.equal(f.adapter.recordingBinding(device.serialNumber, 'dev_1').generation, 5);
    const recover = fn => f.adapter.recoverRecording(device.serialNumber,'dev_1',new AbortController().signal,fn);
    const document_id = 'ab'.repeat(32);
    const envelope_base64 = envelope.toString('base64');
    assert.deepEqual(await recover(async (access, generation, ack) => {
      assert.equal(generation,5);
      assert.equal(access,'aa'.repeat(32));
      if (!ack) return {action:'confirm',document_id,envelope_base64};
      assert.deepEqual(ack,{id:document_id,signature:'0b'.repeat(64)});
      return {action:'confirmed',recording_id:'rec_test'};
    }),{action:'confirmed',recordingId:'rec_test'});
    const read = f.ports.ble.read;
    const stream = [Buffer.alloc(64,11),Buffer.from('00000000aabb','hex'),Buffer.from('01000000','hex')];
    f.ports.ble.read = async (address,...args) => address.characteristicUuid === challenge ? stream.shift() : read(address,...args);
    assert.deepEqual(await recover(async (_, __, ack) => {
      if (!ack) return {action:'markers',document_id,envelope_base64};
      assert.equal(ack.markerHex,'aabb');
      return {action:'waiting'};
    }),{action:'waiting'});
    assert.equal(stream.length,0);
    assert.deepEqual(events.slice(5),['delivered','delivered']);
    current = false;
    assert.throws(() => f.adapter.recordingBinding(device.serialNumber, 'dev_1'));
    await assert.rejects(f.adapter.listRecordings(device));
    assert.equal(events.length, 7);
    assert.deepEqual(f.saved, before);
  } finally { await f.adapter.destroy(); f.core.dispose(); }
});

test('malformed, denied and missing-after-observation challenges never downgrade to an older catalog', async () => {
  let grants = 0;
  const f = fixture({ adapterOptions: { async recordingAccess() { grants++; throw new Error('denied'); } } });
  try {
    await f.adapter.configure();
    const device = await f.adapter.connectSelected({ id:'selected', rssi:-50, discoveredAtMs:0 });
    let subscriptions = 0;
    f.ports.ble.subscribe = async () => { subscriptions++; throw new Error('unexpected subscription'); };
    const endpoint = f.metadata.CHAR_RECORDING_ACCESS_CHALLENGE;
    for (const bytes of [Buffer.alloc(17),Buffer.alloc(16,1),Buffer.alloc(17,2),Buffer.alloc(17,1)]) {
      f.values.set(endpoint, bytes);
      await assert.rejects(f.adapter.listPendingRecordings(device));
    }
    const read = f.ports.ble.read;
    f.ports.ble.read = async (address,...args) => {
      if (address.characteristicUuid !== endpoint) return read(address,...args);
      throw Object.assign(new Error('missing'), {code:'characteristic_not_found',...address});
    };
    await assert.rejects(f.adapter.listRecordings(device));
    assert.equal(grants, 1);
    assert.equal(subscriptions, 0);
    assert.equal(writesBeyondTimeSync(f).length, 0);
  } finally { await f.adapter.destroy(); f.core.dispose(); }
});
