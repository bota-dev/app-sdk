import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadSource } from './loadSource.mjs';

const { createGeneratedJsCore } = loadSource('core.ts');
const ota = JSON.parse(readFileSync(new URL('../../../../../protocol/fixtures/ota.json', import.meta.url), 'utf8'));
const core = createGeneratedJsCore();
const cancellation = Array.from({ length: 16 }, (_, index) => index + 1);
const start = generation => ({ version: 1, action: 'start', generation,
  operation: 'Discover', cancellation_id: cancellation, capabilities: ['Ble', 'Timer'],
  command: { DiscoverDevices: { timeout_ms: '100', allow_duplicates: false } } });

test('Start preserves firmware rejection reasons without interpreting snapshot UUID bytes', () => {
  const cases = JSON.parse(readFileSync(new URL('../../../../../protocol/vectors/recording-rejections-v1.json', import.meta.url), 'utf8'));
  const decode = bytes => core.codec('decodeRecordingControlNotification', { action: 'start', bytes });
  for (const { bytes, error } of cases) {
    const result = decode(bytes);
    assert.equal(result.success, false);
    assert.equal(result.error, error);
    const snapshot = [1, 0, 1, 2, 3, bytes[5], ...Array(12).fill(0)];
    assert.equal(decode(snapshot).success, true);
    assert.equal(decode([...snapshot, 0, 0, 0, 0]), null);
    assert.equal(decode([...snapshot, 0, 0, 0, 0, 0]), null);
  }
});

test('generated provisioning relays an opaque envelope only through the credential characteristic', () => {
  const engine = core.createEngine();
  const context = { version: 1, generation: '1', operation: 'Provision', cancellation_id: cancellation };
  const step = input => {
    const response = engine.request({ ...context, ...input });
    assert.equal(response.ok, true, JSON.stringify(response));
    return response.result.effects;
  };
  const complete = (request, kind) => step({ action: 'dispatch', event: { request_id: request.request_id, kind } });
  const ble = (effects, name) => {
    const request = effects.find(item => item.effect.Ble?.[name]);
    assert.ok(request, `expected ${name}`);
    return request;
  };
  try {
    let effects = step({ action: 'start', capabilities: ['Ble', 'Timer', 'Persistence', 'HostMaterial'],
      command: { Provision: { device: 'EVFXXW67KP', material_id: 'encrypted-bind' } } });
    effects = complete(ble(effects, 'Read'), { Ble: { ReadCompleted: { value: Array(16).fill(17) } } });
    effects = complete(ble(effects, 'Read'), { Ble: { ReadCompleted: { value: Array(64).fill(34) } } });
    const material = effects.find(item => item.effect.HostMaterial?.PrepareProvisioning);
    assert.ok(material);
    const envelope = Buffer.alloc(230); envelope.write('BOTATOK1');
    effects = complete(material, { ProvisioningMaterialPrepared: { material: {
      api_endpoint: [0], device_token: [], credential_envelope: [...envelope], mtu: 23,
    } } });
    const subscribe = ble(effects, 'Subscribe');
    effects = complete(subscribe, { Ble: { Subscribed: { characteristic_uuid: subscribe.effect.Ble.Subscribe.characteristic_uuid } } });
    effects = complete(ble(effects, 'Write'), { Ble: 'WriteCompleted' });
    const received = [];
    for (let index = 0; index < 15; index++) {
      const request = ble(effects, 'Write');
      const write = request.effect.Ble.Write;
      assert.equal(write.service_uuid, 'B07A000A-0000-1000-8000-00805F9B34FB');
      assert.equal(write.characteristic_uuid, 'B07A000A-0001-1000-8000-00805F9B34FB');
      assert.deepEqual(write.payload.slice(0, 2), [index, 15]);
      received.push(...write.payload.slice(2));
      effects = complete(request, { Ble: 'WriteCompleted' });
    }
    assert.deepEqual(Buffer.from(received), envelope);
    assert.equal(effects.some(item => item.effect.Ble?.Write), false);
  } finally { engine.dispose(); }
});

test('shared Rust executes as JS when WebAssembly is unavailable', () => {
  const previous = globalThis.WebAssembly;
  try {
    globalThis.WebAssembly = undefined;
    const factory = createGeneratedJsCore();
    assert.equal(factory.codec('protocolMetadata', {}).SERVICE_DEVICE_INFO, '180A');
    const engine = factory.createEngine();
    const response = engine.request(start('1'));
    assert.equal(response.ok, true);
    assert.equal(response.result.status.Running.operation, 'Discover');
    assert.ok(response.result.effects.some(effect => effect.effect.Ble?.StartScan));
    engine.dispose();
  } finally { globalThis.WebAssembly = previous; }
});

