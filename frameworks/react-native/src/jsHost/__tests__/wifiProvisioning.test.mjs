import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadSource } from './loadSource.mjs';
const { createGeneratedJsCore } = loadSource('core.ts');
const v=JSON.parse(readFileSync(new URL('../../../../../protocol/wifi-config-v2.vector.json',import.meta.url),'utf8'));
const r=v.response;
const grant={format:r.format,grantBlob:r.envelope_base64,keyBase64:r.key_base64,requestId:r.request_id,
  authNonce:r.auth_nonce,action:r.action,serialNumber:r.serial_number,bindingGeneration:r.binding_generation,expiresAt:r.expires_at};
const create={Create:{grant,ssid:'Audit-Network',password:'Audit-Only-123',nonce:r.auth_nonce,serial:r.serial_number,capacity:182}};

test('each scan entry reports its own device-saved bit, independent of current and open', () => {
 const core = createGeneratedJsCore();
 try {
  for (const flags of [0, 1, 2, 3, 4, 5, 6, 7, 0x80]) {
   const scan = core.codec('decodeWiFiScanUpdate', { bytes: [2, 2, 1, 65, 80, flags, 1, 66, 45, 0] });
   assert.deepEqual(scan.result.networks, [
    { ssid: 'A', quality: 80, isCurrent: !!(flags & 1), isOpen: !!(flags & 2), isSaved: !!(flags & 4) },
    { ssid: 'B', quality: 45, isCurrent: false, isOpen: false, isSaved: false },
   ]);
  }
 } finally { core.dispose(); }
});

test('saved reconnect sends the exact SSID and saved selector under a fresh set grant', async t => {
 const f = host(t);
 const ssid = ' Guest 網 ';
 try {
  const result = await f.controls.execute('connectSavedWiFi', [f.device, ssid, JSON.stringify(grant)], f.context);
  assert.equal(result.success, true);
  const frame = f.writes.at(-1);
  assert.equal(frame.characteristic, f.meta.CHAR_WIFI_CREDENTIAL);
  const salt = createHash('sha256').update(Buffer.from(grant.grantBlob, 'base64')).digest();
  const material = Buffer.from(hkdfSync('sha256', Buffer.from(grant.keyBase64, 'base64'), salt, 'bota/wifi-config/v2/app', 44));
  const body = frame.bytes;
  const reader = createDecipheriv('chacha20-poly1305', material.subarray(0, 32), material.subarray(32), {authTagLength: 16});
  reader.setAAD(Buffer.concat([Buffer.from('bota/wifi-config/v2'), body.subarray(0, 12)]), {plaintextLength: body.length - 28});
  reader.setAuthTag(body.subarray(-16));
  assert.deepEqual(Buffer.concat([reader.update(body.subarray(12, -16)), reader.final()]),
   Buffer.concat([Buffer.from([Buffer.byteLength(ssid), 0xff]), Buffer.from(ssid)]));
 } finally { f.core.dispose(); }
});

test('saved-profile encoding rejects invalid SSIDs, extra password bytes and other grant actions', () => {
 const core = createGeneratedJsCore();
 const request = { ...create.Create, password: '', useSaved: true };
 try {
  for (const invalid of [{ ssid: '' }, { ssid: 'a\0b' }, { ssid: '界'.repeat(11) },
    { password: 'extra' }, { grant: { ...grant, action: 'disconnect' } }]) {
   assert.throws(() => core.codec('wifiProvisioning', { Create: { ...request, ...invalid } }));
  }
  const saved = core.codec('wifiProvisioning', { Create: request });
  const open = core.codec('wifiProvisioning', { Create: { ...request, useSaved: false } });
  assert.notDeepEqual(saved.credentials, open.credentials);
 } finally { core.dispose(); }
});
test('committed generated runtime sends encrypted credentials and authenticates the firmware receipt',()=>{
 const core=createGeneratedJsCore();try {
  const prepared=core.codec('wifiProvisioning',create);
  assert.equal(Buffer.from(prepared.credentials).toString('hex'),v.credentialHex);
  assert.equal(prepared.chunks.length,3);
  assert.equal(core.codec('wifiProvisioning',{Result:{id:prepared.id,bytes:[...Buffer.from(v.successHex,'hex')]}}).success,true);
  assert.throws(()=>core.codec('wifiProvisioning',{Result:{id:prepared.id,bytes:[...Buffer.from(v.successHex,'hex')]}}));
  assert.throws(()=>core.codec('encodeWiFiCredentials',{ssid:'Audit-Network',password:'Audit-Only-123'}));
 } finally {core.dispose();}
});
test('old capabilities, changed nonce and legacy grants fail before encrypted frame creation',()=>{
 const core=createGeneratedJsCore();try {
  assert.throws(()=>core.codec('wifiProvisioning',{Capability:{bytes:[]}}));
  assert.throws(()=>core.codec('wifiProvisioning',{Create:{...create.Create,nonce:'01'.repeat(16)}}));
  assert.throws(()=>core.codec('wifiProvisioning',{Create:{...create.Create,grant:{...grant,grantBlob:'jwt'}}}));
 } finally {core.dispose();}
});

