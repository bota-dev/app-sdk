import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSource } from './loadSource.mjs';

const { createBotaReactNativeJsRuntime, createSecureBlePlxPort, startBlePreconnection } = loadSource('../runtime.ts');
const { createGeneratedJsCore } = loadSource('core.ts');
const serial = 'C8SU2XXWHI';
const mac = '12:34:56:78:9A:BC';
const bindingKey = 'verified-binding-v1';
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, platform, { stallSerial = false, reportedSerial = serial, invalidProof = false, retained = true, states = [], stallDiscovery = false } = {}) {
  const core = createGeneratedJsCore();
  const metadata = core.codec('protocolMetadata', {});
  core.dispose();
  const values = new Map([
    [metadata.CHAR_SERIAL_NUMBER, reportedSerial],
    [metadata.CHAR_LINK_SECURITY, invalidProof ? [0, 0, 0, 0] : [1, 1, 16, 0]],
    [metadata.CHAR_MODEL_NUMBER, 'Bota Note'],
    [metadata.CHAR_FIRMWARE_REVISION, '1.2.3'],
    [metadata.CHAR_HARDWARE_REVISION, 'rev1'],
    [metadata.CHAR_PAIRING_STATE, [2]],
  ]);
  const id = platform === 'ios' ? 'F3A24D99-0D47-4CA0-96E5-43D721AB1F7A' : mac;
  const calls = [];
  const device = { id, mtu: 247, async discoverAllServicesAndCharacteristics(tx) {
    calls.push('discover');
    if (stallDiscovery) {
      stallDiscovery = false;
      assert.ok(tx);
      await new Promise((resolve, reject) => { pending = { tx, resolve, reject, discovery: true }; });
    }
    return this;
  } };
  let live = false, onLoss, pending, onScan;
  const createPort = () => createSecureBlePlxPort({
    async state() { return states.shift() ?? 'PoweredOn'; },
    onStateChange() { return { remove() {} }; },
    async connectedDevices() { return retained ? [device] : []; },
    startDeviceScan(_filter, _options, notify) { calls.push('scan'); onScan = notify; },
    stopDeviceScan() { calls.push('stop-scan'); onScan = undefined; },
    async connectToDevice(target) { calls.push(['connect', target]); live = true; return device; },
    async isDeviceConnected() { return live; },
    async requestMTUForDevice() { calls.push('mtu'); return device; },
    async cancelDeviceConnection() { calls.push('disconnect'); live = false; return device; },
    onDeviceDisconnected(_id, notify) {
      onLoss = notify;
      return { remove() { if (onLoss === notify) onLoss = undefined; } };
    },
    async readCharacteristicForDevice(_id, _service, characteristic, tx) {
      calls.push(['read', characteristic]);
      if (stallSerial && characteristic === metadata.CHAR_SERIAL_NUMBER) {
        stallSerial = false;
        await new Promise((resolve, reject) => { pending = { tx, resolve, reject }; });
      }
      return { value: Buffer.from(values.get(characteristic)).toString('base64') };
    },
    async cancelTransaction(tx) {
      if (tx === pending?.tx) {
        calls.push(pending.discovery ? 'cancel-discovery' : 'cancel-read');
        pending.reject(Object.assign(new Error('cancelled'), { errorCode: 2 }));
      }
    },
    async writeCharacteristicWithResponseForDevice() { calls.push('write'); return {}; },
    monitorCharacteristicForDevice() { calls.push('monitor'); return { remove() {} }; },
  }, { platform, bonding: { async ensureBond() { calls.push('bond'); }, async cancelBond() {} } });
  let state = 'foreground';
  const visibility = new Set();
  const ports = { apiVersion: 1, platform, ble: createPort(), randomBytes: n => new Uint8Array(n).fill(1),
    lifecycle: { current: () => state, backgroundExecution: false,
      observe(listener) { visibility.add(listener); return { async remove() { visibility.delete(listener); } }; } },
    persistence: { namespace: 'account/project/user',
      async load(key) { return key === 'connection/' + serial
        ? { device: serial, candidate: { peripheral_id: id, advertised_address: mac } } : null; },
      async save() { calls.push('save'); }, async remove() { calls.push('remove'); },
    },
  };
  const isGattConnected = async target => retained && target === id;
  const publicOnly = [['connect', id], 'discover', ['read', metadata.CHAR_SERIAL_NUMBER]];
  let handle;
  async function start() {
    handle = startBlePreconnection(ports, { serialNumber: serial, macAddress: mac, bindingKey, isGattConnected });
    t.after(() => handle.cancel());
    await settle();
    return handle;
  }
  async function authorize({ key = bindingKey, namespace = ports.persistence.namespace,
    ble = ports.ble, target = serial, address = mac } = {}) {
    const authorized = { ...ports, ble, persistence: { ...ports.persistence, namespace,
      async load(name) { return name === 'connection/' + target
        ? { device: target, candidate: { peripheral_id: id, advertised_address: address } } : null; },
    } };
    const runtime = createBotaReactNativeJsRuntime(authorized, {
      backgroundBle: { isGattConnected, setActive() {}, canScan: () => true },
      reconnect: { maxAttempts: 1, delayMs: 10 },
      resolveBoundDeviceMac: () => address, preconnection: handle && { handle, bindingKey: key },
    });
    t.after(async () => {
      runtime.client.devices.disableAutoReconnect();
      await runtime.client.destroy();
    });
    await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
    const devices = runtime.client.devices;
    assert.deepEqual(devices.getConnectedDevices(), []);
    devices.enableAutoReconnect(target);
    await settle();
    return devices;
  }
  function assertAdmitted(devices, target = serial) {
    const connected = devices.getConnectedDevices();
    assert.deepEqual(connected.map(d => [d.id, d.serialNumber, d.mtu, d.isProvisioned]), [[id, target, 247, true]],
      JSON.stringify(calls));
    assert.equal(calls.filter(c => c === 'bond').length, platform === 'android' ? 1 : 0);
    const reads = calls.filter(c => c[0] === 'read').map(c => c[1]);
    assert.equal(reads.filter(c => c === metadata.CHAR_LINK_SECURITY).length, 1);
    assert.ok(reads.indexOf(metadata.CHAR_LINK_SECURITY) < reads.lastIndexOf(metadata.CHAR_SERIAL_NUMBER));
  }
  return { calls, start, authorize, assertAdmitted, publicOnly, createPort,
    advertise(address) {
      onScan(null, { id: address === mac ? id : 'other', name: 'Bota Note XWHI', rssi: -55,
        manufacturerData: Buffer.from('7ab0' + address.replaceAll(':', ''), 'hex').toString('base64') });
    },
    loseLink() { live = false; onLoss(null, device); },
    background() { state = 'background'; for (const notify of visibility) notify(state); },
    releaseSerial() { pending.resolve(); },
    reportSerial(next) { values.set(metadata.CHAR_SERIAL_NUMBER, next); },
  };
}

