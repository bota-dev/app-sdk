import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSource } from './loadSource.mjs';
const { LocalWifiBatchAssociation } = loadSource('localWifiBatch.ts');
const scope = { accountBinding: 'scope/generation-2', physicalGeneration: '7', peripheralId: 'device' };
const first = { recording: 'file-1', transportSession: '11' };
const second = { recording: 'file-2', transportSession: '12' };
function fixture() {
  let now = 10; let closed = 0;
  const controller = new AbortController();
  const batch = new LocalWifiBatchAssociation(() => now);
  const association = { handle: 'one-native-association', associationId: 'bound-ap', deadline: 100, async close() { closed++; } };
  const park = { firmwareSupportsRollover: true, cloudReachable: true, readerDrained: true, localEofVerified: true, nextEligible: true, signal: controller.signal };
  const take = { freshGrantAndReadyVerified: true, associationId: association.associationId, cloudReachable: true, signal: controller.signal };
  return { batch, association, park, take, controller, closed: () => closed, expire: () => { now = 100; } };
}
test('two files can own the same association sequentially after fresh authenticated READY', async () => {
  const f = fixture();
  assert.equal(await f.batch.park(scope, first, f.association, f.park), true);
  const next = await f.batch.take(scope, second, f.take);
  assert.equal(next, f.association);
  assert.equal(f.closed(), 0);
  assert.equal(await f.batch.take(scope, second, f.take), undefined);
  assert.equal(await f.batch.park(scope, second, next, { ...f.park, nextEligible: false }), false);
  assert.equal(f.closed(), 1);
});
for (const flag of ['firmwareSupportsRollover', 'cloudReachable', 'readerDrained', 'localEofVerified', 'nextEligible']) {
  test(`no retention without ${flag}`, async () => {
    const f = fixture();
    assert.equal(await f.batch.park(scope, first, f.association, { ...f.park, [flag]: false }), false);
    assert.equal(f.closed(), 1);
    assert.equal(await f.batch.take(scope, second, f.take), undefined);
  });
}
for (const [name, nextScope, nextFile, proof] of [
  ['different binding', { ...scope, accountBinding: 'other' }, second, {}],
  ['different physical link', { ...scope, physicalGeneration: '8' }, second, {}],
  ['different device', { ...scope, peripheralId: 'other' }, second, {}],
  ['same file', scope, { ...second, recording: first.recording }, {}],
  ['same session', scope, { ...second, transportSession: first.transportSession }, {}],
  ['unverified grant', scope, second, { freshGrantAndReadyVerified: false }],
  ['changed AP identity', scope, second, { associationId: 'new-ap' }],
  ['lost cloud route', scope, second, { cloudReachable: false }],
]) test(`retire parked association on ${name}`, async () => {
  const f = fixture();
  await f.batch.park(scope, first, f.association, f.park);
  assert.equal(await f.batch.take(nextScope, nextFile, { ...f.take, ...proof }), undefined);
  assert.equal(f.closed(), 1);
});
test('expiry and Stop drain the parked association exactly once', async () => {
  for (const stop of [false, true]) {
    const f = fixture();
    await f.batch.park(scope, first, f.association, f.park);
    if (stop) f.controller.abort(); else f.expire();
    assert.equal(await f.batch.take(scope, second, f.take), undefined);
    await f.batch.close();
    assert.equal(f.closed(), 1);
  }
});
test('batch teardown drains a parked lease before returning', async () => {
  const f = fixture(); let finish; let closed = 0;
  const lease = { ...f.association, async close() { closed++; await new Promise(resolve => { finish = resolve; }); } };
  await f.batch.park(scope, first, lease, f.park);
  const closing = f.batch.close();
  await new Promise(setImmediate);
  const taking = f.batch.take(scope, second, f.take);
  assert.equal(closed, 1); finish();
  await closing; assert.equal(await taking, undefined);
});
test('duplicate parking cannot close the association already held by the batch', async () => {
  const f = fixture(); await f.batch.park(scope, first, f.association, f.park);
  await assert.rejects(f.batch.park(scope, first, f.association, f.park), /local_wifi_batch_busy/);
  assert.equal(f.closed(), 0); assert.equal(await f.batch.take(scope, second, f.take), f.association);
});
test('failed cleanup is observable, refuses continuation and can retry the exact lease', async () => {
  const f = fixture(); let attempts = 0;
  const lease = { ...f.association, async close() { if (++attempts === 1) throw new Error('failed to close'); } };
  await f.batch.park(scope, first, lease, f.park);
  await assert.rejects(f.batch.close(), /failed to close/);
  await assert.rejects(f.batch.take(scope, second, f.take), /local_wifi_batch_cleanup_incomplete/);
  await f.batch.close(); assert.equal(attempts, 2);
});
test('old file cannot park a successor association or close it by replaying retirement', async () => {
  const f = fixture(); await f.batch.park(scope, first, f.association, f.park);
  await f.batch.take(scope, second, f.take);
  await assert.rejects(f.batch.park(scope, first, f.association, f.park), /local_wifi_batch_stale_owner/);
  assert.equal(f.closed(), 0); await f.batch.close(); assert.equal(f.closed(), 1);
  assert.equal(await f.batch.park(scope, second, f.association, f.park), false);
  assert.equal(f.closed(), 1);
});