test('both directions depend on every operation-key byte and the complete grant', () => {
 const variants = Array.from({length:32}, (_, index) => {
  const key = Buffer.from(grant.keyBase64, 'base64');
  key[index] ^= 1;
  return {...grant, keyBase64:key.toString('base64')};
 });
 // The SDK treats the signed envelope as salt; firmware authenticates it.
 // Its final signature byte must still affect both directional keys.
 const envelope = Buffer.from(grant.grantBlob, 'base64');
 envelope[envelope.length - 1] ^= 1;
 variants.push({...grant, grantBlob:envelope.toString('base64')});
 for (const [index, changedGrant] of variants.entries()) {
  const core = createGeneratedJsCore();
  try {
   const prepared = core.codec('wifiProvisioning', {Create:{...create.Create, grant:changedGrant}});
   assert.notEqual(Buffer.from(prepared.credentials).toString('hex'), v.credentialHex, `key/grant variant ${index}`);
   assert.throws(() => core.codec('wifiProvisioning', {Result:{id:prepared.id, bytes:[...Buffer.from(v.successHex, 'hex')]}}));
  } finally {core.dispose();}
 }
 const core = createGeneratedJsCore();
 try {
  assert.throws(() => core.codec('wifiProvisioning', {Create:{...create.Create,
   grant:{...grant, keyBase64:Buffer.alloc(32).toString('base64')}}}));
 } finally {core.dispose();}
});

// Simulate a device receipt using only the published test vector.
function resultFrame(vector, status) {
 const header = Buffer.from(vector.successHex, 'hex').subarray(0, 12);
 const salt = createHash('sha256').update(Buffer.from(vector.response.envelope_base64, 'base64')).digest();
 const key = Buffer.from(vector.response.key_base64, 'base64');
 const material = Buffer.from(hkdfSync('sha256', key, salt, 'bota/wifi-config/v2/device', 44));
 const cipher = createCipheriv('chacha20-poly1305', material.subarray(0, 32), material.subarray(32), { authTagLength: 16 });
 const payload = Buffer.isBuffer(status) ? status : Buffer.from([status]);
 cipher.setAAD(Buffer.concat([Buffer.from('bota/wifi-config/v2'), header]), { plaintextLength: payload.length });
 return Buffer.concat([header, cipher.update(payload), cipher.final(), cipher.getAuthTag()]);
}

