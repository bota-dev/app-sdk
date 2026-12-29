import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { localWifiControlPeer } from './localWifiControlPeer.mjs';
import { markerDocs, markerDocument, markerFiles, markerFrames } from './markerFixtures.mjs';
import { loadSource } from './loadSource.mjs';
const { JsLocalWifiTransfer } = loadSource('localWifi.ts');
const { createGeneratedJsCore } = loadSource('core.ts');
const { JsEncryptedUploadV2Host } = loadSource('encryptedUploadV2.ts');
const { BotaJsHostExecutor } = loadSource('executor.ts');
const { createJsEncryptedUploadV2Backend } = loadSource('uploadBackendV2.ts');
const binary = fileURLToPath(new URL('../../../../../target/debug/js-trace', import.meta.url));
const useNative = process.env.BOTA_LOCAL_WIFI_NATIVE_TEST === '1';
const native = { skip: useNative && !existsSync(binary) && 'Build cargo build -p bota-device-sdk-js --bin js-trace first' };
const hash = b => [...createHash('sha256').update(b).digest()];
// Replay exact RPC history through Rust, not a hand-written substitute reducer.
function core() {
  if (!useNative) return createGeneratedJsCore();
  const history=[];
  const invoke = input => {
    history.push(JSON.stringify(input));
    const lines=execFileSync(binary,{input:history.join('\n')+'\n',encoding:'utf8',maxBuffer:16*1024*1024}).trim().split('\n');
    return JSON.parse(lines.at(-1));
  };
  return { codec:(codec,input)=>{const result=invoke({version:1,action:'codec',codec,input});
    if(!result.ok)throw Object.assign(new Error(result.error.code),result.error);return result.result;},
    createEngine(){const engine=core();return {request:input=>engine.invoke(input),dispose(){}};},invoke };
}
function fixture({ second=false, sharedCore, sequenceIndex, initialFile=Buffer.alloc(0), journal=null, httpStatus=200, badReadback=false, blockedRead=false, failJoin=false, loseFinish=false, losePrepared=false, history, tamperReady=false, wrongGrantKey=false, closeTimeout, successor=false, manifestByte=6, recipientManifest, prepareReplies, onRead, ttlSeconds=60, closeReply }={}) {
  const peer=localWifiControlPeer();
  const rust=sharedCore??core(), calls=[], saved=new Map(journal ? [['encrypted-upload-v2/test/local-wifi',journal]]:[]), callbacks=new Map();
  const codec=rust.codec.bind(rust);if (!sharedCore) rust.codec=(name,input)=>{if(name==='localWifiTransfer'&&input.op==='ControlFree')calls.push('control-free');const result=codec(name,input);return name==='protocolMetadata'&&closeTimeout ? {...result,operationTimeoutMs:closeTimeout} : result;};
  const data=Buffer.alloc(330,9), manifest=recipientManifest ?? Buffer.alloc(580,manifestByte), scope='account/project/binding';
  let file=Buffer.from(initialFile), reads=0;
  const cap=[1,2,24,0,127,1,0,0,0,4,0,4,244,0,16,0,8,0,0,0,16,0,0,0];
  if (recipientManifest) cap[5] |= 0x0c;
  const request={local_wifi:true,device:'EVFXXW67KP',recording:Array(16).fill(sequenceIndex??(second?3:2)),recording_generation:3,
    storage_format:3,upload_session_uuid:Array(16).fill(sequenceIndex??(successor?3:1)),owner_revision:successor?6:5,transport_session_id:'7',material_id:'material',sink_id:'sink',
    selection:{policy:'V2Preferred',profile:'EncryptedUploadV2'},
    capabilities:rust.codec('decodeEncryptedUploadV2Capabilities',{bytes:cap}),window_packets:16,data_payload_bytes:244,
    ciphertext_length:'330',ciphertext_sha256:hash(data)};
  const metadata=rust.codec('protocolMetadata',{}), controller=new AbortController();
  const context={operation:'TransferRecording',operationId:'local-1',generation:'1',requestId:'1',cancellationId:'aa',signal:controller.signal};
  const sink={id:'sink',kind:'file',scope};
  function common(kind,len) {const b=Buffer.alloc(len);b[0]=kind;b[1]=2;b.writeBigUInt64LE(BigInt(request.transport_session_id),4);return b;}
  function evidence(kind) {const b=common(kind,128);b.set(request.upload_session_uuid,12);b.set(request.recording,28);b.writeUInt32LE(3,44);b.writeUInt32LE(request.owner_revision,48);b.writeBigUInt64LE(330n,52);b.set(hash(data),60);b.set(hash(manifest),92);b.writeUInt32LE(1,124);return b;}
  function emit(characteristic,frame) {const wire=characteristic==='CHAR_LOCAL_WIFI_EVENT'?peer.seal(frame):frame;if(tamperReady&&frame[0]===0x90&&frame[14]===2)wire[wire.length-1]^=1;callbacks.get(metadata[characteristic])?.(frame[0] === 0x4a ? Buffer.from(wire) : new Uint8Array(wire));}
  const ble={async read(){calls.push('caps');return Uint8Array.from([2,2,16,0,31,0,0,0,3,0,185,0,182,0,182,0]);},
    async subscribe(address,accept,context){
      // BLE PLX stops delivering a monitor's notifications as soon as its signal aborts.
      callbacks.set(address.characteristicUuid,value=>{if(!context.signal.aborted)accept(value);});
      return {async remove(){calls.push('unsubscribe');callbacks.delete(address.characteristicUuid);}};
    },
    async write(address,bytes){
      if (address.characteristicUuid !== undefined) {
        if (address.characteristicUuid !== metadata.CHAR_LOCAL_WIFI_CONTROL) return;
        bytes = peer.open(bytes);
      }
      calls.push(`write:${bytes[0]}`);
      if(bytes[0]===0x11){const frame=common(0x90,16);frame[15]=0x11;emit('CHAR_LOCAL_WIFI_EVENT',frame);}
      if(bytes[0]===0x13 && history){
        const frame=common(0x91,160);
        frame.set(bytes.subarray(20),16);
        assert.equal(bytes.readBigUInt64LE(12),7n);
        if(history==='unknown')frame[12]=1;
        else {frame[14]=2;const prior=evidence(0xb1);prior.writeBigUInt64LE(7n,4);frame.set(prior,32);}
        if(history==='foreign')frame[16]^=1;
        emit('CHAR_LOCAL_WIFI_EVENT',frame);
      }
      if(bytes[0]===0x30||bytes[0]===0x32){
        request.transport_session_id=Buffer.from(bytes).readBigUInt64LE(4).toString();
        if(losePrepared){controller.abort();return;}
        const chunks=[];
        for(let offset=0;offset<manifest.length;offset+=130){
          const part=manifest.subarray(offset,offset+130),frame=common(0x43,52+part.length);
          frame.writeUInt16LE(manifest.length,12);frame.writeUInt16LE(offset,14);frame.writeUInt16LE(part.length,16);
          frame.set(hash(manifest),20);frame.set(part,52);chunks.push(frame);
        }
        const control=frame=>emit('CHAR_LOCAL_WIFI_EVENT',frame),storage=frame=>emit('CHAR_RECORDING_TRANSFER_V2',frame);
        const prepared=evidence(0xb0);
        if(prepareReplies)prepareReplies({control,storage,prepared,chunks,controller});
        else {control(prepared);chunks.forEach(storage);}
      }
      if(bytes[0]===0x10){const frame=common(0x90,131);frame[14]=2;frame[15]=0x10;frame[16]=2;frame.writeUInt16LE(36,17);frame.set([192,168,4,1],19);frame.writeUInt16LE(443,23);frame.writeUInt32LE(ttlSeconds,25);frame[29]=4;frame.set(Buffer.from('BOTA'),30);frame[34]=32;frame.fill(65,35,67);frame.fill(3,67,99);frame.fill(4,99,131);emit('CHAR_LOCAL_WIFI_EVENT',frame);}
      if(bytes[0]===0x12){const frame=common(0x90,16);frame[15]=0x12;const off=()=>emit('CHAR_LOCAL_WIFI_EVENT',frame);if(closeReply)closeReply(off);else off();}
      if(bytes[0]===0x31){if(loseFinish)controller.abort();else emit('CHAR_LOCAL_WIFI_EVENT',evidence(0xb1));}
    }};
  const files={async metadata(){return {durableUnits:String(file.length)};},async read(_,offset,count){return new Uint8Array(file.subarray(Number(offset),Number(offset)+count));},async truncate(_,offset){calls.push('truncate');file=file.subarray(0,Number(offset));},async flush(){calls.push('flush');},
    async append(_,offset,value){assert.equal(Number(offset),file.length);file=Buffer.concat([file,Buffer.from(value)]);calls.push('append');return {durableUnits:String(file.length)};}};
  const localWifi={async preflight(){calls.push('secure-ble');},async join(material){calls.push('join');assert.equal(material.password.length,32);if(failJoin)throw new Error('join-rejected');
    return {async open(plan){calls.push('get');calls.push(`range:${plan.offset}`);if (!sequenceIndex) assert.match(plan.path,/^\/recordings\/(02020202|03030303)-/);let offset=Number(plan.offset);
      return {response:{status:offset?206:httpStatus,content_length:String(330-offset),content_range:offset?`bytes ${offset}-329/330`:null,etag:plan.etag,content_encoding:null},
        async read(max,ctx){calls.push('read');reads++;onRead?.(reads);if(blockedRead===true||blockedRead===reads)return await new Promise((_,reject)=>{if(ctx.signal.aborted)reject(new Error('aborted'));else ctx.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});});
          if(offset===330)return null;const part=data.subarray(offset,offset+100);offset+=part.length;return new Uint8Array(part);},
        async close(){calls.push('reader-close');}};},async close(){calls.push('lease-close');}};}};
  const persistence={namespace:scope,async load(key){const value=saved.get(key)??null;return badReadback&&value?null:value;},async save(key,value){calls.push('save');saved.set(key,structuredClone(value));},async remove(key){saved.delete(key);}};
  const options={core:rust,ports:{ble,files,persistence,localWifi},request,sink,journalKey:'test',peripheralId:'device',maximumWriteBytes:182,
    gatt:async(_,body)=>body(),checkOwner(ctx){if(ctx.signal.aborted)throw new Error('aborted');},
    async inspect(prefix,flush){if(flush)await files.flush(sink);return {length:String(file.length),sha256:hash(file.subarray(0,Number(prefix)))};},
    async controlGrant(session){request.transport_session_id=session;return wrongGrantKey?JSON.stringify({...JSON.parse(peer.grant),control_key_base64:Buffer.alloc(32,9).toString('base64')}):peer.grant;},async sendSignedBlob(kind,bytes){assert.equal(kind,7);assert.deepEqual(Buffer.from(bytes),peer.envelope);},
    onTransferEvent(){},onCleanupFailure(){calls.push('cleanup-failed');}};
  return {host:new JsLocalWifiTransfer(options),metadata,options,context,controller,calls,saved,file:()=>file,reads:()=>reads,
    tamper(){const frame=common(0x90,16);frame[15]=0x11;const wire=peer.seal(frame);wire[wire.length-1]^=1;callbacks.get(metadata.CHAR_LOCAL_WIFI_EVENT)?.(wire);}};
}

function advertiseMarkers(f) {
  const read = f.options.ports.ble.read;
  f.options.ports.ble.read = (address, context) => address.characteristicUuid === f.metadata.CHAR_LOCAL_WIFI_MARKERS
    ? Uint8Array.of(1) : read(address, context);
}

for (const [name, code] of [
  ['ordinary recording', 'unexpected_event'],
  ['before manifest', 'unexpected_event'],
  ['stale session', 'invalid_input'],
  ['corrupt page', 'integrity_failed'],
  ['missing last page', 'timeout'],
  ['extra page', 'unexpected_event'],
  ['queue overflow', 'payload_too_large'],
  ['cancel on persist', 'operation_cancelled'],
]) test(`local WiFi rejects marked push (${name}) before hotspot OPEN and still drains OFF`, native, async () => {
  const f = fixture({ closeTimeout: name === 'missing last page' ? 120 : 2000,
    prepareReplies({ chunks, prepared, control, storage }) {
      const frames = markerFrames(prepared, markerDocs);
      control(prepared);
      if (name === 'before manifest') storage(frames[0]);
      chunks.forEach(storage);
      if (name === 'stale session') frames[0][4] ^= 1;
      if (name === 'corrupt page') frames.at(-1)[60] ^= 1;
      if (name === 'missing last page') frames.splice(-2);
      if (name === 'extra page') frames.push(frames.at(-1));
      if (name === 'queue overflow') frames.push(...Array(32).fill(frames.at(-1)));
      frames.forEach(storage);
    } });
  advertiseMarkers(f);
  f.options.appendMarker = async () => {
    if (name === 'cancel on persist') f.controller.abort();
  };
  try {
    await f.host.preflight(f.context);
    if (name !== 'ordinary recording') await f.host.requireMarkers(f.context, Array(32).fill(7));
    await assert.rejects(f.host.run(f.context, Array(32).fill(4)), { code });
  } finally { await f.host.close(); }
  assert.ok(!f.calls.includes('write:16') && !f.calls.includes('get') && !f.calls.includes('write:49'));
  assert.equal(f.calls.filter(x => x === 'write:18').length, 1);
  assert.equal(f.calls.filter(x => x === 'unsubscribe').length, 2);
});

for (const overflow of [false, true]) test(
  `local WiFi buffers marked bursts during seal readback only within the 1024 frame limit (overflow: ${overflow})`,
  native, async () => {
    const documents = [markerDocs[0], ...Array.from({ length: 10 }, (_, i) => markerDocument(3, 402, i + 2))];
    let burst;
    const f = fixture({ prepareReplies({ chunks, prepared, control, storage }) {
      control(prepared);
      chunks.forEach(storage);
      const frames = markerFrames(prepared, documents);
      frames.splice(0, 2).forEach(storage);
      burst = () => (overflow ? Array(1025).fill(frames[0]) : frames).forEach(storage);
    } });
    // Native replay starts one subprocess per RPC. Cache only the stateless
    // classification of the identical overflow frame during this burst.
    if (overflow && useNative) {
      const codec = f.options.core.codec;
      let cached;
      f.options.core.codec = (name, input) => {
        if (name === 'localWifiTransfer' && input.op === 'Event' && input.bytes[0] === 0x4a && input.bytes[12] === 1) {
          return cached ??= codec(name, input);
        }
        return codec(name, input);
      };
    }
    advertiseMarkers(f);
    let saved = 0;
    f.options.appendMarker = async fields => {
      assert.deepEqual(Buffer.from(fields.document), documents[saved]);
      if (saved++ === 0) burst();
      assert.ok(!f.calls.includes('write:16'));
    };
    try {
      await f.host.preflight(f.context);
      await f.host.requireMarkers(f.context, Array(32).fill(7));
      const transfer = f.host.run(f.context, Array(32).fill(4));
      if (overflow) await assert.rejects(transfer, { code: 'payload_too_large' });
      else await transfer;
      assert.equal(saved, overflow ? 1 : documents.length);
      assert.equal(f.calls.includes('write:16'), !overflow);
    } finally { await f.host.close(); }
  });

test('real Rust host path joins, downloads, persists, FINISHes and restores network before cloud handoff',native,async()=>{
  const f=fixture();await f.host.preflight(f.context);const result=await f.host.run(f.context,Array(32).fill(4));
  assert.equal(result.evidence.ciphertext_length,'330');assert.equal(result.manifest.length,580);assert.deepEqual(f.file(),Buffer.alloc(330,9));
  assert.ok(f.calls.indexOf('secure-ble')<f.calls.indexOf('write:48'));
  assert.ok(f.calls.indexOf('reader-close')<f.calls.indexOf('write:49'));
  assert.ok(f.calls.includes('lease-close'));assert.ok(f.calls.includes('write:18'));assert.equal(f.calls.filter(x=>x==='save').length,4);
  const saved=f.saved.get('encrypted-upload-v2/test/local-wifi');assert.ok(!JSON.stringify(saved).includes('password'));
  let forwarded=false;f.options.onTransferEvent=()=>{forwarded=true;};
  await f.options.ports.ble.write({},Uint8Array.of(0x12));assert.equal(forwarded,false);
  await f.host.close();assert.equal(f.calls.filter(x=>x==='unsubscribe').length,2);
  const restored=fixture({initialFile:f.file(),journal:saved});await restored.host.preflight(restored.context);await restored.host.run(restored.context,Array(32).fill(4));
  assert.ok(!restored.calls.includes('join'));assert.ok(!restored.calls.includes('get'));assert.ok(!restored.calls.includes('truncate'));await restored.host.close();
});
for (const early of [1, 5]) test(`local WiFi buffers early manifest chunks (count ${early}) until authenticated PREPARED`, native, async () => {
  const f = fixture({ prepareReplies({ control, storage, prepared, chunks }) {
    chunks.slice(0, early).forEach(storage);
    setImmediate(() => {
      f.calls.push('prepared');
      control(prepared);
      chunks.slice(early).forEach(storage);
    });
  } });
  await f.host.preflight(f.context);
  try {
    const result = await f.host.run(f.context, Array(32).fill(4));
    assert.ok(f.calls.indexOf('prepared') < f.calls.indexOf('write:16'));
    assert.deepEqual(Buffer.from(result.manifest), Buffer.alloc(580, 6));
    assert.deepEqual(f.file(), Buffer.alloc(330, 9));
  } finally { await f.host.close(); }
  assert.equal(f.calls.filter(x => x === 'write:18').length, 1);
});

test('early manifest rejection survives cancellation of the pending PREPARE write', native, async () => {
  const f = fixture({ prepareReplies({ storage, chunks }) {
    chunks[0][4] ^= 1;
    storage(chunks[0]);
  } });
  const ble = f.options.ports.ble, write = ble.write;
  ble.write = async (address, frame, response, context) => {
    await write(address, frame, response, context);
    if (context.signal.aborted) throw Error('GATT write cancelled');
  };
  await f.host.preflight(f.context);
  try {
    await assert.rejects(f.host.run(f.context, Array(32).fill(4)), { code: 'invalid_input' });
  } finally { await f.host.close(); }
  assert.ok(!f.calls.includes('write:16'));
});