for (const platform of ['android', 'ios']) {
  test(platform + ' preconnection stops at the public serial and adopts once after workspace admission', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t, platform);
    const handle = await f.start();
    assert.deepEqual(f.calls, f.publicOnly);
    const devices = await f.authorize();
    await handle.cancel();
    t.mock.timers.tick(6000);
    await settle();
    f.assertAdmitted(devices);
    assert.equal(f.calls.filter(c => c[0] === 'connect').length, 1);
    assert.equal(f.calls.filter(c => c === 'discover').length, 1);
    assert.equal(f.calls.filter(c => c === 'save').length, 1);
    assert.ok(!f.calls.includes('disconnect'));
  });

  test(platform + ' without a retained link only a matching advertisement may preconnect', async t => {
    const f = fixture(t, platform, { retained: false });
    await f.start();
    f.advertise('12:34:56:78:9A:BD');
    await settle();
    assert.deepEqual(f.calls, ['scan']);
    f.advertise(mac);
    await settle();
    assert.deepEqual(f.calls, ['scan', 'stop-scan', ...f.publicOnly]);
    f.assertAdmitted(await f.authorize());
    assert.equal(f.calls.filter(c => c[0] === 'connect').length, 1);
  });

  test(platform + ' authorization during the public read joins the in-flight preconnection', async t => {
    const f = fixture(t, platform, { stallSerial: true });
    await f.start();
    const devices = await f.authorize();
    assert.deepEqual(f.calls, f.publicOnly);
    assert.deepEqual(devices.getConnectedDevices(), []);
    f.releaseSerial();
    await settle();
    f.assertAdmitted(devices);
    assert.equal(f.calls.filter(c => c[0] === 'connect').length, 1);
  });

  test(platform + ' cancelling a stalled public read joins PLX cancellation before disconnect', async t => {
    const f = fixture(t, platform, { stallSerial: true });
    const handle = await f.start();
    assert.deepEqual(f.calls, f.publicOnly);
    await Promise.all([handle.cancel(), handle.cancel()]);
    assert.deepEqual(f.calls, [...f.publicOnly, 'cancel-read', 'disconnect']);
  });

  test(platform + ' pausing auto-reconnect cancels a public read in the handoff', async t => {
    const f = fixture(t, platform, { stallSerial: true });
    await f.start();
    const devices = await f.authorize();
    assert.deepEqual(f.calls, f.publicOnly);
    await devices.pauseAutoReconnect();
    assert.deepEqual(devices.getConnectedDevices(), []);
    assert.deepEqual(f.calls, [...f.publicOnly, 'cancel-read', 'disconnect']);
  });

  test(platform + ' moving to background drops an unclaimed link immediately', async t => {
    const f = fixture(t, platform);
    await f.start();
    assert.deepEqual(f.calls, f.publicOnly);
    f.background();
    await settle();
    assert.deepEqual(f.calls, [...f.publicOnly, 'disconnect']);
  });

  test(platform + ' the unclaimed link expires at six seconds and regular reconnect remains usable', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t, platform);
    await f.start();
    t.mock.timers.tick(5999);
    await settle();
    assert.deepEqual(f.calls, f.publicOnly);
    t.mock.timers.tick(1);
    await settle();
    assert.deepEqual(f.calls, [...f.publicOnly, 'disconnect']);
    f.assertAdmitted(await f.authorize());
    assert.equal(f.calls.filter(c => c[0] === 'connect').length, 2);
  });

  test(platform + ' link loss during workspace validation requires a fresh connection and admission', async t => {
    const f = fixture(t, platform);
    await f.start();
    assert.deepEqual(f.calls, f.publicOnly);
    f.loseLink();
    await settle();
    const devices = await f.authorize();
    f.assertAdmitted(devices);
    assert.equal(f.calls.filter(c => c[0] === 'connect').length, 2);
  });

  test(platform + ' a cached public serial cannot bypass a failed protected probe', async t => {
    const f = fixture(t, platform, { invalidProof: true });
    await f.start();
    assert.deepEqual(f.calls, f.publicOnly);
    const devices = await f.authorize();
    assert.deepEqual(devices.getConnectedDevices(), []);
    assert.equal(f.calls.filter(c => c[0] === 'read').length, 2);
    assert.ok(f.calls.includes('disconnect'));
    assert.ok(!f.calls.includes('write') && !f.calls.includes('monitor'));
  });
}

