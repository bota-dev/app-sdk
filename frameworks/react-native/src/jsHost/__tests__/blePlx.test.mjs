import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSource } from './loadSource.mjs';

const { createBlePlxPort } = loadSource('blePlx.ts');
const context = () => ({ operationId: 'owner', operation: 'ReadStatus', requestId: '1',
  cancellationId: 'captured', generation: '9007199254740993', signal: new AbortController().signal });
const address = { peripheralId: 'device', serviceUuid: 'service', characteristicUuid: 'characteristic' };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('GATT discovery refusals are typed for writes and monitor errors without classifying arbitrary failures', async () => {
  for (const [errorCode, code] of [[404, 'characteristic_not_found'], [302, 'service_not_found'], [400, undefined]]) {
    const failure = Object.assign(new Error('native message'), { errorCode });
    const errors = [];
    let cancelled = 0;
    const port = createBlePlxPort({
      async writeCharacteristicWithResponseForDevice() { throw failure; },
      monitorCharacteristicForDevice(_id, _service, _characteristic, listener) {
        listener(failure, null); return { remove() { assert.fail('use awaited cancellation'); } };
      },
      async cancelTransaction() { cancelled++; },
    });
    await assert.rejects(port.write(address, Uint8Array.of(1), true, context()), error =>
      code ? error.code === code : error === failure);
    const subscription = await port.subscribe(address, () => assert.fail('no value'), context(), error => errors.push(error));
    assert.equal(errors.length, 1);
    if (code) assert.equal(errors[0].code, code); else assert.equal(errors[0], failure);
    await subscription.remove(); assert.equal(cancelled, 1);
  }
});

test('synchronous missing monitor has no write evidence and failed cancellation cannot claim non-submission', async () => {
  const failure = Object.assign(new Error('absent'), { errorCode: 404 });
  const controller = new AbortController();
  const port = createBlePlxPort({
    monitorCharacteristicForDevice() { throw failure; },
    async writeCharacteristicWithResponseForDevice() { controller.abort(); throw failure; },
    async cancelTransaction() { throw failure; },
  });
  await assert.rejects(port.subscribe(address, () => {}, context()), error =>
    error.code === 'characteristic_not_found' && error.notSubmitted === undefined);
  await assert.rejects(port.write(address, Uint8Array.of(1), true, { ...context(), signal: controller.signal }), error =>
    error.code === 'cleanup_incomplete' && error.notSubmitted === undefined);
});

test('service inspection uses the captured discovered connection and normalizes OS UUID formats', async () => {
  const device = { id: 'note', mtu: 247, async discoverAllServicesAndCharacteristics() { return this; } };
  let services = [{ uuid: 'B07A0006-0000-1000-8000-00805F9B34FB' }, { uuid: '180A' }];
  let inspect = async () => services;
  const port = createBlePlxPort({
    async connectToDevice() { return device; }, async cancelDeviceConnection() { return device; },
    servicesForDevice(id) { assert.equal(id, 'note'); return inspect(); },
  });
  const ctx = context();
  await assert.rejects(port.hasService('note', '180a', ctx), /no local connection/);
  await port.connect('note', ctx);
  await port.discoverServices('note', ctx);
  assert.equal(await port.hasService('note', 'b07a0006-0000-1000-8000-00805f9b34fb', ctx), true);
  assert.equal(await port.hasService('note', 'B07A0006', ctx), true);
  assert.equal(await port.hasService('note', '0000180a-0000-1000-8000-00805f9b34fb', ctx), true);
  assert.equal(await port.hasService('note', 'ffff', ctx), false);
  services = []; assert.equal(await port.hasService('note', '180a', ctx), false);
  const gate = deferred(); inspect = () => gate.promise;
  const pending = port.hasService('note', '180a', ctx);
  const rejected = assert.rejects(pending, /connection changed/);
  await port.disconnect('note', ctx);
  await port.connect('note', ctx);
  gate.resolve([{ uuid: '180a' }]); await rejected;
  const controller = new AbortController(); controller.abort();
  await assert.rejects(port.hasService('note', '180a', { ...ctx, signal: controller.signal }), { code: 'cancelled' });
  await port.disconnect('note', ctx);
});

test('scan merges Android advertisement and scan-response fields by peripheral ID', async () => {
  let scanListener;
  let scanOptions;
  const manager = {
    startDeviceScan(_uuids, options, listener) { scanOptions = options; scanListener = listener; },
    stopDeviceScan() {},
  };
  const candidates = [];
  const port = createBlePlxPort(manager);
  const scan = await port.scan(false, candidate => candidates.push(candidate), context());

  scanListener(null, {
    id: 'note-1', name: null, localName: null, rssi: -51, mtu: 23,
    manufacturerData: Buffer.from([0x7a, 0xb0, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff,
      1, 2, 0x36, 0x37, 0x4b, 0x50]).toString('base64'),
  });
  scanListener(null, {
    id: 'note-1', name: 'Bota Note', localName: 'Bota Note', rssi: -49, mtu: 23,
    manufacturerData: null,
  });

  assert.deepEqual(scanOptions, { allowDuplicates: true });
  assert.deepEqual(candidates.at(-1), {
    peripheral_id: 'note-1',
    name: 'Bota Note 67KP',
    advertised_address: 'AA:BB:CC:DD:EE:FF',
    rssi: -51,
  });
  assert.deepEqual(port.advertisementMetadata('note-1'), {
    deviceType: 'bota_note', serialSuffix: '67KP',
  });
  await scan.remove();
});

test('scan includes a service-filtered system connection without claiming local ownership', async () => {
  const queries = [], candidates = [];
  let connects = 0;
  const port = createBlePlxPort({
    startDeviceScan() {}, stopDeviceScan() {},
    async connectedDevices(services) {
      queries.push(services);
      return [{ id: 'system-note', name: 'Bota Note', rssi: null, mtu: 23 }];
    },
    async connectToDevice(id) { connects++; return { id }; },
  });
  const scan = await port.scan(false, candidate => candidates.push(candidate), context());
  await tick();
  const { createGeneratedJsCore } = loadSource('core.ts');
  const core = createGeneratedJsCore();
  const metadata = core.codec('protocolMetadata', {});
  core.dispose();
  assert.deepEqual(queries, [[metadata.SERVICE_BOTA_CONTROL]]);
  assert.deepEqual(candidates, [{ peripheral_id: 'system-note', name: 'Bota Note',
    advertised_address: null, rssi: -127 }]);
  await scan.remove();
  const reconnect = await port.scan(false, candidate => candidates.push(candidate), { ...context(), operation: 'Reconnect' });
  await tick();
  assert.equal(candidates.at(-1).systemConnected, true);
  await reconnect.remove();
  assert.equal(connects, 0, 'retrieval alone does not acquire a local connection');
  await assert.rejects(port.discoverServices('system-note', context()), /no local connection/);
  await port.connect('system-note', context());
  assert.equal(connects, 1, 'normal connect still acquires this manager’s connection');
});

