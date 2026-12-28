import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSource } from './loadSource.mjs';

const { downloadAcceptedBatch, downloadLocalWifiBatch } = loadSource('localWifiBatch.ts');

test('reserve cleanup once per AP without extending any recording or the signed batch', () => {
  const { readUntil } = loadSource('localWifiHandover.ts');
  assert.equal(readUntil(100000), 70000);
  assert.equal(readUntil(100000, 400000), 100000);
  assert.equal(readUntil(100000, 110000), 80000);
  assert.equal(readUntil(100000, 90000), 60000);
});

function example() {
  const controller = new AbortController();
  const context = { operationId: 'op', operation: 'TransferRecording', generation: '5',
    cancellationId: '1', requestId: '1', signal: controller.signal };
  const trace = [], saved = new Map();
  const items = ['A','B','C'].map((id, n) => ({
    id, revision: 3, deadline: 400000, path: '/recordings/' + id + '/2', marked: n === 1,
    etag: '"' + String(n + 1).repeat(64) + '"',
  }));
  let open = false;
  const source = {
    batchId: 'batch1', deadline: 450000, items,
    now: () => 5000, checkOwner() { if (source.stale) throw new Error('stale'); },
    async join() {
      trace.push('join');
      return {
        async commitHandover(ms) { trace.push('commit'); assert.equal(ms,445000); },
        async open({path,offset}) {
          assert.equal(open,false);
          open=true;
          trace.push(['read',path,offset]);
          return {
            response:{ status:200 },
            async read() { return null; },
            async close() { open=false; trace.push('drain'); },
          };
        },
        async close() { trace.push('leave'); },
      };
    },
    control: {
      async takeover() { trace.push('takeover'); return { batchId:source.batchId, phase:'active' }; },
      async select(_, item) {
        assert.equal(open,false);
        trace.push('select:'+item.id);
        return { batchId: source.batchId, id:item.id, revision:item.revision, phase:'selected' };
      },
      async finish(_, item, evidence) {
        assert.equal(open,false);
        trace.push('finish:'+item.id);
        return { batchId:source.batchId, id:item.id, revision:item.revision, phase:'finished', eof:evidence };
      },
      async release(_, action, ctx) {
        assert.equal(ctx.signal.aborted,false);
        assert.equal(open,false);
        trace.push(action);
      },
    },
    async persist(phase) { trace.push('save:'+phase); },
    onActive() { trace.push('ble-off'); },
    async receive(item, reader, ctx) {
      if (item.marked) {
        for (const suffix of ['/markers/index','/markers']) {
          const r = await reader.open({ path:item.path+suffix, offset:suffix==='/markers'?'200':'0', etag:'"marker"' },ctx);
          await r.close();
        }
      }
      const r=await reader.open({ path:item.path, offset:'0', etag:item.etag },ctx);
      await r.read(10,ctx);
      await r.close();
      return new Uint8Array([item.id.charCodeAt(0)]);
    },
    async saveEof(item,eof) { saved.set(item.id,eof[0]); trace.push('saved:'+item.id); },
  };
  return { source, context, controller, trace, saved, run:()=>downloadLocalWifiBatch(source,context) };
}

test('a rejected GET releases only its own reader slot for a verified retry', async () => {
  const {source,run} = example();
  const join = source.join;
  let attempts = 0;
  source.join = async () => {
    const lease = await join();
    const open = lease.open;
    lease.open = async (...args) => {
      if (++attempts === 1) throw Object.assign(new Error('interrupted'), {code:'local_wifi_interrupted'});
      return open(...args);
    };
    return lease;
  };
  const receive = source.receive;
  source.receive = async (item, port, ctx) => {
    if (item.id === 'A') await assert.rejects(receive(item, port, ctx), {code:'local_wifi_interrupted'});
    return receive(item, port, ctx);
  };
  assert.deepEqual(await run(),{completed:['A','B','C'],pending:[]});
  assert.equal(attempts, 6);
});