for (const [name, code, prepareReplies] of [
  ['missing PREPARED', 'timeout', ({ storage, chunks }) => chunks.forEach(storage)],
  ['cancelled wait', 'operation_cancelled', ({ storage, chunks, controller }) => {
    chunks.forEach(storage);
    setImmediate(() => controller.abort());
  }],
  ['shared queue overflow', 'payload_too_large', ({ storage, chunks, control, prepared }) => {
    for (let i = 0; i < 32; i++) storage(chunks[0]);
    setImmediate(() => control(prepared));
  }],
  ['duplicate PREPARED', 'unexpected_event', ({ storage, chunks, control, prepared }) => {
    storage(chunks[0]); control(prepared); control(prepared); chunks.slice(1).forEach(storage);
  }],
  ['duplicate PREPARED after all chunks', 'unexpected_event', ({ storage, chunks, control, prepared }) => {
    chunks.forEach(storage); control(prepared); control(prepared);
  }],
  ['stale manifest session', 'invalid_input', ({ storage, chunks, control, prepared }) => {
    chunks[0][4] ^= 1; chunks.forEach(storage); control(prepared);
  }],
  ['plaintext PREPARED on storage', 'unexpected_event', ({ storage, prepared, chunks }) => {
    storage(prepared); chunks.forEach(storage);
  }],
  ['out-of-order offsets', 'integrity_failed', ({ storage, chunks, control, prepared }) => {
    storage(chunks[1]); control(prepared); storage(chunks[0]);
  }],
  ['changed manifest bytes', 'integrity_failed', ({ storage, chunks, control, prepared }) => {
    chunks[0][52] ^= 1; chunks.forEach(storage); control(prepared);
  }],
  ['wrong PREPARED owner', 'integrity_failed', ({ storage, chunks, control, prepared }) => {
    prepared[48] ^= 1; chunks.forEach(storage); control(prepared);
  }],
]) test(`local WiFi early manifest rejects ${name} before OPEN`, native, async () => {
  const f = fixture({ prepareReplies, closeTimeout: name === 'missing PREPARED' ? 50 : 1000 });
  await f.host.preflight(f.context);
  try {
    await assert.rejects(f.host.run(f.context, Array(32).fill(4)), { code });
  } finally { await f.host.close(); }
  assert.ok(!f.calls.includes('write:16'));
  assert.equal(f.calls.filter(x => x === 'write:18').length, 1);
  assert.equal(f.calls.filter(x => x === 'unsubscribe').length, 2);
});

test('event order diagnostics expose only labels and a throwing log handler cannot change the outcome', native, async () => {
  const { logger } = loadSource('../utils/logger.ts');
  const level = logger.getLevel(), events = [];
  logger.setLevel('warn');
  logger.setHandler(entry => {
    if (entry.message === '[LocalWiFi] Event order') events.push(entry.context);
    throw Error('host log sink unavailable');
  });
  try {
    for (const duplicate of [false, true]) {
      const f = fixture({ prepareReplies({ storage, control, chunks, prepared }) {
        chunks.forEach(storage);
        control(prepared);
        if (duplicate) control(prepared);
      } });
      try {
        await f.host.preflight(f.context);
        const run = f.host.run(f.context, Array(32).fill(4));
        if (duplicate) await assert.rejects(run, { code: 'unexpected_event' });
        else await run;
      } finally { await f.host.close(); }
    }
  } finally { logger.setHandler(null); logger.setLevel(level); }
  const early = { action: 'buffered', expected: 'prepared', received: 'manifest', source: 'storage' };
  assert.deepEqual(events, [early, early,
    { action: 'rejected', expected: 'end of manifest', received: 'prepared', source: 'control' }]);
});

test('bad HTTP and journal readback cannot emit FINISH; source is retained',native,async()=>{
  for(const config of [{httpStatus:206},{badReadback:true},{failJoin:true}]){
    const f=fixture(config);await f.host.preflight(f.context);await assert.rejects(f.host.run(f.context,Array(32).fill(4)));
    assert.ok(!f.calls.includes('write:49'));await f.host.close();assert.equal(f.calls.filter(x=>x==='unsubscribe').length,2);
  }
});
test('cancel joins the active reader and network lease before releasing subscriptions',native,async()=>{
  const f=fixture({blockedRead:true});await f.host.preflight(f.context);const run=f.host.run(f.context,Array(32).fill(4));
  while(!f.reads())await Promise.race([run,new Promise(resolve=>setTimeout(resolve,1))]);f.controller.abort();await assert.rejects(run);await f.host.close();
  assert.ok(!f.calls.includes('write:49'));assert.ok(f.calls.indexOf('reader-close')<f.calls.indexOf('lease-close'));
  assert.ok(f.calls.indexOf('lease-close')<f.calls.indexOf('unsubscribe'));
});

test('Stop can cancel an in-flight control monitor installation before PREPARE',native,async()=>{
  const f=fixture();
  let entered;
  const installing=new Promise(resolve=>{entered=resolve;});
  f.options.ports.ble.subscribe=async (_address,_accept,context)=>{
    entered();
    return new Promise((_,reject)=>context.signal.addEventListener('abort',()=>reject(Error('monitor cancelled')),{once:true}));
  };
  await f.host.preflight(f.context);
  const running=f.host.run(f.context,Array(32).fill(4));
  const stopped=assert.rejects(running,/monitor cancelled/);
  await installing;
  f.controller.abort();
  await stopped;
  await f.host.close();
  assert.ok(!f.calls.includes('write:48'));
});

test('Stop during the system Wi-Fi chooser receives the device OFF acknowledgement and releases both monitors',native,async()=>{
  const f=fixture({closeTimeout:100}),{createNativeLocalWifiPort}=loadSource('nativeLocalWifi.ts');
  let enteredJoin,failJoin;
  const joining=new Promise(resolve=>{enteredJoin=resolve;});
  f.options.ports.localWifi=createNativeLocalWifiPort({
    async preflight(){},async createLease(){return 'pending-lease';},
    join(){return new Promise((_,reject)=>{failJoin=reject;enteredJoin();});},
    async closeLease(handle){assert.equal(handle,'pending-lease');f.calls.push('native-close');failJoin(Error('chooser cancelled'));},
    async open(){assert.fail('cancelled join opened a reader');},async read(){assert.fail('cancelled join read data');},async closeReader(){},
  },{async assertOwner(){}});
  await f.host.preflight(f.context);
  const running=f.host.run(f.context,Array(32).fill(4));
  const outcome=running.then(()=>null,error=>error);
  await Promise.race([joining,running.then(()=>assert.fail('transfer ended before join'))]);
  f.controller.abort();
  try {
    assert.match((await outcome).message,/chooser cancelled/);
  } finally {
    await f.host.close();
  }
  assert.equal(f.calls.filter(x=>x==='native-close').length,1);
  assert.equal(f.calls.filter(x=>x==='write:18').length,1);
  assert.equal(f.calls.filter(x=>x==='unsubscribe').length,2);
  assert.ok(!f.calls.includes('cleanup-failed'));
});

for (const deliverOff of [true, false]) test(`Stop before READY drains the late reply and still requires OFF (OFF delivered: ${deliverOff})`,native,async()=>{
  const f=fixture({closeTimeout:100}), ble=f.options.ports.ble;
  const metadata=f.options.core.codec('protocolMetadata',{}), {subscribe,write}=ble;
  let opening=false, closing=false, delayed;
  ble.subscribe=(address,accept,...rest)=>subscribe(address,frame=>{
    if(address.characteristicUuid===metadata.CHAR_LOCAL_WIFI_EVENT) {
      if(opening) {
        delayed=()=>accept(frame);
        f.controller.abort();
        return;
      }
      if(closing && !deliverOff)return;
    }
    accept(frame);
  },...rest);
  ble.write=async(address,frame,...rest)=>{
    opening=frame[0]===metadata.LOCAL_WIFI_LINK_OPEN;
    closing=frame[0]===metadata.LOCAL_WIFI_LINK_CLOSE;
    if(closing && delayed){delayed();delayed=undefined;}
    return write(address,frame,...rest);
  };
  await f.host.preflight(f.context);
  const run=f.host.run(f.context,Array(32).fill(4));
  if(deliverOff) {
    await assert.rejects(run,{code:'operation_cancelled'});
    await f.host.close();
    assert.equal(f.calls.filter(x=>x==='write:18').length,1);
    assert.ok(!f.calls.includes('cleanup-failed'));
  } else {
    await assert.rejects(run,{code:'cleanup_incomplete'});
    await assert.rejects(f.host.close(),{code:'cleanup_incomplete'});
  }
  assert.ok(!f.calls.includes('join'));
});

test('CLOSE timeout cancels and joins a submitted BLE write while the phone lease is released',native,async()=>{
  const f=fixture({closeTimeout:25}), write=f.options.ports.ble.write;
  let release, cleanupSignal, entered;
  const closing=new Promise(resolve=>{entered=resolve;});
  f.options.ports.ble.write=async (address,frame,response,context)=>{
    if(f.calls.includes('write:49')) {
      cleanupSignal=context.signal;entered();
      await new Promise(resolve=>{
        release=resolve;
        context.signal.addEventListener('abort',resolve,{once:true});
      });
      if(context.signal.aborted) throw Error('cancelled BLE write');
    }
    return write(address,frame,response,context);
  };
  await f.host.preflight(f.context);
  const run=f.host.run(f.context,Array(32).fill(4));
  const result=run.then(()=>({completed:true}),error=>({error}));
  try {
    await Promise.race([closing,new Promise((_,reject)=>setTimeout(()=>reject(Error('CLOSE write was never submitted')),5000))]);
    const settled=await Promise.race([result,new Promise(resolve=>setTimeout(()=>resolve(null),5000))]);
    assert(settled,'CLOSE must not hang behind a blocked BLE write');
    assert.equal(settled.error?.code,'cleanup_incomplete');
    assert.equal(cleanupSignal.aborted,true);
    assert(f.calls.includes('lease-close'));
    assert(f.calls.includes('cleanup-failed'));
  } finally {
    release?.(); await result;
    f.options.ports.ble.write=write;
    // The peer did not receive that encrypted counter; a retry need not succeed.
    await f.host.close().catch(error=>assert.equal(error.code,'cleanup_incomplete'));
  }
});

for (const [entry, label] of [
  [false, 'Rust workflow'], [true, 'public SDK entry'],
  ['native-bridge', 'public SDK with native OS bridge'], ['ble-handoff', 'public SDK switching from BLE'],
]) {
  test(`existing ${label} keeps cloud reconciliation and receipt as the only CONFIRM gate`, native, () => exerciseUpload(entry));
}

for (const [stage, expected] of [
  ['admission', 'rejects before cloud preparation and permits manual retry'],
  ['prepare', 'reports a switch turned off after admission'],
  ['join', 'preserves the switch error through CLOSE and native cleanup'],
  ['complete', 'finishes a cached WiFi transfer with the radio off'],
  ['complete-via-ble', 'delivers a published WiFi receipt on BLE retry with the radio off'],
]) {
  test(`public SDK ${expected}`, native, () => exerciseUpload('native-bridge', stage));
}

test('public WiFi cancellation on progress drains the lease and retains only verified bytes', native,
  () => exerciseUpload('cancel-on-progress'));

test('Rust workflow marked local WiFi uses the same scoped marker file sink as BLE', native,
  () => exerciseUpload(false, undefined, 'success'));

test('public SDK marked local WiFi handoff reuses BLE audio but never an old marker export', native,
  () => exerciseUpload('ble-handoff', undefined, 'success'));

test('marked WiFi ignores a time sync whose low byte matches LINK_QUERY', native, async t => {
  const now = Date.UTC(2026, 11, 21, 11, 57, 5);
  assert.equal((now / 1000) & 0xff, 0x11);
  t.mock.timers.enable({ apis: ['Date'], now });
  await exerciseUpload(true, undefined, 'success');
});

for (const scenario of ['success', 'retry', 'unsupported', 'lost capability', 'bad replay',
  'bad readback', 'audio receipt only', 'receipt rejected', 'stale documents', 'stale receipt',
  'lost status', 'wrong status', 'wrong length', 'no terminal', 'status failed']) {
  test(`public SDK marked local WiFi with early BLE push and paired receipts: ${scenario}`, native,
    () => exerciseUpload(true, undefined, scenario));
}

