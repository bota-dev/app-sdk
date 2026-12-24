import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSource } from './loadSource.mjs';
const { RelayLease, uploadRelayParts, CHUNK_BYTES } = loadSource('relayUpload.ts');
const start = Date.UTC(2026, 0, 1);
const identity = until => ({session_id:'session', owner_revision:7, expires_at:new Date(until).toISOString()});
const sealed = bytes => ({ upload_id: 'session', writer_epoch: 1, current_offset: bytes, complete: true, result:'staged' });
const conflict = {code:'BOTA_UPLOAD_IDENTITY_CONFLICT'};

test('30 MB slow BLE and cloud relay advance across three original timeouts without replacing the owner', async () => {
  const bytes = 30025365;
  const session = identity(start + 900000);
  let now = start;
  const renewals = [];
  const lease = new RelayLease(session, bytes, async data => {
    assert.equal(data.owner_revision, 7);
    renewals.push(data);
    return JSON.stringify(identity(now + 900000));
  }, () => now, false, () => now-start);
  for (let offset = 30784; offset < bytes; offset += 30784) {
    now += 1500;
    lease.device(offset);
    await new Promise(resolve => setImmediate(resolve));
  }
  await lease.flush('device', bytes);
  await uploadRelayParts('session', bytes, async (offset, length) => {
    if (offset === undefined) return JSON.stringify({ ...sealed(0), complete:false });
    now += 49000;
    const end = offset + length;
    return JSON.stringify(end === bytes ? sealed(bytes) : { ...sealed(end), complete:false, result:'accepted' });
  }, offset => lease.flush('cloud', offset));
  assert.ok(now - start > 3 * 900000);
  assert.ok(lease.remaining() > 0);
  assert.equal(session.session_id, 'session');
  assert.deepEqual(renewals.map(row => row.phase), ['device','device','cloud']);
  assert.ok(renewals[1].completed_bytes > renewals[0].completed_bytes);
});

test('a late renewal cannot revive an expired, cancelled, foreign or unchanged owner', async () => {
  for (const patch of [{session_id:'foreign'}, {owner_revision:8}, {expires_at:'invalid'}, {expires_at:new Date(start).toISOString()}]) {
    const session = identity(start + 110000);
    const lease = new RelayLease(session, 500, async () => JSON.stringify({...identity(start+900000), ...patch}), () => start);
    await assert.rejects(lease.flush('device', 20), conflict);
    assert.deepEqual(session, identity(start+110000));
  }
  const calls = [];
  let elapsed = 0;
  const original = identity(start+110000);
  const lease = new RelayLease(original, 500, async data => {
    calls.push(data); return JSON.stringify(original);
  }, () => start, true, () => elapsed);
  await lease.flush('device', 500);
  await lease.flush('cloud', 20);
  elapsed = 50000;
  await lease.flush('cloud', 20);
  assert.equal(calls.length, 1);
  elapsed = 120000;
  await assert.rejects(lease.flush('cloud', 40), {code:'BOTA_UPLOAD_EXPIRED'});
  assert.equal(calls.length, 1);
});

test('asynchronous device renewal drains before staging and cannot hide failure', async () => {
  let fail;
  const pending = new Promise((_, reject) => { fail = reject; });
  const lease = new RelayLease(identity(start+80000), 500, () => pending, () => start);
  lease.device(100);
  lease.device(200);
  const staging = lease.flush('device', 500);
  fail(new Error('owner revoked'));
  await assert.rejects(staging,/owner revoked/);
});

test('wrong cloud identity, incomplete seal, corrupt offset and ACK jumps fail closed', async () => {
  const size = CHUNK_BYTES*2+5;
  for (const patch of [{upload_id:'other'}, {writer_epoch:2}, {complete:false}, {current_offset:1}]) {
    await assert.rejects(uploadRelayParts('session', size, async () => JSON.stringify({...sealed(size),...patch}), async () => {}), conflict);
  }
  await assert.rejects(uploadRelayParts('session',size,async offset => JSON.stringify(offset === undefined
    ? {...sealed(0),complete:false} : sealed(size)),async () => {}),conflict);
});

test('confirm a replay beyond the submitted part before advancing the cloud checkpoint', async () => {
  const length = 3 * CHUNK_BYTES + 7;
  for (const complete of [false, true]) {
    const next = complete ? length : 3 * CHUNK_BYTES;
    const calls = [], reported = [];
    const confirmed = { upload_id: 'session', writer_epoch: 1, current_offset: next, complete };
    await uploadRelayParts('session', length, async (offset, count) => {
      calls.push(offset ?? 'GET');
      if (offset === undefined) return JSON.stringify(calls.length === 1 ? { ...confirmed, current_offset: 0, complete: false } : confirmed);
      if (offset === 0) return JSON.stringify({ ...confirmed, result: complete ? 'staged' : 'replayed' });
      assert.equal(count, 7);
      return JSON.stringify(sealed(length));
    }, async offset => reported.push(offset));
    assert.deepEqual(calls, complete ? ['GET', 0, 'GET'] : ['GET', 0, 'GET', next]);
    assert.deepEqual(reported, complete ? [0, length] : [0, next, length]);
  }
});

test('a replay cannot skip parts on a stale, foreign or malformed status', async () => {
  const length = 3 * CHUNK_BYTES;
  const reply = { upload_id: 'session', writer_epoch: 1, current_offset: 2 * CHUNK_BYTES, complete: false };
  for (const patch of [{ current_offset: CHUNK_BYTES }, { writer_epoch: 2 }, { upload_id: 'other' },
    { current_offset: length - 1 }, { complete: true }, { current_offset: length }]) {
    const reported = [];
    let reads = 0;
    await assert.rejects(uploadRelayParts('session', length, async offset => {
      if (offset === undefined) return JSON.stringify(++reads === 1 ? { ...reply, current_offset: 0 } : { ...reply, ...patch });
      return JSON.stringify({ ...reply, result: 'replayed' });
    }, async offset => reported.push(offset)), conflict);
    assert.deepEqual(reported, [0]);
    assert.equal(reads, 2);
  }
});