for (const mode of ['accepted','reordered','unknown envelope','high bit magic','rejected by device','late']) test('batch grant '+mode,async t=>{
  const { createGeneratedJsCore } = loadSource('core.ts');
  const {source,context,trace}=example();
  source.core = createGeneratedJsCore();
  t.after(() => source.core.dispose());
  let retained;
  source.batchId='a'.repeat(32);
  source.joinBy=50000;
  source.items=source.items.map((item,i)=>({...item,recordingId:'rec_'+i,
    sessionId:'00112233-4455-4677-8899-aabbccddeef'+i,deliveryId:String(i+1).repeat(32),
    manifestSha256:'4'.repeat(64),authorizationSha256:'5'.repeat(64),envelopeSha256:String(i+1).repeat(64),
    descriptorSha256:item.marked?'8'.repeat(64):null}));
  source.install=async envelope=>{
    retained=envelope;
    trace.push('install');
    if(mode==='rejected by device') throw new Error('device rejected');
    if(mode==='late') source.now=()=>50000;
  };
  const run=()=>downloadAcceptedBatch(source,context,async body=>{
    const request=JSON.parse(body);
    assert.equal(request.items[1].descriptor_sha256,'8'.repeat(64));
    if(mode==='reordered') request.items.reverse();
    const wire=Buffer.alloc(837);
    wire.write(mode==='unknown envelope'?'BOTAWFM1':'BOTAWFB1');
    if (mode === 'high bit magic') wire[0] |= 0x80;
    wire.writeUInt16BE(16,8);wire.writeUInt16BE(1,10);wire.writeUInt16BE(3,12);wire[15]=3;
    return JSON.stringify({...request,format:'bota-local-wifi-batch-v1',join_by:1045,expires_at:1445,
      envelope_base64:wire.toString('base64')});
  },()=>1000000);
  if(mode==='accepted'){
    assert.deepEqual(await run(),{completed:['A','B','C'],pending:[]});
    assert.deepEqual(trace.slice(0,3),['save:pending','install','join']);
  } else {
    await assert.rejects(run());
    assert.ok(!trace.includes('join'));
    if (['unknown envelope', 'high bit magic', 'reordered'].includes(mode)) assert.equal(trace.length, 0);
  }
  if(retained) {
    assert.ok(retained.every(b=>b===0));
    assert.equal(trace[0],'save:pending');
  }
});

test('one committed AP across ordinary, marked and ordinary items, one close after durable results',async()=>{
  const f=example();
  const result=await f.run();
  assert.deepEqual(result,{ completed:['A','B','C'], pending:[] });
  assert.deepEqual([...f.saved.values()],[65,66,67]);
  assert.deepEqual(f.trace.filter(x=>!Array.isArray(x)),[
    'join','save:pending','takeover','commit','save:active','ble-off',
    'select:A','drain','finish:A','saved:A',
    'select:B','drain','drain','drain','finish:B','saved:B',
    'select:C','drain','finish:C','saved:C','close','leave']);
  assert.deepEqual(f.trace.filter(x=>Array.isArray(x)).map(x=>x.slice(1)),[
    ['/recordings/A/2','0'],['/recordings/B/2/markers/index','0'],['/recordings/B/2/markers','200'],
    ['/recordings/B/2','0'],['/recordings/C/2','0']]);
});

test('an individually expired or revoked B cannot block C or read B',async()=>{
  for (const reason of ['expired','revoked']) {
    const f=example();
    if (reason==='expired') f.source.items[1].deadline=5000;
    else {
      const select=f.source.control.select;
      f.source.control.select=async (...args)=>{
        const ack=await select(...args);
        if (ack.id==='B') ack.phase='revoked';
        return ack;
      };
    }
    assert.deepEqual(await f.run(),{completed:['A','C'],pending:['B']});
    assert.equal(f.trace.some(x=>Array.isArray(x)&&x[1].includes('/B/')),false);
  }
});

