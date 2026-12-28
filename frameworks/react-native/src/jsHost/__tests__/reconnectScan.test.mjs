import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSource } from './loadSource.mjs';

const { createBotaReactNativeJsRuntime, createSecureBlePlxPort } = loadSource('../runtime.ts');
const serial = 'C8SU2XXWHI';
const standard = { allowDuplicates: true };
const fast = { ...standard, scanMode: 2 };
const settle = () => new Promise(resolve => setImmediate(resolve));

// Exercise both retry layers and the generated core. Only the OS and the radio are simulated.
async function fixture(t, { manager, backgroundBle, connectedDevices, platform = 'android', current = () => 'foreground', maxAttempts = 1,
  load = async () => null, onStart, earlyReconnectProbe, observe, resolveBoundDeviceMac } = {}) {
  const scans = [];
  const connects = [], diagnostics = [];
  let stops = 0, notify;
  const ble = createSecureBlePlxPort({
    connectedDevices,
    async state() { return 'PoweredOn'; },
    onStateChange() { return { remove() {} }; },
    startDeviceScan(filter, options, callback) { notify = callback; assert.equal(filter, null); scans.push(options); onStart?.(scans.length); },
    stopDeviceScan() { stops++; },
    async connectToDevice(id) {
      connects.push({ id, stops });
      throw new Error('end of simulated radio range');
    },
    ...manager,
  }, { platform, bonding: { async ensureBond() {}, async cancelBond() {} } });
  const runtime = createBotaReactNativeJsRuntime({
    apiVersion: 1, platform, ble, randomBytes: n => new Uint8Array(n).fill(1),
    persistence: { namespace: 'test', load, async save() {}, async remove() {} },
    lifecycle: current ? { current, backgroundExecution: false, observe: observe ?? (() => ({ async remove() {} })) } : undefined,
  }, { backgroundBle, earlyReconnectProbe, resolveBoundDeviceMac, reconnect: { maxAttempts, delayMs: 10 },
    bleDiagnostics: { level: () => 'debug', onEvent(event) { diagnostics.push(event); } } });
  await runtime.client.configure({ logLevel: 'none', backgroundSyncEnabled: false });
  const devices = runtime.client.devices;
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(async () => {
    devices.disableAutoReconnect();
    await runtime.client.destroy();
  });
  return { devices, scans, connects, diagnostics, advertise: device => notify(null, device), stops: () => stops,
    async advance(ms) { t.mock.timers.tick(ms); await settle(); } };
}

test('Android boosts only the immediate scan and preserves the 5s timeout and 3s retry cadence', async t => {
  const f = await fixture(t);
  f.devices.enableAutoReconnect(serial);
  await settle();
  f.devices.enableAutoReconnect(serial);
  await f.advance(3000);
  await f.advance(1999);
  assert.equal(f.stops(), 0);
  await f.advance(1);
  assert.equal(f.stops(), 1);
  await f.advance(1000);
  await f.advance(5000);
  assert.equal(f.stops(), 2);
  await f.devices.pauseAutoReconnect();
  await f.advance(6000);
  assert.deepEqual(f.scans, [fast, standard]);
  f.devices.enableAutoReconnect(serial);
  await settle();
  await f.advance(5000);
  assert.deepEqual(f.scans, [fast, standard, fast]);
});

test('a retry within the initial client request uses the original mode', async t => {
  const f = await fixture(t, { maxAttempts: 2 });
  f.devices.enableAutoReconnect(serial);
  await settle();
  await f.advance(5000);
  await f.advance(10);
  await f.advance(5000);
  assert.deepEqual(f.scans, [fast, standard]);
});

for (const [name, platform, initial] of [
  ['iOS', 'ios', () => 'foreground'],
  ['background', 'android', () => 'background'],
  ['suspended', 'android', () => 'suspended'],
  ['missing lifecycle', 'android', null],
  ['unavailable lifecycle', 'android', () => { throw new Error('unavailable'); }],
]) test(name + ' keeps the original scan options even after foregrounding during retries', async t => {
  let current = initial;
  const f = await fixture(t, { platform, current: initial && (() => current()) });
  f.devices.enableAutoReconnect(serial);
  await settle();
  current = () => 'foreground';
  await f.advance(5000);
  await f.advance(1000);
  await f.advance(5000);
  assert.deepEqual(f.scans, [standard, standard]);
});

