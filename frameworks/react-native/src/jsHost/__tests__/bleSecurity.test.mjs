import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSource } from './loadSource.mjs';

const { createSecureBlePlxPort } = loadSource('bleSecurity.ts');
const context = () => ({ operationId: 'connect', operation: 'Connect', requestId: '1',
  cancellationId: 'owner', generation: '1', signal: new AbortController().signal });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(platform = 'ios', timeoutMs = 60_000) {
  const calls = [], losses = [];
  let value = [1, 1, 16, 0];
  let read = async () => ({ value: Buffer.from(value).toString('base64') });
  let bond = async () => {};
  const device = { id: 'device', mtu: 247, async discoverAllServicesAndCharacteristics() { return this; } };
  const manager = {
    async connectToDevice() { calls.push('connect'); return device; },
    async cancelDeviceConnection() { calls.push('disconnect'); return device; },
    onDeviceDisconnected(_id, listener) { losses.push(listener); return { remove() {} }; },
    async readCharacteristicForDevice(_id, _service, characteristic) { calls.push(['read', characteristic]); return read(); },
    async writeCharacteristicWithResponseForDevice() { calls.push('write'); },
    async cancelTransaction() { calls.push('cancel-read'); },
  };
  const bonding = {
    ensureBond(id, request, timeout) { calls.push(['bond', id, request, timeout]); return bond(); },
    async cancelBond(request) { calls.push(['cancel-bond', request]); },
  };
  const port = createSecureBlePlxPort(manager, { platform, bonding, timeoutMs });
  const address = { peripheralId: 'device', serviceUuid: 'business', characteristicUuid: 'command' };
  return { port, calls, losses, address, manager, setValue(v) { value = v; }, setRead(f) { read = f; }, setBond(f) { bond = f; } };
}

test('only retained Android reconnects defer the MTU request until after link admission', async () => {
  for (const [platform, operation, retained, mode, mtu, discovered, defer] of [
    ['android', 'Reconnect', true, undefined, 517, 517, true],
    ['android', 'Reconnect', true, undefined, 23, 23, true],
    ['android', 'Reconnect', true, undefined, 247, 23, true],
    ['android', 'Reconnect', false, undefined, 247, 247, false],
    ['android', 'Reconnect', true, 'known', 247, 247, false],
    ['android', 'Connect', true, undefined, 247, 247, false],
    ['ios', 'Reconnect', true, undefined, 247, 247, false],
  ]) {
    const f = fixture(platform);
    const ctx = { ...context(), operation, retainedGatt: retained };
    let options, requests = 0;
    f.manager.connectToDevice = async (id, opts) => {
      options = opts;
      return { id, mtu, async discoverAllServicesAndCharacteristics() { return { id, mtu: discovered }; } };
    };
    f.manager.requestMTUForDevice = async id => { requests++; return { id, mtu: 185 }; };
    await f.port.connect('device', ctx, mode);
    assert.deepEqual(options, defer ? {} : mode ? { requestMTU: 512, autoConnect: true } : { requestMTU: 512 });
    await f.port.discoverServices('device', ctx);
    await f.port.ensureSecure('device', ctx);
    assert.equal(requests, 0);
    const reuse = platform === 'android' && mtu > 23 && mtu === discovered;
    assert.equal(await f.port.getMtu('device', ctx), reuse ? mtu : 185);
    assert.equal(requests, reuse ? 0 : 1);
  }
});

test('Android uses the matching negotiated MTU once and never carries it to another link', async () => {
  const f = fixture('android'), ctx = context();
  let requests = 0, mtu = 517;
  f.manager.connectToDevice = async (id, options) => {
    assert.equal(options.requestMTU, 512);
    return { id, mtu, async discoverAllServicesAndCharacteristics() { return { id, mtu }; } };
  };
  f.manager.requestMTUForDevice = async id => { requests++; return { id, mtu: 185 }; };
  await f.port.connect('device', ctx);
  await f.port.discoverServices('device', ctx);
  await f.port.ensureSecure('device', ctx);
  assert.equal(await f.port.getMtu('device', ctx), 517);
  assert.equal(requests, 0);
  assert.equal(await f.port.getMtu('device', ctx), 185);
  assert.equal(requests, 1);
  await f.port.disconnect('device', ctx);
  mtu = 23;
  await f.port.connect('device', ctx);
  await f.port.discoverServices('device', ctx);
  await f.port.ensureSecure('device', ctx);
  assert.equal(await f.port.getMtu('device', ctx), 185);
  assert.equal(requests, 2);
});