test('STOP drains the current reader, preserves A, and never selects C',async()=>{
  const f=example(), receive=f.source.receive;
  f.source.receive=async (item,reader,ctx)=>{
    if(item.id!=='B')return receive(item,reader,ctx);
    await reader.open({path:item.path,offset:'0',etag:item.etag},ctx);
    f.controller.abort();
    throw new Error('cancelled');
  };
  await assert.rejects(f.run);
  assert.deepEqual(f.trace.slice(-3),['drain','stop','leave']);
  assert.deepEqual([...f.saved.keys()],['A']);
  assert.ok(!f.trace.includes('select:C'));
});

test('no speculative reads after unknown takeover, stale owner, or mismatched selection',async()=>{
  for(const scenario of ['unknown','owner','selection','readback']){
    const f=example();
    if(scenario==='unknown') f.source.control.takeover=async()=>({batchId:'wrong',phase:'active'});
    if(scenario==='owner') f.source.onActive=()=>{f.source.stale=true;};
    if(scenario==='readback') f.source.persist=async phase=>{if(phase==='active')throw new Error('disk');};
    if(scenario==='selection') f.source.control.select=async()=>({batchId:'batch1',id:'A',revision:4,phase:'selected'});
    await assert.rejects(f.run);
    assert.equal(f.trace.at(-1),'leave');
    assert.equal(f.trace.some(x=>Array.isArray(x)),false);
    if(scenario==='unknown'||scenario==='owner')assert.ok(!f.trace.includes('stop'));
  }
});

test('reject duplicate ownership, foreign paths, overlapping reads and wrong FINISH owner',async()=>{
  for(const scenario of ['duplicate','path','marker','overlap','eof']){
    const f=example();
    if(scenario==='duplicate')f.source.items[2].id='A';
    else if(scenario==='eof') f.source.control.finish=async()=>({batchId:'batch1',id:'C',revision:3,phase:'finished',eof:[1]});
    else f.source.receive=async (item, reader, ctx)=>{
      const request={path:item.path,offset:'0',etag:item.etag};
      if(scenario==='path')request.path=f.source.items[1].path;
      if(scenario==='marker')request.path+='/markers';
      await reader.open(request,ctx);
      await reader.open(request,ctx);
      throw new Error('unexpected');
    };
    await assert.rejects(f.run);
    assert.equal(f.saved.size,0);
    assert.equal(f.trace.filter(Array.isArray).length,['overlap','eof'].includes(scenario)?1:0);
    if(scenario==='duplicate')assert.deepEqual(f.trace,[]);
  }
});

test('a blocked native GET is joined before STOP for both batch cancellation and a receiver timeout', async () => {
  const { createNativeLocalWifiPort } = loadSource('nativeLocalWifi.ts');
  for (const reason of ['user', 'receiver']) {
    const f = example(), timeout = new AbortController();
    f.source.items[0].deadline = f.source.now() + 2000;
    let unblock;
    const port = createNativeLocalWifiPort({
      async preflight() {},
      async createLease() { return 'native'; },
      async join() { f.trace.push('join'); },
      async post() { assert.fail('the fixture owns control requests'); },
      async commitHandover() { f.trace.push('commit'); },
      async open() { return JSON.stringify({ status: 200, headers: { 'content-length': '1', etag: f.source.items[0].etag } }); },
      async read() {
        f.trace.push('blocked');
        queueMicrotask(() => (reason === 'user' ? f.controller : timeout).abort());
        return new Promise(resolve => { unblock = resolve; });
      },
      async closeReader() { f.trace.push('drain'); unblock(null); },
      async closeLease() { f.trace.push('leave'); },
    }, { async assertOwner() { assert.ok(!f.trace.includes('ble-off')); } });
    f.source.join = async ctx => {
      await port.preflight('device', ctx);
      return port.join({ ssid: 'test', password: Buffer.alloc(32, 65), ipv4: [192, 168, 1, 1],
        port: 8443, expiresInSeconds: 60, tlsSpkiSha256: Buffer.alloc(32, 7), downloadToken: Buffer.alloc(32, 8) }, ctx);
    };
    f.source.receive = async (item, port, ctx) => {
      const reader = await port.open({ path: item.path, offset: '0', etag: item.etag }, ctx);
      await reader.read(1, { ...ctx, signal: timeout.signal });
      assert.fail('cancelled read must not return bytes');
    };
    const started = performance.now();
    await assert.rejects(f.run);
    assert.ok(performance.now() - started < 1500, 'must cancel before the item deadline');
    assert.deepEqual(f.trace.slice(-4), ['blocked', 'drain', 'stop', 'leave']);
    assert.equal(f.saved.size, 0);
    assert.ok(!f.trace.includes('select:B'));
  }
});