test('system retrieval merges with scan observations and cannot erase advertising identity', async () => {
  const system = deferred(), candidates = [];
  let listener;
  const port = createBlePlxPort({
    startDeviceScan(_services, _options, callback) { listener = callback; }, stopDeviceScan() {},
    connectedDevices() { return system.promise; },
  });
  const scan = await port.scan(false, candidate => candidates.push(candidate), context());
  listener(null, { id: 'note', name: 'Bota Note', rssi: -49, mtu: 23,
    manufacturerData: Buffer.from([0x7a, 0xb0, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff,
      1, 2, 0x36, 0x37, 0x4b, 0x50]).toString('base64') });
  system.resolve([{ id: 'note', name: 'Bota Note', rssi: null, mtu: 23 }]);
  await tick();
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].name, 'Bota Note 67KP');
  assert.equal(candidates[0].advertised_address, 'AA:BB:CC:DD:EE:FF');
  await scan.remove();
});

test('late system retrieval cannot deliver candidates into a stopped or aborted scan', async () => {
  for (const abort of [false, true]) {
    const system = deferred(), controller = new AbortController();
    const port = createBlePlxPort({
      startDeviceScan() {}, stopDeviceScan() {}, connectedDevices() { return system.promise; },
    });
    const candidates = [];
    const scan = await port.scan(false, value => candidates.push(value), {
      ...context(), signal: controller.signal,
    });
    let removed = false;
    if (abort) controller.abort();
    const removal = scan.remove().then(() => { removed = true; });
    await tick();
    assert.equal(removed, false, 'retirement joins the submitted system query');
    system.resolve([{ id: 'late', name: 'Bota Note', rssi: null, mtu: 23 }]);
    await tick();
    await removal;
    assert.deepEqual(candidates, []);
    await scan.remove();
  }
});

test('system candidate delivery stops when its exact scan retires during a returned batch', async () => {
  const controller = new AbortController(), candidates = [];
  const port = createBlePlxPort({
    startDeviceScan() {}, stopDeviceScan() {},
    async connectedDevices() {
      return ['selected', 'late'].map(id => ({ id, name: 'Bota Note', rssi: null, mtu: 23 }));
    },
  });
  const scan = await port.scan(false, candidate => {
    candidates.push(candidate.peripheral_id);
    controller.abort();
  }, { ...context(), signal: controller.signal });
  await tick();
  await scan.remove();
  assert.deepEqual(candidates, ['selected']);
});

test('system retrieval failure reaches the scan owner while radio scanning remains removable', async () => {
  const failure = new Error('system query failed'), failures = [];
  let stops = 0;
  const port = createBlePlxPort({
    startDeviceScan() {}, stopDeviceScan() { stops++; },
    async connectedDevices() { throw failure; },
  });
  const scan = await port.scan(false, () => {}, context(), error => failures.push(error));
  await tick();
  assert.deepEqual(failures, [failure]);
  await scan.remove();
  assert.equal(stops, 1);
});

test('unknown and future manufacturer metadata never infer a device model', async () => {
  let scanListener;
  const port = createBlePlxPort({
    startDeviceScan(_uuids, _options, listener) { scanListener = listener; }, stopDeviceScan() {},
  });
  const candidates = [];
  const scan = await port.scan(false, candidate => candidates.push(candidate), context());
  scanListener(null, { id: 'future', name: 'Bota Note FAKE', localName: 'Bota Note FAKE', rssi: -60, mtu: 23,
    manufacturerData: Buffer.from([0x7a, 0xb0, 1, 2, 3, 4, 5, 6, 2, 2, 0x41, 0x42, 0x43, 0x44]).toString('base64') });
  assert.equal(port.advertisementMetadata('future'), undefined);
  assert.equal(candidates[0].name, 'Bota Note FAKE');
  await scan.remove();
});

test('scan and monitor failures reach the exact primitive owner', async () => {
  let scanListener;
  let monitorListener;
  const manager = {
    startDeviceScan(_uuids, _options, listener) { scanListener = listener; }, stopDeviceScan() {},
    cancelTransaction() {},
    monitorCharacteristicForDevice(_id, _service, _characteristic, listener) {
      monitorListener = listener; return { remove() {} };
    },
  };
  const port = createBlePlxPort(manager);
  const failures = [];
  const scan = await port.scan(false, () => assert.fail('failed scan has no candidate'), context(), error => failures.push(error));
  const monitor = await port.subscribe(address, () => assert.fail('failed monitor has no packet'), context(), error => failures.push(error));
  const failedScan = new Error('scan failed');
  const failedMonitor = new Error('monitor failed');
  scanListener(failedScan, null);
  monitorListener(failedMonitor, null);
  assert.deepEqual(failures, [failedScan, failedMonitor]);
  await scan.remove(); await monitor.remove();
  scanListener(new Error('late'), null); monitorListener(new Error('late'), null);
  assert.equal(failures.length, 2);
});

test('failed OS removal remains retryable without restarting the original scan or monitor', async () => {
  let scanStops = 0;
  let monitorStops = 0;
  const port = createBlePlxPort({
    startDeviceScan() {},
    stopDeviceScan() { if (++scanStops === 1) throw new Error('scan uncertain'); },
    monitorCharacteristicForDevice() { return { remove() {} }; },
    cancelTransaction() { if (++monitorStops === 1) throw new Error('monitor uncertain'); },
  });
  const scan = await port.scan(false, () => {}, context());
  const monitor = await port.subscribe(address, () => {}, context());
  await assert.rejects(scan.remove(), error => error.code === 'cleanup_incomplete' && /uncertain/.test(error.cause.message));
  await assert.rejects(monitor.remove(), error => error.code === 'cleanup_incomplete' && /uncertain/.test(error.cause.message));
  await scan.remove(); await monitor.remove();
  await scan.remove(); await monitor.remove();
  assert.equal(scanStops, 2); assert.equal(monitorStops, 2);
});