async function exerciseUpload(publicEntry, disabledAt, markerCase) {
  const switching = publicEntry === 'ble-handoff';
  const viaBle = disabledAt === 'complete-via-ble';
  const complete = disabledAt === 'complete' || viaBle;
  const prepareReplies = markerCase ? ({ chunks, prepared, storage, control }) => {
    chunks.forEach(storage);
    const pushed = markerCase === 'stale documents'
      ? markerDocs.map(doc => Buffer.from(doc).fill(42, 32, 64)) : markerDocs;
    markerFrames(prepared, pushed).forEach(storage);
    setImmediate(() => control(prepared));
  } : undefined;
  const f = switching ? fromBle(150, undefined, prepareReplies)
    : fixture({ initialFile: complete ? Buffer.alloc(330,9) : undefined, prepareReplies });
  const {request,core:rust,sink,ports} = f.options;
  const documents = markerCase ? markerFiles(ports.files, f.calls, markerCase) : null;
  const disabled = () => { throw Object.assign(new Error('private native detail'), {code:'local_wifi_disabled'}); };
  let preflights = 0;
  if (publicEntry === 'native-bridge') {
    const { createNativeLocalWifiPort } = loadSource('nativeLocalWifi.ts');
    const source = ports.localWifi;
    let lease, reader;
    ports.localWifi = createNativeLocalWifiPort({
      async preflight() {
        preflights++;
        if (complete || (disabledAt === 'admission' && preflights === 1) || (disabledAt === 'prepare' && preflights === 2)) disabled();
      },
      async createLease() { f.calls.push('native-create'); return 'native-lease'; },
      async join(id,json) {
        if (disabledAt === 'join') disabled();
        assert.equal(id,'native-lease');
        lease=await source.join({password:Buffer.from(JSON.parse(json).password)},f.context);
      },
      async open(id,json) { assert.equal(id,'native-lease'); reader=await lease.open(JSON.parse(json),f.context); const r=reader.response;
        return JSON.stringify({status:r.status,headers:{'content-length':r.content_length,etag:r.etag,...(r.content_range?{'content-range':r.content_range}:{})}}); },
      async read(id,max) { assert.equal(id,'native-lease'); const bytes=await reader.read(max,f.context); return bytes===null?null:Buffer.from(bytes).toString('base64'); },
      async closeReader(id) { assert.equal(id,'native-lease'); await reader?.close(); },
      async closeLease(id) { assert.equal(id,'native-lease'); f.calls.push('native-close'); await lease?.close(); },
    }, {
      assertOwner: () => source.preflight(),
      onControlRenewalRequired: () => f.calls.push('unexpected-renewal'),
    });
  }
  const metadata=rust.codec('protocolMetadata',{}), listeners=new Map(), realWrite=ports.ble.write, realRead=ports.ble.read, realSubscribe=ports.ble.subscribe;
  const vectors=JSON.parse(readFileSync(new URL('../../../../../protocol/vectors/encrypted-upload-v2.json',import.meta.url),'utf8'));
  const vector=name=>Buffer.from(vectors.cases.find(v=>v.name===name).inputHex,'hex');
  const constants=readFileSync(new URL('../../../../../core/device-sdk-core/src/generated/protocol.rs',import.meta.url),'utf8');
  const offset=name=>Number(constants.match(new RegExp(`pub const ${name}: usize = (\\d+);`))[1]);
  const authorization=vector('authorization-development'), receipt=vector('completion-receipt');
  for(const [prefix,document] of [['UPLOAD_AUTHORIZATION_V2',authorization],['COMPLETION_RECEIPT_V2',receipt]]){
    document.set(request.upload_session_uuid,offset(`${prefix}_UPLOAD_SESSION_UUID_OFFSET`));
    document.set(request.recording,offset(`${prefix}_RECORDING_UUID_OFFSET`));
    document.writeUInt32LE(request.recording_generation,offset(`${prefix}_RECORDING_GENERATION_OFFSET`));
    document.writeUInt32LE(request.owner_revision,offset(`${prefix}_UPLOAD_OWNER_REVISION_OFFSET`));
    document.set(request.ciphertext_sha256,offset(`${prefix}_CIPHERTEXT_SHA256_OFFSET`));
  }
  if (switching) authorization[offset('UPLOAD_AUTHORIZATION_V2_FLAGS_OFFSET')] |= 8;
  authorization[offset('UPLOAD_AUTHORIZATION_V2_ALLOWED_CHANNEL_MASK_OFFSET')]=8;
  authorization[offset('UPLOAD_AUTHORIZATION_V2_EFFECTIVE_POLICY_OFFSET')]=1;
  authorization.writeBigUInt64LE(330n,offset('UPLOAD_AUTHORIZATION_V2_MINIMUM_CIPHERTEXT_LENGTH_OFFSET'));
  authorization.writeBigUInt64LE(330n,offset('UPLOAD_AUTHORIZATION_V2_MAXIMUM_CIPHERTEXT_LENGTH_OFFSET'));
  let attempt=0,state=0,uploadAuthorizationInstalled=false;
  const status = () => {
    const frame = Buffer.alloc(24);
    frame[0] = 2; frame[1] = markerCase === 'no terminal' ? 8 : 9;
    if (markerCase === 'status failed') frame.writeUInt16LE(1, 2);
    frame.writeBigUInt64LE(BigInt(request.transport_session_id) + (markerCase === 'wrong status' ? 1n : 0n), 4);
    frame.writeBigUInt64LE(markerCase === 'wrong length' ? 329n : 330n, 12);
    frame[20] = 100; frame[21] = 3;
    return frame;
  };
  ports.randomBytes=n=>new Uint8Array(n).fill(1);
  ports.ble.subscribe=async(address,accept,...args)=>{listeners.set(address.characteristicUuid,accept);const sub=await realSubscribe(address,accept,...args);return {async remove(){listeners.delete(address.characteristicUuid);await sub.remove();}};};
  ports.ble.read=async(address,...args)=>{
    if (address.characteristicUuid === metadata.CHAR_TRANSFER_STATUS_V2) {
      assert.ok(markerCase === 'lost status' || markerCase === 'no terminal');
      f.calls.push('status-read');
      return status();
    }
    if (address.characteristicUuid === metadata.CHAR_LOCAL_WIFI_MARKERS) {
      assert.ok(markerCase, 'ordinary transfer must not probe marker support');
      const unavailable = markerCase === 'unsupported' ||
        (markerCase === 'lost capability' && f.calls.includes('blob:4'));
      return Uint8Array.of(unavailable ? 0 : 1);
    }
    if(address.characteristicUuid!==metadata.CHAR_UPLOAD_CONTEXT_V2)return realRead(address,...args);
    const payload=Buffer.alloc(state===1?16:state===2?116:0,7), frame=Buffer.alloc(12+payload.length);
    frame[0]=0x66;frame[1]=2;frame[2]=state;frame.writeUInt32LE(attempt,4);frame.writeUInt16LE(payload.length,10);frame.set(payload,12);return new Uint8Array(frame);
  };
  ports.ble.write=async(address,value,...args)=>{
    if(address.characteristicUuid===metadata.CHAR_UPLOAD_CONTEXT_V2){attempt=Buffer.from(value).readUInt32LE(4);state=1;return;}
    if(address.characteristicUuid===metadata.CHAR_TRANSFER_SIGNED_BLOB_V2){
      if(value[0]===vector('ble-blob-commit')[0]){const result=vector('ble-blob-result');result[2]=value[2];Buffer.from(value).copy(result,4,4,8);result.writeUInt16LE(0,8);
        if(value[2]===1 || value[2]===5)uploadAuthorizationInstalled=true;
        if (value[2] === 6 && markerCase === 'receipt rejected') result.writeUInt16LE(6, 8);
        f.calls.push('blob:' + value[2]);if(value[2]===3)state=2;if(value[2]===4)state=3;listeners.get(address.characteristicUuid)(new Uint8Array(result));}return;
    }
    if(address.characteristicUuid===metadata.CHAR_TRANSFER_CONTROL_V2){
      const parsed=rust.codec('decodeEncryptedUploadV2Transfer',{bytes:Array.from(value)});assert.equal(parsed.kind,'confirm');f.calls.push('confirm');
      const terminal = listeners.get(metadata.CHAR_TRANSFER_STATUS_V2);
      assert.equal(Boolean(terminal), Boolean(markerCase));
      if (terminal && markerCase !== 'lost status') setImmediate(() => terminal(status()));
      return;
    }
    return realWrite(address,value,...args);
  };
  const doc=(magic,size)=>{const b=Buffer.alloc(size);b.write(magic);b.writeUInt16LE(1,8);b.writeUInt16LE(size,10);return new Uint8Array(b);};
  const material={async localWifiControlGrant(...args){assert.equal(uploadAuthorizationInstalled,true);return f.options.controlGrant(...args);},async authorization(){return new Uint8Array(authorization);},uploadContext:{async challenge(){return doc('BOTACTXQ',196);},async result(){return doc('BOTACTXR',264);}},
    async reconcileStaging(){f.calls.push('reconcile');return false;},async stageCiphertext(){throw new Error('Reconciled ciphertext must not be PUT twice');},
    async submitManifest(){f.calls.push('submit-manifest');},async finalize(){f.calls.push('finalize');},async completionReceipt(){f.calls.push('receipt');return new Uint8Array(receipt);},
    async confirmed(){f.calls.push('confirmed');},async cancel(){f.calls.push('cancel');}};
  if (markerCase) {
    ports.files.open = async id => ({ ...sink, id });
    material.authorization = async () => Buffer.concat([authorization, Buffer.alloc(176, 4), markerDocument(0x1003, 280, 4)]);
    material.submitMarkers = async handles => {
      f.calls.push('submit-markers');
      assert.equal(handles.length, markerDocs.length);
      handles.forEach(({ index, count, sha256, handle }, i) => {
        assert.equal(index, i);
        assert.equal(count, markerDocs.length);
        assert.deepEqual(sha256, hash(markerDocs[i]));
        assert.deepEqual(documents.get(handle.id), markerDocs[i]);
      });
    };
    material.completionReceipt = async () => {
      f.calls.push('receipt');
      const proof = markerDocument(0x1002, 296, 5);
      if (markerCase === 'stale receipt') proof.fill(42, 32, 64);
      return markerCase === 'audio receipt only' ? receipt.slice() : Buffer.concat([receipt, proof]);
    };
  }
  let destroy, retainedBleKey;
  if (publicEntry) {
    const { createJsDeviceAdapter } = loadSource('deviceAdapter.ts');
    const { createBotaDeviceSDK } = loadSource('../client.ts');
    const values = new Map([
      [metadata.CHAR_SERIAL_NUMBER, Buffer.from(request.device)], [metadata.CHAR_MODEL_NUMBER, Buffer.from('Bota Note')],
      [metadata.CHAR_FIRMWARE_REVISION, Buffer.from('1.0.19')], [metadata.CHAR_HARDWARE_REVISION, Buffer.from('rev1')],
      [metadata.CHAR_PAIRING_STATE, Uint8Array.of(2)],
      [metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_V2, Uint8Array.from([1,2,24,0,127,1,0,0,0,4,0,4,244,0,16,0,8,0,0,0,16,0,0,0])],
    ]);
    if (switching) {
      values.get(metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_V2)[5] |= 2;
      material.transfer = f.options.transfer;
    }
    const priorRead=ports.ble.read;
    Object.assign(ports, { apiVersion:1, platform:'test' });
    Object.assign(ports.ble, { async scan(){return {async remove(){}};},async connect(){},async discoverServices(){},async disconnect(){},async getMtu(){return 185;},
      async read(address,...args){
        if(address.characteristicUuid===metadata.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT) {
          throw Object.assign(new Error('Optional extension absent'),{code:'characteristic_not_found',...address});
        }
        return values.get(address.characteristicUuid) ?? priorRead(address,...args);
      } });
    Object.assign(ports.files,{ async open(id){return { ...sink,id };},async finalize(){} });
    ports.files.remove ??= async () => {};
    const adapter=createJsDeviceAdapter(rust,ports), sdk=createBotaDeviceSDK(adapter);
    await sdk.configure({logLevel:'none'});
    const connected=await adapter.connectSelected({id:'device',name:'Bota Note',rssi:-50});
    const uuid=bytes=>Buffer.from(bytes).toString('hex').replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5');
    const recording={uuid:uuid(request.recording),generation:3,storageFormat:3,
      ciphertextLength:'330',ciphertextSha256:Buffer.from(request.ciphertext_sha256).toString('hex')};
    if (markerCase) recording.markersRequired = true;
    const identity=rust.codec('encryptedUploadV2LocalIdentity',{scope:ports.persistence.namespace,serialNumber:request.device,recording});
    // The two transports now share a capture. Invalid state for this capture
    // must fail closed, while a different recording stays untouched.
    const key=`encrypted-upload-v2/${identity.journalKey}`;
    if (markerCase === 'retry' || markerCase === 'bad replay') {
      const digest = createHash('sha256').update(authorization).digest('hex');
      const retained = Buffer.from(markerDocs[0]);
      if (markerCase === 'bad replay') retained[42] ^= 1;
      documents.set(`${key}/marker/${digest}/0`, retained);
    }
    if (switching && markerCase) documents.set(`${key}/marker/0`, Buffer.from([15]));
    const invalid={sentinel:'invalid checkpoint'};
    f.saved.set(key,invalid);
    let admitted=false;
    await assert.rejects(sdk.recordings.syncEncryptedRecordingV2(connected,recording,async()=>{
      admitted=true;throw new Error('unexpected admission');
    },undefined,{transport:'local_wifi'}));
    assert.equal(admitted,false);
    assert.deepEqual(f.saved.get(key),invalid);
    f.saved.delete(key);
    preflights = 0;
    if (switching) {
      const checkpoint = f.options.savedTransfer.checkpoint;
      f.saved.delete(bleKey);
      f.saved.set(key, { version: 1, scope: ports.persistence.namespace, sinkRegistrationId: identity.sinkId, checkpoint,
        receiverCheckpoint: { revision: 2, highest_contiguous_sequence: 1, next_ciphertext_offset: '150', prefix_sha256: checkpoint.prefix_sha256 } });
    }
    retainedBleKey=key+'-different-recording';
    f.saved.set(retainedBleKey,{sentinel:'BLE checkpoint must remain untouched'});
    if (complete) {
      const first = fixture();
      await runTransfer(first);
      f.saved.set(key+'/local-wifi', { ...first.saved.get(wifiKey), sinkId:identity.sinkId });
      material.transfer = {transport:'local_wifi', published:true};
    }
    let profiles = 0;
    const downloaded = [];
    const stop = new AbortController();
    const sync = () => sdk.recordings.syncEncryptedRecordingV2(connected,recording,async context=>{
      profiles++;
      assert.equal(context.capability.localWifiRawValueHex,viaBle ? undefined : '020210001f0000000300b900b600b600');
      assert.equal(context.checkpoint,undefined);
      return {profile:'encrypted_upload_v2',uploadSessionId:uuid(request.upload_session_uuid),ownerRevision:request.owner_revision,securityPolicy:'v2_preferred',
        materialRegistrationId:adapter.registerMaterial(context.operationId,material)};
    }, progress => {
      if (progress.phase === 'transfer' || progress.phase === 'transferring') {
        assert.equal(progress.recordingUuid, recording.uuid);
        assert.equal(progress.totalBytes, '330');
        downloaded.push(progress.completedBytes);
        if (publicEntry === 'cancel-on-progress') stop.abort();
      }
    },{transport:viaBle ? 'ble' : 'local_wifi', signal:stop.signal});
    if (markerCase && !['success', 'retry', 'lost status'].includes(markerCase)) {
      try {
        await assert.rejects(sync(), error => {
          if (markerCase === 'unsupported' || markerCase === 'lost capability') {
            assert.equal(error.code, 'BOTA_UPLOAD_WIFI_MARKERS_UNSUPPORTED');
          }
          return true;
        });
        if (markerCase === 'unsupported' || markerCase === 'lost capability') {
          assert.equal(profiles, markerCase === 'unsupported' ? 0 : 1);
          assert.ok(!f.calls.includes('blob:5'));
        }
        if (markerCase === 'bad readback' || markerCase === 'bad replay') assert.ok(f.calls.includes('marker-readback'));
        const statusFailure = ['wrong status', 'wrong length', 'no terminal', 'status failed'].includes(markerCase);
        if (markerCase === 'stale documents') assert.equal(documents.size, 0);
        if (statusFailure || ['audio receipt only', 'receipt rejected', 'stale receipt'].includes(markerCase)) {
          assert.ok(f.calls.includes('receipt') && f.saved.has(key + '/local-wifi'));
          assert.equal(documents.size, markerDocs.length);
        } else assert.ok(!f.calls.includes('write:16') && !f.calls.includes('submit-manifest'));
        assert.equal(f.calls.includes('blob:6'), statusFailure || markerCase === 'receipt rejected');
        assert.equal(f.calls.includes('confirm'), statusFailure);
        assert.ok(!f.calls.includes('confirmed'));
        assert.ok(!f.calls.includes('marker-remove'));
        assert.equal(listeners.size, 0);
      } finally { await adapter.destroy(); }
      return;
    }
    if (publicEntry === 'cancel-on-progress') {
      await assert.rejects(sync(), { code: 'operation_cancelled' });
      assert.deepEqual(downloaded, ['100']);
      assert.equal(f.file().length, 100);
      assert.ok(f.saved.has(key + '/local-wifi'));
      for (const action of ['reader-close', 'lease-close', 'write:18']) assert.ok(f.calls.includes(action));
      assert.ok(!f.calls.includes('submit-manifest') && !f.calls.includes('confirm'));
      assert.equal(listeners.size, 0);
      await adapter.destroy();
      return;
    }
    if (disabledAt && !complete) {
      await assert.rejects(sync(), error => error.code === 'local_wifi_disabled' && error.retryable === false &&
        !error.message.includes('private native detail'));
      assert.equal(profiles, disabledAt === 'admission' ? 0 : 1);
      assert.equal(f.calls.includes('write:16'), disabledAt === 'join');
      assert.equal(f.calls.includes('write:18'), disabledAt === 'join');
      assert.equal(f.calls.includes('native-close'), disabledAt === 'join');
      assert.ok(!f.calls.includes('confirm') && !f.calls.includes('get'));
      if (disabledAt !== 'admission') {
        assert.equal(listeners.size,0);
        await adapter.destroy();
        return;
      }
      // The phone radio is now on. Retry the same recording on the same SDK.
    }
    await sync();
    if (publicEntry === true) assert.deepEqual(downloaded, ['100', '200', '300', '330']);
    if (switching) assert.deepEqual(downloaded, ['250', '330']);
    if (complete) assert.deepEqual(downloaded, []);
    if (complete) assert.ok(preflights > 0 && !f.calls.includes('write:16') && !f.calls.includes('native-create'));
    if (switching) assert.ok(f.calls.includes('range:150'));
    destroy=()=>adapter.destroy();
  } else {
    const executor=new BotaJsHostExecutor(rust,ports);
    const host=new JsEncryptedUploadV2Host({core:rust,ports,request,sink,journalKey:'test',material,peripheralId:'device',maximumWriteBytes:182,
      gatt:(context,body)=>executor.gatt(context,body),checkOwner:context=>executor.check(context)});
    executor.registerHandler('EncryptedUploadV2',host.handle);
    const result=await executor.run({TransferEncryptedRecording:{request}},{operation:'TransferRecording',operationId:'local-composed',
      capabilities:['Ble','Persistence','Progress','HostMaterial','RecordingSink','NetworkTransfer']});
    assert.ok(result.notifications.some(v=>v.Completed));
    destroy=()=>executor.destroy();
  }
  assert.deepEqual(f.calls.filter(v=>['reconcile','submit-manifest','finalize','receipt','confirm','confirmed','cancel'].includes(v)),
    ['reconcile','submit-manifest','finalize','receipt','confirm','confirmed']);
  if (markerCase) {
    assert.equal(f.calls.includes('status-read'), markerCase === 'lost status');
    const ordered = ['blob:5', 'blob:7', ...(markerCase === 'retry' ? ['marker-readback'] : []),
      'marker-flush', 'marker-readback', 'marker-flush', 'marker-readback',
      'marker-flush', 'marker-readback', 'write:16', 'get', 'write:49', 'write:18', 'submit-manifest', 'submit-markers',
      'receipt', 'blob:6', 'confirm', 'confirmed', ...markerDocs.map(() => 'marker-remove')];
    assert.deepEqual(f.calls.filter(c => ordered.includes(c)), ordered);
    assert.deepEqual([...documents.values()], switching ? [Buffer.from([15])] : []);
  }
  assert.ok(!f.calls.includes('unexpected-renewal'));
  if (retainedBleKey) assert.deepEqual(f.saved.get(retainedBleKey),{sentinel:'BLE checkpoint must remain untouched'});
  assert.equal([...f.saved.keys()].filter(key=>key.startsWith('encrypted-upload-v2/') && key!==retainedBleKey).length,0);
  assert.equal(listeners.size,0);await destroy();
}

test('partial download resumes its exact Range and lost FINISH retries without a second GET',native,async()=>{
  for (const config of [{badReadback:true},{loseFinish:true}]) {
    const first=fixture(config);await first.host.preflight(first.context);
    await assert.rejects(first.host.run(first.context,Array(32).fill(4)));await first.host.close();
    const journal=first.saved.get('encrypted-upload-v2/test/local-wifi');assert.ok(journal);
    const resumed=fixture({initialFile:first.file(),journal});await resumed.host.preflight(resumed.context);
    await resumed.host.run(resumed.context,Array(32).fill(4));
    assert.equal(resumed.calls.filter(v=>v==='get').length,config.loseFinish?0:1);
    assert.equal(resumed.calls.filter(v=>v==='truncate').length,0);
    assert.deepEqual(resumed.file(),Buffer.alloc(330,9));await resumed.host.close();
  }
});
test('missing secure platform primitives fail before any admission/control write',native,async()=>{
  const f=fixture();delete f.options.ports.localWifi;
  await assert.rejects(f.host.preflight(f.context),{code:'unsupported_capability'});
  assert.ok(!f.calls.some(v=>v.startsWith('write:')));await f.host.close();
});

test('an older core cannot silently interpret the local request as BLE and truncate its file',()=>{
  const ports={persistence:{namespace:'scope'},files:{async truncate(){throw new Error('Must not truncate');}}};
  assert.throws(()=>new JsEncryptedUploadV2Host({core:{codec:()=>({})},ports,request:{local_wifi:true},journalKey:'old-core',
    sink:{id:'sink',kind:'file',scope:'scope'},checkOwner(){}}),{code:'unsupported_capability'});
});

test('cancel after attempted PREPARE still closes the operation even before AP OPEN',native,async()=>{
  const f=fixture({losePrepared:true});await f.host.preflight(f.context);
  await assert.rejects(f.host.run(f.context,Array(32).fill(4)));await f.host.close();
  assert.ok(f.calls.includes('write:48'));assert.ok(f.calls.includes('write:18'));
  assert.ok(!f.calls.includes('write:16'));assert.ok(!f.calls.includes('write:49'));
});

for (const securityFailure of [{tamperReady:true},{wrongGrantKey:true}]) test('unauthenticated control never exposes material to native join',native,async()=>{
 const f=fixture(securityFailure);await f.host.preflight(f.context);
 await assert.rejects(f.host.run(f.context,Array(32).fill(4)));
 await f.host.close().catch(()=>{});
 assert.ok(!f.calls.includes('join'));assert.ok(!f.calls.includes('get'));assert.ok(!f.calls.includes('write:49'));
});

test('authentication failure cancels an in-flight socket read promptly',native,async()=>{
 const f=fixture({blockedRead:true});await f.host.preflight(f.context);
 const run=f.host.run(f.context,Array(32).fill(4));const settled=run.then(()=>true,()=>true);
 try {
  while(!f.reads())await Promise.race([run,new Promise(resolve=>setTimeout(resolve,1))]);
  f.tamper();
  assert.equal(await Promise.race([settled,new Promise(resolve=>setTimeout(()=>resolve(false),250))]),true);
  assert.ok(f.calls.includes('reader-close'));assert.ok(f.calls.includes('lease-close'));
  assert.ok(!f.calls.includes('write:49'));
 } finally {f.controller.abort();await settled;await f.host.close().catch(()=>{});}
});

test('completed local control retires its key before the independent cloud handoff',native,async()=>{
 const f=fixture();await f.host.preflight(f.context);await f.host.run(f.context,Array(32).fill(4));
 try {
  assert.ok(f.calls.includes('control-free'));
  f.tamper();f.host.assertHealthy(f.context);
 } finally {await f.host.close().catch(()=>{});}
});


// Compose the actual managed journal reducer, nonce recovery and transfer receiver.
// The mock boundary is server/device IO, never checkpoint authorization policy.
for (const [retained, failure] of [[200,null],[330,null],[330,'save'],[200,'corrupt']]) test(`managed nonce recovery reuses ${retained} durable bytes across restart (${failure??'success'})`, native, async () => {
  const first=fixture();
  await first.host.preflight(first.context);await first.host.run(first.context,Array(32).fill(4));await first.host.close();
  const journal=structuredClone(first.saved.get('encrypted-upload-v2/test/local-wifi'));
  journal.checkpoint.next_ciphertext_offset=String(retained);
  journal.checkpoint.prefix_sha256=hash(first.file().subarray(0,retained));
  await recoverWithManagedNonce(first.file().subarray(0,retained),journal,failure);
});