test('disconnect during discovery cannot supply an MTU to a replacement with the same ID', async () => {
  const f = fixture('android'), ctx = context(), discovery = deferred();
  f.manager.connectToDevice = async id => ({ id, mtu: 247,
    async discoverAllServicesAndCharacteristics() { return discovery.promise; } });
  f.manager.requestMTUForDevice = async id => ({ id, mtu: 185 });
  await f.port.connect('device', ctx);
  const stale = f.port.discoverServices('device', ctx);
  await f.port.disconnect('device', ctx);
  await f.port.connect('device', ctx);
  discovery.resolve({ id: 'device', mtu: 247 });
  await assert.rejects(stale, { code: 'connection_failed' });
  assert.equal(await f.port.getMtu('device', ctx), 185);
});

test('an unconfirmed MTU and iOS retain the explicit connected observation', async () => {
  for (const [platform, initial, discovered] of [
    ['ios', 247, 247], ['android', 247, 185], ['android', 23, 23],
    ['android', null, null], ['android', 518, 518], ['android', 247, undefined],
  ]) {
    const f = fixture(platform), ctx = context();
    f.manager.connectToDevice = async id => ({ id, mtu: initial,
      async discoverAllServicesAndCharacteristics() { return { id, mtu: discovered }; } });
    f.manager.requestMTUForDevice = async id => ({ id, mtu: 512 });
    await f.port.connect('device', ctx);
    if (discovered !== undefined) await f.port.discoverServices('device', ctx);
    await f.port.ensureSecure('device', ctx);
    assert.equal(await f.port.getMtu('device', ctx), 512);
  }
});

test('Android waits for bond and a fresh encrypted read before allowing business writes', async () => {
  const f = fixture('android'), ctx = context(), gate = deferred();
  f.setBond(() => gate.promise);
  await f.port.connect('device', ctx);
  await assert.rejects(f.port.write(f.address, Uint8Array.of(5), true, ctx), { code: 'ble_security_required' });
  const pending = f.port.ensureSecure('device', ctx);
  await tick();
  assert.equal(f.calls.some(c => Array.isArray(c) && c[0] === 'read'), false);
  gate.resolve(); await pending;
  await f.port.write(f.address, Uint8Array.of(5), true, ctx);
  assert.equal(f.calls.at(-1), 'write');
  assert(f.calls.some(c => Array.isArray(c) && c[0] === 'read' && c[1].toLowerCase() === 'b07a0005-0005-1000-8000-00805f9b34fb'));
});