for (const scenario of ['confirmed', 'active', 'query-failed', 'missing-query', 'android', 'other-connect-error', 'other-cancel-error']) {
  test('pending iOS PLX cancellation requires joined OperationCancelled results and confirmed disconnection: ' + scenario, async () => {
    const { createPlatformBlePlxPort } = loadSource('blePlx.ts');
    const controller = new AbortController(), connection = deferred(), released = deferred();
    const failure = code => Object.assign(new Error('OS error'), { errorCode: code });
    const probes = [];
    let connects = 0;
    const manager = {
      async connectToDevice(id) { return ++connects === 1 ? connection.promise : { id }; },
      async cancelDeviceConnection() {
        await released.promise;
        throw failure(scenario === 'other-cancel-error' ? 201 : 2);
      },
      ...(scenario === 'missing-query' ? {} : { async isDeviceConnected(id) {
        probes.push(id);
        if (scenario === 'query-failed') throw failure(205);
        return scenario === 'active';
      } }),
    };
    const port = createPlatformBlePlxPort(manager, scenario === 'android' ? 'android' : 'ios');
    const attempt = port.connect('peer', { ...context(), signal: controller.signal });
    controller.abort();
    connection.reject(failure(scenario === 'other-connect-error' ? 205 : 2));
    released.resolve();
    if (scenario === 'confirmed') {
      await assert.rejects(attempt, { code: 'cancelled', errorCode: 2 });
      assert.deepEqual(probes, ['peer']);
      await port.connect('peer', context());
      assert.equal(connects, 2);
    } else {
      await assert.rejects(attempt, { code: 'cleanup_incomplete' });
      await assert.rejects(port.connect('peer', context()), { code: 'cleanup_incomplete' });
      assert.equal(connects, 1);
    }
  });
}

test('a late native success cannot become a confirmed pending iOS cancellation', async () => {
  const { createPlatformBlePlxPort } = loadSource('blePlx.ts');
  const controller = new AbortController(), connection = deferred(), cancelled = deferred();
  let cancels = 0, probes = 0;
  const port = createPlatformBlePlxPort({
    connectToDevice() { return connection.promise; },
    async cancelDeviceConnection(id) {
      if (++cancels > 1) return { id };
      cancelled.resolve();
      throw Object.assign(new Error('OperationCancelled'), { errorCode: 2 });
    },
    async isDeviceConnected() { probes++; return false; },
  }, 'ios');
  const attempt = port.connect('peer', { ...context(), signal: controller.signal });
  controller.abort();
  await cancelled.promise;
  connection.resolve({ id: 'peer' });
  await assert.rejects(attempt, { code: 'cleanup_incomplete' });
  assert.equal(cancels, 2, 'the late connection needs its own cancellation');
  assert.equal(probes, 0);
  await assert.rejects(port.connect('peer', context()), { code: 'cleanup_incomplete' });
});

test('a stalled iOS disconnection query fails closed and a late result cannot unlock the ID', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createPlatformBlePlxPort } = loadSource('blePlx.ts');
  const controller = new AbortController(), connection = deferred(), entered = deferred(), query = deferred();
  const failure = Object.assign(new Error('OperationCancelled'), { errorCode: 2 });
  const port = createPlatformBlePlxPort({
    connectToDevice() { return connection.promise; },
    async cancelDeviceConnection() { connection.reject(failure); throw failure; },
    async isDeviceConnected() { entered.resolve(); return query.promise; },
  }, 'ios');
  const attempt = port.connect('peer', { ...context(), signal: controller.signal });
  controller.abort();
  await entered.promise;
  t.mock.timers.tick(1000);
  await assert.rejects(attempt, { code: 'cleanup_incomplete' });
  query.resolve(false);
  await assert.rejects(port.connect('peer', context()), { code: 'cleanup_incomplete' });
});

test('cancelled connect joins its original cancellation and late connection cleanup in order', async () => {
  const connection = deferred(), originalCancellation = deferred(), lateCancellation = deferred();
  const controller = new AbortController();
  const ctx = { ...context(), signal: controller.signal };
  let cancellations = 0, settled = false;
  const port = createBlePlxPort({
    connectToDevice() { return connection.promise; },
    cancelDeviceConnection(id) {
      assert.equal(id, 'device');
      return ++cancellations === 1 ? originalCancellation.promise : lateCancellation.promise;
    },
  });
  const connecting = port.connect('device', ctx);
  const rejected = assert.rejects(connecting, { code: 'cancelled' }).then(() => { settled = true; });
  controller.abort();
  await tick();
  assert.equal(settled, false);
  assert.equal(cancellations, 1);
  originalCancellation.resolve({ id: 'device' });
  await tick();
  assert.equal(settled, false);
  assert.equal(cancellations, 1);
  connection.resolve({ id: 'device' });
  await tick();
  assert.equal(settled, false);
  assert.equal(cancellations, 2);
  lateCancellation.resolve({ id: 'device' });
  await rejected;
});

test('cancellation acknowledged after connect settlement needs no second disconnect', async () => {
  const connection = deferred(), cancellation = deferred();
  const controller = new AbortController();
  let cancellations = 0, settled = false;
  const port = createBlePlxPort({ connectToDevice() { return connection.promise; },
    cancelDeviceConnection() {
      if (++cancellations !== 1) throw new Error('Device already disconnected');
      return cancellation.promise;
    } });
  const connecting = port.connect('device', { ...context(), signal: controller.signal });
  const rejected = assert.rejects(connecting, { code: 'cancelled' }).then(() => { settled = true; });
  controller.abort(); connection.resolve({ id: 'device' });
  await tick();
  assert.equal(settled, false);
  cancellation.resolve({ id: 'device' });
  await rejected;
  assert.equal(cancellations, 1);
});

