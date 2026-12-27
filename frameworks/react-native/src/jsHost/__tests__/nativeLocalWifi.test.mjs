import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSource } from './loadSource.mjs';
const { createNativeLocalWifiPort } = loadSource('nativeLocalWifi.ts');
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; };
function fixture() {
  const controller = new AbortController();
  const context = { operationId: 'op', operation: 'TransferRecording', requestId: '1', cancellationId: 'cancel', generation: '1', signal: controller.signal };
  const material = { ssid: 'test-ap', password: new Uint8Array(32).fill(65), ipv4: [192,168,4,1], port: 443, expiresInSeconds: 60, tlsSpkiSha256: new Uint8Array(32).fill(1), downloadToken: new Uint8Array(32).fill(255) };
  const calls = [];
  const native = {
    async preflight() { calls.push(['preflight']); },
    async createLease() { calls.push(['create']); return 'lease-1'; },
    async join(id,json) { calls.push(['join',id,JSON.parse(json)]); },
    async open(id,json) { calls.push(['open',id,JSON.parse(json)]); return JSON.stringify({status:200,headers:{'content-length':'3',etag:'"test"'}}); },
    async read(id,max) { calls.push(['read',id,max]); return 'YWJj'; },
    async closeReader(id) { calls.push(['closeReader',id]); },
    async closeLease(id) { calls.push(['closeLease',id]); },
  };
  const port = createNativeLocalWifiPort(native, { async assertOwner(id,ctx) { calls.push(['secure',id,ctx.generation]); } });
  return { controller, context, material, calls, native, port };
}
const request = {path:'/recordings/test/1',offset:'0',etag:'"test"'};
test('absent native module or security verifier refuses before resource acquisition', async () => {
  const f=fixture();
  for (const port of [createNativeLocalWifiPort(null,{assertOwner:async()=>{}}),createNativeLocalWifiPort(f.native,{})]) {
    await assert.rejects(port.preflight('device',f.context),{code:'unsupported_capability'});
  }
  assert.equal(f.calls.length,0);
});
test('a complete checkpoint defers only a confirmed disabled radio and still fences owner and join', async () => {
  const f = fixture();
  f.native.preflight = async () => { throw Object.assign(new Error('other failure'), { code:'local_wifi_unavailable' }); };
  await assert.rejects(f.port.preflight('device', f.context, false), { code:'local_wifi_unavailable' });
  f.native.preflight = async () => { throw {code:'local_wifi_disabled'}; };
  await f.port.preflight('device', f.context, false);
  assert.deepEqual(f.calls, [['secure','device','1']]);
  await assert.rejects(f.port.join(f.material, f.context), {code:'local_wifi_disabled', retryable:false});
  assert.ok(!f.calls.some(([name]) => name === 'create'));
});