test('a retired receiver cannot reuse another cancellation scope or read from another session', async () => {
  for (const step of ['open', 'read']) {
    const f = example();
    f.source.receive = async (item, port, ctx) => {
      const other = { ...ctx, cancellationId: 'replaced' };
      const r = await port.open({ path: item.path, offset: '0', etag: item.etag }, step === 'open' ? other : ctx);
      await r.read(1, other);
      return Uint8Array.of(1);
    };
    await assert.rejects(f.run, { code: 'identity_mismatch' });
    assert.equal(f.trace.filter(Array.isArray).length, step === 'open' ? 0 : 1);
    assert.deepEqual(f.trace.slice(-2), ['stop', 'leave']);
  }
});

for (const op of ['takeover', 'select', 'finish']) {
  test('lost ' + op + ' preserves the original ID and never repeats a completed item', async () => {
    const f = example(), original = f.source.control[op];
    const requestId = 'req-' + op;
    let queries = 0, replays = 0;
    f.source.control[op] = async (...args) => {
      const result = await original(...args);
      if (op !== 'takeover' && result.id !== 'B') return result;
      return { phase: 'unknown', requestId,
        async status() {
          queries++;
          return queries === 1 && op !== 'finish' ? { requestId, outcome:'absent' }
            : { requestId, outcome:'committed', result };
        },
        async replay() { replays++; return {requestId}; },
      };
    };
    assert.deepEqual(await f.run(), {completed:['A','B','C'],pending:[]});
    assert.equal(queries, op === 'finish' ? 1 : 2);
    assert.equal(replays, op === 'finish' ? 0 : 1);
    assert.equal(f.trace.filter(step => step === 'finish:B').length, 1);
    assert.equal(f.trace.filter(step => step === 'join').length, 1);
    assert.deepEqual(f.trace.slice(-2), ['close','leave']);
  });
}

for (const fault of ['unknown','foreign','expired','cancelled','lost retry']) {
  test('uncertain batch FINISH is fenced after ' + fault, async () => {
    const f = example(), finish = f.source.control.finish;
    let queries = 0, replays = 0;
    f.source.control.finish = async (...args) => {
      const result = await finish(...args);
      if (result.id !== 'B') return result;
      return {phase:'unknown',requestId:'original',
        async status() {
          queries++;
          if (fault === 'cancelled') f.controller.abort();
          if (fault === 'expired') f.source.now = () => 400000;
          if (fault === 'foreign') return {requestId:'unrelated',outcome:'committed',result};
          return {requestId:'original',outcome:fault === 'unknown' ? 'unknown' : 'absent'};
        },
        async replay() { replays++; return {requestId:'original'}; },
      };
    };
    await assert.rejects(f.run);
    assert.equal(queries, ['unknown','lost retry'].includes(fault) ? 2 : 1);
    assert.equal(replays, fault === 'lost retry' ? 1 : 0);
    assert.deepEqual([...f.saved.keys()], ['A']);
    assert.equal(f.trace.includes('select:C'),false);
    assert.equal(f.trace.includes('stop'),fault === 'cancelled');
    assert.equal(f.trace.at(-1),'leave');
  });
}