test('rejected connect still joins its abort-time cancellation before primitive settlement', async () => {
  const connection = deferred(), cancellation = deferred();
  const controller = new AbortController();
  let settled = false, cancellations = 0;
  const port = createBlePlxPort({ connectToDevice() { return connection.promise; },
    cancelDeviceConnection() { cancellations++; return cancellation.promise; } });
  const connecting = port.connect('device', { ...context(), signal: controller.signal });
  const rejected = assert.rejects(connecting).then(() => { settled = true; });
  controller.abort(); connection.reject(new Error('Connection cancelled'));
  await tick();
  assert.equal(settled, false);
  cancellation.resolve({ id: 'device' });
  await rejected;
  assert.equal(cancellations, 1);
});

test('a throwing abort-time cancellation is joined and preserves the exact target for final disconnect', async () => {
  const connection = deferred();
  const controller = new AbortController();
  const failure = new Error('Cancellation uncertainty');
  let cancellations = 0;
  const port = createBlePlxPort({ connectToDevice() { return connection.promise; },
    cancelDeviceConnection(id) {
      assert.equal(id, 'device');
      if (++cancellations === 1) throw failure;
      return Promise.resolve({ id });
    } });
  const connecting = port.connect('device', { ...context(), signal: controller.signal });
  const rejected = assert.rejects(connecting, error => error.code === 'cleanup_incomplete' && error.cause === failure);
  controller.abort(); connection.reject(new Error('Connect cancelled'));
  await rejected;
  await port.disconnect('device', context());
  assert.equal(cancellations, 2);
});

test('ordinary abort retains its original cleanup failure even when a late connection is cancelled', async () => {
  const connection = deferred(), controller = new AbortController(), failure = Error('Cancellation failed');
  let cancels = 0;
  const port = createBlePlxPort({
    connectToDevice() { return connection.promise; },
    async cancelDeviceConnection(id) { if (++cancels === 1) throw failure; return { id }; },
  });
  const original = port.connect('device', { ...context(), signal: controller.signal }).catch(error => error);
  controller.abort(); await tick();
  connection.resolve({ id: 'device' });
  const error = await original;
  assert.equal(error.code, 'cleanup_incomplete');
  assert.equal(error.cause, failure);
  await port.disconnect('device', context());
  assert.equal(cancels, 3);
});

test('failed late connection cleanup retains its target and surfaces cleanup uncertainty', async () => {
  const connection = deferred();
  const controller = new AbortController();
  const failure = new Error('Late disconnect uncertainty');
  let cancellations = 0;
  const port = createBlePlxPort({ connectToDevice() { return connection.promise; },
    cancelDeviceConnection(id) {
      assert.equal(id, 'device');
      if (++cancellations === 2) return Promise.reject(failure);
      return Promise.resolve({ id });
    } });
  const connecting = port.connect('device', { ...context(), signal: controller.signal });
  const rejected = assert.rejects(connecting, error => error.code === 'cleanup_incomplete' && error.cause === failure);
  controller.abort(); connection.resolve({ id: 'device' });
  await rejected;
  await port.disconnect('device', context());
  assert.equal(cancellations, 3);
});

test('throwing transaction cancellation cannot escape abort or settle before the submitted read', async () => {
  const read = deferred();
  const controller = new AbortController();
  const failure = new Error('Transaction cancellation uncertainty');
  let settled = false;
  const port = createBlePlxPort({ readCharacteristicForDevice() { return read.promise; },
    cancelTransaction() { throw failure; } });
  const reading = port.read(address, { ...context(), signal: controller.signal });
  const rejected = assert.rejects(reading, error => error.code === 'cleanup_incomplete' && error.cause === failure)
    .then(() => { settled = true; });
  controller.abort();
  await tick();
  assert.equal(settled, false);
  read.resolve({ value: 'AQ==' });
  await rejected;
});

test('a submitted read joins asynchronous transaction cancellation before returning', async () => {
  const read = deferred(), cancellation = deferred();
  const controller = new AbortController();
  let settled = false;
  const port = createBlePlxPort({ readCharacteristicForDevice() { return read.promise; },
    cancelTransaction() { return cancellation.promise; } });
  const reading = port.read(address, { ...context(), signal: controller.signal });
  const rejected = assert.rejects(reading, { code: 'cancelled' }).then(() => { settled = true; });
  controller.abort(); read.resolve({ value: 'AQ==' });
  await tick();
  assert.equal(settled, false);
  cancellation.resolve();
  await rejected;
});

test('a rejected asynchronous transaction cancellation reports cleanup uncertainty after read settlement', async () => {
  const read = deferred(), cancellation = deferred();
  const controller = new AbortController();
  const failure = new Error('Async transaction cancellation uncertainty');
  const port = createBlePlxPort({ readCharacteristicForDevice() { return read.promise; },
    cancelTransaction() { return cancellation.promise; } });
  const reading = port.read(address, { ...context(), signal: controller.signal });
  const rejected = assert.rejects(reading, error => error.code === 'cleanup_incomplete' && error.cause === failure);
  controller.abort(); cancellation.reject(failure);
  await tick();
  read.reject(new Error('Read cancelled'));
  await rejected;
});

test('scan abort joins actual startup and stop and blocks a replacement scan until both settle', async () => {
  const startup = deferred(), stopping = deferred();
  const controller = new AbortController();
  let starts = 0, stops = 0, settled = false;
  const port = createBlePlxPort({ startDeviceScan() { starts++; return startup.promise; },
    stopDeviceScan() { stops++; return stopping.promise; } });
  const scanning = port.scan(false, () => {}, { ...context(), signal: controller.signal });
  const rejected = assert.rejects(scanning, { code: 'cancelled' }).then(() => { settled = true; });
  await tick();
  assert.equal(starts, 1);
  controller.abort();
  await tick();
  assert.equal(stops, 0);
  assert.equal(settled, false);
  await assert.rejects(port.scan(false, () => {}, context()));
  startup.resolve();
  await tick();
  assert.equal(stops, 1);
  assert.equal(settled, false);
  await assert.rejects(port.scan(false, () => {}, context()));
  stopping.resolve();
  await rejected;
  const replacement = await port.scan(false, () => {}, context());
  await replacement.remove();
});