test('native network IO preserves the existing material and bounded reader contract', async () => {
  const f=fixture(); await f.port.preflight('device',f.context);
  f.material.downloadToken = Uint8Array.from({ length: 32 }, (_, i) => i % 2 ? 255 : 251);
  const lease=await f.port.join(f.material,f.context);
  const reader=await lease.open(request,f.context);
  assert.equal(reader.response.content_length,'3');
  assert.deepEqual(await reader.read(3,f.context),new Uint8Array([97,98,99]));
  assert.equal(f.calls.filter(c=>c[0]==='secure').length,2);
  const open=f.calls.find(c=>c[0]==='open')[2];
  assert.equal(open.bearer,Buffer.from(f.material.downloadToken).toString('base64url'));
  assert.match(open.bearer, /-/); assert.match(open.bearer, /_/);
  assert.equal(open.bearer.length, 43);
  assert.equal(open.spkiHex,'01'.repeat(32));
  assert.equal(open.ipv4,'192.168.4.1');
  await reader.close(); await reader.close(); await lease.close(); await lease.close();
  assert.equal(f.calls.filter(c=>c[0]==='closeReader').length,1);
  assert.equal(f.calls.filter(c=>c[0]==='closeLease').length,1);
});
test('unpreflighted or replaced operation cannot join or use a captured lease',async()=>{
  const f=fixture(); await assert.rejects(f.port.join(f.material,f.context),{code:'stale_host_owner'});
  await f.port.preflight('device',f.context); const lease=await f.port.join(f.material,f.context);
  await assert.rejects(lease.open(request,{...f.context,generation:'2'}),{code:'stale_host_owner'});
  assert.equal(f.calls.filter(c=>c[0]==='open').length,0); await lease.close();
});
test('the system chooser covers only native join, including rejection', async () => {
  for (const approved of [true, false]) {
    const f = fixture();
    const transitions = [];
    const port = createNativeLocalWifiPort(f.native, {
      async assertOwner() {},
      onSystemNetworkChooserChange(pending) { transitions.push(pending); },
    });
    f.native.join = async () => {
      assert.deepEqual(transitions, [true]);
      if (!approved) throw new Error('association rejected');
    };
    await port.preflight('device', f.context);
    assert.deepEqual(transitions, []);
    const joining = port.join(f.material, f.context);
    if (approved) await (await joining).close();
    else await assert.rejects(joining, /association rejected/);
    assert.deepEqual(transitions, [true, false]);
  }
});
test('Stop from the chooser observer clears pending state without submitting a cancelled join', async () => {
  const f = fixture(), transitions = [];
  const port = createNativeLocalWifiPort(f.native, {
    async assertOwner() {},
    onSystemNetworkChooserChange(pending) {
      transitions.push(pending);
      if (pending) f.controller.abort();
    },
  });
  await port.preflight('device', f.context);
  await assert.rejects(port.join(f.material, f.context), {code:'cancelled'});
  assert.deepEqual(transitions, [true, false]);
  assert.equal(f.calls.some(([name]) => name === 'join'), false);
  assert.deepEqual(f.calls.filter(([name]) => name === 'closeLease'), [['closeLease','lease-1']]);
});
test('cancelled late lease acquisition releases that exact handle without joining AP',async()=>{
  const f=fixture(), acquired=deferred(); f.native.createLease=()=>acquired.promise;
  await f.port.preflight('device',f.context); const pending=f.port.join(f.material,f.context);
  await new Promise(setImmediate); f.controller.abort(); acquired.resolve('late-lease');
  await assert.rejects(pending,{code:'cancelled'});
  assert.deepEqual(f.calls.filter(c=>c[0]==='closeLease'),[['closeLease','late-lease']]);
  assert.equal(f.calls.filter(c=>c[0]==='join').length,0);
});
test('cancellation joins both native close and the submitted join before rejecting',async()=>{
  const f=fixture(), joined=deferred(), closed=deferred(), started=deferred();
  f.native.join=()=>{started.resolve();return joined.promise;};
  f.native.closeLease=handle=>{
    f.calls.push(['closeLease',handle]);
    return closed.promise;
  };
  await f.port.preflight('device',f.context);
  let settled=false; const pending=f.port.join(f.material,f.context).finally(()=>{settled=true;});
  const rejection=assert.rejects(pending,{code:'cancelled'});
  await started.promise; f.controller.abort();
  await new Promise(setImmediate);
  assert.deepEqual(f.calls.filter(c=>c[0]==='closeLease'),[['closeLease','lease-1']]);
  closed.resolve();
  await new Promise(setImmediate); assert.equal(settled,false);
  joined.resolve(); await rejection;
});
test('invalid headers or oversized native reads fail and release the lease',async()=>{
  for(const invalidHeaders of [true,false]) {
    const f=fixture(); await f.port.preflight('device',f.context);const lease=await f.port.join(f.material,f.context);
    if(invalidHeaders){f.native.open=async()=>'{'; await assert.rejects(lease.open(request,f.context));}
    else { const reader=await lease.open(request,f.context); f.native.read=async()=>Buffer.alloc(5).toString('base64'); await assert.rejects(reader.read(3,f.context)); }
    assert.equal(f.calls.filter(c=>c[0]==='closeLease').length,1);await lease.close();
  }
});
test('failed cleanup remains visible and retryable, and security rejection creates no lease',async()=>{
  const f=fixture(); const port=createNativeLocalWifiPort(f.native,{async assertOwner(){throw Error('not authenticated');}});
  await assert.rejects(port.preflight('device',f.context));assert.equal(f.calls.filter(c=>c[0]==='create').length,0);
  await f.port.preflight('device',f.context); const lease=await f.port.join(f.material,f.context);
  f.native.closeLease=async()=>{throw Error('unregister failed');}; await assert.rejects(lease.close(),{code:'cleanup_incomplete'});
  f.native.closeLease=async()=>{}; await lease.close();
});
test('explicit reader or lease close refuses late successful reads without an aborted signal',async()=>{
  for (const closeReader of [false,true]) {
    const f=fixture(), pending=deferred(), started=deferred();
    await f.port.preflight('device',f.context); const lease=await f.port.join(f.material,f.context);
    const reader=await lease.open(request,f.context);
    f.native.read=()=>{started.resolve(); return pending.promise;};
    const read=reader.read(3,f.context); await started.promise;
    await (closeReader ? reader.close() : lease.close()); pending.resolve('YWJj');
    await assert.rejects(read,{code:'stale_host_owner'});
  }
});

function observedPort(result) {
  const f = fixture(), service = [], interruptions = [];
  const join = f.native.join;
  f.native.join = async (...args) => { await join(...args); return result; };
  const port = createNativeLocalWifiPort(f.native, {
    async assertOwner() {},
    onTransferServiceChange(active) { service.push(active); },
    onTransferInterrupted(reason, saved) { interruptions.push([reason, saved]); },
  });
  return { ...f, port, service, interruptions };
}