for (const bytes of [[1, 0, 16, 0], [1, 1, 7, 0], [2, 1, 16, 0], [1, 1, 16], [1, 1, 16, 1]]) {
  test(`rejects invalid security proof ${bytes} without allowing business writes`, async () => {
    const f = fixture(), ctx = context(); f.setValue(bytes);
    await f.port.connect('device', ctx);
    await assert.rejects(f.port.ensureSecure('device', ctx), { code: 'ble_security_failed', securityStep: 'proof_validation' });
    await assert.rejects(f.port.write(f.address, Uint8Array.of(5), true, ctx), { code: 'ble_security_required' });
    assert(!f.calls.includes('write'));
  });
}
test('iOS reads the protected characteristic without calling an Android bridge', async () => {
  const f = fixture(), ctx = context(); await f.port.connect('device', ctx);
  await f.port.ensureSecure('device', ctx);
  assert(!f.calls.some(c => Array.isArray(c) && c[0] === 'bond'));
});
for (const errorCode of [302, 404]) {
  test(`missing security endpoint (${errorCode}) requires firmware upgrade without a downgrade`, async () => {
    const f = fixture(), ctx = context(); f.setRead(async () => { throw { errorCode }; });
    await f.port.connect('device', ctx);
    await assert.rejects(f.port.ensureSecure('device', ctx), {
      code: 'ble_security_firmware_required',
      message: 'This device lacks Bluetooth security support. Update its firmware before connecting.',
    });
    await assert.rejects(f.port.write(f.address, Uint8Array.of(5), true, ctx));
    assert(!f.calls.includes('write'));
  });
}
test('a transport read failure is not misreported as unsupported firmware', async () => {
  const f = fixture(), ctx = context(); f.setRead(async () => { throw { errorCode: 401 }; });
  await f.port.connect('device', ctx);
  await assert.rejects(f.port.ensureSecure('device', ctx), { code: 'ble_security_failed' });
  await assert.rejects(f.port.write(f.address, Uint8Array.of(5), true, ctx));
});
test('user refusal retains an actionable pairing error', async () => {
  const f = fixture('android'), ctx = context();
  f.setBond(async () => { throw Object.assign(new Error('private detail'), { code: 'ble_pairing_rejected' }); });
  await f.port.connect('device', ctx);
  await assert.rejects(f.port.ensureSecure('device', ctx), { code: 'ble_pairing_rejected', message: 'Bluetooth pairing did not complete.' });
  assert(!f.calls.some(c => Array.isArray(c) && c[0] === 'read'));
});
for (const cancelledBy of ['caller', 'timeout', 'disconnect']) {
  test(`${cancelledBy} cancels and joins submitted work; late success cannot admit the link`, async () => {
    const f = fixture('ios', cancelledBy === 'timeout' ? 10 : 60_000), controller = new AbortController();
    const ctx = { ...context(), signal: controller.signal }, gate = deferred(), cancellation = deferred();
    f.setRead(() => gate.promise);
    f.manager.cancelTransaction = async () => { cancellation.resolve(); };
    await f.port.connect('device', ctx);
    let settled = false;
    const pending = f.port.ensureSecure('device', ctx).finally(() => { settled = true; });
    const rejected = assert.rejects(pending, { code: cancelledBy === 'timeout' ? 'ble_security_timeout' : 'cancelled' });
    await tick();
    if (cancelledBy === 'caller') controller.abort();
    if (cancelledBy === 'disconnect') f.losses[0](null, null);
    await cancellation.promise; await tick();
    assert.equal(settled, false, 'owner is held until native IO settles');
    gate.resolve({ value: Buffer.from([1, 1, 16, 0]).toString('base64') }); await rejected;
    await assert.rejects(f.port.write(f.address, Uint8Array.of(5), true, context()));
  });
}
test('cancelling Android pairing cancels only its request and joins the native promise', async () => {
  const f = fixture('android'), controller = new AbortController(), gate = deferred();
  const ctx = { ...context(), signal: controller.signal };
  f.setBond(() => gate.promise);
  // Successful cancel completes the native request, just as the handler bridge does.
  const bridge = { ensureBond: () => gate.promise, async cancelBond(id) { f.calls.push(['cancel', id]); gate.resolve(); } };
  const { createSecureBlePlxPort } = loadSource('bleSecurity.ts');
  const port = createSecureBlePlxPort(f.manager, { platform: 'android', bonding: bridge });
  await port.connect('device', ctx);
  const pending = port.ensureSecure('device', ctx); controller.abort();
  await assert.rejects(pending, { code: 'cancelled' });
  assert.equal(f.calls.filter(c => c[0] === 'cancel').length, 1);
  assert(!f.calls.some(c => Array.isArray(c) && c[0] === 'read'));
});
test('reconnect needs a fresh proof and ignores the old connection observer', async () => {
  const f = fixture(), ctx = context(); await f.port.connect('device', ctx);
  await f.port.ensureSecure('device', ctx); const oldLoss = f.losses[0];
  await f.port.disconnect('device', ctx); await f.port.connect('device', ctx);
  await assert.rejects(f.port.write(f.address, Uint8Array.of(5), true, ctx));
  await f.port.ensureSecure('device', ctx); oldLoss(null, null);
  await f.port.write(f.address, Uint8Array.of(5), true, ctx);
  assert.equal(f.calls.filter(c => c[0] === 'read').length, 2);
});
test('only the standard public serial endpoint is readable before security admission', async () => {
  const f = fixture(), ctx = context(); await f.port.connect('device', ctx);
  await f.port.read({ ...f.address, serviceUuid: '180a', characteristicUuid: '2a25' }, ctx);
  await assert.rejects(f.port.read({ ...f.address, characteristicUuid: '2a25' }, ctx));
  await assert.rejects(f.port.read(f.address, ctx));
});
test('the public serial endpoint from generated metadata equals the former hand-written UUIDs', async () => {
  const core = loadSource('core.ts').createGeneratedJsCore();
  let metadata;
  try { metadata = core.codec('protocolMetadata', {}); } finally { core.dispose(); }
  const forms = uuid => [uuid.toLowerCase(), `0000${uuid.toLowerCase()}-0000-1000-8000-00805f9b34fb`];
  assert.deepEqual(forms(metadata.SERVICE_DEVICE_INFO), ['180a', '0000180a-0000-1000-8000-00805f9b34fb']);
  assert.deepEqual(forms(metadata.CHAR_SERIAL_NUMBER), ['2a25', '00002a25-0000-1000-8000-00805f9b34fb']);
  const f = fixture(), ctx = context(); await f.port.connect('device', ctx);
  for (const serviceUuid of ['180a', '180A', '0000180a-0000-1000-8000-00805f9b34fb', '0000180A-0000-1000-8000-00805F9B34FB']) {
    for (const characteristicUuid of ['2a25', '2A25', '00002a25-0000-1000-8000-00805f9b34fb', '00002A25-0000-1000-8000-00805F9B34FB']) {
      await f.port.read({ ...f.address, serviceUuid, characteristicUuid }, ctx);
    }
  }
  await assert.rejects(f.port.read({ ...f.address, serviceUuid: '180a', characteristicUuid: '2a24' }, ctx), { code: 'ble_security_required' });
  await assert.rejects(f.port.read({ ...f.address, serviceUuid: '180f', characteristicUuid: '2a25' }, ctx), { code: 'ble_security_required' });
});
test('missing Android native bridge permits discovery but refuses connection before OS access', async () => {
  const f = fixture(), candidates = [];
  f.manager.startDeviceScan = (_services, _options, callback) => {
    f.calls.push('scan'); callback(null, { id: 'legacy', localName: 'BOTA_DEV' });
  };
  f.manager.stopDeviceScan = () => { f.calls.push('stop-scan'); };
  const port = createSecureBlePlxPort(f.manager, { platform: 'android' });
  const scan = await port.scan(false, value => candidates.push(value), context());
  assert.equal(candidates[0].peripheral_id, 'legacy');
  await scan.remove();
  await assert.rejects(port.connect('device', context()), { code: 'ble_security_unavailable' });
  assert.deepEqual(f.calls, ['scan', 'stop-scan']);
});