test('monitor removal joins the public transaction cancellation once and suppresses late packets', async () => {
  const cancellation = deferred();
  const controller = new AbortController();
  let notify, cancellations = 0, settled = false;
  const port = createBlePlxPort({ monitorCharacteristicForDevice(_id, _service, _characteristic, callback) {
    notify = callback; return { remove() {} };
  }, cancelTransaction() { cancellations++; return cancellation.promise; } });
  const subscription = await port.subscribe(address, () => assert.fail('Late packet'),
    { ...context(), signal: controller.signal });
  controller.abort();
  const removal = subscription.remove().then(() => { settled = true; });
  await tick();
  assert.equal(settled, false);
  assert.equal(cancellations, 1);
  notify(null, { value: 'AQ==' });
  cancellation.resolve();
  await removal;
  await subscription.remove();
  assert.equal(cancellations, 1);
});

test('failed scan startup retains its owner until the actual OS stop acknowledges cleanup', async () => {
  const startup = deferred(), stopping = deferred();
  const failure = new Error('Scan startup failed');
  let settled = false, stops = 0;
  const port = createBlePlxPort({ startDeviceScan() { return startup.promise; },
    stopDeviceScan() { stops++; return stopping.promise; } });
  const scanning = port.scan(false, () => {}, context());
  const rejected = assert.rejects(scanning, error => error === failure).then(() => { settled = true; });
  startup.reject(failure);
  await tick();
  assert.equal(stops, 1);
  assert.equal(settled, false);
  await assert.rejects(port.scan(false, () => {}, context()));
  stopping.resolve();
  await rejected;
});

test('failed asynchronous scan stop is retained, reported and retryable without escaping the abort observer', async () => {
  const stopping = deferred();
  const controller = new AbortController();
  const failure = new Error('Scan stop uncertainty');
  const reported = [];
  let stops = 0;
  const port = createBlePlxPort({ async startDeviceScan() {},
    stopDeviceScan() { return ++stops === 1 ? stopping.promise : Promise.resolve(); } });
  const subscription = await port.scan(false, () => {}, { ...context(), signal: controller.signal }, error => {
    reported.push(error); throw new Error('Application observer failed');
  });
  controller.abort();
  const removal = subscription.remove();
  assert.equal(subscription.remove(), removal);
  const rejected = assert.rejects(removal, error => error.code === 'cleanup_incomplete' && error.cause === failure);
  await tick();
  assert.equal(stops, 1);
  stopping.reject(failure);
  await rejected;
  await tick();
  assert.equal(reported.length, 1);
  assert.equal(reported[0].code, 'cleanup_incomplete');
  await assert.rejects(port.scan(false, () => {}, context()));
  await subscription.remove();
  const replacement = await port.scan(false, () => {}, context());
  await replacement.remove();
  assert.equal(stops, 3);
});

test('a retired disconnect observer cannot clear a replacement using the same OS ID', async () => {
  const observers = [], oldReports = [], newReports = [];
  let connections = 0, discoveries = 0, removals = 0, current;
  const peripheral = mtu => ({ id: 'device', name: null, rssi: -50, mtu,
    async discoverAllServicesAndCharacteristics() { discoveries++; return peripheral(mtu); } });
  const port = createBlePlxPort({
    async connectToDevice() { return current = peripheral(++connections === 1 ? 247 : 185); },
    async requestMTUForDevice(id) { assert.equal(id, 'device'); return current; },
    onDeviceDisconnected(id, callback) {
      assert.equal(id, 'device'); observers.push(callback);
      return { remove() { removals++; } };
    },
  });
  await port.connect('device', context());
  const oldObserver = await port.observeDisconnect('device', error => oldReports.push(error), context());
  await port.discoverServices('device', context());
  await port.connect('device', context());
  await port.discoverServices('device', context());
  const newObserver = await port.observeDisconnect('device', error => newReports.push(error), context());
  observers[0](new Error('Old physical link'), peripheral(247));
  assert.deepEqual(oldReports, []);
  assert.equal(await port.getMtu('device', context()), 185);
  await port.discoverServices('device', context());
  assert.equal(discoveries, 3);
  assert.equal(await port.getMtu('device', context()), 185);
  // Discovery returns a new object while the physical connection is unchanged.
  observers[1](new Error('Current physical link'), null);
  assert.deepEqual(newReports, ['Current physical link']);
  await assert.rejects(port.getMtu('device', context()), /no local connection/);
  await assert.rejects(port.discoverServices('device', context()), /no local connection/);
  await oldObserver.remove(); await newObserver.remove();
  assert.equal(removals, 2);
});

test('radio-loss disconnect probes respect replacement generations and unverified links', async () => {
  const ctx = context(), callbacks = [], reports = [], probe = deferred();
  let power, readLink = () => probe.promise;
  const port = createBlePlxPort({
    onStateChange(callback) { power = callback; return { remove() {} }; },
    onDeviceDisconnected(_id, callback) { callbacks.push(callback); return { remove() {} }; },
    async connectToDevice(id) { return { id, mtu: 247 }; }, isDeviceConnected: () => readLink(),
  });
  const radio = await port.observeBluetoothState(() => {}, ctx);
  const links = [];
  const connect = async label => {
    await port.connect('one-mac', ctx);
    links.push(await port.observeDisconnect('one-mac', () => reports.push(label), ctx));
  };
  try {
    await connect('first'); power('PoweredOff'); power('PoweredOn');
    await connect('second');
    callbacks[1](null, null); await tick();
    power('PoweredOff'); power('PoweredOn'); await connect('third');
    probe.resolve(false); await tick();
    assert.deepEqual(reports, ['first', 'second'], 'late probe cannot retire a newer generation');
    readLink = async () => false; callbacks[2](null, null); await tick();
    assert.deepEqual(reports, ['first', 'second', 'third']);
    await connect('fourth');
    readLink = async () => { throw Error('OS link status unavailable'); };
    callbacks[3](null, null); await tick();
    assert.deepEqual(reports, ['first', 'second', 'third', 'fourth']);
  } finally { for (const link of links) await link.remove(); await radio.remove(); }
});

test('pending connect cannot cross a radio power cycle or resurrect the old peripheral', async () => {
  const old = deferred(), cancellations = [];
  let power;
  const port = createBlePlxPort({
    onStateChange(listener) { power = listener; return { remove() {} }; },
    connectToDevice() { return old.promise; },
    async cancelDeviceConnection(id) { cancellations.push(id); },
  });
  const radio = await port.observeBluetoothState(() => {}, context());
  try {
    const outcome = port.connect('same-mac', context()).catch(error => error);
    power('PoweredOff'); power('PoweredOn');
    await tick();
    old.resolve({ id: 'same-mac', mtu: 185 });
    assert.equal((await outcome)?.code, 'connection_failed');
    await assert.rejects(port.discoverServices('same-mac', context()), /no local connection/);
    assert.ok(cancellations.length > 0, 'the pending OS connection was cancelled');
  } finally { await radio.remove(); }
});