const { JsDeviceControls } = loadSource('deviceControls.ts');
function host(t, mode = 'success', version = 2) {
 const vector=version===2?v:JSON.parse(readFileSync(new URL('../../../../../protocol/wifi-config-v3.vector.json',import.meta.url),'utf8'));
 const r=vector.response;
 const beforeExpiry = Date.parse(r.expires_at) - 1000;
 t.mock.method(Date, 'now', () => beforeExpiry);
 const core=createGeneratedJsCore(), meta=core.codec('protocolMetadata',{}), writes=[], listeners=new Set();
 const device={id:'peripheral',serialNumber:r.serial_number,mtu:185};
 let generation='1', removed=0;
 const controller=new AbortController();
 const context={operation:'DeviceControl',operationId:'test',requestId:'0',cancellationId:'01'.repeat(16),generation:'1',signal:controller.signal};
 const ble={
  async read(address) {
   if(address.characteristicUuid===meta.CHAR_SERIAL_NUMBER)return Buffer.from(r.serial_number);
   if(address.characteristicUuid===meta.CHAR_AUTH_NONCE)return Buffer.from(mode==='nonce'?'01'.repeat(16):mode?.current?.response.auth_nonce ?? r.auth_nonce,'hex');
   return mode==='legacy'?new Uint8Array():Uint8Array.from(version===2?[0xb2,2,7,0,253,1,126,0]:[0xb2,3,7,0,29,2,126,0]);
  },
  async subscribe(_address,callback) {listeners.add(callback);return {async remove(){removed++;listeners.delete(callback);}};},
  async write(address,value) {
   writes.push({characteristic:address.characteristicUuid,bytes:Buffer.from(value)});
   if((mode==='profiles' || mode?.current) && address.characteristicUuid===meta.CHAR_WIFI_SCAN) {
    for(const callback of listeners){callback(Buffer.from([2,0]));callback(Buffer.from([4,1,3]));}
   }
   if(mode?.current && address.characteristicUuid===meta.CHAR_WIFI_GRANT) {
    for(const callback of listeners) callback(Buffer.from(vector.successHex,'hex'));
   }
   if(mode==='reconnect')generation='2';
   if(mode==='cancel')controller.abort();
   if(address.characteristicUuid===meta.CHAR_WIFI_CREDENTIAL) {
    if (mode?.current) {
     assert.equal(Buffer.from(value).toString('hex'),mode.current.credentialHex);
     for(const callback of listeners) for(const part of mode.frames) callback(part);
     return;
    }
    const receipt = typeof mode === 'number' ? resultFrame(vector, mode) : Buffer.from(vector.successHex, 'hex');
    if(mode==='tamper')receipt[28]^=1;
    // A connected notification containing an SSID cannot acknowledge setup.
    for(const callback of listeners){callback(Buffer.from([2,1,65]));callback(receipt);}
   }
  },
 };
 const controls=new JsDeviceControls({core,ports:{ble,persistence:{namespace:'workspace'}},
  connection:()=>({device,generation}),gatt:(_ctx,body)=>body(),emit(){}});
 return {core,controls,context,device,writes,meta,removed:()=>removed};
}
for (const [version, vector] of [[2, v], [3, JSON.parse(readFileSync(new URL('../../../../../protocol/wifi-config-v3.vector.json', import.meta.url), 'utf8'))]]) {
 for (const operation of ['configureSecureWiFi', 'connectSavedWiFi']) {
  test(`v${version} ${operation} reports an authenticated password rejection`, async t => {
   const f = host(t, 5, version);
   const response = vector.response;
   const material = { ...grant, format: response.format, grantBlob: response.envelope_base64, keyBase64: response.key_base64 };
   const args = [f.device, create.Create.ssid];
   if (operation === 'configureSecureWiFi') args.push(create.Create.password);
   try {
    const result = await f.controls.execute(operation, [...args, JSON.stringify(material)], f.context);
    assert.equal(result.success, false);
    assert.equal(result.error, 'auth_failed');
    assert.equal(f.removed(), 1);
   } finally {
    await f.controls.close();
    f.core.dispose();
   }
  });
 }
 test(`v${version} grant fits GATT attribute values at an ATT MTU of 517`, async t => {
  const f = host(t, 'success', version);
  f.device.mtu = 517;
  const response = vector.response;
  const material = { ...grant, format: response.format, grantBlob: response.envelope_base64, keyBase64: response.key_base64 };
  try {
   const result = await f.controls.execute('configureSecureWiFi', [
    f.device, create.Create.ssid, create.Create.password, JSON.stringify(material),
   ], f.context);
   assert.equal(result.success, true);
   const frames = f.writes.slice(0, -1);
   assert.equal(frames.length, 2);
   assert.equal(frames[0].bytes.length, 512);
   for (const frame of frames) {
    assert.equal(frame.characteristic, f.meta.CHAR_WIFI_GRANT);
    assert.ok(frame.bytes.length <= 512);
   }
   assert.equal(Buffer.concat(frames.map(frame => frame.bytes.subarray(6))).toString('base64'), response.envelope_base64);
   assert.equal(f.writes.at(-1).bytes.toString('hex'), vector.credentialHex);
  } finally {
   await f.controls.close();
   f.core.dispose();
  }
 });
}