for (const platform of ['android', 'ios']) {
  test(platform + ' waits for native disconnect and preserves the observer when the link stays up', async () => {
    const f = fixture(platform), ctx = context(), events = [];
    await f.port.connect('device', ctx);
    await f.port.ensureSecure('device', ctx);
    await f.port.observeDisconnect('device', reason => events.push(reason), ctx);
    f.manager.isDeviceConnected = async () => true;
    await assert.rejects(f.port.disconnect('device', ctx), { code: 'connection_failed' });
    assert.deepEqual(events, []);
    f.losses[0](new Error('link lost after failed disconnect'), null);
    assert.deepEqual(events, ['link lost after failed disconnect']);
    await f.port.connect('device', ctx);
    let checks = 0;
    f.manager.isDeviceConnected = async () => ++checks < 2;
    await f.port.disconnect('device', ctx);
    assert.equal(checks, 2);
  });

  test(platform + ' reports a peripheral reboot, ignores the old callback after reconnection, and disconnects on request', async () => {
    const f = fixture(platform), ctx = context(), events = [];
    await f.port.connect('device', ctx);
    await f.port.ensureSecure('device', ctx);
    await f.port.observeDisconnect('device', reason => events.push(reason), ctx);
    assert.equal(f.losses.length, 1);
    f.losses[0](new Error('peripheral reboot'), null);
    assert.deepEqual(events, ['peripheral reboot']);
    await assert.rejects(f.port.write(f.address, Uint8Array.of(5), true, ctx));
    await f.port.connect('device', ctx);
    await f.port.ensureSecure('device', ctx);
    const subscription = await f.port.observeDisconnect('device', reason => events.push(reason), ctx);
    f.losses[0](new Error('late callback'), null);
    assert.deepEqual(events, ['peripheral reboot']);
    await subscription.remove();
    await f.port.disconnect('device', ctx);
    assert.ok(f.calls.includes('disconnect'));
  });
}