async function recoverWithManagedNonce(initialFile,journal,failure) {
  const retained=initialFile.length, expected=Buffer.alloc(330,9);
  const next=fixture({initialFile,journal,successor:true,manifestByte:8});
  const sessionId=n=>Array(16).fill(n).map(x=>x.toString(16).padStart(2,'0')).join('').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/,'$1-$2-$3-$4-$5');
  const durable=new Map(), materials=new Map(), requests=[];
  let nonce='01'.repeat(16), backend;
  const authorization=n=>Buffer.alloc(408,7).fill(n===1?1:2,136,152);
  const session=n=>({profile:'encrypted_upload_v2',session_id:sessionId(n),owner_revision:n===1?5:6,
    policy:'v2_required',authorization_base64:authorization(n).toString('base64'),authorization_sha256:Buffer.from(hash(authorization(n))).toString('hex'),
    expires_at:'2030-01-01T00:00:00Z',state:'staging',channel:'local_wifi',ciphertext_length:330,ciphertext_sha256:Buffer.from(hash(expected)).toString('hex')});
  const input=operationId=>({operationId,scope:{apiOrigin:'https://api.example.com',apiBasePath:'/v1',accountId:'a',projectId:'p',organizationId:'org',environment:'production',endUserId:'eu_1',deviceId:'dev_1',bindingGeneration:2,serialNumber:'BOTA1',nativeDeviceId:'ble-id',scopeKey:'account/project/binding'},
    recording:{uuid:sessionId(2),generation:3,ciphertextLength:'330',ciphertextSha256:session(1).ciphertext_sha256,startedAtMs:'1704067200123',durationMs:'1000',plaintextLength:'38',storageFormat:3},
    capability:{rawValueHex:'00'.repeat(24),flags:0x37f,localWifiRawValueHex:'020210001f0000000300b900b600b600'}});
  const options={core:next.options.core,files:next.options.ports.files,context:operationId=>({...next.context,operationId}),now:()=>1704067200000,wait:async()=>{},
    persistence:{namespace:'account/project/binding',async load(key){return structuredClone(durable.get(key)??null);},async save(key,value){durable.set(key,structuredClone(value));},async remove(key){durable.delete(key);}},
    requestCredentials:async()=>'fresh-token',readNonce:async()=>nonce,
    registerMaterial(id,material){materials.set(id,material);return `material:${id}`;},unregisterMaterial(id){materials.delete(id.replace('material:',''));},uploadFile:async()=>{throw new Error('Unexpected PUT');},
    fetch:async(url,request)=>{requests.push(url);let value;
      if(url.endsWith('/recordings'))value={id:'rec_1'};
      else if(url.endsWith('/sessions')||url.endsWith(sessionId(1)))value=session(1);
      else if(url.endsWith('/recover')||url.endsWith(sessionId(3)))value=session(3);
      else throw new Error(`Unexpected route ${url}`);
      return {url,status:200,async text(){return JSON.stringify(value);}};}};
  try {
    backend=createJsEncryptedUploadV2Backend(options);
    await backend.prepare(JSON.stringify(input('old')));await backend.dispose();
    nonce='02'.repeat(16);backend=createJsEncryptedUploadV2Backend(options);
    const selection=JSON.parse(await backend.prepare(JSON.stringify(input('recovered'))));
    assert.equal(selection.uploadSessionId,sessionId(3));await backend.dispose();
    // Restart after server recovery but before the local checkpoint is migrated.
    backend=createJsEncryptedUploadV2Backend(options);
    await backend.prepareWithRecovery(JSON.stringify(input('local-1')),undefined,undefined,{onHandoverState:phase=>phases.push(phase)});
    next.options.recovery=(checkpoint,context)=>materials.get('local-1').localWifiRecovery(checkpoint,context);
    if(failure==='save')next.options.ports.persistence.save=async()=>{throw new Error('disk unavailable');};
    if(failure==='corrupt')next.options.inspect=async()=>({length:String(retained),sha256:Array(32).fill(99)});
    await next.host.preflight(next.context);
    if(failure){
      await assert.rejects(next.host.run(next.context,Array(32).fill(4)));
      assert.equal(next.calls.includes('get'),false);assert.equal(next.calls.includes('write:49'),false);
      assert.equal(next.saved.get('encrypted-upload-v2/test/local-wifi').checkpoint.owner_revision,5);
      assert.deepEqual(next.file(),initialFile);return;
    }
    await next.host.run(next.context,Array(32).fill(4));
    assert.deepEqual(next.file(),expected);
    assert.equal(next.calls.includes('get'),retained<330);
    assert.deepEqual(next.calls.filter(call=>call.startsWith('range:')),retained<330?[`range:${retained}`]:[]);
    assert.equal(requests.filter(url=>url.endsWith('/recordings')).length,1);
    assert.equal(requests.filter(url=>url.endsWith('/sessions')).length,1);
    assert.equal(requests.filter(url=>url.endsWith('/recover')).length,1);
    assert.equal(next.saved.get('encrypted-upload-v2/test/local-wifi').checkpoint.owner_revision,6);
    assert.ok(next.calls.indexOf('save')<next.calls.indexOf('write:49'));
  } finally {await next.host.close();await backend?.dispose();}
}

test('local WiFi accepts the negotiated ordinary manifest through PREPARED, transfer and EOF', native, async () => {
  for (const [length, ...suite] of [[613,16,1,3,2], [645,17,2,3,2], [692,0,0,0,3]]) {
    const recipientManifest = Buffer.alloc(length);
    recipientManifest.write('BOTAMNF2');
    recipientManifest[8] = 2;
    recipientManifest.writeUInt16LE(length, 10);
    [18,20,22,26].forEach((offset, i) => recipientManifest.writeUInt16LE(suite[i], offset));
    const f = fixture({ recipientManifest });
    try {
      await f.host.preflight(f.context);
      const result = await f.host.run(f.context, Array(32).fill(4), String(length));
      assert.equal(result.evidence.manifest_length, length);
      assert.deepEqual(Buffer.from(result.manifest), recipientManifest);
    } finally { await f.host.close(); }
  }
});

const { readTransferCheckpoint, handoffProof } = loadSource('transferCheckpoint.ts');
test('only published owners can redirect confirmation and a missing WiFi prefix requires consent', () => {
  const { useWifiForTransfer } = loadSource('transferCheckpoint.ts');
  const wifi = { transport: 'local_wifi', published: true };
  assert.equal(useWifiForTransfer(true, { transport: 'ble', published: true }, undefined, '330'), false);
  assert.throws(() => useWifiForTransfer(true, { transport: 'ble', published: false }, undefined, '330'),
    e => e.code === 'BOTA_UPLOAD_IDENTITY_CONFLICT');
  assert.throws(() => useWifiForTransfer(false, wifi, undefined, '330'),
    e => e.code === 'BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
  assert.equal(useWifiForTransfer(false, wifi, { checkpoint: { next_ciphertext_offset: '330' } }, '330'), true);
});
const bleKey = 'encrypted-upload-v2/test';
const wifiKey = bleKey + '/local-wifi';
const previousOwner = { sessionId: '01010101-0101-0101-0101-010101010101', ownerRevision: 5 };
function fromBle(length, onRead, prepareReplies) {
  const initialFile = Buffer.alloc(length, 9);
  const f = fixture({ initialFile, successor: true, onRead, prepareReplies });
  const checkpoint = { device: 'EVFXXW67KP', recording: Array(16).fill(2), recording_generation: 3,
    upload_session_uuid: Array(16).fill(1), owner_revision: 5, transport_session_id: '19',
    checkpoint_revision: 2, next_ciphertext_offset: String(length), prefix_sha256: hash(initialFile),
    window_packets: 8, data_payload_bytes: 120 };
  const journal = { scope: f.options.sink.scope, checkpoint };
  f.saved.set(bleKey, journal);
  f.options.savedTransfer = { transport: 'ble', journal, checkpoint, native: null };
  f.options.transfer = { transport: 'local_wifi', published: false, previousOwner };
  return f;
}
async function runTransfer(f) {
  try {
    await f.host.preflight(f.context);
    await f.host.run(f.context, Array(32).fill(4));
  } finally { await f.host.close(); }
}
for (const stopAt of [1, 2, null]) test('BLE through Wi-Fi keeps the original window only while partial: ' + stopAt, native, async () => {
  const f = fromBle(150, read => { if (read === stopAt) throw new Error('hotspot interrupted'); });
  f.options.transfer.blePrefixResume = true;
  const original = structuredClone(f.saved.get(bleKey));
  if (stopAt) await assert.rejects(runTransfer(f), /hotspot interrupted/);
  else await runTransfer(f);
  const wifi = f.saved.get(wifiKey).checkpoint;
  assert.equal(wifi.next_ciphertext_offset, stopAt === 1 ? '150' : stopAt === 2 ? '250' : '330');
  assert.deepEqual(f.saved.get(bleKey), stopAt ? original : undefined);
  assert.deepEqual(f.file(), Buffer.alloc(Number(wifi.next_ciphertext_offset), 9));
});

for (const length of [150, 330]) test(`BLE to WiFi verifies and reuses ${length} bytes`, native, async () => {
  const f = fromBle(length);
  await runTransfer(f);
  assert.deepEqual(f.file(), Buffer.alloc(330, 9));
  assert.deepEqual(f.calls.filter(x => x.startsWith('range:')), length === 330 ? [] : ['range:150']);
  assert.ok(f.saved.has(wifiKey) && !f.saved.has(bleKey));
});
for (const fault of ['prefix', 'parent', 'save']) test(`failed BLE handoff preserves data on ${fault} failure`, native, async () => {
  const f = fromBle(150);
  if (fault === 'prefix') f.options.savedTransfer.checkpoint.prefix_sha256.fill(0);
  if (fault === 'parent') f.options.transfer.previousOwner = { ...previousOwner, ownerRevision: 3 };
  if (fault === 'save') f.options.ports.persistence.save = async () => {};
  await assert.rejects(runTransfer(f));
  assert.ok(f.saved.has(bleKey) && !f.calls.includes('join'));
  assert.deepEqual(f.file(), Buffer.alloc(150, 9));
});
test('interruption between WiFi commit and BLE retirement preserves the verified prefix on restart', native, async () => {
  const f = fromBle(150);
  f.options.ports.persistence.remove = async () => {};
  await assert.rejects(runTransfer(f), e => e.code === 'checkpoint_commit_mismatch');
  assert.ok(f.saved.has(bleKey) && f.saved.has(wifiKey));
  const next = fixture({ initialFile: f.file(), successor: true, journal: f.saved.get(wifiKey) });
  next.saved.set(bleKey, f.saved.get(bleKey));
  const identity = { codec: name => name === 'encryptedUploadV2LocalIdentity' ? { journalKey: 'test' } : { ownerRevision: 5 } };
  next.options.savedTransfer = await readTransferCheckpoint(identity, next.options.ports.persistence,
    { scope: next.options.sink.scope }, next.context);
  await runTransfer(next);
  assert.ok(next.calls.includes('range:150') && !next.saved.has(bleKey));
});
test('a published WiFi receipt never silently joins a hotspot on BLE retry', native, async () => {
  const f = fixture();
  f.options.allowHotspotJoin = false;
  await assert.rejects(runTransfer(f), e => e.code === 'BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
  assert.ok(!f.calls.includes('join'));
});
test('a BLE restart requires the owner of the actual WiFi checkpoint', native, async () => {
  const f = fixture();
  await runTransfer(f);
  const checkpoint = f.saved.get(wifiKey).checkpoint;
  const request = { ...f.options.request, local_wifi: false, upload_session_uuid: Array(16).fill(3), owner_revision: 6 };
  const recovery = handoffProof({ previousOwner }, request);
  const check = point => f.options.core.codec('localWifiTransfer', { op: 'ValidateBleRestart', request, checkpoint: point, recovery });
  check(checkpoint);
  assert.throws(() => check({ ...checkpoint, owner_revision: 4 }));
});

for (const corrupt of [false, true]) test('verified Wi-Fi appends still inspect the final file independently, corrupt=' + corrupt, native, async () => {
  const f = fixture();
  const files = f.options.ports.files;
  const append = files.append, inspect = f.options.inspect;
  const steps = [];
  files.inspectPrefix = async () => assert.fail('the host owns independent inspections');
  files.appendVerified = async (handle, offset, value, context) => {
    steps.push(['incremental', offset]);
    const proof = await append(handle, offset, value, context);
    return { ...proof, sha256: createHash('sha256').update(f.file()).digest('hex') };
  };
  files.append = async (handle, offset, value, context) => {
    steps.push(['append', offset]);
    const proof = await append(handle, offset, value, context);
    if (corrupt) f.file()[0] ^= 1;
    return proof;
  };
  f.options.inspect = async (prefix, flush, context, final) => {
    steps.push(['inspect', prefix, flush, final]);
    return inspect(prefix, flush, context);
  };
  await f.host.preflight(f.context);
  try {
    const result = f.host.run(f.context, Array(32).fill(4));
    if (corrupt) await assert.rejects(result);
    else assert.equal((await result).evidence.ciphertext_length, '330');
    assert.deepEqual(steps, [
      ['inspect', '0', false, undefined],
      ['incremental', '0'], ['incremental', '100'], ['incremental', '200'],
      ['append', '300'], ['inspect', '330', true, true],
    ]);
    assert.equal(f.calls.includes('write:49'), !corrupt);
    assert.equal(f.calls.filter(call => call === 'save').length, corrupt ? 3 : 4);
  } finally { await f.host.close(); }
});

test('a bad incremental Wi-Fi proof cannot advance the checkpoint or silently retry the append', native, async () => {
  const f = fixture();
  const files = f.options.ports.files;
  files.inspectPrefix = async () => assert.fail('unexpected inspection');
  files.appendVerified = async () => ({ durableUnits: '99', sha256: '00'.repeat(32) });
  await f.host.preflight(f.context);
  try {
    await assert.rejects(f.host.run(f.context, Array(32).fill(4)), { code: 'durable_file_mismatch' });
    assert.equal(f.saved.size, 0);
    assert.ok(!f.calls.includes('append') && !f.calls.includes('write:49'));
  } finally { await f.host.close(); }
});

for (const progress of [false, true]) test('control expiry uses the original grant deadline and durable progress=' + progress, native, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0, saved;
  t.mock.method(performance, 'now', () => now);
  const expired = [];
  const f = fixture({ onRead(count) {
    if (count !== (progress ? 2 : 1)) return;
    assert.equal(saved(), progress);
    t.mock.timers.tick(19_999);
    assert.deepEqual(expired, []);
    t.mock.timers.tick(1);
  } });
  const wifi = f.options.ports.localWifi;
  const grant = f.options.controlGrant, join = wifi.join;
  f.options.controlGrant = async (...args) => {
    now += 250_000;
    t.mock.timers.tick(250_000);
    return grant(...args);
  };
  wifi.controlExpired = value => expired.push(value);
  wifi.join = async (material, context, remainingMs, progressSaved) => {
    assert.equal(remainingMs, 20_000);
    saved = progressSaved;
    return join(material, context);
  };
  await f.host.preflight(f.context);
  try {
    await assert.rejects(f.host.run(f.context, Array(32).fill(4)), { code: 'operation_cancelled' });
    assert.deepEqual(expired, [progress]);
    assert.equal(f.saved.size, progress ? 1 : 0);
    assert.ok(f.calls.includes('lease-close') && f.calls.includes('write:18'));
    assert.ok(!f.calls.includes('write:49'));
  } finally { await f.host.close(); }
});

test('a late READY cannot start a join while the control timer is suspended', native, async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const f = fixture(), grant = f.options.controlGrant;
  f.options.controlGrant = async (...args) => { now += 270_001; return grant(...args); };
  await f.host.preflight(f.context);
  try {
    await assert.rejects(f.host.run(f.context, Array(32).fill(4)), { code: 'timeout' });
    assert.ok(f.calls.includes('write:16') && f.calls.includes('write:18'));
    assert.ok(!f.calls.includes('join'));
  } finally { await f.host.close(); }
});

test('a checkpoint write without matching readback does not count as saved progress', native, async () => {
  const f = fixture({ badReadback: true });
  const reported = [];
  f.options.onProgress = bytes => reported.push(bytes);
  const wifi = f.options.ports.localWifi, join = wifi.join;
  let saved;
  wifi.join = async (...args) => { saved = args[3]; return join(...args); };
  await f.host.preflight(f.context);
  try {
    await assert.rejects(f.host.run(f.context, Array(32).fill(4)), { code: 'checkpoint_commit_mismatch' });
    assert.equal(f.saved.size, 1);
    assert.equal(saved(), false);
    assert.deepEqual(reported, []);
  } finally { await f.host.close(); }
});

test('a shorter hotspot lifetime expires once and cancels the later control deadline', native, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const expired = [];
  const f = fixture({ onRead(count) {
    if (count === 2) t.mock.timers.tick(60_000);
  } });
  f.options.ports.localWifi.controlExpired = saved => expired.push(saved);
  await f.host.preflight(f.context);
  try {
    await assert.rejects(f.host.run(f.context, Array(32).fill(4)), { code: 'operation_cancelled' });
    assert.deepEqual(expired, [true]);
  } finally { await f.host.close(); }
  t.mock.timers.tick(270_000);
  assert.deepEqual(expired, [true]);
});

function transferClock(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  return at => {
    const delta = at - now;
    assert.ok(delta >= 0);
    now = at;
    t.mock.timers.tick(delta);
  };
}

test('control renewal waits for durable Saved and OFF, then the managed successor uses the exact Range', native, async t => {
  const advance = transferClock(t);
  const closing = Promise.withResolvers();
  const f = fixture({
    ttlSeconds: 300,
    onRead(count) { if (count === 1) advance(239_999); },
    closeReply: closing.resolve,
  });
  const { persistence, localWifi } = f.options.ports;
  const load = persistence.load, codec = f.options.core.codec;
  persistence.load = async (...args) => {
    const result = await load(...args);
    if (result) {
      // The second write straddles the 270 s control deadline's 30 s reserve.
      if (f.file().length === 200) advance(240_000);
      f.calls.push('readback');
    }
    return result;
  };
  f.options.core.codec = (name, input) => {
    const result = codec(name, input);
    if (name === 'localWifiTransfer' && input.op === 'Saved') f.calls.push('saved');
    return result;
  };
  localWifi.controlRenewalRequired = offset => f.calls.push('renew:' + offset);
  localWifi.controlExpired = () => f.calls.push('expired');
  const run = runTransfer(f);
  const off = await Promise.race([closing.promise, run]);
  const beforeOff = f.calls.slice();
  off();
  await assert.rejects(run, { code: 'operation_cancelled' });
  const chunk = ['read', 'append', 'flush', 'save', 'readback', 'saved'];
  assert.deepEqual(beforeOff.slice(beforeOff.indexOf('read')), [
    ...chunk, ...chunk, 'reader-close', 'lease-close', 'write:18',
  ]);
  advance(300_001);
  assert.deepEqual(f.calls.filter(call => call.startsWith('renew:') || call === 'expired'), ['renew:200']);
  assert.ok(!f.calls.includes('write:49'));
  const journal = f.saved.get(wifiKey);
  assert.equal(journal.checkpoint.next_ciphertext_offset, '200');
  assert.deepEqual(journal.checkpoint.prefix_sha256, hash(f.file()));
  // Pass the actual partial file and journal, without manufacturing a resume point.
  await recoverWithManagedNonce(f.file(), journal);
});