for (const reason of ['binding generation', 'namespace', 'BLE port', 'serial', 'MAC']) {
  test('discard preconnection before regular reconnect on changed ' + reason, async t => {
    const f = fixture(t, 'ios');
    await f.start();
    assert.deepEqual(f.calls, f.publicOnly);
    const options = {};
    if (reason === 'binding generation') options.key = 'binding-v2';
    if (reason === 'namespace') options.namespace = 'account/project/other';
    if (reason === 'BLE port') options.ble = f.createPort();
    if (reason === 'serial') {
      options.target = 'OTHER0XWHI';
      f.reportSerial(options.target);
    }
    if (reason === 'MAC') options.address = '12:34:56:78:9A:BD';
    const devices = await f.authorize(options);
    const radio = f.calls.filter(call => call !== 'save' && call !== 'remove');
    assert.deepEqual(radio.slice(0, 7), [...f.publicOnly, 'disconnect', ...f.publicOnly]);
    f.assertAdmitted(devices, options.target);
  });
}

test('same four-character suffix cannot substitute for full serial verification', async t => {
  const f = fixture(t, 'android', { reportedSerial: 'OTHER0XWHI' });
  await f.start();
  assert.deepEqual(f.calls, [...f.publicOnly, 'disconnect']);
  f.reportSerial(serial);
  f.assertAdmitted(await f.authorize());
});

test('iOS allows the newly created central to leave Unknown before discovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, 'ios', { states: ['Unknown', 'PoweredOn'] });
  await f.start();
  assert.deepEqual(f.calls, []);
  t.mock.timers.tick(100);
  await settle();
  assert.deepEqual(f.calls, f.publicOnly);
  f.assertAdmitted(await f.authorize());
});

test('iOS never retries a denied permission during preconnection', async t => {
  const f = fixture(t, 'ios', { states: ['Unauthorized', 'PoweredOn'] });
  await f.start();
  assert.deepEqual(f.calls, []);
});

for (const platform of ['android', 'ios']) {
  test(platform + ' cancels a stalled discovery before releasing the private link', async t => {
    const f = fixture(t, platform, { stallDiscovery: true });
    const handle = await f.start();
    await handle.cancel();
    assert.deepEqual(f.calls, [...f.publicOnly.slice(0, 2), 'cancel-discovery', 'disconnect']);
    f.assertAdmitted(await f.authorize());
  });
}