test('visibility is checked after loading the saved identity, immediately before scanning', async t => {
  let visible = true;
  const f = await fixture(t, {
    current: () => visible ? 'foreground' : 'background',
    async load(key) { if (key === 'connection/' + serial) visible = false; return null; },
  });
  f.devices.enableAutoReconnect(serial);
  await settle();
  await f.advance(5000);
  assert.deepEqual(f.scans, [standard]);
});

test('a rejected scan start consumes the boost without adding a retry or cleanup', async t => {
  const f = await fixture(t, { onStart(n) { if (n === 1) throw new Error('scanner busy'); } });
  f.devices.enableAutoReconnect(serial);
  await settle();
  await f.advance(2999);
  assert.equal(f.stops(), 1);
  assert.deepEqual(f.scans, [fast]);
  await f.advance(1);
  await f.advance(5000);
  assert.deepEqual(f.scans, [fast, standard]);
  assert.equal(f.stops(), 2);
});

test('pairing discovery and explicit reconnect with the same timeout keep the original options', async t => {
  const f = await fixture(t);
  await f.devices.startScan({ timeout: 5000 });
  await settle();
  await f.advance(5000);
  const explicit = assert.rejects(f.devices.reconnect(serial, { scanTimeout: 5000 }), { code: 'device_not_found' });
  await settle();
  await f.advance(5000);
  await explicit;
  assert.deepEqual(f.scans, [standard, standard]);
});

const address = '12:34:56:78:9A:BC';
const manufacturer = (suffix = 'XWHI', model = 2) =>
  Buffer.from([0x7a, 0xb0, 18, 52, 86, 120, 154, 188, 1, model, ...Buffer.from(suffix)]).toString('base64');
const strong = { id: 'private-peripheral', manufacturerData: manufacturer(), rssi: -49 };
const weak = { id: 'weak', localName: 'Bota Note XWHI', rssi: -55 };
const cached = (extra = {}) => async key => key === 'connection/' + serial ? { device: serial,
  candidate: { peripheral_id: 'previous', name: 'Bota Note', advertised_address: null, ...extra } } : null;

const targetMac = '0211223344ab';
const siblingMac = '02:11:22:33:55:CD';
const advertisement = mac => Buffer.from('7ab0' + mac.replaceAll(':', ''), 'hex').toString('base64');
const sibling = { id: 'sibling', name: 'Bota Note', rssi: -20, manufacturerData: advertisement(siblingMac) };

test('an unusable binding MAC does not override a verified address', async t => {
  const f = await fixture(t, { load: cached({ advertised_address: address }),
    resolveBoundDeviceMac: () => '00:00:00:00:00:00' });
  f.devices.enableAutoReconnect(serial);
  await settle();
  f.advertise(sibling);
  f.advertise(strong);
  await settle();
  assert.deepEqual(f.connects, [{ id: strong.id, stops: 1 }]);
});