test('only a joined foreground service protects the transfer, with one release per lease', async () => {
  for (const result of ['foreground_service', undefined, null, 'unsupported']) {
    const f = observedPort(result);
    await f.port.preflight('device', f.context);
    assert.deepEqual(f.service, []);
    const lease = await f.port.join(f.material, f.context);
    const active = result === 'foreground_service';
    assert.deepEqual(f.service, active ? [true] : []);
    await lease.close();
    await lease.close();
    assert.deepEqual(f.service, active ? [true, false] : []);
    assert.deepEqual(f.interruptions, []);
    assert.equal(f.calls.filter(([op]) => op === 'closeLease').length, 1);
  }
});

test('native join gets the smaller remaining control or READY lease after preflight', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  for (const [control, expected] of [[270_000, 59_750], [12_000, 11_750], [undefined, 59_750], [250, 0]]) {
    const f = observedPort('foreground_service');
    await f.port.preflight('device', f.context);
    f.native.preflight = async () => { now += 250; };
    const joining = f.port.join(f.material, f.context, control);
    if (!expected) {
      await assert.rejects(joining, { code: 'timeout' });
      assert.ok(!f.calls.some(([op]) => op === 'join'));
      assert.deepEqual(f.interruptions, []);
    } else {
      const lease = await joining;
      assert.equal(f.calls.find(([op]) => op === 'join')[2].remainingMs, expected);
      await lease.close();
    }
    assert.equal(f.calls.filter(([op]) => op === 'closeLease').length, 1);
  }
});

test('a rejected join never reports an established network loss or protected transfer', async () => {
  for (const code of ['local_wifi_interrupted', 'local_wifi_unavailable']) {
    const f = observedPort('foreground_service');
    f.native.join = async () => { throw Object.assign(new Error('join failed'), { code }); };
    await f.port.preflight('device', f.context);
    await assert.rejects(f.port.join(f.material, f.context), { code });
    assert.deepEqual(f.service, []);
    assert.deepEqual(f.interruptions, []);
    assert.equal(f.calls.filter(([op]) => op === 'closeLease').length, 1);
  }
});

test('only an interrupted joined lease reports network loss with current durable progress', async () => {
  for (const [protection, code, saved] of [
    ['foreground_service', 'local_wifi_interrupted', true],
    [undefined, 'local_wifi_interrupted', false],
    ['foreground_service', 'local_wifi_unavailable', true],
  ]) {
    const f = observedPort(protection);
    let committed = false;
    await f.port.preflight('device', f.context);
    const lease = await f.port.join(f.material, f.context, 10_000, () => committed);
    const reader = await lease.open(request, f.context);
    committed = saved;
    f.native.read = async () => { throw Object.assign(new Error('read failed'), { code }); };
    await assert.rejects(reader.read(3, f.context), { code });
    await lease.close();
    assert.deepEqual(f.interruptions, code === 'local_wifi_interrupted' ? [['network_lost', saved]] : []);
    assert.deepEqual(f.service, protection ? [true, false] : []);
    assert.equal(f.calls.filter(([op]) => op === 'closeLease').length, 1);
  }
});

test('cancellation and control expiry cannot be reclassified by a late interrupted read', async () => {
  for (const expired of [false, true]) {
    const f = observedPort('foreground_service');
    await f.port.preflight('device', f.context);
    const lease = await f.port.join(f.material, f.context, 10_000, () => true);
    const reader = await lease.open(request, f.context);
    f.native.read = async () => {
      if (expired) f.port.controlExpired(true);
      f.controller.abort();
      throw Object.assign(new Error('cancelled read'), { code: 'local_wifi_interrupted' });
    };
    await assert.rejects(reader.read(3, f.context));
    await lease.close();
    assert.deepEqual(f.service, [true, false]);
    assert.deepEqual(f.interruptions, expired ? [['control_expired', true]] : []);
    assert.equal(f.calls.filter(([op]) => op === 'closeLease').length, 1);
  }
});

test('control renewal is opt-in and forwards the exact decimal offset separately from interruptions', () => {
  const f = fixture(), events = [];
  assert.equal(f.port.controlRenewalRequired, undefined);
  const port = createNativeLocalWifiPort(f.native, {
    async assertOwner() {},
    onTransferInterrupted: cause => events.push(cause),
    onControlRenewalRequired: offset => events.push(offset),
  });
  port.controlRenewalRequired('9007199254740993');
  assert.deepEqual(events, ['9007199254740993']);
});