for (const abortOld of [false, true]) {
  const scenario = abortOld ? 'aborted' : 'unaborted';
  test(`a retired ${scenario} connect cannot cancel or replace the new link for the same MAC`, async () => {
    const old = deferred(), nativeCancellation = deferred(), controller = new AbortController();
    let power, calls = 0, cancels = 0, discoveries = 0;
    const latest = { id: 'same-mac', async discoverAllServicesAndCharacteristics() { discoveries++; return this; } };
    const port = createBlePlxPort({
      onStateChange(listener) { power = listener; return { remove() {} }; },
      connectToDevice() { return ++calls === 1 ? old.promise : Promise.resolve(latest); },
      cancelDeviceConnection() { cancels++; return nativeCancellation.promise; },
    });
    const radio = await port.observeBluetoothState(() => {}, context());
    try {
      const oldOutcome = port.connect(latest.id, { ...context(), signal: controller.signal }).catch(error => error);
      power('PoweredOff'); power('PoweredOn');
      const replacement = port.connect(latest.id, context());
      await tick();
      assert.equal(calls, 1, 'the new connect waits for the old ID-addressed native cancel');
      nativeCancellation.resolve(latest);
      await replacement;
      if (abortOld) controller.abort();
      old.resolve({ id: latest.id, async discoverAllServicesAndCharacteristics() { assert.fail('stale peripheral'); } });
      assert.equal((await oldOutcome)?.code, abortOld ? 'cancelled' : 'connection_failed');
      await port.discoverServices(latest.id, context());
      assert.equal(discoveries, 1);
      assert.equal(cancels, 1, 'no ID-addressed cancel was issued against the replacement');
    } finally { nativeCancellation.resolve(latest); await radio.remove(); }
  });
}

test('failed cancellation keeps a retired pending connection as the owner until it settles', async () => {
  const old = deferred(), cancellation = deferred();
  let power, calls = 0, cancels = 0;
  const device = { id: 'same-mac', async discoverAllServicesAndCharacteristics() { return this; } };
  const port = createBlePlxPort({
    onStateChange(fn) { power = fn; return { remove() {} }; },
    connectToDevice() { return ++calls === 1 ? old.promise : Promise.resolve(device); },
    cancelDeviceConnection() { return ++cancels === 1 ? cancellation.promise : Promise.resolve(device); },
  });
  const radio = await port.observeBluetoothState(() => {}, context());
  try {
    const original = port.connect(device.id, context()).catch(error => error);
    power('PoweredOff'); power('PoweredOn');
    const reconnect = port.connect(device.id, context()).catch(error => error);
    cancellation.reject(Error('OS cancellation failed'));
    assert.equal((await reconnect)?.code, 'operation_in_progress');
    assert.equal(calls, 1);
    await assert.rejects(port.connect(device.id, context()), { code: 'operation_in_progress' });
    old.resolve(device);
    assert.equal((await original)?.code, 'connection_failed');
    assert.equal(cancels, 2, 'the old native success was cleaned up by its owner');
    await port.connect(device.id, context());
    await port.discoverServices(device.id, context());
    assert.equal(calls, 2);
  } finally { await radio.remove(); }
});

test('a removed radio observer cannot retain an off state across a missed power-on', async () => {
  let power, connects = 0;
  const port = createBlePlxPort({
    onStateChange(fn) { power = fn; return { remove() {} }; }, async state() { return 'PoweredOn'; },
    async connectToDevice(id) { connects++; return { id }; },
  });
  const first = await port.observeBluetoothState(() => {}, context());
  power('PoweredOff'); await first.remove();
  const next = await port.observeBluetoothState(() => {}, context());
  try {
    assert.equal(await port.readBluetoothState(context()), 'PoweredOn');
    await port.connect('same-mac', context());
    assert.equal(connects, 1);
  } finally { await next.remove(); }
});

test('a delayed native disconnect after explicit release verifies the replacement', async () => {
  const reports = [], listeners = [];
  let live = true;
  const port = createBlePlxPort({
    async connectToDevice(id) { live = true; return { id }; },
    async cancelDeviceConnection(id) { live = false; return { id }; }, async isDeviceConnected() { return live; },
    onDeviceDisconnected(_id, fn) { listeners.push(fn); return { remove() {} }; },
  });
  await port.connect('same-mac', context());
  const first = await port.observeDisconnect('same-mac', () => reports.push('original'), context());
  await port.disconnect('same-mac', context());
  await port.connect('same-mac', context());
  const next = await port.observeDisconnect('same-mac', () => reports.push('replacement'), context());
  try {
    listeners[1](null, null); await tick();
    assert.deepEqual(reports, []);
    live = false; listeners[1](null, null); await tick();
    assert.deepEqual(reports, ['replacement']);
  } finally { await first.remove(); await next.remove(); }
});

test('native disconnect before power-off verifies a delayed ID-only event against the replacement', async () => {
  const listeners = [], reports = [];
  let power, live = true, probes = 0;
  const device = { id: 'same-mac', async discoverAllServicesAndCharacteristics() { return this; } };
  const port = createBlePlxPort({
    onStateChange(fn) { power = fn; return { remove() {} }; },
    onDeviceDisconnected(_id, fn) { listeners.push(fn); return { remove() {} }; },
    async connectToDevice() { return device; },
    async isDeviceConnected() { probes++; return live; },
  });
  const radio = await port.observeBluetoothState(() => {}, context());
  const observers = [];
  try {
    await port.connect(device.id, context());
    observers.push(await port.observeDisconnect(device.id, () => reports.push('original'), context()));
    listeners[0](null, device);
    power('PoweredOff'); power('PoweredOn');
    await port.connect(device.id, context());
    observers.push(await port.observeDisconnect(device.id, () => reports.push('replacement'), context()));
    listeners[1](null, device); await tick();
    assert.deepEqual(reports, ['original']);
    await port.discoverServices(device.id, context());
    live = false;
    listeners[1](null, device); await tick();
    assert.deepEqual(reports, ['original', 'replacement']);
    assert.equal(probes, 2);
    await assert.rejects(port.discoverServices(device.id, context()), /no local connection/);
  } finally { for (const observer of observers) await observer.remove(); await radio.remove(); }
});