for (const platform of ['ios', 'android']) {
  test(platform + ' an absent target never probes same-name neighbors on timeout or retry', async t => {
    const f = await fixture(t, { platform, load: cached({ advertised_address: targetMac }) });
    f.devices.enableAutoReconnect(serial);
    await settle();
    for (let attempt = 1; attempt <= 2; attempt++) {
      f.advertise(sibling);
      f.advertise({ id: 'previous', name: 'Bota Note' });
      f.advertise({ ...sibling, id: 'previous' });
      f.advertise({ ...weak, localName: 'Bota Note' });
      f.advertise(strong); // even the same structured model and serial suffix are insufficient
      await f.advance(5000);
      assert.equal(f.stops(), attempt);
      assert.deepEqual(f.connects, []);
      await f.advance(1000);
    }
  });

  test(platform + ' a fresh binding overrides a stale ID and waits for matching manufacturer data', async t => {
    const f = await fixture(t, { platform, load: cached({ peripheral_id: sibling.id, advertised_address: siblingMac }),
      resolveBoundDeviceMac: requested => requested === serial ? targetMac : null });
    f.devices.enableAutoReconnect(serial);
    await settle();
    f.advertise({ id: sibling.id, name: sibling.name });
    f.advertise(sibling);
    f.advertise({ id: 'rotated', name: sibling.name });
    await settle();
    assert.deepEqual(f.connects, []);
    f.advertise({ id: 'rotated', manufacturerData: advertisement(targetMac), rssi: -86 });
    await settle();
    assert.deepEqual(f.connects, [{ id: 'rotated', stops: 1 }]);
    assert.doesNotMatch(JSON.stringify(f.diagnostics), /02:11|021122|sibling|rotated/i);
  });

  test(platform + ' explicit reconnect uses the bound MAC with an empty SDK cache', async t => {
    const f = await fixture(t, { platform, resolveBoundDeviceMac: () => targetMac });
    const done = assert.rejects(f.devices.reconnect(serial, { scanTimeout: 5000 }), { code: 'device_not_found' });
    await settle();
    f.advertise(sibling);
    await f.advance(5000);
    await done;
    assert.deepEqual(f.connects, []);
  });

  test(platform + ' waits 400 ms from the first structured match, stops once before connecting', async t => {
    const f = await fixture(t, { platform, load: cached() });
    f.devices.enableAutoReconnect(serial);
    await settle();
    f.advertise({ id: 'other' });
    f.advertise({ id: 'headset', name: 'headphones' });
    await f.advance(750);
    f.advertise(strong);
    await f.advance(399);
    f.advertise({ ...strong, rssi: -40 });
    assert.equal(f.stops(), 0);
    await f.advance(1);
    assert.deepEqual(f.connects, [{ id: strong.id, stops: 1 }]);
    assert.deepEqual(f.scans, [platform === 'ios' ? standard : fast]);
    assert.equal(f.diagnostics.filter(e => e.stage === 'reconnect_discovery').length, 1);
    assert.ok(f.diagnostics.some(e => e.stage === 'reconnect_total' && e.outcome === 'error'));
    assert.doesNotMatch(JSON.stringify(f.diagnostics), /private-peripheral|12:34:56|XWHI/);
    await f.advance(1850);
    assert.deepEqual(f.scans, [platform === 'ios' ? standard : fast, standard]);
    f.advertise(strong);
    await f.advance(4999);
    assert.equal(f.stops(), 1, 'the retry keeps its complete scan window');
  });

  test(platform + ' second device and changed metadata retain the full scan window', async t => {
    const f = await fixture(t, { platform, load: cached() });
    f.devices.enableAutoReconnect(serial);
    await settle();
    f.advertise(strong);
    await f.advance(300);
    f.advertise(platform === 'ios' ? weak : { ...strong, manufacturerData: manufacturer('WXYZ') });
    await f.advance(4699);
    assert.equal(f.stops(), 0);
    await f.advance(1);
    assert.equal(f.stops(), 1);
  });

  test(platform + ' exact peripheral wins over a pending early probe', async t => {
    const f = await fixture(t, { platform, load: cached() });
    f.devices.enableAutoReconnect(serial);
    await settle();
    f.advertise(strong);
    await f.advance(300);
    f.advertise({ id: 'previous' });
    await settle();
    assert.deepEqual(f.connects[0], { id: 'previous', stops: 1 });
    await f.advance(101);
    assert.equal(f.stops(), 1);
  });
}

for (const [name, config, packet = strong] of [
  ['switched off', { earlyReconnectProbe: false }],
  ['no lifecycle', { current: null }],
  ['visibility subscription failure', { observe() { throw new Error('unavailable'); } }],
  ['background', { platform: 'ios', current: () => 'background' }],
  ['suspended', { current: () => 'suspended' }],
  ['wrong model', { load: cached({ name: 'Bota Pin' }) }],
  ['conflicting saved address', { load: cached({ advertised_address: '00:11:22:33:44:55' }) }],
  ['name only', {}, weak],
  ['legacy packet with a name', {}, { ...weak, manufacturerData: Buffer.from(manufacturer(), 'base64').subarray(0, 8).toString('base64') }],
  ['other suffix', {}, { ...strong, manufacturerData: manufacturer('XWHJ') }],
  ['model only', {}, { ...strong, manufacturerData: manufacturer('\0\0\0\0') }],
  ['two candidates before metadata', {}, [weak, strong]],
]) test(name + ' does not advance the reconnect deadline', async t => {
  const f = await fixture(t, { load: cached(), ...config });
  f.devices.enableAutoReconnect(serial);
  await settle();
  for (const candidate of [packet].flat()) f.advertise(candidate);
  await f.advance(4999);
  assert.equal(f.stops(), 0);
  assert.deepEqual(f.connects, []);
  await f.advance(1);
  assert.equal(f.stops(), 1);
});