test('a single subscription teardown error fences rotation even when the cleanup retry succeeds', native, async t => {
  const advance = transferClock(t), offsets = [];
  const f = fixture({ ttlSeconds: 300, onRead() { advance(240_000); } });
  f.options.ports.localWifi.controlRenewalRequired = offset => offsets.push(offset);
  const ble = f.options.ports.ble, subscribe = ble.subscribe;
  let failOnce = true;
  ble.subscribe = async (...args) => {
    const sub = await subscribe(...args);
    return { async remove() {
      if (failOnce) { failOnce = false; throw Error('removal failed'); }
      await sub.remove();
    } };
  };
  await assert.rejects(runTransfer(f), { code: 'cleanup_incomplete' });
  assert.equal(f.calls.filter(item => item === 'unsubscribe').length, 2);
  assert.deepEqual(offsets, []);
  assert.ok(f.saved.has(wifiKey));
});

for (const [ttlSeconds, reserveAt] of [[90, 60_000], [20, 10_000]]) {
  test('a stalled read yields the last Saved prefix at the READY reserve for TTL ' + ttlSeconds, native, async t => {
    const advance = transferClock(t), events = [];
    const readyAt = 15_000;
    const f = fixture({
      ttlSeconds, blockedRead: 2,
      onRead(count) { advance(readyAt + reserveAt - (count === 1 ? 1 : 0)); },
    });
    const grant = f.options.controlGrant;
    f.options.controlGrant = async (...args) => { advance(readyAt); return grant(...args); };
    f.options.ports.localWifi.controlRenewalRequired = offset => events.push(offset);
    f.options.ports.localWifi.controlExpired = () => events.push('expired');
    await assert.rejects(runTransfer(f), { code: 'operation_cancelled' });
    assert.equal(f.reads(), 2);
    assert.deepEqual(events, ['100']);
    assert.equal(f.saved.get(wifiKey).checkpoint.next_ciphertext_offset, '100');
    assert.equal(f.file().length, 100);
    assert.ok(!f.calls.includes('write:49'));
  });
}

for (const [fault, code] of [
  ['invalid proof', 'durable_file_mismatch'],
  ['missing readback', 'checkpoint_commit_mismatch'],
  ['Stop before OFF', 'operation_cancelled'],
  ['OFF timeout', 'cleanup_incomplete'],
]) {
  test('no control renewal on ' + fault, native, async t => {
    const advance = transferClock(t), offsets = [];
    let firstClose = true;
    const f = fixture({
      ttlSeconds: 300, badReadback: fault === 'missing readback',
      onRead() { advance(240_000); },
      closeReply(off) {
        if (fault === 'Stop before OFF') f.controller.abort();
        if (fault === 'OFF timeout' && firstClose) {
          firstClose = false;
          advance(270_000);
        } else off();
      },
    });
    const { files, localWifi } = f.options.ports;
    if (fault === 'invalid proof') {
      files.inspectPrefix = async () => assert.fail('unexpected inspection');
      files.appendVerified = async () => ({ durableUnits: '99', sha256: '00'.repeat(32) });
    }
    localWifi.controlRenewalRequired = offset => offsets.push(offset);
    await assert.rejects(runTransfer(f), { code });
    assert.deepEqual(offsets, []);
    assert.ok(!f.calls.includes('write:49'));
    assert.equal(f.calls.filter(call => call === 'write:16').length, 1);
  });
}

for (const subscribed of [false, true]) {
  test('the reserve preserves FINISH for ' + (subscribed ? 'the last write' : 'a caller without renewal'), native, async t => {
    const advance = transferClock(t), offsets = [];
    const f = fixture({ ttlSeconds: 300 });
    const { files, localWifi } = f.options.ports;
    if (subscribed) localWifi.controlRenewalRequired = offset => offsets.push(offset);
    const flush = files.flush;
    files.flush = async (...args) => {
      if (f.file().length === (subscribed ? 330 : 100)) advance(240_000);
      return flush(...args);
    };
    await runTransfer(f);
    assert.deepEqual(offsets, []);
    assert.equal(f.saved.get(wifiKey).checkpoint.next_ciphertext_offset, '330');
    assert.equal(f.reads(), 5);
    assert.ok(f.calls.includes('write:49'));
  });
}

test('a rejected second Saved cannot trigger renewal from either offset', native, async t => {
  const advance = transferClock(t), offsets = [];
  const f = fixture({ ttlSeconds: 300 });
  const codec = f.options.core.codec;
  f.options.core.codec = (name, input) => {
    if (name === 'localWifiTransfer' && input.op === 'Saved' && f.file().length === 200) {
      advance(240_000);
      // The on-disk checkpoint reads back correctly but Rust's pending proof differs.
      input = { ...input, checkpoint: { ...input.checkpoint, prefix_sha256: Array(32).fill(0) } };
    }
    return codec(name, input);
  };
  f.options.ports.localWifi.controlRenewalRequired = offset => offsets.push(offset);
  await assert.rejects(runTransfer(f), { code: 'integrity_failed' });
  assert.equal(f.saved.get(wifiKey).checkpoint.next_ciphertext_offset, '200');
  assert.deepEqual(offsets, []);
  assert.ok(!f.calls.includes('write:49'));
});

test('an inherited checkpoint alone cannot renew a round that expires on its first read', native, async t => {
  const advance = transferClock(t), events = [];
  const f = fromBle(150, () => advance(60_000));
  f.options.ports.localWifi.controlRenewalRequired = offset => events.push(offset);
  f.options.ports.localWifi.controlExpired = saved => events.push(saved);
  await assert.rejects(runTransfer(f), { code: 'operation_cancelled' });
  assert.deepEqual(events, [false]);
  assert.deepEqual(f.calls.filter(call => call.startsWith('range:')), ['range:150']);
  assert.equal(f.saved.get(wifiKey).checkpoint.next_ciphertext_offset, '150');
  assert.ok(!f.calls.includes('append'));
});

function deliveryFixture(args, alter = ack => ack) {
  const f = fixture(args);
  f.options.delivery = {
    now: () => 100,
    async accept(request) {
      f.calls.push('preaccept');
      assert.deepEqual(Buffer.from(request.manifest_base64, 'base64'), Buffer.alloc(580, 6));
      return alter({ state: 'accepted', delivery_id: 'a'.repeat(32), identity: request.identity });
    },
  };
  f.run = async () => {
    try { await f.host.preflight(f.context); return await f.host.run(f.context, Array(32).fill(4)); }
    finally { await f.host.close(); }
  };
  f.pending = () => [...f.saved.values()].find(j => j.delivery)?.delivery;
  return f;
}

test('offline delivery requires durable matching acceptance before OPEN and keeps exact EOF after cleanup', native, async () => {
  const f = deliveryFixture();
  await f.run();
  assert.ok(f.calls.indexOf('preaccept') > f.calls.indexOf('write:48'));
  assert.ok(f.calls.indexOf('preaccept') < f.calls.indexOf('save'));
  assert.ok(f.calls.indexOf('save') < f.calls.indexOf('write:16'));
  assert.equal(f.pending().eof.length, 128);
  assert.equal(f.pending().local_bytes, '330');
  assert.doesNotMatch(JSON.stringify(f.pending()), /password|downloadToken|control_key|envelope|lease|bearer|https:/i);
});
for (const fault of ['owner', 'lostAck', 'readback']) test('offline delivery blocks OPEN on ' + fault, native, async () => {
  const f = deliveryFixture({badReadback: fault === 'readback'}, ack => {
    if (fault === 'lostAck') throw new Error('timeout');
    if (fault === 'owner') ack.identity.owner_revision++;
    return ack;
  });
  await assert.rejects(f.run());
  assert.ok(f.calls.includes('preaccept'));
  assert.ok(!f.calls.includes('write:16') && !f.calls.includes('join'));
  assert.ok(f.calls.includes('write:18'));
});

function restoredOwner(f) {
  const record = structuredClone(f.pending());
  const calls = [];
  let status = { ...record.acceptance, committed_bytes: '120' };
  const options = {
    ...f.options, core: core(), ports: { persistence: f.options.ports.persistence }, expected: record.config,
    now: () => 100 + 8 * 86400000,
    inspect: async (length) => {
      calls.push('hash');
      return { length: String(f.file().length), sha256: hash(f.file().subarray(0, Number(length))) };
    },
    async status() { calls.push('status'); return status; },
    async resumeCloud(acceptance) {
      assert.deepEqual(acceptance, record.acceptance);
      calls.push('lease');
      return { status, writer_epoch: '3', expires_in_seconds: 900 };
    },
    async append({ offset, length, writerEpoch, sink }) {
      assert.equal(sink.id, 'sink');
      assert.equal(writerEpoch, '3');
      assert.equal(length, 330 - Number(offset));
      calls.push('append:' + offset);
      status = { ...status, committed_bytes: '330' };
      return { status, writer_epoch: '3' };
    },
    async submit({ writerEpoch, evidence }) {
      assert.equal(writerEpoch, '3');
      assert.equal(evidence.ciphertext_length, '330');
      calls.push('submit');
      status = { ...status, state: 'processing' };
    },
  };
  const context = { ...f.context, operationId:'after-restart', signal:new AbortController().signal };
  return { options, calls, change: values => { status = { ...status, ...values }; },
    run: (wake = true) => loadSource('localWifiDelivery.ts').resumeLocalWifiDelivery(options, context, wake) };
}

test('offline delivery on day eight uses server offset after restart and never repeats a submitted upload', native, async () => {
  const f = deliveryFixture();
  await f.run();
  const r = restoredOwner(f);
  assert.equal(await r.run(false), 'dormant');
  assert.deepEqual(r.calls, []);
  assert.equal(await r.run(), 'await_publication');
  assert.deepEqual(r.calls, ['status', 'hash', 'lease', 'append:120', 'submit', 'status']);
  assert.equal(f.pending().cloud_bytes, '330');
  r.change({ state: 'published' });
  r.options.inspect = async () => { throw new Error('file gone'); };
  assert.equal(await r.run(), 'pending_confirmation');
  assert.equal(r.calls.filter(v => v === 'lease').length, 1);
  assert.ok(f.pending());
});

test('offline delivery checks publication even without EOF and never writes after revocation or a mismatch', native, async () => {
  const f = deliveryFixture({loseFinish: true});
  await assert.rejects(f.run());
  assert.equal(f.pending().eof, null);
  const r = restoredOwner(f);
  assert.equal(await r.run(), 'needs_device');
  r.change({state:'published', committed_bytes:'330'});
  assert.equal(await r.run(), 'pending_confirmation');
  r.change({state:'revoked'});
  assert.equal(await r.run(), 'stopped');
  r.change({delivery_id:'e'.repeat(32)});
  await assert.rejects(r.run());
  assert.deepEqual(r.calls, ['status','status','status','status']);
});

test('offline delivery keeps the task on tamper, uncertain submission, concurrent wake and account change', native, async () => {
  const f = deliveryFixture();
  await f.run();
  const r = restoredOwner(f);
  const inspect = r.options.inspect;
  r.options.inspect = async () => ({length:'330', sha256:hash(Buffer.alloc(330))});
  await assert.rejects(r.run());
  assert.ok(!r.calls.includes('lease'));
  r.options.inspect = inspect;
  const submit = r.options.submit;
  r.options.submit = async (...args) => { await submit(...args); throw new Error('lost response'); };
  const pending = r.run();
  await assert.rejects(r.run(), { code:'BOTA_UPLOAD_BUSY' });
  await assert.rejects(pending, /lost response/);
  assert.equal(await r.run(), 'await_publication');
  assert.equal(r.calls.filter(v => v === 'lease').length, 1);
  r.options.sink = { ...r.options.sink, scope:'another-account' };
  await assert.rejects(r.run(), {code:'checkpoint_scope_mismatch'});
  assert.ok(f.pending());
});

test('offline delivery rejects stale writer acknowledgments, invalid lifetimes and login changes mid-flight', native, async () => {
  const f = deliveryFixture();
  await f.run();
  for (const seconds of [0, 901, 4.2]) {
    const r = restoredOwner(f);
    const lease = r.options.resumeCloud;
    r.options.resumeCloud = async (...args) => ({...await lease(...args), expires_in_seconds:seconds});
    await assert.rejects(r.run());
    assert.ok(!r.calls.includes('submit') && !r.calls.some(call => call.startsWith('append:')));
  }
  const stale = restoredOwner(f);
  const append = stale.options.append;
  stale.options.append = async (...args) => ({...await append(...args), writer_epoch:'2'});
  await assert.rejects(stale.run());
  assert.ok(!stale.calls.includes('submit'));
  assert.equal(f.pending().cloud_bytes, '120');
  const rebound = restoredOwner(f);
  const status = rebound.options.status;
  rebound.options.status = async () => {
    rebound.options.checkOwner = () => { throw new Error('owner changed'); };
    return status();
  };
  await assert.rejects(rebound.run(), /owner changed/);
  assert.deepEqual(rebound.calls, ['status']);
});