// A BLE manager may acknowledge cancellation before the read itself settles.
for (const platform of ['android', 'ios']) {
  const serial = { peripheralId: 'device', serviceUuid: '180A', characteristicUuid: '2A25' };
  const ctx = () => ({ ...context(), operation: 'Reconnect' });
  for (const order of ['read-first', 'cancel-first', 'cancel-failed', 'parent-abort']) {
    test(platform + ' serial deadline joins one exact read and cancellation: ' + order, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const f = fixture(platform), read = deferred(), cancelled = deferred(), controller = new AbortController();
      const calls = [];
      f.manager.readCharacteristicForDevice = async (_id, _service, _char, tx) => {
        calls.push(['read', tx]); return read.promise;
      };
      f.manager.cancelTransaction = async tx => {
        calls.push(['cancel', tx]);
        if (order === 'cancel-failed') throw new Error('native cancellation failed');
        await cancelled.promise;
      };
      const c = { ...ctx(), signal: controller.signal };
      await f.port.connect('device', c);
      let settled = false;
      const result = f.port.read(serial, c).finally(() => { settled = true; });
      const expected = order === 'cancel-failed' ? 'cleanup_incomplete' : order === 'parent-abort' ? 'cancelled' : 'timeout';
      const checked = assert.rejects(result, { code: expected });
      t.mock.timers.tick(2999); await tick();
      assert.equal(calls.length, 1);
      if (order === 'parent-abort') controller.abort();
      t.mock.timers.tick(1); await tick();
      assert.ok(calls[0][1]);
      assert.deepEqual(calls[1], ['cancel', calls[0][1]]);
      const late = { value: Buffer.from('C8SU2XXWHI').toString('base64') };
      if (order === 'read-first') read.resolve(late);
      else cancelled.resolve();
      await tick();
      assert.equal(settled, false);
      read.resolve(late); cancelled.resolve();
      await checked;
      assert.equal(calls.length, 2);
      await assert.rejects(f.port.read(f.address, ctx()), { code: 'ble_security_required' });
    });
  }

  test(platform + ' failed teardown after serial cancellation blocks further ownership', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(platform);
    let rejectRead;
    f.setRead(() => new Promise((_resolve, reject) => { rejectRead = reject; }));
    f.manager.cancelTransaction = async () => rejectRead(Object.assign(new Error('cancelled'), { errorCode: 2 }));
    f.manager.cancelDeviceConnection = async () => { throw new Error('disconnect failed'); };
    await f.port.connect('device', ctx());
    const failed = assert.rejects(f.port.read(serial, ctx()), { code: 'timeout' });
    t.mock.timers.tick(3000);
    await failed;
    await assert.rejects(f.port.disconnect('device', ctx()), { code: 'cleanup_incomplete' });
  });

  test(platform + ' serial timeout stays scoped to reconnect and supports full UUIDs', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(platform);
    await f.port.connect('device', ctx());
    for (const operation of ['Connect', 'ReadIdentity', 'UpdateFirmware', 'Reconnect']) {
      const pending = deferred();
      f.setRead(() => pending.promise);
      const result = f.port.read({ ...serial, serviceUuid: '0000180a-0000-1000-8000-00805f9b34fb',
        characteristicUuid: '00002a25-0000-1000-8000-00805f9b34fb' }, { ...ctx(), operation });
      t.mock.timers.tick(operation === 'Reconnect' ? 2999 : 6000);
      pending.resolve({ value: 'AQ==' });
      assert.deepEqual(await result, Uint8Array.of(1));
      t.mock.timers.tick(3001);
      assert.ok(!f.calls.includes('cancel-read'));
    }
  });
}