for (const mode of [9, 16, 17, 64, 'reordered', 'install failed', 'late join', 'cancel']) {
  test('one ordered hotspot across signed pages: ' + mode, async t => {
    const { createGeneratedJsCore } = loadSource('core.ts');
    const {source, context, trace, saved, controller} = example();
    source.core = createGeneratedJsCore();
    t.after(() => source.core.dispose());
    const count = typeof mode === 'number' ? mode : 17;
    const plan = source.core.codec('localWifiTransfer', {
      op:'BatchSequence', bytes:[1,8,0,64], nonce:Array(16).fill(11), total:count,
    });
    source.pages = plan.map(p => ({batchId:Buffer.from(p.batch_id).toString('hex'),count:p.count}));
    source.batchId = source.pages[0].batchId;
    source.joinBy = 60000;
    const ids = Array.from({length:count}, (_, i) => String(i+1));
    source.items = ids.map((id, i) => ({
      ...source.items[0], id, path:'/recordings/'+id+'/2', recordingId:'rec_'+id,
      sessionId:'00112233-4455-4677-8899-'+id.padStart(12,'0'), deliveryId:id.padStart(32,'0'),
      manifestSha256:'4'.repeat(64), authorizationSha256:'5'.repeat(64),
      envelopeSha256:id.padStart(64,'0'), marked:i===count-1, descriptorSha256:i===count-1?'8'.repeat(64):null,
    }));
    const requests=[], installed=[], buffers=[];
    source.install = async (data, c, page) => {
      assert.equal(requests.length, plan.length);
      assert.equal(trace.at(-1),'save:pending');
      assert.equal(data[15],page.count);
      buffers.push(data);
      installed.push(page);
      if (installed.length===2 && mode==='install failed') throw new Error('rejected');
      if (installed.length===2 && mode==='cancel') controller.abort();
    };
    const join=source.join;
    source.join=async (c, until)=>{
      assert.equal(until,45000);
      assert.deepEqual(installed,source.pages);
      const lease=await join(c);
      if (mode==='late join') source.now=()=>45000;
      return lease;
    };
    const run=()=>downloadAcceptedBatch(source,context,async (body,start)=>{
      assert.ok(!trace.includes('join'));
      const request=JSON.parse(body);
      assert.equal(start,requests.reduce((n,p)=>n+p.items.length,0));
      assert.equal(request.batch_id,source.pages[requests.length].batchId);
      requests.push(request);
      const n=request.items.length;
      if (mode==='reordered' && start>0) request.items.reverse();
      const wire=Buffer.alloc(261+n*192);
      wire.write('BOTAWFB1');wire.set([0,16,0,1,0,3,0,n],8);
      return JSON.stringify({...request,format:'bota-local-wifi-batch-v1',join_by:start===0?1055:1040,
        expires_at:1445,envelope_base64:wire.toString('base64')});
    },()=>1000000);
    if (typeof mode === 'number') {
      assert.deepEqual(await run(),{completed:ids,pending:[]});
      assert.deepEqual(requests.flatMap(p=>p.items.map(i=>i.recording_id)),ids.map(id=>'rec_'+id));
      assert.deepEqual([...saved.keys()],ids);
      for (const step of ['join','commit','takeover','ble-off','close','leave'])
        assert.equal(trace.filter(s=>s===step).length,1,step);
      assert.equal(trace.indexOf('close')>trace.indexOf('saved:'+count),true);
      assert.equal(trace.includes('stop'),false);
    } else {
      await assert.rejects(run());
      assert.equal(trace.includes('takeover'),false);
      assert.equal(trace.includes('join'),mode==='late join');
      if (mode==='reordered') assert.equal(installed.length,0);
      if (mode==='late join') assert.ok(trace.includes('leave'));
    }
    assert.ok(buffers.every(b=>b.every(x=>x===0)));
  });
}