for (const mode of ['pilot','restart','live','registration-crash','stream-inspect','marked','marked-evicted','marked-verified-evicted','missing-index','abandon']) test('managed WiFi registration survives cloud expiry without BLE or a second recording ' + mode, native, async () => {
  const paired = mode !== 'pilot';
  const evicted = mode.endsWith('-evicted');
  const lostMarkerReply = !evicted || mode === 'marked-verified-evicted';
  const marked = mode === 'marked' || evicted ? await markedPeer('none') : undefined;
  const f = marked?.f ?? (paired ? takeoverFixture() : fixture());
  const marker = Buffer.alloc(280,3), markerContext = Buffer.alloc(176,2);
  let markersVerified = false;
  const issue = f.options.delivery?.handoverGrant;
  const phases = [];
  const { files, persistence } = f.options.ports;
  const upload = '01010101-0101-0101-0101-010101010101';
  const data = Buffer.alloc(330, 9);
  const authorization = Buffer.alloc(408, 7);
  const input = operationId => ({operationId,
    scope:{apiOrigin:'https://api.example.com', apiBasePath:'/dashboard/projects/p', accountId:'a',
      projectId:'p', organizationId:'org', environment:'production', endUserId:'eu_1', deviceId:'dev_1',
      bindingGeneration:2, serialNumber:'BOTA1', nativeDeviceId:'ble-id', scopeKey:persistence.namespace},
    recording:{...(marked ? {markersRequired:true} : {}),uuid:'02020202-0202-0202-0202-020202020202',generation:3,ciphertextLength:'330',
      ciphertextSha256:Buffer.from(hash(data)).toString('hex'),startedAtMs:'1704067200123',durationMs:'1000',
      plaintextLength:'38',storageFormat:3},
    capability:{rawValueHex:'00'.repeat(24),flags:0x37f,localWifiRawValueHex:'020210001f0000000300b900b600b600'}});
  const { scope, recording } = input('local-1');
  const identity = f.options.core.codec('encryptedUploadV2LocalIdentity', {
    scope:persistence.namespace, serialNumber:scope.serialNumber, recording });
  f.options.journalKey = identity.journalKey;
  f.host = new JsLocalWifiTransfer(f.options);
  let now = 1704067200000, material, status, opened = 0, registered = true;
  const calls = [];
  const markerOpen = files.open;
  files.open = async id => {
    if (id.includes('/marker/')) return markerOpen(id);
    assert.equal(id, identity.sinkId); opened++; return f.options.sink;
  };
  if (mode !== 'stream-inspect') files.inspectPrefix = async () => ({
    durableUnits: String(f.file().length), sha256: Buffer.from(hash(f.file())).toString('hex'),
  });
  const fetch = async (url, request) => {
    assert.equal(request.headers.Authorization, 'Bearer fresh');
    const op = url.split('?')[0].split('/').at(-1);
    calls.push(op);
    const issuance = ['handover-grant', 'marked-control-grant', 'preaccept-marked-manifest'].includes(op) && request.method === 'POST';
    const lease = op === 'prepare' || op === upload;
    assert.equal(request.headers['X-Bota-Wifi-Handover'], issuance || lease ? '2' : undefined);
    if (op === 'handover-grant') {
      const body = JSON.parse(request.body);
      assert.equal(body.upload_session_uuid, upload);
      assert.equal(body.authorization_sha256, Buffer.from(hash(authorization)).toString('hex'));
      assert.equal(body.recording_uuid, recording.uuid);
      assert.equal(body.recording_generation, 3);
      assert.equal(body.handover_version, 1);
      assert.equal(body.owner_revision, 5);
      assert.equal(body.end_user_id, undefined);
      return {url,status:200,text:()=>issue(body.session_id,Array(32).fill(4),f.context)};
    }
    if (op === upload) {
      assert.ok(url.endsWith('/recordings/rec_1/encrypted-upload-v2/sessions/' + upload));
      assert.equal(request.headers['X-Bota-Upload-Lease'], '1');
      return {url,status:200,text:async()=>JSON.stringify({session_id:upload,owner_revision:5,channel:'local_wifi',
        offline_delivery_accepted:registered, ciphertext_sha256:recording.ciphertextSha256, ciphertext_length:330, authorization_sha256:Buffer.from(hash(authorization)).toString('hex')})};
    }
    if (op !== 'prepare') assert.ok(url.includes('/recordings/rec_1/encrypted-upload-v2/sessions/' + upload + '/'));
    let value;
    if (op === 'prepare') value = {recording_id:'rec_1', profile:'encrypted_upload_v2', session_id:upload, owner_revision:5,
      policy:'v2_required', authorization_base64:authorization.toString('base64'), authorization_sha256:Buffer.from(hash(authorization)).toString('hex'),
      expires_at:new Date(now + 900000).toISOString(), state:'staging', channel:'local_wifi', ciphertext_length:330,
      ciphertext_sha256:recording.ciphertextSha256, lease_supported:true,
      ...(marked ? {marked_offline_delivery_v1:true,markers_required:true} : {offline_delivery_v1:true})};
    else if (op === 'authorization' && marked) {
      value = {profile:'recording-markers/1',context_base64:markerContext.toString('base64'),
        authorization_base64:marker.toString('base64'),authorization_sha256:Buffer.from(hash(marker)).toString('hex')};
    } else if (op === 'marked-control-grant') {
      const body = JSON.parse(request.body);
      assert.equal(body.authorization_sha256, Buffer.from(hash(authorization)).toString('hex'));
      assert.equal(body.owner_revision,5);
      assert.equal(body.end_user_id,undefined);
      value = marked.control;
    } else if (op === 'preaccept-marked-manifest') {
      const body = JSON.parse(request.body);
      assert.equal(body.control_envelope_base64,marked.control.envelope_base64);
      assert.equal(body.descriptor_base64,marked.descriptor.toString('base64'));
      assert.equal(body.bundle_authorization_sha256,Buffer.from(hash(Buffer.concat([authorization,markerContext,marker]))).toString('hex'));
      const accepted = {identity:body.identity,delivery_id:'a'.repeat(32),state:'accepted'};
      status = {...accepted,committed_bytes:'40'};
      value = {...accepted,descriptor_sha256:Buffer.from(hash(marked.descriptor)).toString('hex'),grant:marked.grant};
    } else if (op === 'markers' && marked) {
      assert.ok(url.endsWith('/delivery/markers'));
      assert.equal(status.state,'ready');
      if (request.method === 'POST') {
        const body = JSON.parse(request.body);
        assert.deepEqual([body.seal_base64,...body.pages_base64],markerDocs.map(doc=>doc.toString('base64')));
        assert.deepEqual(body.identity,status.identity);
        assert.equal(body.delivery_id,status.delivery_id);
        if (!lostMarkerReply && opened === 1) throw new Error('offline before marker submission');
        markersVerified = true;
        if (lostMarkerReply) throw new Error('lost marker response');
        return {url,status:200,text:async()=>JSON.stringify({delivery_id:status.delivery_id,state:'verified'})};
      }
      value = {identity:status.identity,delivery_id:status.delivery_id,markers_verified:markersVerified,
        descriptor_sha256:Buffer.from(hash(marked.descriptor)).toString('hex')};
    }
    else if (op === 'preaccept-manifest') {
      value = {identity:JSON.parse(request.body).identity, delivery_id:'a'.repeat(32), state:'accepted'};
      status = {...value, committed_bytes:'40'};
    } else if (op === 'delivery') value = status;
    else if (op === 'abandon') {
      const sent = JSON.parse(request.body);
      assert.equal(sent.delivery_id,status.delivery_id);
      assert.deepEqual(sent.identity,status.identity);
      status = {...status,state:'cancelled'};
      throw new Error('lost cancellation response');
    }
    else if (op === 'resume-cloud') {
      assert.equal(Buffer.from(request.headers['X-Bota-Delivery-Eof'], 'base64').length,128);
      assert.equal(request.headers['X-Bota-Writer-Epoch'], undefined);
      value = {status,writer_epoch:'9',expires_in_seconds:900};
    }
    else if (op === 'parts') {
      assert.equal(request.headers['X-Bota-Writer-Epoch'], '9');
      assert.equal(request.headers['X-Bota-Owner-Revision'], '5');
      const offset = evicted && opened === 2 ? '0' : '40';
      assert.deepEqual(request.fileRange, {handle:f.options.sink, offset, length:330-Number(offset)});
      status = {...status,committed_bytes:'330'};
      value = {status,writer_epoch:'9'};
    } else if (op === 'submit') {
      assert.equal(JSON.parse(request.body).writer_epoch,'9');
      assert.equal(Buffer.from(JSON.parse(request.body).eof_base64, 'base64').length,128);
      status = {...status,state:marked ? 'ready' : 'published'};
      value = {};
    } else throw new Error('unexpected route');
    return {url,status:200,text:async()=>JSON.stringify(value)};
  };
  fetch.supportsFileRange = true;
  const options = { core:f.options.core, files, persistence, context:()=>f.context, fetch,
    verifyWifiOff:assert.fail, now:()=>now, requestCredentials:async()=>'fresh', readNonce:async()=>'07'.repeat(16),
    relayLease:!marked, preacceptLocalWifiManifest:!marked, localWifiHandover:paired && !marked, checkScope(){}, registerMaterial(_,m){material=m;return 'material';},
    unregisterMaterial(){}, uploadFile:async()=>{throw new Error('unexpected PUT');} };
  const checkAbandon = async () => {
    const host = createJsEncryptedUploadV2Backend({...options,core:core(),readNonce:assert.fail,context:assert.fail});
    const scalar = loadSource('backend.ts').createJsUploadBackend({fetch,checkScope(){}});
    const api = loadSource('../encryptedUploadV2Backend.ts').createManagedEncryptedUploadV2Backend(
      {...scalar,...host}, {}, {...scope,baseUrl:scope.apiOrigin+scope.apiBasePath,
        signal:new AbortController().signal,getAccessToken:assert.fail});
    try {
      const {serialNumber,nativeDeviceId,...binding} = scope;
      const [row] = await host.listOfflineDeliveries(JSON.stringify(binding),new AbortController().signal);
      const query = {deviceId:scope.deviceId,serialNumber,bindingGeneration:2,captureKey:JSON.parse(row).key};
      assert.equal(await api.canAbandonLocalWifiDelivery(query),!marked);
      assert.equal(await api.canAbandonLocalWifiDelivery({...query,serialNumber:'other'}),false);
      assert.equal(await api.canAbandonLocalWifiDelivery({...query,bindingGeneration:3}),false);
    } finally { await api.dispose(); }
  };
  let backend = createJsEncryptedUploadV2Backend(options);
  try {
    await backend.prepareWithRecovery(JSON.stringify(input('local-1')),undefined,undefined,{onHandoverState:phase=>phases.push(phase)});
    assert.ok(material.localWifiDelivery);
    f.options.delivery = material.localWifiDelivery;
    await f.host.preflight(f.context);
    if (marked) {
      await f.host.requireMarkers(f.context,Array(32).fill(7));
      const transfer = await f.host.run(f.context,hash(authorization));
      assert.deepEqual(phases,['pending','active']);
      await checkAbandon();
      const before = [...f.saved];
      const previousRequests = calls.length;
      const guard = createJsEncryptedUploadV2Backend({...options,core:core(),readNonce:assert.fail,context:assert.fail});
      try {
        await assert.rejects(guard.abandonOfflineDelivery(JSON.stringify(input('marked-abandon'))),
          {code:'BOTA_UPLOAD_STATE'});
        assert.equal(calls.length, previousRequests);
        assert.deepEqual([...f.saved],before);
      } finally { await guard.dispose(); }
      await assert.rejects(material.reconcileStaging(transfer.manifest,transfer.evidence,f.context));
      assert.equal(markersVerified,lostMarkerReply);
      await backend.dispose();
      backend = createJsEncryptedUploadV2Backend({...options,core:core(),readNonce:assert.fail,context:assert.fail});
      const {serialNumber,nativeDeviceId,...binding} = scope;
      assert.equal((await backend.listOfflineDeliveries(JSON.stringify(binding),new AbortController().signal)).length,1);
      if (evicted) {
        now += 8 * 86400000;
        status = {...status,state:'accepted',committed_bytes:'0'};
        assert.equal(await backend.resumeOfflineDelivery(JSON.stringify(input('idle')),false),'dormant');
        assert.equal(await backend.resumeOfflineDelivery(JSON.stringify(input('repair')),true),'await_publication');
        assert.equal(markersVerified,true);
        const repair = ['delivery','resume-cloud','parts','submit','delivery','markers'];
        if (!lostMarkerReply) repair.push('markers');
        assert.equal(opened,2);
        assert.deepEqual(calls.slice(-repair.length),repair);
        status = {...status,state:'published'};
        assert.equal(await backend.resumeOfflineDelivery(JSON.stringify(input('done')),true),'pending_confirmation');
        return;
      }
      assert.equal(await backend.resumeOfflineDelivery(JSON.stringify(input('marked-retry')),true),'await_publication');
      status = {...status,state:'published'};
      assert.equal(await backend.resumeOfflineDelivery(JSON.stringify(input('marked-final')),true),'pending_confirmation');
      assert.deepEqual(calls,['prepare','authorization','marked-control-grant','preaccept-marked-manifest',
        'delivery','resume-cloud','parts','submit','delivery','markers','markers','delivery','markers','delivery']);
      return;
    }
    if (mode === 'registration-crash' || mode === 'missing-index') {
      const save = persistence.save;
      persistence.save = async (key, value) => {
        if (key.endsWith('/delivery')) throw new Error('interrupted before local acceptance');
        return save(key, value);
      };
      await assert.rejects(f.host.run(f.context, hash(authorization)), /interrupted before local acceptance/);
      assert.equal(f.calls.includes('write:16'),false);
      assert.equal(f.calls.includes('join'),false);
      assert.equal(calls.splice(1,1)[0],'handover-grant');
      persistence.save = save;
    } else {
      const transfer = await f.host.run(f.context, hash(authorization));
      if (paired) {
        assert.deepEqual(phases, ['pending','active']);
        assert.equal(backend.remainingRelayMs('local-1'), Infinity);
        assert.equal(calls.splice(1,1)[0],'handover-grant');
        if (mode === 'live') {
          now += 1000000;
          assert.equal(f.calls.at(-1),'lease-close');
          assert.equal(await material.reconcileStaging(transfer.manifest,transfer.evidence,f.context),false);
          await material.submitManifest(transfer.manifest,transfer.evidence,f.context);
          assert.deepEqual(calls,['prepare','preaccept-manifest','delivery','resume-cloud','parts','submit','delivery']);
          await assert.rejects(backend.complete('local-1'),{code:'BOTA_UPLOAD_STATE'});
          return;
        }
      }
    }
  } finally { await f.host.close(); await backend.dispose(); }
  now += 8 * 86400000;
  if (mode === 'abandon') {
    await checkAbandon();
    const next = createJsEncryptedUploadV2Backend({...options,core:core(),context:assert.fail,readNonce:assert.fail});
    const run = key=>next.abandonOfflineDelivery(JSON.stringify(input(key)));
    try {
      status.state='published';
      await assert.rejects(run('published-abandon'),{code:'BOTA_UPLOAD_STATE'});
      status.state='accepted';
      status.delivery_id='b'.repeat(32);
      await assert.rejects(run('changed-abandon'),{code:'BOTA_UPLOAD_IDENTITY_CONFLICT'});
      status.delivery_id='a'.repeat(32);
      assert.equal(await run('abandon'),'stopped');
      assert.deepEqual(f.saved.get('managed-encrypted-v2/offline-deliveries-v1'),[]);
      assert.ok([...f.saved.keys()].some(key=>key.endsWith('/delivery')));
      assert.deepEqual(calls.slice(-3),['delivery','abandon','delivery']);
      assert.ok(!calls.includes('submit'));
    } finally {await next.dispose();}
    return;
  }
  if (mode === 'missing-index') {
    const key = 'managed-encrypted-v2/offline-deliveries-v1';
    assert.equal(f.saved.delete(key),true);
    const next = createJsEncryptedUploadV2Backend({...options,core:core(),context:assert.fail,readNonce:assert.fail});
    try {
      const owner = status.identity.owner_revision;
      status.identity.owner_revision++;
      status.committed_bytes = '0';
      await assert.rejects(next.resumeOfflineDelivery(JSON.stringify(input('foreign-index')),true),{code:'BOTA_UPLOAD_IDENTITY_CONFLICT'});
      assert.equal(f.saved.has(key),false);
      status.identity.owner_revision = owner;
      assert.equal(await next.resumeOfflineDelivery(JSON.stringify(input('manual-index')),true),'needs_device');
      assert.deepEqual(f.saved.get(key)[0].offer,status.identity);
      assert.ok(![...f.saved.keys()].some(key=>key.endsWith('/delivery')));
      assert.equal(opened,0);
    } finally { await next.dispose(); }
    return;
  }
  const noBle = () => { throw new Error('unexpected BLE dependency'); };
  const scalar=loadSource('backend.ts').createJsUploadBackend({fetch,checkScope(){}});
  backend = createJsEncryptedUploadV2Backend({...options, core:core(), checkOperation:noBle, context:noBle, readNonce:noBle,
    ...(paired ? { requestCredentials:scalar.requestCredentials } : {}) });
  try {
    if (paired) {
      const {serialNumber,nativeDeviceId,...binding} = scope;
      const list = owner=>backend.listOfflineDeliveries(JSON.stringify(owner),new AbortController().signal);
      assert.deepEqual(await list({...binding,bindingGeneration:3}),[]);
      assert.deepEqual(await list({...binding,accountId:'other'}),[]);
      const [row]=await list(binding);
      const {operationId,...expected}=input('timer');
      assert.deepEqual(JSON.parse(row).input,expected);
      assert.doesNotMatch(row,/nonce|token|grant|envelope|transport_session/i);
    }
    if (mode === 'registration-crash') {
      const resume = async wake => {
        const api=loadSource('../encryptedUploadV2Backend.ts').createManagedEncryptedUploadV2Backend({...scalar,...backend},{},{
          ...scope, baseUrl:scope.apiOrigin+scope.apiBasePath, signal:new AbortController().signal, getAccessToken:async()=>'fresh',
        });
        try { return (await api.resumeLocalWifiDeliveries({deviceId:scope.deviceId,bindingGeneration:2,wake}))[0].state; }
        finally { await api.dispose(); }
      };
      assert.equal(await resume(false),'needs_reconciliation');
      assert.deepEqual(calls,['prepare','preaccept-manifest']);
      registered = false;
      assert.equal(await resume(true),'needs_device');
      assert.deepEqual(calls,['prepare','preaccept-manifest',upload]);
      registered = true;
      status.committed_bytes='0';
      assert.equal(await resume(true),'needs_device');
      status.identity.owner_revision++;
      await assert.rejects(resume(true),{code:'BOTA_UPLOAD_IDENTITY_CONFLICT'});
      assert.equal(opened,0);
      assert.deepEqual(calls,['prepare','preaccept-manifest',upload,upload,'delivery',upload,'delivery']);
      return;
    }
    assert.equal(await backend.resumeOfflineDelivery(JSON.stringify(input('timer')), false), 'dormant');
    assert.deepEqual(calls, ['prepare','preaccept-manifest']);
    if (paired) {
      const api=loadSource('../encryptedUploadV2Backend.ts').createManagedEncryptedUploadV2Backend({...scalar,...backend},{},{
        ...scope, baseUrl:scope.apiOrigin+scope.apiBasePath, signal:new AbortController().signal, getAccessToken:async()=>'fresh',
      });
      try {
        assert.equal(api.supportsConfirmationOnly, true);
        assert.equal(api.supportsLocalWifiSequence, true);
        const resume=async allow=>api.resumeLocalWifiDeliveries({deviceId:scope.deviceId,bindingGeneration:2,wake:true,
          shouldResume:async key=>{assert.match(key,/^[a-f0-9]{64}$/);return allow;}});
        assert.deepEqual(await api.resumeLocalWifiDeliveries({deviceId:scope.deviceId,serialNumber:'wrong-device',
          bindingGeneration:2,wake:true,shouldResume:assert.fail}),[]);
        assert.deepEqual(await resume(false),[]);
        for(let i=0;i<2;i++)assert.equal((await resume(true))[0].state,'pending_confirmation');
      } finally {await api.dispose();}
    } else {
      assert.equal(await backend.resumeOfflineDelivery(JSON.stringify(input('online')), true), 'pending_confirmation');
      assert.equal(await backend.resumeOfflineDelivery(JSON.stringify(input('replay')), true), 'pending_confirmation');
    }
    assert.equal(await backend.resumeOfflineDelivery(JSON.stringify(input('after-publish-timer')), false), 'pending_confirmation');
    assert.ok([...f.saved.values()].some(row => row.phase === 'pending_confirmation'));
    assert.equal(opened,1);
    assert.deepEqual(calls, ['prepare','preaccept-manifest','delivery','resume-cloud','parts','submit','delivery','delivery']);
    assert.ok([...f.saved.values()].some(row => row.delivery?.eof?.length === 128));
  } finally { await backend.dispose(); }
});

test('only 0005 revision 2 admits handover while 0007 stays revision 1', native, () => {
  const codec = core();
  const read = (op, bytes) => codec.codec('localWifiTransfer', { op, bytes });
  assert.equal(read('HandoverCapability', [1]), false);
  assert.equal(read('HandoverCapability', [2]), true);
  assert.equal(read('MarkerHttpsCapability', [1]), true);
  assert.throws(() => read('MarkerHttpsCapability', [2]));
  for (const bytes of [[], [0], [3], [1, 2], [2, 0]]) assert.throws(() => read('HandoverCapability', bytes));
});