test('authenticated WiFi result codes retain their meanings and reject unsupported codes', () => {
 const core = createGeneratedJsCore();
 try {
  assert.equal(resultFrame(v, 0).toString('hex'), v.successHex);
  for (const [status, error] of [null, 'invalid_grant', 'grant_expired', 'decryption_error', 'storage_error', 'auth_failed'].entries()) {
   const { id } = core.codec('wifiProvisioning', create);
   const receipt = { Result: { id, bytes: [...resultFrame(v, status)] } };
   const result = core.codec('wifiProvisioning', receipt);
   assert.equal(result.success, status === 0);
   assert.equal(result.error ?? null, error);
   assert.throws(() => core.codec('wifiProvisioning', receipt));
  }
  for (const status of [6, 255]) {
   const { id } = core.codec('wifiProvisioning', create);
   assert.throws(() => core.codec('wifiProvisioning', { Result: { id, bytes: [...resultFrame(v, status)] } }));
  }
 } finally { core.dispose(); }
});

test('actual generated core and BLE host send only ciphertext and wait for authenticated receipt',async t=>{
 const f=host(t);try {
  const result=await f.controls.execute('configureSecureWiFi',[f.device,create.Create.ssid,create.Create.password,JSON.stringify(grant)],f.context);
  assert.equal(result.success,true);assert.equal(f.writes.length,4);assert.equal(f.removed(),1);
  assert.equal(f.writes.at(-1).bytes.toString('hex'),v.credentialHex);
  assert.equal(Buffer.concat(f.writes.slice(0,3).map(w=>w.bytes.subarray(6))).toString('base64'),r.envelope_base64);
  for(const write of f.writes) {
   assert.equal(write.bytes.includes(Buffer.from(create.Create.ssid)),false);
   assert.equal(write.bytes.includes(Buffer.from(create.Create.password)),false);
  }
 } finally {await f.controls.close();f.core.dispose();}
});
for(const mode of ['legacy','nonce','reconnect','cancel','tamper'])test(`secure host refuses ${mode} without plaintext fallback`,async t=>{
 const f=host(t,mode);try {
  await assert.rejects(f.controls.execute('configureSecureWiFi',[f.device,create.Create.ssid,create.Create.password,JSON.stringify(grant)],f.context));
  if(['legacy','nonce'].includes(mode))assert.equal(f.writes.length,0);
  if(['reconnect','cancel'].includes(mode))assert.equal(f.writes.length,1);
  if(mode==='tamper')assert.equal(f.writes.length,4);
 } finally {await f.controls.close();f.core.dispose();}
});

test('generated runtime binds the v3 grant and refuses mismatched response versions',()=>{
 const v3=JSON.parse(readFileSync(new URL('../../../../../protocol/wifi-config-v3.vector.json',import.meta.url),'utf8'));
 const response=v3.response;
 const material={format:response.format,grantBlob:response.envelope_base64,keyBase64:response.key_base64,
  requestId:response.request_id,authNonce:response.auth_nonce,action:response.action,serialNumber:response.serial_number,
  bindingGeneration:response.binding_generation,expiresAt:response.expires_at};
 const core=createGeneratedJsCore();try {
  assert.equal(core.codec('wifiProvisioning',{Capability:{bytes:[0xb2,3,7,0,29,2,126,0]}}),3);
  const input={...create.Create,grant:material};
  const prepared=core.codec('wifiProvisioning',{Create:input});
  assert.equal(prepared.chunks.length,4);
  assert.equal(Buffer.from(prepared.credentials).toString('hex'),v3.credentialHex);
  assert.equal(core.codec('wifiProvisioning',{Result:{id:prepared.id,bytes:[...Buffer.from(v3.successHex,'hex')]}}).success,true);
  assert.throws(()=>core.codec('wifiProvisioning',{Create:{...input,grant:{...material,format:'bota-wifi-config-v2'}}}));
 } finally {core.dispose();}
});