test('foreground loss disarms the observation even on immediate resume', async t => {
  let state = 'foreground', notify, removed = 0;
  const f = await fixture(t, { platform: 'ios', current: () => state, observe(fn) {
    notify = fn; return { async remove() { removed++; } };
  } });
  f.devices.enableAutoReconnect(serial);
  await settle();
  f.advertise(strong);
  await f.advance(100);
  notify(state = 'background');
  notify(state = 'foreground');
  await f.advance(4899);
  assert.equal(f.stops(), 0);
  await f.advance(1);
  assert.equal(removed, 1);
  assert.equal(f.stops(), 1);
  assert.deepEqual(f.connects, [{ id: strong.id, stops: 1 }]);
});

test('pausing joins existing work while disarming only the shortened observation', async t => {
  const f = await fixture(t);
  f.devices.enableAutoReconnect(serial);
  await settle();
  f.advertise(strong);
  const paused = f.devices.pauseAutoReconnect();
  await f.advance(4999);
  assert.deepEqual(f.connects, []);
  await f.advance(1);
  await paused;
  await f.advance(6000);
  assert.equal(f.stops(), 1);
  assert.equal(f.scans.length, 1);
});

test('exact address is immediate and a late observation cannot extend the deadline', async t => {
  const f = await fixture(t, { load: cached({ advertised_address: address }) });
  f.devices.enableAutoReconnect(serial);
  await settle();
  f.advertise(strong);
  await settle();
  assert.deepEqual(f.connects, [{ id: strong.id, stops: 1 }]);
  await f.devices.pauseAutoReconnect();
  f.devices.enableAutoReconnect('OTHER0XWHI');
  await settle();
  await f.advance(4800);
  f.advertise(strong);
  await f.advance(200);
  assert.equal(f.stops(), 2);
  await f.advance(200);
  assert.equal(f.stops(), 2);
});

for (const platform of ['android', 'ios']) {
  for (const scenario of ['miss', 'timeout', 'error', 'stale', 'background', 'paused']) {
    test(platform + ' automatic retained link recovery after ' + scenario, async t => {
      const mac = '12:34:56:78:9A:BC';
      const id = platform === 'android' ? mac : 'CB21E55D-0CEC-4642-99DA-2AF36CD16B08';
      let probes = 0, visible = true;
      const lookup = async target => {
        assert.equal(target, id);
        if (++probes > 1 || scenario === 'stale') return true;
        if (scenario === 'error') throw new Error('lookup unavailable');
        if (scenario === 'timeout') return new Promise(() => {});
        return false;
      };
      const f = await fixture(t, {
        platform, current: () => visible ? 'foreground' : 'background',
        load: async key => key === 'connection/' + serial
          ? { device: serial, candidate: { peripheral_id: id, advertised_address: mac } } : null,
        ...(platform === 'android'
          ? { backgroundBle: { isGattConnected: lookup, setActive() {}, canScan: () => true } }
          : { connectedDevices: async () => await lookup(id) ? [{ id }] : [] }),
      });
      f.devices.enableAutoReconnect(serial);
      await settle();
      assert.equal(probes, 1);
      if (scenario === 'stale') {
        assert.equal(f.connects.length, 1);
        await f.advance(3000);
        assert.deepEqual(f.scans, [standard], 'a failed retained link must leave a radio window');
        assert.equal(probes, 1);
        return;
      }
      if (scenario === 'timeout') await f.advance(500);
      assert.deepEqual(f.scans, [platform === 'android' ? fast : standard]);
      await f.advance(5000);
      if (scenario === 'paused') await f.devices.pauseAutoReconnect();
      if (scenario === 'background') visible = false;
      await f.advance(1000);
      if (scenario === 'paused' || scenario === 'background') {
        if (platform === 'android' || scenario === 'paused') assert.equal(probes, 1);
        assert.equal(f.scans.length, scenario === 'paused' ? 1 : 2);
        return;
      }
      assert.equal(probes, 2);
      assert.deepEqual(f.connects.map(c => c.id), [id]);
      assert.equal(f.scans.length, 1, 'an exact OS hit does not start a second scan');
    });
  }
}