test('aborting only a stalled read releases the native lease without reporting network loss', async () => {
  const f = observedPort('foreground_service'), read = new AbortController();
  await f.port.preflight('device', f.context);
  const lease = await f.port.join(f.material, f.context, 10_000, () => true);
  const reader = await lease.open(request, f.context);
  f.native.read = async () => {
    read.abort();
    throw Object.assign(new Error('lease closed'), { code: 'local_wifi_interrupted' });
  };
  await assert.rejects(reader.read(3, { ...f.context, signal: read.signal }));
  await reader.close();
  await lease.close();
  assert.equal(f.context.signal.aborted, false);
  assert.deepEqual(f.interruptions, []);
  assert.deepEqual(f.service, [true, false]);
  assert.equal(f.calls.filter(([op]) => op === 'closeLease').length, 1);
});

for (const disabled of [true, false]) test('rejoin keeps the committed grant and original pin, phone Wi-Fi disabled=' + disabled, async () => {
  const f = fixture();
  f.native.post = async (handle, raw) => {
    const input = JSON.parse(raw);
    assert.equal(handle, 'lease-2');
    assert.equal(input.spkiHex, '01'.repeat(32));
    assert.equal(input.path, '/v1/local-wifi/status');
    return JSON.stringify({status: 200, body: Buffer.alloc(184).toString('base64'), contentType: 'application/octet-stream'});
  };
  f.native.commitHandover = async (id, budget) => f.calls.push(['committed', id, budget]);
  await f.port.preflight('device', f.context);
  const lease = await f.port.join(f.material, f.context);
  await lease.commitHandover(120000, f.context);
  const reader = await lease.open(request, f.context);
  f.native.read = async () => { throw { code: 'local_wifi_lease_lost' }; };
  await assert.rejects(reader.read(3, f.context), { code: 'local_wifi_lease_lost' });
  await reader.close();
  f.native.createLease = async () => 'lease-2';
  if (disabled) {
    f.native.preflight = async () => { throw {code: 'local_wifi_disabled'}; };
    await assert.rejects(lease.rejoinHandover(90000, f.context), {code: 'local_wifi_disabled'});
    assert.equal(f.calls.filter(([op]) => op === 'join').length, 1);
  } else {
    await lease.rejoinHandover(90000, f.context);
    const joined = f.calls.filter(([op]) => op === 'join');
    assert.equal(joined[1][1], 'lease-2');
    assert.equal(joined[1][2].ssid, joined[0][2].ssid);
    assert.ok(f.calls.find(([op,id]) => op === 'committed' && id === 'lease-2')[2] <= 90000);
    await lease.post('/v1/local-wifi/status', new Uint8Array(469), 3000, f.context);
  }
  assert.equal(f.calls.filter(([op]) => op === 'secure').length, 2);
  await lease.close();
});

test('handover cancels only the GET, joins the reader, and keeps pinned control available',async()=>{
  const f=fixture(),wait=deferred(), reading=deferred();
  f.native.post=async(id,json)=>{
    const v=JSON.parse(json);assert.equal(id,'lease-1');assert.equal(v.bearer,undefined);
    assert.equal(v.spkiHex,'01'.repeat(32));f.calls.push(['post',v.path]);
    return JSON.stringify({status:200,body:Buffer.alloc(184).toString('base64'),contentType:'application/octet-stream'});
  };
  f.native.commitHandover=async(id,ms)=>{assert.equal(id,'lease-1');assert.equal(ms,3600000);};
  f.native.read=()=>{reading.resolve();return wait.promise;};
  f.native.closeReader=async()=>{f.calls.push(['cancel-reader']);wait.reject(new Error('closed'));};
  await f.port.preflight('device',f.context);
  const lease=await f.port.join(f.material,f.context);
  assert.equal((await lease.post('/v1/local-wifi/takeover',new Uint8Array(469),3000,f.context)).bytes.length,184);
  await lease.commitHandover(3600000,f.context);
  const reader=await lease.open(request,f.context);
  const read=reader.read(5,f.context);await reading.promise;f.controller.abort();
  await assert.rejects(read);await reader.close();
  await lease.post('/v1/local-wifi/stop',new Uint8Array(80),3000,{...f.context,signal:new AbortController().signal});
  await lease.close();
  assert.deepEqual(f.calls.slice(-3).map(c=>c[0]),['cancel-reader','post','closeLease']);
});

test('automatic handover requires the full native reader, POST, lease commit and owner verifier', () => {
  const { native, calls } = fixture();
  const host = { ...native, async post() {}, async commitHandover() {} };
  const options = { async assertOwner() {} };
  assert.equal(createNativeLocalWifiPort(host, options).supportsHandover, true);
  assert.equal(createNativeLocalWifiPort(host, {}).supportsHandover, false);
  for (const method of Object.keys(host)) {
    assert.equal(createNativeLocalWifiPort({ ...host, [method]: undefined }, options).supportsHandover, false, method);
  }
  assert.deepEqual(calls, []);
});