test('v3 capability selects v3 on the real generated host and refuses a v2 response',async t=>{
 const v3=JSON.parse(readFileSync(new URL('../../../../../protocol/wifi-config-v3.vector.json',import.meta.url),'utf8'));
 const r3=v3.response;
 const material={...grant,format:r3.format,grantBlob:r3.envelope_base64,keyBase64:r3.key_base64};
 const f=host(t,'success',3);try {
  assert.equal(await f.controls.execute('readWiFiProvisioningVersion',[f.device],f.context),3);
  await assert.rejects(f.controls.execute('configureSecureWiFi',[f.device,'Audit-Network','Audit-Only-123',JSON.stringify(grant)],f.context));
  assert.equal(f.writes.length,0);
  const result=await f.controls.execute('configureSecureWiFi',[f.device,'Audit-Network','Audit-Only-123',JSON.stringify(material)],f.context);
  assert.equal(result.success,true);assert.equal(f.writes.length,5);
  assert.equal(f.writes.at(-1).bytes.toString('hex'),v3.credentialHex);
  assert.equal(Buffer.concat(f.writes.slice(0,4).map(w=>w.bytes.subarray(6))).toString('base64'),r3.envelope_base64);
 } finally {await f.controls.close();f.core.dispose();}
});

test('an unanswered saved network probe leaves ordinary secure setup available', async t => {
 const f = host(t, 'success');
 try {
  const run = (name, ...args) => f.controls.execute(name, [f.device, ...args], f.context);
  assert.deepEqual(await run('readSavedWiFiCapabilities'), {list:false, forget:false, maxForgetSsidBytes:0});
  assert.equal(f.removed(), 1);
  assert.deepEqual(f.writes.map(write => [...write.bytes]), [[2,1]]);
  const result = await run('configureSecureWiFi', create.Create.ssid, create.Create.password, JSON.stringify(grant));
  assert.equal(result.success, true);
  assert.equal(f.removed(), 2);
 } finally { await f.controls.close(); f.core.dispose(); }
});

test('management capability is independent of scans, and host rejects deletion before a current snapshot', async t => {
 const f = host(t, 'profiles');
 try {
  const run = (name,...args) => f.controls.execute(name, [f.device, ...args], f.context);
  assert.deepEqual(await run('readSavedWiFiCapabilities'), {list:true, forget:true, maxForgetSsidBytes:32});
  assert.deepEqual([...f.writes[0].bytes], [2,1]);
  await assert.rejects(run('forgetWiFi', {snapshotId:'7',ref:1,ssid:'Home'},JSON.stringify(grant)));
  assert.equal(f.writes.length,1);
 } finally { f.core.dispose(); }
});

