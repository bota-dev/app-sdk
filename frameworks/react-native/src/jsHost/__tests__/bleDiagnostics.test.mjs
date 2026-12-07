import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSource } from './loadSource.mjs';

const { BleMonitor } = loadSource('bleDiagnostics.ts');
const { BotaJsHostExecutor } = loadSource('executor.ts');
const { BLE_DIAGNOSTICS_VERSION } = loadSource('../runtime.ts');
const metadata = { CHAR_RECORDING_TRANSFER_V2: 'private-audio', CHAR_TRANSFER_CONTROL: 'private-ota', CHAR_DEVICE_STATUS: 'private-status' };
const address = characteristicUuid => ({ characteristicUuid, peripheralId: 'private-device', serviceUuid: 'private-service' });
const secret = Object.assign(new Error('private-message'), { code: 'private-code', errorCode: 3,
  androidErrorCode: 133, iosErrorCode: -1, attErrorCode: 5, reason: 'private-reason' });
const none = async () => {};
function fixture(level = () => 'debug', overrides = {}, enabled = true) {
  const events = [];
  const monitor = enabled ? new BleMonitor({ level, onEvent: e => events.push(e) }, metadata, []) : undefined;
  const port = {
    async scan() { return { remove: none }; }, connect: none, discoverServices: none, disconnect: none,
    async read() { return new Uint8Array(12); }, write: none,
    async subscribe() { return { remove: none }; }, ...overrides,
  };
  const ble = monitor?.wrap(port) ?? port;
  const executor = new BotaJsHostExecutor({ createEngine: () => ({ dispose() {} }) },
    { ble, persistence: { namespace: 'private-scope' }, randomBytes: n => new Uint8Array(n) }, monitor);
  return { events, executor, ble };
}

test('BLE diagnostics preserve dynamic subscription delivery, receiver, exact errors and private link metadata', async () => {
  assert.equal(BLE_DIAGNOSTICS_VERSION, 1);
  let level = 'off', notify, fail, lost, delivered = 0, removed = 0;
  const { events, executor, ble } = fixture(() => level, {
    privateState: true,
    async connect() { assert.equal(this.privateState, true); },
    async getMtu() { return 247; },
    async ensureSecure() { throw secret; },
    async observeDisconnect(_id, cb) { lost = cb; return { remove: none }; },
    async scan(_duplicates, cb) { cb({ name: 'private-name' }); return { remove: none }; },
    async subscribe(_a, value, _c, error) { notify = value; fail = error; return { async remove() { removed++; } }; },
  });
  await executor.direct('private-operation', async c => {
    const sub = await ble.subscribe(address('private-unknown'), () => delivered++, c, e => assert.equal(e, secret));
    notify(new Uint8Array(9));
    assert.deepEqual(events, []);
    level = 'debug';
    notify(new Uint8Array(7));
    fail(secret);
    await sub.remove();
    const scan = await ble.scan(false, () => {}, c);
    await scan.remove();
    await ble.connect('private-device', c);
    await ble.discoverServices('private-device', c);
    assert.equal(await ble.getMtu('private-device', c), 247);
    await assert.rejects(ble.ensureSecure('private-device', c), e => e === secret);
    await ble.observeDisconnect('private-device', () => {}, c);
    lost('private-reason');
    await ble.disconnect('private-device', c);
  });
  assert.equal(delivered, 2);
  assert.equal(removed, 1);
  for (const name of ['scan','first_scan','stop_scan','connect','discover','security','mtu','unsubscribe','link_lost','disconnect']) {
    assert(events.some(e => e.stage === name), name);
  }
  assert.equal(events.find(e => e.stage === 'mtu').mtu, 247);
  const summary = events.find(e => e.stage === 'notifications');
  assert.equal(summary.bytes, 7);
  assert.equal(summary.characteristic, 'UNKNOWN');
  assert.equal(summary.errors, 1);
  assert.equal(summary.timeouts, 1);
  assert.deepEqual([summary.bleErrorCode, summary.androidErrorCode, summary.iosErrorCode, summary.attErrorCode], [3, 133, -1, 5]);
  assert(events.every(e => e.operation === 'unknown'));
  assert.doesNotMatch(JSON.stringify(events), /private/i);
  await executor.destroy();
});

test('BLE diagnostics time actual GATT contention and retain the predecessor when it fails', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const { events, executor, ble } = fixture();
  const held = Promise.withResolvers();
  await executor.direct('readStatus', async c => {
    const first = assert.rejects(executor.gatt(c, () => held.promise), e => e === secret);
    const second = executor.gatt(c, () => ble.read(address('private-status'), c));
    await Promise.resolve();
    now = 620;
    held.reject(secret);
    await first;
    await second;
  });
  const [first, second] = events.filter(e => e.stage === 'gatt');
  assert.equal(first.code, 'timeout');
  assert.equal(second.previousTurn, first.turn);
  assert.equal(second.previousOperationId, first.operationId);
  assert.equal(second.queueMs, 620);
  assert.equal(second.characteristic, 'CHAR_DEVICE_STATUS');
  assert.equal(second.slow, true);
  await executor.destroy();
});