test('power loss during discovery cannot adopt a late result or install a missing disconnect observer', async () => {
  const ctx = context(), discovery = deferred(); let power;
  const device = { id: 'one-mac', mtu: 247, discoverAllServicesAndCharacteristics: () => discovery.promise };
  const port = createBlePlxPort({
    onStateChange(callback) { power = callback; return { remove() {} }; },
    async connectToDevice() { return device; },
    onDeviceDisconnected() { assert.fail('the powered-off link has already retired'); },
  });
  const radio = await port.observeBluetoothState(() => {}, ctx);
  try {
    await port.connect(device.id, ctx);
    const discovering = port.discoverServices(device.id, ctx);
    power('PoweredOff'); power('PoweredOn'); discovery.resolve(device);
    await assert.rejects(discovering, { code: 'connection_failed' });
    await assert.rejects(port.observeDisconnect(device.id, () => {}, ctx), /no local connection/);
  } finally { await radio.remove(); }
});

test('a failed GATT write retires only its OS-confirmed lost link before the error returns', async () => {
  const ctx = context(), reports = [], callbacks = [];
  const sameAddress = { ...address, peripheralId: 'one-mac' };
  let readLink = async () => false, state = 'PoweredOn', code = 201;
  const port = createBlePlxPort({
    async connectToDevice(id) { return { id, mtu: 247 }; },
    onDeviceDisconnected(_id, callback) { callbacks.push(callback); return { remove() {} }; },
    async writeCharacteristicWithResponseForDevice() { throw Object.assign(new Error('GATT failed'), { errorCode: code }); },
    isDeviceConnected: () => readLink(), state: async () => state,
  });
  const links = [];
  const connect = async label => {
    await port.connect('one-mac', ctx);
    links.push(await port.observeDisconnect('one-mac', () => reports.push(label), ctx));
  };
  const rejectedWrite = () => assert.rejects(port.write(sameAddress, Uint8Array.of(0), true, ctx), { errorCode: code });
  try {
    await connect('first'); await rejectedWrite();
    assert.deepEqual(reports, ['first']);
    await connect('second'); readLink = async () => true; callbacks[1](null, null); await tick();
    code = 205; await rejectedWrite();
    assert.deepEqual(reports, ['first'], 'live link keeps its cleanup fence');
    readLink = async () => { throw Error('status unknown'); }; await rejectedWrite();
    assert.deepEqual(reports, ['first'], 'an unconfirmed write failure cannot prove loss');
    const proof = deferred(); readLink = () => proof.promise;
    const pending = rejectedWrite(); await tick(); await connect('third'); proof.resolve(false); await pending;
    assert.deepEqual(reports, ['first'], 'late OS read cannot retire the new generation');
    code = 102; state = 'PoweredOff'; readLink = async () => { throw Error('radio unavailable'); };
    await rejectedWrite();
    assert.deepEqual(reports, ['first', 'third']);
  } finally { for (const link of links) await link.remove(); }
});

test('an early Android monitor error is delivered after OS-confirmed loss of its GATT generation', async () => {
  const ctx = context(), events = [], proof = deferred(); let monitor;
  const port = createBlePlxPort({
    async connectToDevice(id) { return { id, mtu: 247 }; },
    onDeviceDisconnected() { return { remove() {} }; },
    monitorCharacteristicForDevice(_id, _service, _char, callback) { monitor = callback; },
    isDeviceConnected: () => proof.promise, async cancelTransaction() {},
  });
  await port.connect(address.peripheralId, ctx);
  const link = await port.observeDisconnect(address.peripheralId, () => events.push('lost'), ctx);
  const sub = await port.subscribe(address, () => {}, ctx, error => events.push(error.errorCode));
  try {
    monitor(Object.assign(new Error('disconnected'), { errorCode: 201 }), null);
    assert.deepEqual(events, []);
    proof.resolve(false); await tick();
    assert.deepEqual(events, ['lost', 201]);
  } finally { await sub.remove(); await link.remove(); }
});

test('the real generated BLE policy requests canonical MTU and observes negotiation instead of cached 23', async () => {
  let requested, observations = 0, freshDiscoveries = 0;
  const fresh = { id: 'device', mtu: 512, async discoverAllServicesAndCharacteristics() {
    freshDiscoveries++; return fresh;
  } };
  const port = createBlePlxPort({
    async connectToDevice(id, options) { assert.equal(id, 'device'); requested = options.requestMTU; return { id, mtu: 23 }; },
    async requestMTUForDevice(id) {
      assert.equal(id, 'device');
      return ++observations === 1 ? { id: 'device', mtu: 23 } : fresh;
    },
  });
  await port.connect('device', context());
  assert.equal(requested, 512);
  assert.equal(await port.getMtu('device', context()), 512);
  assert.equal(observations, 2);
  await port.discoverServices('device', context());
  assert.equal(freshDiscoveries, 1);
});

test('MTU observation refuses a foreign peripheral before changing the captured connection', async () => {
  const port = createBlePlxPort({ async connectToDevice() { return { id: 'device', mtu: 23 }; },
    async requestMTUForDevice() { return { id: 'other', mtu: 512 }; } });
  await port.connect('device', context());
  await assert.rejects(port.getMtu('device', context()), { code: 'identity_mismatch' });
});

test('Android MTU observation uses the connected request result rather than the scan cache', async () => {
  let requests = 0;
  const port = createBlePlxPort({
    async connectToDevice() { return { id: 'device', mtu: 512 }; },
    async devices() { return [{ id: 'device', mtu: null }]; },
    async requestMTUForDevice(id, mtu, transactionId) {
      assert.equal(id, 'device');
      assert.equal(mtu, 512);
      assert.match(transactionId, /^bota:/);
      requests++;
      return { id, mtu: 512 };
    },
  });
  await port.connect('device', context());
  assert.equal(await port.getMtu('device', context()), 512);
  assert.equal(requests, 1);
});