const management = JSON.parse(readFileSync(new URL('../../../../../protocol/wifi-saved.vector.json', import.meta.url), 'utf8'));
function provision(caseData) {
 const r = caseData.response;
 return {format:r.format,grantBlob:r.envelope_base64,keyBase64:r.key_base64,requestId:r.request_id,
  authNonce:r.auth_nonce,action:r.action,serialNumber:r.serial_number,bindingGeneration:r.binding_generation,expiresAt:r.expires_at};
}
function split(frame, size = 22) {
 const parts = [];
 for (let offset=0; offset<frame.length; offset+=size) {
  const header = Buffer.alloc(16);
  frame.copy(header,0,0,12);
  header[1]=3;
  header.writeUInt16LE(offset,12);
  header.writeUInt16LE(frame.length,14);
  parts.push(Buffer.concat([header,frame.subarray(offset,offset+size)]));
 }
 return parts;
}
for(const version of [2,3]) {
 test(`v${version} signed list, forget and refresh identify only the selected offline profile`, async t=>{
  const [query, forget, refresh] = management.versions[version].cases;
  const mode = {current:query, frames:split(Buffer.from(query.resultHex,'hex'))};
  const f = host(t,mode,version);
  const run=(name,...args)=>f.controls.execute(name,[f.device,...args],f.context);
  try {
   await run('readSavedWiFiCapabilities');
   const {list}=await run('listSavedWiFi',JSON.stringify(provision(query)));
   assert.deepEqual(list, {snapshotId:'578437695752307201',networks:[
    {ref:1,ssid:'Home',source:'personal',isCurrent:true,canForget:true},
    {ref:2,ssid:'Office',source:'personal',isCurrent:false,canForget:true},
   ]});
   mode.current=forget;
   mode.frames=[Buffer.from(forget.resultHex,'hex')];
   const grant=JSON.stringify(provision(forget));
   const target={snapshotId:list.snapshotId,ref:2,ssid:'Office'};
   const before=f.writes.length;
   for(const patch of [{ref:1},{ssid:'office'},{snapshotId:'1'}]) {
    await assert.rejects(run('forgetWiFi',{...target,...patch},grant));
   }
   await assert.rejects(run('configureSecureWiFi','','',grant));
   assert.equal(f.writes.length,before);
   assert.equal((await run('forgetWiFi',target,grant)).success,true);
   await assert.rejects(run('forgetWiFi',target,grant));
   mode.current=refresh;
   mode.frames=[Buffer.from(refresh.resultHex,'hex')];
   const updated=await run('listSavedWiFi',JSON.stringify(provision(refresh)));
   assert.deepEqual(updated.list.networks,[list.networks[0]]);
  } finally { f.core.dispose(); }
 });
}
test('incomplete, swapped, duplicate and unauthenticated saved lists never become deletable snapshots',()=>{
 const core = createGeneratedJsCore();
 const [query] = management.versions[3].cases;
 const grant = provision(query);
 const request={grant,capacity:182,serial:grant.serialNumber,nonce:grant.authNonce,ssid:'',password:''};
 const create=()=>core.codec('wifiProvisioning',{Create:request}).id;
 const receive=(id,frame)=>core.codec('wifiProvisioning',{Result:{id,bytes:[...frame]}});
 const frame=Buffer.from(query.resultHex,'hex');
 const [a,b,c]=split(frame);
 try {
  for(const bytes of [a,b,c,frame])assert.equal(core.codec('decodeWiFiStatusEvent',{bytes:[...bytes]}),null);
  for(const next of [a,c,frame,...[0,2,4,12,14].map(i=>{const bad=Buffer.from(b);bad[i]^=1;return bad;})]){
   const id=create(); assert.equal(receive(id,a),null); assert.throws(()=>receive(id,next));
   assert.throws(()=>receive(id,b));
  }
  const id=create();assert.equal(receive(id,a),null);assert.equal(receive(id,b),null);
  const bad=Buffer.from(c);bad[bad.length-1]^=1;
  assert.throws(()=>receive(id,bad));
  assert.throws(()=>receive(id,c));
  const oversized=Buffer.from(a);oversized.writeUInt16LE(2344,14);
  assert.throws(()=>receive(create(),oversized));
  assert.throws(()=>receive(create(),b));
 } finally {core.dispose();}
});

test('saved-management errors stay scoped, and empty and 64-entry lists require authenticated, complete results',()=>{
 const core=createGeneratedJsCore();
 try {
  const [query,forget]=management.versions[3].cases;
  function receive(item,payload) {
   const grant=provision(item);
   const target={snapshotId:'578437695752307201',ref:2,ssid:'Office'};
   const {id}=core.codec('wifiProvisioning',{Create:{grant,capacity:182,serial:grant.serialNumber,nonce:grant.authNonce,
    ssid:'',password:'',...(item===forget?{target}:{})}});
   const wire=resultFrame({...item,successHex:item.resultHex},payload);
   const parts=wire.length>182?split(wire,166):[wire];
   let result=null;
   for(const frame of parts) {
    assert.equal(result,null);
    result=core.codec('wifiProvisioning',{Result:{id,bytes:[...frame]}});
   }
   return result;
  }
  for(const item of [query,forget]){
   for(const [status,error] of [[4,'storage_error'],[6,'stale_profile'],[7,'not_allowed'],[8,'busy']]){
    assert.equal(receive(item,status).error,error);
   }
   for(const bad of [5,9,255]) assert.throws(()=>receive(item,bad));
  }
  assert.throws(()=>receive(query,0));
  const empty=Buffer.from('0001ffffffffffffffff00','hex');
  assert.deepEqual(receive(query,empty).list,{snapshotId:'18446744073709551615',networks:[]});
  const entries=Array.from({length:64},(_,i)=>Buffer.concat([Buffer.from([i+1,1,2,32]),Buffer.from('站'.repeat(10)+'AB')]));
  empty[10]=64;
  const full=Buffer.concat([empty,...entries]);
  assert.equal(full.length+28,2343);
  assert.equal(receive(query,full).list.networks.length,64);
  full[11]=0;
  assert.throws(()=>receive(query,full));
 } finally {core.dispose();}
});
