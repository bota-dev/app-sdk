import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { DeviceManager } = require('../lib/commonjs/managers/DeviceManager.js');
const { setCompatibilityClientForTesting } = require('../lib/commonjs/compatibility/runtime.js');
const tick = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function envelope(device, nonce) {
  return {
    profile: 'command-grant-v1',
    commandId: 'cmd_fixture',
    serialNumber: device.serialNumber,
    expiresAt: '2099-01-01T00:00:00Z',
    grantBlob: nonce,
  };
}

// The test peripheral invalidates the previous nonce on every read and consumes
// it on acceptance. Physical BLE and the grant issuer are replaced here.
async function fixture(t, disconnect = async () => {}) {
  const nonces = new Map();
  const events = [];
  let sequence = 0;
  let beforeNonce = async () => {};
  let written = async () => {};
  async function write(link, operation, suppliedNonce) {
    assert.equal(nonces.get(link), suppliedNonce, 'grant must carry the current nonce of this connection');
    nonces.delete(link);
    events.push([link.id, operation]);
    await written(operation);
    return { success: true };
  }
  const controls = {
    async readAuthNonce(link) {
      events.push([link.id, 'read']);
      await beforeNonce();
      const nonce = (++sequence).toString(16).padStart(32, '0');
      nonces.set(link, nonce);
      return nonce;
    },
    requestStartRecording: (link, nonce) => write(link, 'start', nonce),
    requestStopRecording: (link, nonce) => write(link, 'stop', nonce),
    deliverCloudCommandEnvelope: (link, grant) => write(link, 'cloud', grant.grantBlob),
    async readRecordingState() { return { active: false, initiatedBy: 'local' }; },
  };
  const devices = {
    async connect({ id }) { return { id, serialNumber: 'SERIAL-' + id, connectionState: 'connected' }; },
    disconnect,
  };
  setCompatibilityClientForTesting({ controls, devices });
  const manager = new DeviceManager();
  t.after(() => { manager.destroy(); setCompatibilityClientForTesting(null); });
  const connect = id => manager.connect({ id });
  const device = await connect('a');
  return { manager, device, connect, events, setWrite: fn => { written = fn; }, setRead: fn => { beforeNonce = fn; } };
}

for (const manualFirst of [true, false]) {
  test(manualFirst ? 'manual start owns AUTH_NONCE until its result before cloud relay'
    : 'cloud relay owns AUTH_NONCE until RESULT before manual stop', async t => {
    const f = await fixture(t);
    const firstGrant = deferred();
    const result = deferred();
    const first = manualFirst ? 'start' : 'cloud';
    const second = manualFirst ? 'cloud' : 'stop';
    f.setWrite(operation => operation === first ? result.promise : Promise.resolve());
    const runManual = () => f.manager[manualFirst ? 'requestStartRecording' : 'requestStopRecording'](
      f.device, async nonce => { if (manualFirst) await firstGrant.promise; return nonce; });
    const runCloud = () => f.manager.relayCloudCommand(f.device, async nonce => {
      if (!manualFirst) await firstGrant.promise;
      return envelope(f.device, nonce);
    });

    const firstRun = manualFirst ? runManual() : runCloud();
    await tick();
    const secondRun = manualFirst ? runCloud() : runManual();
    await tick();
    assert.deepEqual(f.events, [['a', 'read']]);
    firstGrant.resolve();
    await tick();
    assert.deepEqual(f.events, [['a', 'read'], ['a', first]]);
    result.resolve();
    await Promise.all([firstRun, secondRun]);
    assert.deepEqual(f.events, [['a', 'read'], ['a', first], ['a', 'read'], ['a', second]]);
  });
}

test('cancelled queued relay never reads a nonce, while another connection can proceed', async t => {
  const f = await fixture(t);
  const other = await f.connect('b');
  const manual = deferred();
  const cancelled = new AbortController();
  let cancelledFetches = 0;
  const running = f.manager.requestStartRecording(f.device, async nonce => { await manual.promise; return nonce; });
  await tick();
  const stopped = f.manager.relayCloudCommand(f.device, async nonce => {
    cancelledFetches++;
    return envelope(f.device, nonce);
  }, cancelled.signal);
  const rejected = assert.rejects(stopped);
  cancelled.abort();
  await rejected;
  await f.manager.relayCloudCommand(other, async nonce => envelope(other, nonce));
  assert.deepEqual(f.events, [['a', 'read'], ['b', 'read'], ['b', 'cloud']]);
  manual.resolve();
  await running;
  await tick();
  assert.equal(cancelledFetches, 0);
  assert.deepEqual(f.events, [['a', 'read'], ['b', 'read'], ['b', 'cloud'], ['a', 'start']]);
});

for (const exit of ['timeout', 'abort']) {
  test('grant ' + exit + ' releases a waiting manual action and discards a late envelope', async t => {
    const f = await fixture(t);
    const late = deferred();
    const cancelled = new AbortController();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let requestSignal;
    const cloud = f.manager.relayCloudCommand(f.device, async (nonce, signal) => {
      requestSignal = signal;
      await late.promise; // The simulated HTTP client deliberately ignores abort.
      return envelope(f.device, nonce);
    }, cancelled.signal);
    const rejected = assert.rejects(cloud);
    await tick();
    assert.ok(requestSignal);
    assert.deepEqual(f.events, [['a', 'read']]);
    t.mock.timers.tick(1_000);
    const queued = f.manager.requestStopRecording(f.device, async nonce => nonce);
    if (exit === 'abort') cancelled.abort();
    else t.mock.timers.tick(14_000);
    await rejected;
    assert.equal(requestSignal.aborted, true);
    await queued;
    late.resolve();
    await tick();
    assert.deepEqual(f.events, [['a', 'read'], ['a', 'read'], ['a', 'stop']]);
  });
}