test('generated Rust firmware codecs match canonical golden fixture bytes', () => {
  const encoders = {
    firmwareUploadStart: input => core.codec('encodeFirmwareUploadStart', input),
    firmwareDataPacket: input => core.codec('encodeFirmwareData', { sequence: input.sequenceNumber,
      payload: Array.from(Buffer.from(input.payloadHex, 'hex')) }),
    firmwareWindowAck: input => core.codec('encodeFirmwareWindowAck', { sequence: input.sequenceNumber }),
    firmwareUploadVerify: input => core.codec('encodeFirmwareVerify', input),
  };
  let checked = 0;
  for (const fixture of ota.cases) {
    if (!encoders[fixture.operation] || !fixture.expectedHex) continue;
    assert.equal(Buffer.from(encoders[fixture.operation](fixture.input)).toString('hex'), fixture.expectedHex, fixture.name);
    checked++;
  }
  assert.ok(checked >= 3);
});

test('workflow generations retain exact u64 precision and reject their old owner', () => {
  const engine = core.createEngine();
  const response = engine.request(start('9007199254740993'));
  assert.equal(response.ok, true);
  assert.equal(response.result.generation, '9007199254740993');
  assert.equal(engine.request({ version: 1, action: 'cancel', generation: '9007199254740992',
    operation: 'Discover', cancellation_id: cancellation }).ok, false);
  assert.equal(engine.request({ version: 1, action: 'cancel', generation: '9007199254740993',
    operation: 'Discover', cancellation_id: cancellation }).ok, true);
  assert.equal(engine.request(start('9007199254740993')).ok, false);
  engine.dispose();
});

test('a known request cannot accept a callback from the wrong effect family', () => {
  const engine = core.createEngine();
  const response = engine.request(start('1'));
  const timer = response.result.effects.find(effect => effect.effect.Timer?.Schedule);
  assert.ok(timer);
  assert.equal(engine.request({ version: 1, action: 'dispatch', generation: '1', operation: 'Discover',
    cancellation_id: cancellation, event: { request_id: timer.request_id, kind: { Ble: 'WriteCompleted' } } }).ok, false);
  assert.equal(engine.request({ version: 1, action: 'dispatch', generation: '1', operation: 'Discover',
    cancellation_id: cancellation, event: { request_id: timer.request_id,
      kind: { TimerFired: { timer_id: timer.effect.Timer.Schedule.timer_id } } } }).ok, true);
  engine.dispose();
});

test('generated bridge validates core newtypes instead of trusting serde construction', () => {
  const engine = core.createEngine();
  const response = engine.request({ version: 1, action: 'start', generation: '1', cancellation_id: cancellation,
    capabilities: ['Ble', 'Timer', 'Persistence'], command: { Connect: { device: 'bad serial!',
      candidate: { peripheral_id: 'peripheral', name: null, advertised_address: null, rssi: -60 } } } });
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'invalid_input');
  assert.equal(engine.request({ version: 1, action: 'status' }).result.status, 'Idle');
  engine.dispose();
});

test('separate generated runtime memories cannot share codec or workflow ownership', () => {
  const left = createGeneratedJsCore(), right = createGeneratedJsCore();
  left.codec('hasherNew', { decoderId: 'same' });
  right.codec('hasherNew', { decoderId: 'same' });
  left.codec('hasherUpdate', { decoderId: 'same', bytes: [97, 98, 99] });
  assert.notDeepEqual(left.codec('hasherSnapshot', { decoderId: 'same' }), right.codec('hasherSnapshot', { decoderId: 'same' }));
  left.codec('hasherFree', { decoderId: 'same' });
  right.codec('hasherFree', { decoderId: 'same' });
});

test('disposed engines and oversized RPCs fail before allocation or host work', () => {
  const engine = core.createEngine();
  assert.throws(() => engine.request({ version: 1, action: 'status', input: 'x'.repeat(1024 * 1024) }), /bound/);
  engine.dispose();
  engine.dispose();
  assert.throws(() => engine.request(start('1')), /disposed/);
});

test('factory destruction retires live engines and codec state without double frees', () => {
  const factory = createGeneratedJsCore();
  const engine = factory.createEngine();
  engine.request(start('1'));
  factory.codec('hasherNew', { decoderId: 'retained' });
  factory.dispose();
  factory.dispose();
  engine.dispose();
  assert.throws(() => engine.request(start('2')), /disposed/);
  assert.throws(() => factory.createEngine(), /disposed/);
  assert.throws(() => factory.codec('hasherSnapshot', { decoderId: 'retained' }), /disposed/);
});