test('summary emits slow, failed and disconnected operations, and a broken level callback is inert', async t => {
  let now = 0, broken = false;
  t.mock.method(performance, 'now', () => now);
  const { events, executor, ble } = fixture(() => { if (broken) throw secret; return 'summary'; }, {
    async connect() { now += 500; }, async discoverServices() { throw secret; },
  });
  await executor.direct('Connect', async c => {
    await ble.read(address('private-status'), c);
    await ble.connect('private', c);
    await assert.rejects(ble.discoverServices('private', c), e => e === secret);
    await ble.disconnect('private', c);
    await Promise.resolve();
    broken = true;
    await ble.disconnect('private', c);
  });
  assert.deepEqual(events.map(e => e.stage), ['connect', 'discover', 'disconnect']);
  await executor.destroy();
});

test('host diagnostics cannot interleave a final authorization check and port dispatch or jump the GATT queue', async () => {
  let probe, critical = false, interrupted = false, competitor;
  const writes = [];
  const { executor, ble } = fixture(() => {
    if (critical) interrupted = true;
    const enter = probe;
    probe = undefined;
    enter?.();
    return 'debug';
  }, {
    async write(_a, bytes) { critical = false; writes.push(bytes[0]); },
    async read() { critical = false; return new Uint8Array(0); },
  });
  await executor.direct('readStatus', async c => {
    const a = address('private-status');
    const write = n => { critical = true; return ble.write(a, Uint8Array.of(n), true, c); };
    probe = () => { competitor = executor.gatt(c, () => write(2)); };
    await executor.gatt(c, () => write(1));
    await competitor;
    await write(3); // No executor ticket.
    critical = true;
    await ble.read(a, c);
  });
  assert.equal(interrupted, false);
  assert.deepEqual(writes, [1, 2, 3]);
  await executor.destroy();
});

test('notification delivery comes first and queued debug events respect a lower level at delivery', async () => {
  for (const next of ['summary', 'off']) {
    let notify, pending = false, interrupted = false, level = 'debug';
    const { events, executor, ble } = fixture(() => {
      if (pending) interrupted = true;
      return level;
    }, { async subscribe(_a, cb) { notify = cb; return { remove: none }; } });
    await executor.direct('readStatus', async c => {
      const sub = await ble.subscribe(address('private-status'), () => { pending = false; }, c);
      events.length = 0;
      pending = true;
      notify(new Uint8Array(1));
      level = next;
      await sub.remove();
    });
    assert.equal(interrupted, false);
    assert.deepEqual(events, []);
    await executor.destroy();
  }
});

test('BLE packet stress keeps payload delivery exact and diagnostics bounded in every mode', async t => {
  const total = 10000, bytes = new Uint8Array(128);
  for (const level of ['absent', 'off', 'summary', 'debug']) {
    let notify, delivered = 0, sent = 0;
    const { events, executor, ble } = fixture(() => level, {
      async subscribe(_a, cb) { notify = cb; return { remove: none }; },
      async write() { if (++sent === total) throw secret; },
    }, level !== 'absent');
    const start = performance.now();
    await executor.direct('TransferRecording', async c => {
      const subscription = await ble.subscribe(address('private-audio'), () => delivered++, c);
      for (let i = 0; i < total; i++) notify(bytes);
      await subscription.remove();
    });
    const notified = performance.now();
    await executor.direct('UpdateFirmware', async c => {
      const write = () => ble.write(address('private-ota'), bytes, true, c);
      for (let i = 1; i < total; i++) await executor.gatt(c, write);
      await assert.rejects(executor.gatt(c, write), e => e === secret);
    });
    const end = performance.now();
    assert.equal(delivered, total);
    assert.equal(sent, total);
    assert(events.length < 20);
    t.diagnostic(`${level}: ${total} notifications ${(notified-start).toFixed(1)}ms, ${total} queued writes ${(end-notified).toFixed(1)}ms, ${events.length} events`);
    if (level === 'off' || level === 'absent') assert.deepEqual(events, []);
    else {
      const sum = (stage, key) => events.filter(e => e.stage === stage).reduce((n,e) => n + (e[key] ?? 0), 0);
      assert.equal(sum('notifications', 'bytes'), total * bytes.length);
      assert.equal(sum('notifications', 'count'), total);
      assert.equal(sum('writes', 'bytes'), (total - 1) * bytes.length);
      assert.equal(sum('writes', 'count'), total);
      assert.equal(sum('writes', 'timeouts'), 1);
      assert.equal(sum('gatt_summary', 'count'), total);
      assert.equal(sum('gatt_summary', 'errors'), 1);
      assert(!events.some(e => ['write', 'gatt'].includes(e.stage)));
      assert.doesNotMatch(JSON.stringify(events), /private/i);
    }
    await executor.destroy();
  }
});