test('disconnect while fetching invalidates the old owner even after same-ID reconnect', async t => {
  const f = await fixture(t);
  const late = deferred();
  let requestSignal;
  const cloud = f.manager.relayCloudCommand(f.device, async (nonce, signal) => {
    requestSignal = signal;
    await late.promise;
    return envelope(f.device, nonce);
  });
  const rejected = assert.rejects(cloud);
  await tick();
  await f.manager.disconnect(f.device);
  const replacement = await f.connect('a');
  assert.notEqual(replacement, f.device);
  await assert.rejects(f.manager.deliverCloudCommandEnvelope(f.device, envelope(f.device, 'old')), { code: 'NOT_CONNECTED' });
  await assert.rejects(f.manager.requestStopRecording(f.device, 'old'), { code: 'NOT_CONNECTED' });
  await f.manager.requestStartRecording(replacement, async nonce => nonce);
  late.resolve();
  await rejected;
  assert.equal(requestSignal.aborted, true);
  assert.deepEqual(f.events, [['a', 'read'], ['a', 'read'], ['a', 'start']]);
});

test('a stalled manual grant releases the relay and the late manual grant is discarded', async t => {
  const f = await fixture(t);
  const late = deferred();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manual = f.manager.requestStartRecording(f.device, async nonce => {
    await late.promise;
    return nonce;
  });
  const expired = assert.rejects(manual);
  await tick();
  t.mock.timers.tick(1_000);
  const relay = f.manager.relayCloudCommand(f.device, async nonce => envelope(f.device, nonce));
  t.mock.timers.tick(14_000);
  await Promise.all([expired, relay]);
  late.resolve();
  await tick();
  assert.deepEqual(f.events, [['a', 'read'], ['a', 'read'], ['a', 'cloud']]);
});

test('cancellation during a BLE write holds the queue until its result settles', async t => {
  const f = await fixture(t);
  const pendingResult = deferred();
  const controller = new AbortController();
  f.setWrite(operation => operation === 'cloud' ? pendingResult.promise : Promise.resolve());
  const cloud = f.manager.relayCloudCommand(f.device, async nonce => envelope(f.device, nonce), controller.signal);
  const settled = cloud.catch(() => undefined);
  await tick();
  assert.deepEqual(f.events, [['a', 'read'], ['a', 'cloud']]);
  controller.abort();
  const start = f.manager.requestStartRecording(f.device, async nonce => nonce);
  const stop = f.manager.requestStopRecording(f.device, async nonce => nonce);
  await tick();
  assert.deepEqual(f.events, [['a', 'read'], ['a', 'cloud']]);
  pendingResult.resolve();
  await Promise.all([settled, start, stop]);
  assert.deepEqual(f.events, [
    ['a', 'read'], ['a', 'cloud'], ['a', 'read'], ['a', 'start'], ['a', 'read'], ['a', 'stop'],
  ]);
});

test('cancellation during an in-flight nonce read drains the device read before the next request', async t => {
  const f = await fixture(t);
  const pendingRead = deferred();
  const controller = new AbortController();
  let cancelledFetches = 0;
  f.setRead(() => pendingRead.promise);
  const cloud = f.manager.relayCloudCommand(f.device, async nonce => {
    cancelledFetches++;
    return envelope(f.device, nonce);
  }, controller.signal);
  const cancelled = assert.rejects(cloud);
  await tick();
  assert.deepEqual(f.events, [['a', 'read']]);
  controller.abort();
  await cancelled;
  const manual = f.manager.requestStartRecording(f.device, async nonce => nonce);
  await tick();
  assert.deepEqual(f.events, [['a', 'read']]);
  pendingRead.resolve();
  await manual;
  assert.equal(cancelledFetches, 0);
  assert.deepEqual(f.events, [['a', 'read'], ['a', 'read'], ['a', 'start']]);
});

test('a failed disconnect preserves the in-flight write barrier on the surviving connection', async t => {
  const f = await fixture(t, async () => { throw new Error('disconnect failed'); });
  const pendingResult = deferred();
  f.setWrite(operation => operation === 'cloud' ? pendingResult.promise : Promise.resolve());
  const relay = f.manager.relayCloudCommand(f.device, async nonce => envelope(f.device, nonce));
  const cancelled = assert.rejects(relay);
  await tick();
  assert.deepEqual(f.events, [['a', 'read'], ['a', 'cloud']]);
  try {
    await assert.rejects(f.manager.disconnect(f.device), /disconnect failed/);
    await cancelled;
    const manual = f.manager.requestStartRecording(f.device, async nonce => nonce);
    await tick();
    assert.deepEqual(f.events, [['a', 'read'], ['a', 'cloud']]);
    pendingResult.resolve();
    await manual;
    assert.deepEqual(f.events, [['a', 'read'], ['a', 'cloud'], ['a', 'read'], ['a', 'start']]);
  } finally {
    pendingResult.resolve();
  }
});

test('a suspended timer cannot extend the grant deadline when the app resumes', async t => {
  const { manager, device, events } = await fixture(t);
  const late = deferred();
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const relay = manager.relayCloudCommand(device, async nonce => {
    await late.promise;
    return envelope(device, nonce);
  });
  const rejected = assert.rejects(relay, { code: 'OPERATION_TIMEOUT' });
  await tick();
  t.mock.timers.setTime(now + 15_001);
  late.resolve();
  await rejected;
  assert.deepEqual(events, [['a', 'read']]);
});