test('Find revision 2 keeps wire sizes and reports explicit reasons without changing legacy results', () => {
  const metadata=core.codec('protocolMetadata',{});
  assert.equal(metadata.CHAR_FIND_CHALLENGE,'B07A0009-0005-1000-8000-00805F9B34FB');
  const caps=core.codec('decodeFindCapabilities',{bytes:[2,31,30,10,1,0,0,0]});
  assert.equal(caps.protocolVersion,2);assert.equal(caps.bindingReady,true);assert.equal(caps.supported,true);
  const id='01'.repeat(16);
  const bytes=core.codec('encodeFindControl',{protocolVersion:2,action:'stop',durationSeconds:0,requestId:id});
  assert.deepEqual(bytes,[2,2,0,0,...Array(16).fill(1)]);
  const status=[2,0,2,1,...Array(16).fill(1),0,0,0,0];
  const decoded=core.codec('decodeFindStatus',{bytes:status,requestId:id});
  assert.equal(decoded.error,'device_busy');assert.equal(decoded.reason,'low_battery');
  status[3]=2;assert.equal(core.codec('decodeFindStatus',{bytes:status}).reason,'battery_unavailable');
  status[0]=1;status[3]=0;assert.equal(core.codec('decodeFindStatus',{bytes:status}).reason,null);
  const confirmation=Buffer.alloc(184);confirmation.write('BOTABND1');confirmation[8]=1;
  assert.equal(core.codec('encodeFindBinding',{grantBlob:confirmation.toString('base64'),capacity:193}).length,184);
  const ack=Buffer.alloc(104);ack.write('BOTABAK1');
  assert.equal(core.codec('decodeFindBindingAck',{bytes:[...ack]}),ack.toString('base64'));
});

test('Find revision 2 control agrees with the shared fixed server/firmware vector', () => {
  const v=JSON.parse(readFileSync(new URL('../../../../../protocol/find-authorization/find-revision-2.json',import.meta.url),'utf8'));
  const control=core.codec('encodeFindControl',{protocolVersion:2,action:'start',durationSeconds:10,requestId:v.requestIdHex});
  assert.equal(Buffer.from(control).toString('hex'),v.controlHex);
  assert.equal(core.codec('encodeFindGrant',{grantBlob:v.grantBlob,capacity:193}).length,193);
});

test('actual generated Rust core rejects plaintext before subscribing or writing credentials', () => {
  const engine = core.createEngine();
  const context = { version: 1, generation: '1', operation: 'Provision', cancellation_id: cancellation };
  const step = input => {
    const response = engine.request({ ...context, ...input });
    assert.equal(response.ok, true, JSON.stringify(response));
    return response.result.effects;
  };
  const complete = (request, kind) => step({ action: 'dispatch', event: { request_id: request.request_id, kind } });
  try {
    let effects = step({ action: 'start', capabilities: ['Ble', 'Timer', 'Persistence', 'HostMaterial'],
      command: { Provision: { device: 'EVFXXW67KP', material_id: 'compat-bind' } } });
    effects = complete(effects.find(e => e.effect.Ble?.Read), { Ble: { ReadCompleted: { value: Array(16).fill(17) } } });
    effects = complete(effects.find(e => e.effect.Ble?.Read), { Ble: { ReadCompleted: { value: Array(64).fill(34) } } });
    effects = complete(effects.find(e => e.effect.HostMaterial?.PrepareProvisioning), { ProvisioningMaterialPrepared: { material: {
      api_endpoint: [0], device_token: [...Buffer.from('dtok_compat')], credential_envelope: null, mtu: 185,
    } } });
    assert.equal(effects.some(e => e.effect.Ble?.Subscribe || e.effect.Ble?.Write), false);
    assert.equal(effects.find(e => e.effect.Notify?.Failed)?.effect.Notify.Failed.error.code, 'InvalidInput');
  } finally { engine.dispose(); }
});

test('generated country codec matches the backend vector at MTU 23 and returns only matching evidence', () => {
  const vector = JSON.parse(readFileSync(new URL('../../../../../protocol/vectors/regulatory-signed-v1.json', import.meta.url), 'utf8'));
  const owner = createGeneratedJsCore();
  assert.deepEqual(owner.codec('regulatory', { op: 'Capabilities', bytes: [1,15,66,2,198,0,120,0] }), { supported: true, protocolVersion: 1 });
  assert.equal(owner.codec('regulatory', { op: 'Challenge', bytes: [1, ...Array(16).fill(1)] }), vector.nonceHex);
  const frames = owner.codec('regulatory', { op: 'Prepare', document: vector.document.data, serial: vector.serial, nonce: vector.nonceHex, mtu: 23 });
  assert.ok(frames.every(frame => frame.length <= 20));
  assert.equal(Buffer.from(frames.flatMap(frame => frame.slice(2))).toString('hex'), vector.documentHex);
  const receipt = [...Buffer.from(vector.receiptHex, 'hex')];
  const stale = [...receipt]; stale[12] ^= 1;
  assert.equal(owner.codec('regulatory', { op: 'Receipt', bytes: stale }), null);
  assert.equal(owner.codec('regulatory', { op: 'Receipt', bytes: [] }), null);
  const result = owner.codec('regulatory', { op: 'Receipt', bytes: receipt });
  assert.equal(result.result, 0); assert.equal(result.countryAlpha2, 'CN'); assert.equal(result.bindingGeneration, '2');
  owner.codec('regulatory', { op: 'Clear' });
  assert.throws(() => owner.codec('regulatory', { op: 'Receipt', bytes: receipt }));
});