test('a captured MTU observation cannot replace the same-ID connection after its physical generation changes', async () => {
  const observation = deferred();
  let connections = 0, observations = 0;
  const port = createBlePlxPort({ async connectToDevice() { return { id: 'device', mtu: ++connections === 1 ? 23 : 512 }; },
    async requestMTUForDevice() { return ++observations === 1 ? observation.promise : { id: 'device', mtu: 512 }; } });
  await port.connect('device', context());
  const pending = port.getMtu('device', context());
  const rejected = assert.rejects(pending, { code: 'identity_mismatch' });
  await port.connect('device', context());
  observation.resolve({ id: 'device', mtu: 247 });
  await rejected;
  assert.equal(await port.getMtu('device', context()), 512);
});

test('cancellation joins the already submitted MTU observation and performs no retry', async () => {
  const observation = deferred(), cancellation = deferred();
  const controller = new AbortController();
  let observations = 0, cancellations = 0, settled = false;
  const port = createBlePlxPort({ async connectToDevice() { return { id: 'device', mtu: 23 }; },
    requestMTUForDevice(_id, _mtu, transactionId) {
      assert.match(transactionId, /^bota:/); observations++; return observation.promise;
    },
    cancelTransaction(transactionId) {
      assert.match(transactionId, /^bota:/); cancellations++; return cancellation.promise;
    } });
  await port.connect('device', context());
  const pending = port.getMtu('device', { ...context(), signal: controller.signal });
  const rejected = assert.rejects(pending, { code: 'cancelled' }).then(() => { settled = true; });
  controller.abort();
  await tick();
  assert.equal(settled, false);
  observation.resolve({ id: 'device', mtu: 23 });
  await tick();
  assert.equal(settled, false);
  assert.equal(cancellations, 1);
  cancellation.resolve();
  await rejected;
  assert.equal(observations, 1);
});

test('abort during the Rust-declared MTU observation pause clears its timer without another OS call', async () => {
  const controller = new AbortController();
  let observations = 0;
  const port = createBlePlxPort({ async connectToDevice() { return { id: 'device', mtu: 23 }; },
    async requestMTUForDevice() { observations++; return { id: 'device', mtu: 23 }; } });
  await port.connect('device', context());
  const pending = port.getMtu('device', { ...context(), signal: controller.signal });
  const rejected = assert.rejects(pending, { code: 'cancelled' });
  await tick();
  controller.abort();
  await rejected;
  assert.equal(observations, 1);
});

test('MTU observations stop at the shared ten-attempt limit and return the last actual capacity', { timeout: 5000 }, async () => {
  let observations = 0;
  const port = createBlePlxPort({ async connectToDevice() { return { id: 'device', mtu: 512 }; },
    async requestMTUForDevice() { observations++; return { id: 'device', mtu: 23 }; } });
  await port.connect('device', context());
  assert.equal(await port.getMtu('device', context()), 23);
  assert.equal(observations, 10);
});

test('generic OS state observation joins removal and state reads without hidden emit-current jobs', async () => {
  const controller = new AbortController();
  const state = deferred(), removal = deferred();
  let callback, removals = 0, removed = false;
  const values = [];
  const port = createBlePlxPort({ state() { return state.promise; },
    onStateChange(onState, emitCurrent) {
      assert.equal(emitCurrent, false); callback = onState;
      return { remove() { removals++; return removal.promise; } };
    } });
  const ctx = { ...context(), signal: controller.signal };
  const subscription = await port.observeBluetoothState(value => values.push(value), ctx);
  callback('PoweredOff'); assert.deepEqual(values, ['PoweredOff']);
  const reading = port.readBluetoothState(ctx);
  const rejected = assert.rejects(reading, { code: 'cancelled' });
  controller.abort();
  const disposing = subscription.remove().then(() => { removed = true; });
  await tick();
  callback('PoweredOn'); assert.deepEqual(values, ['PoweredOff']);
  assert.equal(removed, false);
  state.resolve('PoweredOn'); await rejected;
  removal.resolve(); await disposing;
  assert.equal(removals, 1);
});

test('iOS cold lookup requires the exact stored ID and control service, with no duplicate lookup on fallback', async () => {
  const { createPlatformBlePlxPort } = loadSource('blePlx.ts');
  const { createGeneratedJsCore } = loadSource('core.ts');
  const core = createGeneratedJsCore();
  const service = core.codec('protocolMetadata', {}).SERVICE_BOTA_CONTROL;
  core.dispose();
  const queries = [];
  const manager = {
    async connectedDevices(services) { queries.push(services); return [{ id: 'retained', name: 'Bota Note XWHI' }]; },
    startDeviceScan() {}, stopDeviceScan() {},
  };
  const ios = createPlatformBlePlxPort(manager, 'ios');
  assert.equal(await ios.isSystemConnected('different'), false);
  assert.equal(await ios.isSystemConnected('retained'), true);
  const scan = await ios.scan(false, () => assert.fail(), { ...context(), systemLookupAttempted: true });
  await scan.remove();
  assert.deepEqual(queries, [[service], [service]]);
  assert.equal(createPlatformBlePlxPort(manager, 'android').isSystemConnected, undefined);
});

test('firmware logs require a response write and Notify, active diagnostics still require Indicate', async () => {
  const device = {
    id: 'note',
    mtu: 247,
    async discoverAllServicesAndCharacteristics() {
      return this;
    },
  };
  const write = { uuid: 'control', isWritableWithResponse: true };
  const data = { uuid: 'data', isNotifiable: true, isIndicatable: false };
  const port = createBlePlxPort({
    async connectToDevice() {
      return device;
    },
    async cancelDeviceConnection() {
      return device;
    },
    async servicesForDevice() {
      return [{ uuid: 'service' }];
    },
    async characteristicsForDevice() {
      return [write, data];
    },
  });
  const ctx = context();
  await port.connect('note', ctx);
  await port.discoverServices('note', ctx);
  const args = ['note', 'service', 'control', 'data', ctx];
  assert.equal(await port.hasDiagnosticPair(...args, 'notification'), true);
  assert.equal(await port.hasDiagnosticPair(...args), false);
  write.isWritableWithResponse = false;
  assert.equal(await port.hasDiagnosticPair(...args, 'notification'), false);
  write.isWritableWithResponse = true;
  data.isNotifiable = false;
  data.isIndicatable = true;
  assert.equal(await port.hasDiagnosticPair(...args, 'notification'), false);
  assert.equal(await port.hasDiagnosticPair(...args), true);
  await port.disconnect('note', ctx);
});