function takeoverFixture({second=false,sharedCore,sequenceIndex,fail,blockedRead=false,breakCapability=false,onRead,prepareReplies}={}) {
  const f=deliveryFixture({second,sharedCore,sequenceIndex,successor:second,blockedRead,onRead,prepareReplies});
  const original=f.options.ports.ble.read;
  f.options.ports.ble.read=(address,c)=>address.characteristicUuid===f.metadata.CHAR_LOCAL_WIFI_HANDOVER
    ? Uint8Array.of(breakCapability?3:2) : original(address,c);
  let id=8,retired=false;
  f.options.ports.randomBytes=n=>new Uint8Array(n).fill(++id);
  f.options.isLinkRetired=()=>retired;
  f.options.onHandoverDispatch=()=>{ f.calls.push('dispatch');retired=true; };
  const envelope=Buffer.alloc(389,8);envelope.write('BOTAWFH1');envelope.set([0,16,0,1,0,3,0,1],8);
  f.options.delivery.handoverGrant=async(session,sha,context)=>{
    assert.deepEqual(sha,Array(32).fill(4));
    return JSON.stringify({control:JSON.parse(await f.options.controlGrant(session,context)),format:'bota-local-wifi-handover-v1',
      grant_id:'a1'.repeat(16),handover_key_base64:Buffer.alloc(32,4).toString('base64'),
      handover_envelope_base64:envelope.toString('base64'),expires_in_seconds:3900});
  };
  const join=f.options.ports.localWifi.join;
  let first;
  f.options.ports.localWifi.join=async(...args)=>({
    ...await join(...args),
    async commitHandover(ms){assert.ok(ms>300000&&ms<=3900000);f.calls.push('commit');},
    async post(path,body,timeout){
      assert.ok(timeout>0 && timeout<=10000);
      const op=path.split('/').at(-1);f.calls.push(op);
      assert.equal(body.length,({takeover:469,status:469,finish:204,stop:80,close:80})[op]);
      const history=f.saved.get('encrypted-upload-v2/'+f.options.journalKey+'/local-wifi/handover');
      assert.equal(history.grantId.length,16);assert.equal(history.prepared.length,128);
      if (op === 'status') {
        assert.deepEqual([...body.subarray(16, 32)], history.grantId);
        assert.notDeepEqual([...body.subarray(32, 48)], history.grantId);
        assert.deepEqual(Buffer.from(body.subarray(48, -32)), envelope);
      }
      if(fail==='deny')return {status:401,bytes:Buffer.from('BAD_PROOF')};
      if(fail==='lost'||(fail==='ack'&&op==='takeover'))throw new Error('timeout');
      if(fail==='retry'&&op==='takeover'){if(!first){first=Buffer.from(body);throw new Error('timeout');}assert.deepEqual(Buffer.from(body),first);}
      const bytes=Buffer.alloc(184);bytes.set(body.slice(0,48));
      const closing=['stop','close'].includes(op),done=['finish','close'].includes(op);
      bytes[48]=closing?3:2;bytes[49]=done?2:op==='stop'?3:fail==='retry'&&op==='status'?0:1;
      bytes[50]=op==='stop'?1:0;bytes.writeUInt32LE(closing?0:op==='status'&&fail==='short'?30:3800,52);bytes.set(history.prepared,56);
      if(done)bytes[56]=0xb1;
      if(fail==='foreign')bytes[32]^=1;
      return {status:closing?202:200,bytes};
    }
  });
  return f;
}
for (const mixed of [false,true]) for (const short of [false,true]) test(
  'B1 generated receivers share one join and retain two authenticated EOFs, marked tail: '+mixed+', short grant: '+short,native,async t=>{
  let clock=0;
  if (short) t.mock.method(performance,'now',()=>clock);
  const {downloadAcceptedBatch}=loadSource('localWifiBatch.ts');
  const peer=mixed?await markedPeer('none',true):undefined;
  const a=takeoverFixture(), b=peer?.f??takeoverFixture({second:true});
  if (peer) {
    peer.grant.grant_id='b2'.repeat(16);
    if (short) peer.grant.expires_in_seconds=1003;
    b.options.isLinkRetired=()=>a.options.isLinkRetired();
  }
  // A long first recording leaves 20 seconds on the tail grant, with ample time on the shared AP.
  if (short) a.options.onProgress=()=>{clock=983000;};
  a.options.recordingId='rec_first'; b.options.recordingId='rec_second';
  for(const f of [a,b]) f.options.delivery.admissionRemainingMs=()=>250000;
  const admit=b.options.delivery.accept;
  b.options.delivery.accept=async(...args)=>({...await admit(...args),delivery_id:'b'.repeat(32)});
  const grant=b.options.delivery.handoverGrant;
  b.options.delivery.handoverGrant=async(...args)=>JSON.stringify({...JSON.parse(await grant(...args)),grant_id:'b2'.repeat(16),...(short?{expires_in_seconds:1003}:{})});
  const fragments=[];
  let ack;
  for (const f of [a,b]) {
    const ble=f.options.ports.ble, read=ble.read, write=ble.write;
    ble.read=(address,c)=>address.characteristicUuid.includes('000B-0008') ?
      (ack??Uint8Array.of(1,2,2,133)):read(address,c);
    ble.write=async(address,bytes,...rest)=>{
      if (!address.characteristicUuid.includes('000B-0008')) return write(address,bytes,...rest);
      assert.equal(bytes.readUInt16BE(4),Buffer.concat(fragments).length);
      fragments.push(Buffer.from(bytes.subarray(6)));
    };
  }
  const join=b.options.ports.localWifi.join;
  b.options.ports.localWifi.join=async(...args)=>{
    const lease=await join(...args);
    return {...lease, async post(path,body,timeout){
      const old=b.saved.get('encrypted-upload-v2/test/local-wifi/handover');
      if(body[16]===0xa1)b.saved.set('encrypted-upload-v2/test/local-wifi/handover',a.saved.get('encrypted-upload-v2/test/local-wifi/handover'));
      try {
        const response=await lease.post(path,body,timeout);
        if (short && body[16]===0xb2 && response.status===200) response.bytes.writeUInt32LE(20,52);
        return response;
      }
      finally{b.saved.set('encrypted-upload-v2/test/local-wifi/handover',old);}
    }};
  };
  await a.host.preflight(a.context);
  await a.host.discoverBatch(a.context,{count:2,members:[],
    async next(i,group){
      assert.equal(i,0);b.options.chain=group;
      if (!mixed) return b.run();
      try {
        await b.host.preflight(b.context);
        await b.host.requireMarkers(b.context,Array(32).fill(7));
        await b.host.run(b.context,Array(32).fill(4));
      } finally {await b.host.close();}
    },
    download(owner,ctx){return downloadAcceptedBatch(owner,ctx,async body=>{
      const request=JSON.parse(body);
      const bytes=Buffer.alloc(645);
      bytes.write('BOTAWFB1');bytes.set([0,16,0,1,0,3,0,2],8);
      ack=Buffer.concat([Buffer.from([1,2]),Buffer.from(request.batch_id,'hex'),Buffer.from(hash(bytes))]);
      return JSON.stringify({...request,format:'bota-local-wifi-batch-v1',join_by:60,expires_at:3900,envelope_base64:bytes.toString('base64')});
    },()=>0);}
  });
  try {await a.host.run(a.context,Array(32).fill(4));} finally {await a.host.close();}
  if (short) assert.ok(clock>=983000);
  if (peer) assert.deepEqual([...peer.saved.values()],markerDocs);
  assert.equal(Buffer.concat(fragments).length,645);
  assert.equal(a.calls.includes('join'),false);
  assert.deepEqual(b.calls.filter(x=>['join','commit','takeover','finish','close','lease-close'].includes(x)),
    ['join','takeover','commit','finish','takeover','finish','close','lease-close']);
  for(const f of [a,b]) {assert.equal(f.pending().eof.length,128);assert.equal(f.file().length,330);}
});
test('a phone reader stays active when the device also has a cloud route',native,async()=>{
  const f=takeoverFixture(),ble=f.options.ports.ble,read=ble.read;
  ble.read=(address,c)=>{
    assert.notEqual(address.characteristicUuid,f.metadata.CHAR_LOCAL_WIFI_RADIO_STATUS);
    return read(address,c);
  };
  await f.run();
  assert.ok(f.calls.includes('finish'));
});

async function markedPeer(fault,second=false) {
  const bundle = Buffer.concat(markerDocs);
  const index = Buffer.concat(markerDocs.map(doc => {
    const row = Buffer.alloc(36);
    row.writeUInt32LE(doc.length);
    row.set(hash(doc),4);
    return row;
  }));
  const descriptor = Buffer.alloc(116);
  descriptor.set([0xb2,2]);
  descriptor.writeBigUInt64LE(7n,4);
  descriptor.writeUInt32LE(markerDocs.length,12);
  descriptor.writeUInt32LE(bundle.length,16);
  descriptor.fill(7,20,52);
  descriptor.set(hash(index),52);
  descriptor.set(hash(bundle),84);
  const f = takeoverFixture({second,prepareReplies({control,prepared,storage,chunks}) {
    control(prepared); chunks.forEach(storage); control(descriptor);
  }});
  const {delivery,ports} = f.options;
  const old = ports.ble.read;
  ports.ble.read = (addr,c) => [f.metadata.CHAR_LOCAL_WIFI_MARKER_HTTPS,f.metadata.CHAR_LOCAL_WIFI_MARKERS]
    .includes(addr.characteristicUuid) ? Uint8Array.of(1) : old(addr,c);
  ports.files.open = async id => ({kind:'file',id,scope:f.options.sink.scope});
  const saved = markerFiles(ports.files,f.calls);
  f.options.appendMarker = assert.fail;
  const grant = JSON.parse(await delivery.handoverGrant('7',Array(32).fill(4),f.context));
  const envelope = Buffer.from(grant.handover_envelope_base64,'base64');
  envelope.write('BOTAWFM1');
  grant.handover_envelope_base64 = envelope.toString('base64');
  grant.format = 'bota-local-wifi-handover-marked-v1';
  const control = grant.control;
  delete grant.control;
  delete delivery.handoverGrant;
  delivery.markedControlGrant = async () => JSON.stringify(control);
  delivery.accept = async (request,ctx,marked) => {
    assert.equal(marked.controlEnvelope,control.envelope_base64);
    assert.deepEqual(Buffer.from(marked.descriptor),descriptor);
    f.calls.push('marked-offer');
    const identity = fault === 'wrong owner' ? { ...request.identity, owner_revision: 9 } : request.identity;
    return {identity,state:'accepted',delivery_id:'a'.repeat(32),
      descriptor_sha256: fault === 'wrong descriptor' ? '0'.repeat(64) : Buffer.from(hash(descriptor)).toString('hex'),
      ...(fault === 'lost grant' ? {} : {grant})};
  };
  ports.localWifi.supportsHandover = true;
  const join = ports.localWifi.join;
  ports.localWifi.join = async (...args) => {
    const lease = await join(...args);
    return {...lease, async post(path,body,...rest) {
      assert.equal(body[0],second && body[16]===0xa1?1:2);
      return lease.post(path,body,...rest);
    }, async open(plan,c) {
      assert.equal(f.options.isLinkRetired(),true);
      if (!plan.path.includes('/markers')) return lease.open(plan,c);
      const isIndex = plan.path.endsWith('/index');
      const data = Buffer.from(isIndex ? index : bundle);
      if (!isIndex && fault === 'changed document') data[100] ^= 1;
      f.calls.push(isIndex ? 'index' : 'bundle');
      let pos = 0;
      return {response:{status:200,content_length:String(data.length),etag:plan.etag,content_range:null,content_encoding:null},
        async read(n){if(pos===data.length)return null;const b=data.subarray(pos,pos+n);pos+=b.length;return b;},
        async close(){}};
    }};
  };
  return {f,saved,descriptor,control,grant};
}

for (const scenario of ['missing4', 'missing5', 'legacy5', 'missing7', 'other peer', 'other service', 'other characteristic',
  'malformed5', 'malformed7', 'read error', 'denied', 'cancel', 'invalid context']) {
  test('marked capability selection through the transfer host: ' + scenario, native, async () => {
    const {f} = await markedPeer('none');
    const {ble} = f.options.ports;
    const read = ble.read, events = [];
    const ids = [f.metadata.CHAR_LOCAL_WIFI_MARKERS, f.metadata.CHAR_LOCAL_WIFI_HANDOVER, f.metadata.CHAR_LOCAL_WIFI_MARKER_HTTPS];
    ble.read = (address, context) => {
      const index = ids.indexOf(address.characteristicUuid);
      if (index < 0) return read(address, context);
      assert.equal(address.serviceUuid, f.metadata.SERVICE_BOTA_LOCAL_WIFI);
      assert.equal(address.peripheralId, 'device');
      const feature = [4, 5, 7][index];
      events.push(feature);
      const missing = { ...address, code: 'characteristic_not_found' };
      if (scenario === 'missing' + feature) throw missing;
      if (scenario === 'legacy5' && feature === 5) return Uint8Array.of(1);
      if (scenario === 'malformed' + feature) return Uint8Array.of(1, 0);
      if (feature === 7) {
        if (scenario === 'other peer') throw { ...missing, peripheralId: 'old' };
        if (scenario === 'other service') throw { ...missing, serviceUuid: 'old' };
        if (scenario === 'other characteristic') throw { ...missing, characteristicUuid: ids[1] };
        if (scenario === 'read error') throw new Error('read failed');
        if (scenario === 'cancel') { f.controller.abort(); throw missing; }
      }
      return read(address, context);
    };
    f.options.controlGrant = async () => { events.push('legacy'); throw new Error('legacy selected'); };
    f.options.delivery.markedControlGrant = async () => { events.push('marked'); throw new Error('denied'); };
    const run = async () => {
      await f.host.preflight(f.context);
      await f.host.requireMarkers(f.context, Array(scenario === 'invalid context' ? 31 : 32).fill(7));
      await f.host.run(f.context, Array(32).fill(4));
    };
    try {
      await assert.rejects(run());
      const expected = {
        missing4: [4], missing5: [4, 5, 'legacy'], legacy5: [4, 5, 'legacy'], missing7: [4, 5, 7, 'legacy'],
        malformed5: [4, 5], denied: [4, 5, 7, 'marked'], 'invalid context': [],
      };
      assert.deepEqual(events, expected[scenario] ?? [4, 5, 7]);
      assert.ok(!f.calls.some(value => ['index', 'bundle', 'join', 'dispatch', 'get'].includes(value)));
    } finally { await f.host.close(); }
  });
}

for (const fault of ['none','wrong descriptor','wrong owner','lost grant','changed document']) {
  test('marked handover through the transfer host: '+fault, native, async () => {
    const {f,saved} = await markedPeer(fault);
    const run = async () => {
      try {
        await f.host.preflight(f.context);
        await f.host.requireMarkers(f.context,Array(32).fill(7));
        return await f.host.run(f.context,Array(32).fill(4));
      } finally { await f.host.close(); }
    };
    if (fault !== 'none') {
      await assert.rejects(run());
      assert.ok(!f.calls.some(v=>['get','finish','write:48'].includes(v)));
      if (fault === 'wrong owner') assert.ok(f.calls.includes('marked-offer') && !f.calls.includes('index'));
      assert.equal(f.calls.includes('join'),fault==='changed document');
      return;
    }
    await run();
    assert.deepEqual(f.calls.filter(v=>['write:48','write:50','marked-offer','join','takeover','commit','index','bundle',
      'get','finish','close','write:18','lease-close'].includes(v)),
      ['write:50','marked-offer','join','takeover','commit','index','bundle','get','finish','close','lease-close']);
    assert.deepEqual([...saved.values()],markerDocs);
    assert.equal(f.pending().eof.length,128);
    assert.doesNotMatch(JSON.stringify([...f.saved.values()]),/handover_key|password|envelope|bearer/i);
  });
}

for(const fail of [undefined,'ack','retry']) test('handover commits before GET and FINISH survives retired BLE '+fail,native,async()=>{
  const f=takeoverFixture({fail});await f.run();
  const order=f.calls.filter(c=>['dispatch','takeover','status','commit','get','reader-close','finish','close','lease-close'].includes(c));
  assert.deepEqual(order,['dispatch','takeover',...(fail?['status']:[]),...(fail==='retry'?['takeover']:[]),
    'commit','get','reader-close','finish','close','lease-close']);
  assert.ok(!f.calls.some(c=>['write:49','write:18','cleanup-failed'].includes(c)));
  assert.equal(f.pending().eof.length,128);
  assert.doesNotMatch(JSON.stringify([...f.saved.values()]),/handover_key|password|envelope|bearer/i);
});
for (const fault of ['before FINISH', 'lost response', 'truncated response', 'wrong digest', 'save failure']) {
  test('complete audio still requires a verified, durable EOF - '+fault, native, async () => {
    const f = takeoverFixture({ onRead(n) {
      if (fault === 'before FINISH' && n === 5) throw Error('reader stopped after last byte');
    } });
    const { localWifi, persistence } = f.options.ports;
    const join = localWifi.join, save = persistence.save;
    localWifi.join = async (...args) => {
      const lease = await join(...args);
      return { ...lease, async post(path, ...args) {
        const response = await lease.post(path, ...args);
        if (fault === 'lost response' && /\/(finish|status)$/.test(path)) throw Error('reply lost');
        if (path.endsWith('/finish')) {
          if (fault === 'truncated response') response.bytes = response.bytes.subarray(0, 183);
          if (fault === 'wrong digest') response.bytes[56 + 60] ^= 1;
        }
        return response;
      } };
    };
    persistence.save = async (key, row, ...args) => {
      if (fault === 'save failure' && row.delivery?.eof) throw Error('storage unavailable');
      await save(key, row, ...args);
    };
    await assert.rejects(f.run());
    assert.deepEqual(f.file(), Buffer.alloc(330, 9));
    assert.equal(f.pending().local_bytes, '330');
    assert.equal(f.pending().eof, null);
    assert.equal(f.calls.includes('finish'), fault !== 'before FINISH');
    assert.equal(f.calls.includes('status'), fault === 'lost response');
  });
}

test('a lost last socket read verifies the full file and finishes without a zero-length GET', native, async () => {
  const f = takeoverFixture({ onRead(n) {
    if (n === 5) throw Object.assign(new Error('last read'), { code: 'local_wifi_interrupted' });
  } });
  await f.run();
  assert.deepEqual(f.calls.filter(v => ['get', 'finish', 'status', 'close'].includes(v)), ['get', 'status', 'finish', 'close']);
  assert.equal(f.pending().eof.length, 128);
});

test('a shortened ACTIVE deadline reserves cleanup and sends STOP without reopening the reader', native, async () => {
  const f = takeoverFixture({ fail: 'short', onRead(n) {
    if (n === 2) throw Object.assign(new Error('interrupted'), {code: 'local_wifi_interrupted'});
  } });
  await assert.rejects(f.run(), {code: 'timeout'});
  assert.deepEqual(f.calls.filter(v => ['get','reader-close','status','stop','lease-close'].includes(v)),
    ['get','reader-close','status','stop','lease-close']);
  assert.equal(f.pending().local_bytes, '100');
});

test('a lost committed lease rejoins only after closing the reader and before STATUS', native, async () => {
  const f = takeoverFixture({ onRead(n) {
    if (n === 2) throw Object.assign(new Error('lost lease'), {code: 'local_wifi_lease_lost'});
  } });
  const wifi = f.options.ports.localWifi, join = wifi.join;
  wifi.join = async (...args) => ({
    ...await join(...args),
    async rejoinHandover(ms) {
      assert.ok(ms > 30000 && ms <= 3800000);
      f.calls.push('rejoin');
    },
  });
  await f.run();
  assert.deepEqual(f.calls.filter(v => ['join','takeover','reader-close','rejoin','status','range:0','range:100',
    'finish','close','write:49','lease-close'].includes(v)),
    ['join','takeover','range:0','reader-close','rejoin','status','range:100','reader-close','finish','close','lease-close']);
  assert.equal(f.pending().eof.length, 128);
});

test('takeover cannot start when the cloud lease expires during association', native, async () => {
  const f = takeoverFixture();
  f.options.delivery.admissionRemainingMs = () => f.calls.includes('join') ? 0 : 60000;
  await assert.rejects(f.run(), { code: 'timeout' });
  assert.ok(!f.calls.some(c => ['dispatch','takeover','get'].includes(c)));
});