test('generated workflow diagnostics retain fixed reasons and reject arbitrary native detail', () => {
  for (const [detail, expected] of [['sequence_gap', 'sequence_gap'], ['receive_buffer_overflow', 'receive_buffer_overflow'],
    ['checksum_mismatch', 'checksum_mismatch'], ['https://private.invalid/?token', null]]) {
    const value = core.codec('normalizeWorkflowError', { error: { code: 'IntegrityFailed',
      operation: 'TransferRecording', retryable: true, protocol_status: null, detail } });
    assert.equal(value.reason, expected); assert.equal(value.code, 'integrity_failed');
    assert(!JSON.stringify(value).includes('private'));
  }
});

test('generated DEVICE_STATUS retains explicit no-Internet evidence only on connected Wi-Fi', () => {
  const status = Array(17).fill(0);
  const decode = () => core.codec('decodeDeviceStatus', { bytes: status });
  status[14] = 3;
  status[8] = 0x08;
  assert.equal(decode().flags.wifiNoInternet, undefined);
  status[8] = 0x48;
  assert.equal(decode().flags.wifiNoInternet, true);
  assert.equal(decode().flags.wifiConnected, true);
  status[14] = 0;
  assert.equal(decode().flags.wifiNoInternet, undefined);
});

test('OTA is independent of charging, recording activity and update transfer packets', () => {
  const status = Array(14).fill(0);
  status[8] = 1;
  const read = () => core.codec('decodeDeviceStatus', { bytes: status });
  status[2] = 9;
  assert.equal(read().state, 'ota');
  assert.equal(read().flags.charging, true);
  const empty = Array(22).fill(0);
  const active = [1, 0, 1, ...Array(19).fill(0)];
  const observe = snapshot => core.codec('matchRecordingActivity', { before: snapshot, status, after: snapshot });
  assert.equal(observe(empty).state, 'idle', 'an idle recorder does not change the device mode');
  assert.equal(observe(active), null);
  status[2] = 10;
  assert.equal(read().state, 'idle', 'preserve legacy unknown fallback');
  assert.equal(observe(empty), null);
});

test('recording activity brackets paused status with the same live session', () => {
  const id = Array.from({ length: 16 }, (_, i) => i + 1);
  const status = [80, 0, 8, ...Array(11).fill(0)];
  const frame = [1, 0, ...id, 0x34, 0x12, 0, 0];
  const decode = (before, after = before, pauseSupported = false) => core.codec('matchRecordingActivity', { before, status, after, pauseSupported });
  assert.equal(core.codec('decodeDeviceStatus', { bytes: status }).state, 'paused');
  assert.deepEqual(decode(frame), { state: 'paused',
    recordingUuid: '0102030405060708090a0b0c0d0e0f10', mediaDurationMs: 4660, pauseSupported: false });
  status[8] = 0x7f;
  assert.equal(decode(frame).pauseSupported, false);
  status[8] |= 0x80;
  assert.equal(decode(frame).pauseSupported, false);
  assert.equal(decode(frame, frame, true).pauseSupported, true);
  assert.equal(decode(frame.slice(0, 18), frame.slice(0, 18), true).pauseSupported, false);
  assert.equal(decode(frame.slice(0, 18)).mediaDurationMs, null);
  assert.equal(decode(frame, [1, 0, 99, ...frame.slice(3)]), null);
  assert.equal(decode(frame, frame.slice(0, 6)), null);
  assert.equal(decode(frame.slice(0, 21)), null);
  assert.equal(core.codec('decodeRecordingState', { bytes: frame }).active, true);
  for (const bytes of [frame, frame.slice(0, 18)]) {
    assert.equal(core.codec('decodeRecordingControlNotification', { bytes, action: 'stop' }), null);
    const start = core.codec('decodeRecordingControlNotification', { bytes, action: 'start' });
    if (bytes.length === 22) assert.equal(start, null);
    else assert.equal(start.success, true);
  }
});