for (const platform of ['android', 'ios']) {
  test(platform + ' repeated failed retained links leave increasing radio windows', async t => {
    const id = '12:34:56:78:9A:BC';
    const probeAt = [];
    let now = 0;
    const probe = () => { probeAt.push(now); return true; };
    const f = await fixture(t, {
      platform, load: cached({ peripheral_id: id, advertised_address: id }),
      backgroundBle: { isGattConnected: probe, setActive() {}, canScan: () => true },
      connectedDevices: async () => {
        if (platform === 'ios') probe();
        else probeAt.push('duplicate lookup');
        return [{ id }];
      },
    });
    f.devices.enableAutoReconnect(serial);
    await settle();
    for (now = 1000; now <= 24000; now += 1000) await f.advance(1000);
    assert.deepEqual(probeAt, [0, 9000, 24000]);
    assert.deepEqual(f.scans, [standard, standard, standard]);
    assert.equal(f.connects.length, 3);
  });
}


for (const platform of ['android', 'ios']) {
  test(platform + ' only an OS hit grants the selected Android connection deferred MTU', async t => {
    const id = '12:34:56:78:9A:BC', calls = [];
    const f = await fixture(t, {
      platform, load: cached({ peripheral_id: id, advertised_address: id }),
      backgroundBle: { async isGattConnected() { return true; }, setActive() {}, canScan: () => true },
      connectedDevices: async () => [{ id }],
      manager: {
        async connectToDevice(target, options) { calls.push([target, options]); throw Error('link lost'); },
      },
    });
    f.devices.enableAutoReconnect(serial);
    await settle();
    assert.deepEqual(calls, [[id, platform === 'android' ? {} : { requestMTU: 512 }]]);
    await f.advance(3000);
    assert.equal(f.scans.length, 1);
    f.advertise({ id, name: 'Bota Note', rssi: -50, mtu: 23, manufacturerData: advertisement(id) });
    await settle();
    assert.deepEqual(calls[1], [id, { requestMTU: 512 }]);
  });

  test(platform + ' stalled reconnect serial cancels, disconnects and retries through the full workflow', async t => {
    const calls = [];
    const id = '12:34:56:78:9A:BC';
    const device = { id, mtu: 247, async discoverAllServicesAndCharacteristics() { return this; } };
    let rejectRead;
    const f = await fixture(t, {
      platform, load: cached({ peripheral_id: id, advertised_address: id }),
      backgroundBle: { async isGattConnected() { return true; }, setActive() {}, canScan: () => true },
      connectedDevices: async () => [device],
      manager: {
        async connectToDevice() { calls.push('connect'); return device; },
        onDeviceDisconnected() { return { remove() {} }; },
        async readCharacteristicForDevice(_id, service, characteristic, tx) {
          assert.deepEqual([service, characteristic], ['180A', '2A25']);
          calls.push(tx);
          return new Promise((_resolve, reject) => { rejectRead = reject; });
        },
        async cancelTransaction(tx) {
          assert.equal(tx, calls.at(-1));
          calls.push('cancel');
          rejectRead(Object.assign(new Error('cancelled'), { errorCode: 2 }));
        },
        async cancelDeviceConnection() { calls.push('disconnect'); return device; },
      },
    });
    f.devices.enableAutoReconnect(serial);
    await settle();
    await f.advance(2999);
    assert.equal(calls.length, 2);
    await f.advance(1);
    assert.deepEqual(calls.slice(2), ['cancel', 'disconnect']);
    assert.ok(f.diagnostics.some(row => row.stage === 'read' && row.code === 'timeout' &&
      row.characteristic === 'CHAR_SERIAL_NUMBER' && row.operation === 'Reconnect'));
    assert.ok(!JSON.stringify(f.diagnostics).includes(id));
    assert.equal(f.devices.getAutoReconnectState(serial), 'searching');
    await f.advance(3000);
    assert.equal(f.scans.length, 1);
    await f.advance(5000);
    await f.advance(1000);
    assert.equal(calls[4], 'connect');
    assert.notEqual(calls[1], calls[5]);
    await f.advance(3000);
    assert.deepEqual(calls.slice(6), ['cancel', 'disconnect']);
  });
}

for (const platform of ['android', 'ios']) {
  test(platform + ' nested automatic retries cannot re-inject the same system link', async t => {
    const id = '12:34:56:78:9A:BC';
    const f = await fixture(t, {
      platform, maxAttempts: 2, load: cached({ peripheral_id: id, advertised_address: id }),
      backgroundBle: { async isGattConnected() { return true; }, setActive() {}, canScan: () => true },
      connectedDevices: async () => [{ id }],
    });
    f.devices.enableAutoReconnect(serial);
    await settle();
    await f.advance(10);
    assert.equal(f.scans.length, 1);
    assert.equal(f.connects.length, 1);
  });
}