for (const code of ['local_wifi_interrupted', 'invalid_certificate']) {
  test('committed handover GET after one durable chunk: ' + code, native, async () => {
    const f = takeoverFixture({ onRead(n) {
      if (n !== 2) return;
      const { checkpoint } = f.saved.get(wifiKey);
      assert.equal(checkpoint.next_ciphertext_offset, '100');
      assert.deepEqual(checkpoint.prefix_sha256, hash(Buffer.alloc(100, 9)));
      assert.equal(f.pending().local_bytes, '100');
      f.calls.push('interrupted');
      throw Object.assign(new Error(code), { code });
    } });
    const inspect = f.options.inspect;
    f.options.inspect = async (prefix, flush, ...args) => {
      const proof = await inspect(prefix, flush, ...args);
      if (prefix === '100' && !flush) f.calls.push('rechecked');
      return proof;
    };
    const codec = f.options.core.codec;
    f.options.core.codec = (name, input) => {
      const result = codec(name, input);
      if (name === 'localWifiTransfer' && input.op === 'Response') f.calls.push(`accepted:${input.response.status}`);
      return result;
    };
    const actions = ['write:16', 'write:18', 'write:48', 'write:49', 'join', 'takeover', 'commit', 'get', 'interrupted',
      'reader-close', 'status', 'rechecked', 'finish', 'close', 'lease-close', 'stop', 'truncate'];
    const trace = () => f.calls.filter(call => actions.includes(call) || /^(range|accepted):/.test(call));
    const first = ['write:48', 'write:16', 'join', 'takeover', 'commit', 'get', 'range:0', 'accepted:200',
      'interrupted', 'reader-close'];
    if (code === 'invalid_certificate') {
      await assert.rejects(f.run(), { code });
      assert.deepEqual(trace(), [...first, 'stop', 'lease-close']);
      assert.equal(f.saved.get(wifiKey).checkpoint.next_ciphertext_offset, '100');
      assert.ok(!f.pending().eof);
      return;
    }
    await f.run();
    assert.deepEqual(trace(), [...first, 'status', 'rechecked', 'get', 'range:100', 'accepted:206',
      'reader-close', 'finish', 'close', 'lease-close']);
    assert.deepEqual(f.file(), Buffer.alloc(330, 9));
    assert.equal(f.pending().local_bytes, '330');
    assert.equal(f.pending().eof.length, 128);
  });
}
for (const fault of ['none', 'write', 'readback']) test('only a durable handover can emit ACTIVE: '+fault, native, async () => {
  const f = takeoverFixture();
  const port = f.options.ports.persistence;
  const save = port.save.bind(port), load = port.load.bind(port);
  port.save = async (key, row, context) => {
    if (key.endsWith('/handover') && row.phase === 'active' && fault === 'write') throw new Error('disk full');
    await save(key, row, context);
  };
  port.load = async (key, context) => {
    const row = await load(key, context);
    if (key.endsWith('/handover') && row?.phase === 'active') {
      if (fault === 'readback') return { ...row, phase: 'pending' };
      f.calls.push('readback');
    }
    return row;
  };
  f.options.delivery.onActive = () => f.calls.push('visible');
  if (fault === 'none') {
    await f.run();
    assert.deepEqual(f.calls.filter(c => ['commit','readback','visible','get'].includes(c)),
      ['commit','readback','visible','get']);
  } else {
    await assert.rejects(f.run());
    assert.ok(f.calls.includes('stop'));
    assert.ok(!f.calls.includes('visible') && !f.calls.includes('get'));
  }
});
for(const fail of ['lost','deny','foreign'])test('uncertain or invalid handover refuses GET and fallback '+fail,native,async()=>{
  const f=takeoverFixture({fail});await assert.rejects(f.run());
  assert.equal(f.calls.filter(c=>c==='status').length,fail==='lost'?2:0);
  assert.ok(!f.calls.some(c=>['get','write:18','commit','cleanup-failed'].includes(c)));
  assert.ok(f.calls.includes('lease-close'));
});
for (const legacy of ['absent', 'ambiguous']) test('ordinary BLE control for 0005 ' + legacy, native, async () => {
  const f = takeoverFixture();
  const {ble} = f.options.ports;
  const read = ble.read;
  ble.read = (address, context) => {
    if (address.characteristicUuid !== f.metadata.CHAR_LOCAL_WIFI_HANDOVER) return read(address, context);
    if (legacy === 'absent') throw {...address, code: 'characteristic_not_found'};
    return Uint8Array.of(1);
  };
  const grants = [];
  f.options.controlGrant = async () => { grants.push('control'); throw new Error('stop before issuance'); };
  f.options.delivery.handoverGrant = async () => { grants.push('handover'); throw new Error('unexpected grant'); };
  await assert.rejects(f.run(), /stop before issuance/);
  assert.deepEqual(grants, ['control']);
  assert.ok(!f.calls.includes('dispatch'));
});
test('malformed handover characteristic never falls back to the legacy grant',native,async()=>{
  const f=takeoverFixture({breakCapability:true});await assert.rejects(f.run());
  assert.ok(!f.calls.includes('write:48'));
});
test('handed-over STOP joins stalled GET before POST and AP release',native,async()=>{
  const f=takeoverFixture({blockedRead:true});const pending=f.run();
  while(!f.reads())await new Promise(resolve=>setImmediate(resolve));
  f.controller.abort();await assert.rejects(pending);
  assert.deepEqual(f.calls.filter(c=>['reader-close','stop','lease-close','finish','close'].includes(c)),['reader-close','stop','lease-close']);
});

test('trusted OFF and FINISHED restores missing EOF after rechecking the exact stored bytes', native, async () => {
  const first = takeoverFixture();
  await first.run();
  for (const damaged of [false, true]) {
    const f = deliveryFixture({ history: 'off', initialFile: damaged ? Buffer.alloc(330, 8) : first.file() });
    for (const [key, row] of first.saved) f.saved.set(key, structuredClone(row));
    const expected = f.pending().eof;
    f.pending().eof = null;
    f.options.request.transport_session_id = '8';
    const original = f.options.ports.ble.read;
    f.options.ports.ble.read = (address, c) => address.characteristicUuid === f.metadata.CHAR_LOCAL_WIFI_HANDOVER
      ? Uint8Array.of(1) : original(address, c);
    f.options.ports.randomBytes = n => new Uint8Array(n).fill(13);
    f.options.onHandoverDispatch = () => assert.fail('no new takeover');
    f.options.delivery.handoverGrant = () => assert.fail('0005 = 01 cannot issue new handover grants');
    const host = new JsLocalWifiTransfer(f.options);
    try {
      await host.preflight(f.context);
      const run = host.run(f.context, Array(32).fill(4));
      if (damaged) {
        await assert.rejects(run);
        assert.equal(f.pending().eof, null);
      } else {
        await run;
        assert.deepEqual(f.pending().eof, expected);
      }
      assert.ok(!f.calls.some(c => ['join','get','write:48'].includes(c)));
    } finally { await host.close(); }
  }
});

for(const history of ['off','unknown','foreign'])test('trusted history uses a fresh BLE key without reopening the hotspot '+history,native,async()=>{
  const first=takeoverFixture();
  await first.run();
  const f=fixture({history,initialFile:first.file()});
  for(const [key,row] of first.saved)f.saved.set(key,structuredClone(row));
  f.options.request.transport_session_id='8';
  f.options.transfer={published:true,transport:'local_wifi'};
  const host=new JsLocalWifiTransfer(f.options);
  try {
    await host.preflight(f.context);
    assert.equal(await host.restorePublished(f.context,Array(32).fill(4)),true);
    const run=host.run(f.context,Array(32).fill(4));
    if(history==='foreign')await assert.rejects(run);
    else {
      const result=await run;
      assert.equal(result.evidence.ciphertext_length,'330');
      assert.equal(f.saved.get('encrypted-upload-v2/test/local-wifi/handover').phase,history);
      assert.equal(host.needsTerminalStatus,true);
    }
    assert.deepEqual(f.calls.filter(v=>v.startsWith('write:')||v==='join'),['write:17','write:19']);
  }finally{await host.close();}
});

for (const missing of ['CHAR_LOCAL_WIFI_MARKERS','CHAR_LOCAL_WIFI_MARKER_HTTPS'])
test('batch excludes marked tail before admission when missing '+missing, native, async () => {
  const f = takeoverFixture();
  f.options.recordingId = 'rec_first';
  const ble = f.options.ports.ble, read = ble.read;
  ble.read = (address, ctx) => {
    if (address.characteristicUuid === f.metadata.CHAR_LOCAL_WIFI_BATCH) return Uint8Array.of(1,2,2,133);
    if (address.characteristicUuid === f.metadata[missing]) {
      throw Object.assign(new Error('missing marker capability'), address, {code:'characteristic_not_found'});
    }
    if (address.characteristicUuid === f.metadata.CHAR_LOCAL_WIFI_MARKERS) return Uint8Array.of(1);
    return read(address,ctx);
  };
  try {
    await f.host.preflight(f.context);
    const group = {count:2, firstMarked:0, members:[], next:assert.fail, download:assert.fail};
    await f.host.discoverBatch(f.context,group);
    assert.equal(group.count,1);
    assert.equal(f.options.chain,undefined);
  } finally { await f.host.close(); }
});

for (const {layout=[8,7,2],scenario='all',skipped=[],expires,shortened,secondPageEnd,unknown,mutation='finish'} of [
  {layout:[7,2]}, {layout:[8,8]}, {layout:[8,7,2]}, {layout:Array(8).fill(8)},
  {scenario:'expired siblings',skipped:[2,17]},
  {scenario:'unknown FINISH',unknown:2},
  {scenario:'unknown TAKEOVER at page boundary',unknown:9,mutation:'takeover'},
  ...[1,9,17].map(expires=>({scenario:'expires after GET before FINISH at '+expires,expires})),
  {scenario:'previous FINISH shortened its grant too',expires:17,shortened:16},
  // A phone one second ahead reaches page two's cutoff at 1003s, before its individual 1004s grants.
  {scenario:'CLOSE skips an expired page after the tail expires',expires:17,shortened:16,secondPageEnd:1004},
  {scenario:'tail expires during unconfirmed FINISH',expires:17,unknown:17},
]) test(
  '000B stages '+layout.join('+')+' on one core, one LINK_OPEN and one lease: '+scenario,native,async t=>{
  const {downloadAcceptedBatch}=loadSource('localWifiBatch.ts');
  const sharedCore=core();
  t.after(()=>sharedCore.dispose?.());
  const group=Array.from({length:layout.reduce((a,b)=>a+b)},(_,i)=>takeoverFixture({sharedCore,sequenceIndex:i+1}));
  const first=group[0],last=group.at(-1),grants=[],pages=[],actions=[];
  const ids=group.map((_,i)=>i+1),accepted=[],stored=[];
  const pageEndFor=id=>id>layout[0] && id<=layout[0]+layout[1] ? secondPageEnd : undefined;
  const selected=ids.slice(0,unknown).filter(id=>!skipped.includes(id));
  const completed=selected.filter(id=>id!==expires && id!==unknown);
  let clock=0,gets=0;
  if (skipped.length || expires) {
    t.mock.method(performance,'now',()=>clock);
    if (skipped.length) first.options.onProgress=()=>{clock=1100000;};
    if (expires===1) first.options.onProgress=()=>{clock=1002000;};
  }
  const key='encrypted-upload-v2/test/local-wifi/handover';
  let fragments=[],ack;
  for (const [index,f] of group.entries()) {
    f.options.recordingId='rec_'+(index+1);
    if (index) {
      f.options.accepted=async()=>{accepted.push(index+1);};
      f.options.stored=async()=>{
        assert.equal(f.pending().eof.length,128);
        stored.push(index+1);
        if (index+2===expires) clock=1002000;
      };
    }
    const d=f.options.delivery,accept=d.accept,grant=d.handoverGrant;
    d.admissionRemainingMs=()=>250000;
    d.accept=async(...args)=>({...await accept(...args),delivery_id:(index+1).toString(16).padStart(32,'0')});
    d.handoverGrant=async(...args)=>JSON.stringify({...JSON.parse(await grant(...args)),
      expires_in_seconds:skipped.includes(index+1) || index+1===expires ? 1003 : pageEndFor(index+1) ?? 3900,
      grant_id:Buffer.alloc(16,128+index+1).toString('hex')});
    if (index) f.options.isLinkRetired=()=>first.options.isLinkRetired();
    const ble=f.options.ports.ble, read=ble.read, write=ble.write;
    ble.read=(address,c)=>{
      if (address.characteristicUuid===f.metadata.CHAR_LOCAL_WIFI_BATCH) return Uint8Array.of(1,8,7,5);
      if (address.characteristicUuid===f.metadata.CHAR_LOCAL_WIFI_SEQUENCE) return ack??Uint8Array.of(1,8,0,64);
      return read(address,c);
    };
    ble.write=async(address,data,...args)=>{
      if (address.characteristicUuid!==f.metadata.CHAR_LOCAL_WIFI_SEQUENCE) return write(address,data,...args);
      assert.equal(grants.length,layout.length);
      assert.equal(data.readUInt16BE(4),Buffer.concat(fragments).length);
      fragments.push(Buffer.from(data.subarray(6)));
      if (data[1]&2) {
        const wire=Buffer.concat(fragments),page=grants[pages.length];
        assert.deepEqual(wire,page.wire);
        pages.push(wire[15]);
        ack=Buffer.concat([Buffer.from([1,wire[15]]),Buffer.from(page.id,'hex'),Buffer.from(hash(wire))]);
        fragments=[];
      }
    };
  }
  const join=last.options.ports.localWifi.join;
  last.options.ports.localWifi.join=async(...args)=>{
    assert.deepEqual(pages,layout);
    const lease=await join(...args);
    return {...lease,async open(plan,c){
      const id=selected[gets++];
      assert.ok(plan.path.startsWith('/recordings/'+Buffer.alloc(4,id).toString('hex')+'-'));
      const reader=await lease.open(plan,c);
      return {...reader,async close(){
        await reader.close();
        actions.push(['drained',id]);
        // Bytes are durable, but no FINISH has been sent yet.
        if (id===expires && !unknown) clock=1003000;
      }};
    },async post(path,data,ms){
      const old=last.saved.get(key), op=path.split('/').at(-1), id=data[16]-128;
      actions.push([op,id]);
      if (id===unknown && (op===mutation || op==='status')) {
        if (id===expires) clock=1003000;
        return {status:503,bytes:Buffer.alloc(0)};
      }
      last.saved.set(key,group[id-1].saved.get(key));
      try {
        const reply=await lease.post(path,data,ms);
        if (pageEndFor(id) && (op==='takeover' || op==='finish'))
          reply.bytes.writeUInt32LE(pageEndFor(id)-clock/1000,52);
        if ((id===expires && op==='takeover') || (id===shortened && op==='finish'))
          reply.bytes.writeUInt32LE(1003-clock/1000,52);
        return reply;
      }
      finally {last.saved.set(key,old);}
    }};
  };
  await first.host.preflight(first.context);
  await first.host.discoverBatch(first.context,{count:group.length,members:[],
    async next(i,chain){const child=group[i+1];child.options.chain=chain;return child.run();},
    download(owner,c){return downloadAcceptedBatch(owner,c,async body=>{
      const request=JSON.parse(body),n=request.items.length,wire=Buffer.alloc(261+n*192);
      wire.write('BOTAWFB1');wire.set([0,16,0,1,0,3,0,n],8);
      grants.push({wire,id:request.batch_id});
      return JSON.stringify({...request,format:'bota-local-wifi-batch-v1',join_by:60,
        expires_at:grants.length===2 && secondPageEnd ? secondPageEnd : 3900,
        envelope_base64:wire.toString('base64')});
    },()=>secondPageEnd ? 1000 : 0);}
  });
  try {
    const transfer=first.host.run(first.context,Array(32).fill(4));
    if (unknown) {
      await assert.rejects(transfer,{code:'local_wifi_outcome_unknown'});
    } else if (expires===1) {
      // A sibling's durable EOF cannot stand in for the leader's own evidence.
      await assert.rejects(transfer,{code:'local_wifi_interrupted'});
    } else {
      const result=await transfer;
      assert.equal(result.evidence.ciphertext_length,'330');
      assert.equal(result.manifest.length,580);
    }
  } finally {await first.host.close();}
  assert.deepEqual(accepted,ids.slice(1));
  assert.deepEqual(stored,completed.filter(id=>id!==1));
  const expected=[];
  for (const id of selected) {
    expected.push(['takeover',id]);
    if (id===unknown && mutation==='takeover') break;
    expected.push(['drained',id]);
    if (id!==expires || unknown) expected.push(['finish',id]);
  }
  assert.equal(gets,expected.filter(([op])=>op==='drained').length);
  if (unknown) {
    assert.deepEqual(actions.slice(0,expected.length),expected);
    const queries=actions.slice(expected.length);
    if (!expires) assert.ok(queries.length>0);
    assert.ok(queries.every(([op,id])=>op==='status' && id===unknown));
  } else {
    const closeOn=secondPageEnd ? layout[0] : completed.findLast(id=>id!==shortened);
    assert.deepEqual(actions,[...expected,['close',closeOn]]);
  }
  if (expires) assert.equal(group[expires-1].file().length,330);
  for (const name of ['write:16','join','commit','lease-close'])
    assert.equal(group.flatMap(f=>f.calls).filter(x=>x===name).length,1,name);
  const pageIds=grants.flatMap((grant,i)=>Array(layout[i]).fill(grant.id));
  for (const [i,f] of group.entries()) {
    if (!completed.includes(i+1)) assert.equal(f.pending().eof,null);
    else assert.equal(f.pending().eof.length,128);
    assert.equal(f.saved.get(key).batchId,pageIds[i]);
  }
});

for (const capacity of [null,8,16]) test('000B unavailable or too small never starts a prefix: '+capacity,native,async()=>{
  const f=takeoverFixture(),ble=f.options.ports.ble,read=ble.read;
  f.options.recordingId='rec_1';
  ble.read=(address,c)=>{
    if (address.characteristicUuid===f.metadata.CHAR_LOCAL_WIFI_BATCH) return Uint8Array.of(1,8,7,5);
    if (address.characteristicUuid!==f.metadata.CHAR_LOCAL_WIFI_SEQUENCE) return read(address,c);
    if (!capacity) throw {...address,code:'characteristic_not_found'};
    return Uint8Array.of(1,8,0,capacity);
  };
  try {
    await f.host.preflight(f.context);
    await assert.rejects(f.host.discoverBatch(f.context,{count:17,members:[]}),{code:'unsupported_capability'});
    assert.equal(f.calls.includes('join'),false);
  } finally {await f.host.close();}
});
