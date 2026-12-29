import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runManagedRouteConformance } from './managed-route-conformance.mjs';
import { runBoundModelConformance } from './bound-model-conformance.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const { createGeneratedJsCore } = require('../../frameworks/react-native/lib/commonjs/jsHost/core.js');
const factory = createGeneratedJsCore();
const engine = factory.createEngine();
const requests = [], expected = [];
const call = input => {
  requests.push(input);
  const response = engine.request(input);
  expected.push(response);
  return response;
};
const cancellation = Array(16).fill(7);
const candidate = { peripheral_id: 'selected', name: null, advertised_address: null, rssi: -60 };
const device = 'C8SU2XXWHI', recording = Array(16).fill(0x22);
const hint = { stored_peripheral_id: null, advertised_address: null, stored_name: null,
  scan_timeout_ms: '5000', connection_timeout_ms: '15000' };
const capabilities = ['Ble', 'Timer', 'Persistence', 'Progress', 'HostMaterial', 'RecordingSink', 'FirmwareBlob', 'NetworkTransfer'];
const codec = (name, input) => call({ version: 1, action: 'codec', codec: name, input });
runManagedRouteConformance(codec, (response, label) => {
  assert.equal(response.ok, true, `${label}: ${JSON.stringify(response)}`); return response.result;
}, (condition, message) => assert.ok(condition, message),
(actual, expected, message) => assert.deepEqual(actual, expected, message));
runBoundModelConformance(codec, (response, label) => {
  assert.equal(response.ok, true, `${label}: ${JSON.stringify(response)}`); return response.result;
}, (condition, message) => assert.ok(condition, message),
(actual, expected, message) => assert.deepEqual(actual, expected, message));
call({ version: 1, action: 'status' });
codec('protocolMetadata', {});
for (const bytes of [[1, 8, 0], [2, 8, 0, 64], [1, 7, 0, 64], [1, 8, 0, 8], [1, 8, 2, 1]]) {
  assert.equal(codec('localWifiTransfer', { op: 'BatchSequence', bytes, total: 9, nonce: Array(16).fill(7) }).ok, false);
}
{
  const fixture = JSON.parse(readFileSync(resolve(root, 'protocol/vectors/firmware-logs-v1.json'), 'utf8'));
  const frames = fixture.frames.map(hex => Array.from(Buffer.from(hex, 'hex')));
  const archive = input => codec('logArchive', input).result;
  assert.deepEqual(archive({ action: 'start', mtu: fixture.mtu, bytes: frames[0] }).write, frames[1]);
  const prefix = [];
  for (const i of [...Array.from({ length: 16 }, (_, n) => n + 2), 19, 20]) {
    const result = archive({ action: 'push', bytes: frames[i] });
    if (result.data) prefix.push(...result.data);
    if (i === 17) assert.deepEqual(result.write, frames[18]);
  }
  assert.equal(Buffer.from(prefix).toString('hex'), fixture.zip);
  assert.deepEqual(archive({ action: 'finish', length: fixture.size, crc32: fixture.crc32 }).write, frames[21]);
}

const probe = { serial: device, model: 'bota_note', name: 'Bota Note XWHI',
  suffix: 'XWHI', storedName: 'Bota Note', address: '12:34:56:78:9A:BC' };
assert.equal(codec('planForegroundProbe', probe).result.observationMs, 400);
assert.equal(codec('planForegroundProbe', { ...probe, suffix: 'OTHER' }).result.observationMs, null);
assert.equal(codec('validateBleLinkSecurity', { bytes: [1, 1, 16, 0] }).result, true);
assert.equal(codec('validateBleLinkSecurity', { bytes: [1, 0, 16, 0] }).ok, false);
assert.equal(codec('validateBleLinkSecurity', { bytes: [1, 1, 7, 0] }).ok, false);
const onlineProof = JSON.parse(readFileSync(resolve(root, 'protocol/vectors/online-factory-proof-v1.json'), 'utf8'));
const octets = value => Array.from(Buffer.from(value, 'hex'));
for (const purpose of ['bind', 'recover']) {
  const wire = codec('encodeFactoryChallenge', { purpose, challenge: onlineProof.challenge }).result;
  assert.deepEqual(wire.chunks, onlineProof[purpose].map(octets));
  assert.deepEqual(wire.selectors, onlineProof.selectors.map(octets));
}
const signaturePages = onlineProof.pages.map(octets);
assert.equal(codec('decodeFactorySignature', { pages: signaturePages }).result, onlineProof.signature);
assert.equal(codec('decodeFactorySignature', { pages: signaturePages.toReversed() }).ok, false);
const installation = codec('encodeCertificateInstallation', onlineProof.input).result;
assert.deepEqual(installation.chunks, onlineProof.chunks.map(octets));
assert.deepEqual(installation.digest, octets(onlineProof.digest));
const receipt = octets(onlineProof.receipt);
assert.equal(codec('decodeCertificateReceipt', { bytes: receipt, digest: installation.digest }).result, 'installed');
assert.equal(codec('decodeCertificateReceipt', { bytes: receipt.with(2, receipt[2] ^ 1), digest: installation.digest }).ok, false);

// Exercise the public dispatch, not just the Rust decoder or a stubbed host.
const sessionUuid = Array.from({ length: 16 }, (_, index) => index + 1);
const activity = [1, 0, ...sessionUuid, 0x34, 0x12, 0, 0];
const statusPaused = [80, 0, 8, ...Array(11).fill(0)];
const settings = [2, ...Array(11).fill(0)];
for (const [flags, expected] of [[0, 'legacy'], [1, 'selectable'], [2, null], [3, 'selected']]) {
  assert.equal(codec('decodeRecordingFormat', { bytes: settings.with(11, flags) }).result, expected);
}
const matchedActivity = (after, status = statusPaused, pauseSupported = false) => codec('matchRecordingActivity', { before: activity, status, after, pauseSupported });
assert.equal(codec('decodeDeviceStatus', { bytes: statusPaused }).result.state, 'paused');
assert.equal(codec('decodeDeviceStatus', { bytes: statusPaused.with(2, 9) }).result.state, 'ota');
assert.equal(codec('decodeDeviceStatus', { bytes: statusPaused.with(2, 10) }).result.state, 'idle');
assert.equal(matchedActivity(activity).result.mediaDurationMs, 4660);
assert.equal(matchedActivity(activity).result.pauseSupported, false);
for (const flags of [0, 0x80, 0x90]) {
  for (const wire of [[1, 0], [1, 1]]) {
    const supported = codec('decodeRecordingPauseCapability', { bytes: wire }).result;
    assert.equal(supported, wire[1] === 1);
    assert.equal(matchedActivity(activity, statusPaused.with(8, flags), supported).result.pauseSupported, supported);
  }
}
assert.equal(matchedActivity(activity, statusPaused.with(8, 0x80)).result.pauseSupported, false);
const atomic = [...activity, 1];
assert.deepEqual(codec('decodeAtomicRecordingActivity', { bytes: atomic, pauseSupported: false }).result,
  matchedActivity(activity).result);
assert.equal(codec('decodeAtomicRecordingActivity', { bytes: atomic.with(22, 2), pauseSupported: true }).result, null);
for (const action of ['start', 'stop']) {
  assert.equal(codec('decodeRecordingControlNotification', { bytes: atomic, action }).result, null);
}
for (const [action, opcode] of [['pause', 0x12], ['resume', 0x13]]) {
  assert.deepEqual(codec('encodeRecordingControlCommand', { action }).result, [opcode]);
  const receipt = bytes => codec('decodeRecordingControlNotification', { bytes, action });
  assert.equal(receipt([1, 0, 0, 0, 0, 0]).result.success, true);
  assert.equal(receipt([0, 0, 0, 0, 0, 4]).result.error, 'invalid_grant');
  assert.equal(receipt([0, 0, 0, 0, 0, 0]).ok, false);
  for (const hint of [[1], [1, 0, 0, 1, 0, 0], activity.slice(0, 18), activity, atomic]) {
    assert.equal(receipt(hint).result, null);
  }
}
assert.equal(matchedActivity([0, 0, 0, 0, 0, 0]).result, null);

for (const [status, error] of [[1, 'invalid_grant'], [5, 'auth_failed']]) {
  const result = codec('decodeWiFiConfigResult', { bytes: [status] });
  assert.equal(result.ok, true);
  assert.equal(result.result.success, false);
  assert.equal(result.result.error, error);
}
assert.deepEqual(codec('wifiProvisioning', 'SavedProbe').result.command, [2, 1]);
assert.deepEqual(codec('wifiProvisioning', { SavedCapability: { bytes: [4,1,3], capacity: 182 } }).result,
  {list: true, forget: true, maxForgetSsidBytes: 32});
assert.equal(codec('decodeWiFiStatusEvent', { bytes: [0xb2,3,4,0,...Array(20).fill(0)] }).result, null);
const wifiStatus = codec('decodeWiFiStatusEvent', { bytes: [2, 80, 4, 66, 111, 116, 97] });
assert.equal(wifiStatus.ok, true);
assert.equal(wifiStatus.result.status, 'connected');
assert.equal(wifiStatus.result.ssid, 'Bota');
const wifiReceipt = codec('decodeWiFiStatusEvent', { bytes: [0xb2, 2, ...Array(27).fill(0)] });
assert.equal(wifiReceipt.ok, true);
assert.equal(wifiReceipt.result, null);
assert.equal(codec('decodeWiFiStatusEvent', { bytes: [2, 80, 32, 65] }).ok, false);
for (const detail of ['sequence_gap', 'receive_buffer_overflow', 'checksum_mismatch',
  'encrypted_chunk_too_short', 'encrypted_header_missing', 'https://private.invalid/?token']) {
  const normalized = codec('normalizeWorkflowError', { error: { code: 'IntegrityFailed',
    operation: 'TransferRecording', retryable: true, protocol_status: null, detail } });
  assert.equal(normalized.ok, true);
  assert.equal(normalized.result.reason, detail.startsWith('https:') ? null : detail);
}
codec('encodeAck', { ack_type: 'ack', sequence: 65535 });
codec('encodeFirmwareData', { sequence: 513, payload: [0, 128, 255] });
codec('decodeText', { bytes: [0xe4, 0xb8, 0xad], required: true });
codec('decodeEncryptedUploadV2Capabilities', { bytes: [1, 2, 24, 0, 127, 0, 0, 0, 0, 4, 0, 4, 244, 0, 16, 0, 8, 0, 0, 0, 16, 0, 0, 0] });
const v2Capabilities = expected.at(-1).result;
const extendedCapability = codec('decodeEncryptedUploadV2Capabilities', {
  bytes: [1, 2, 24, 0, 127, 7, 0, 0, 0, 4, 0, 4, 244, 0, 16, 0, 8, 0, 0, 0, 16, 0, 0, 0],
});
assert.equal(extendedCapability.ok, true);
assert.equal(extendedCapability.result.flags, 0x77f);
const uploadDiscovery = codec('protocolMetadata', {});
for (const total of [9, 16, 17, 64, 65]) {
  const pages = codec('localWifiTransfer', { op: 'BatchSequence', bytes: [1, 8, 0, 64],
    total, nonce: Array(16).fill(7) });
  assert.equal(pages.ok, total <= 64);
  if (total === 17) assert.deepEqual(pages.result.map(page => page.count), [8, 7, 2]);
}
assert.equal(uploadDiscovery.result.SERVICE_BOTA_UPLOAD_EXTENSIONS, 'B07A000D-0000-1000-8000-00805F9B34FB');
assert.equal(uploadDiscovery.result.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT, 'B07A000D-0001-1000-8000-00805F9B34FB');
const localCapabilities = [2, 2, 16, 0, 31, 0, 0, 0, 3, 0, 185, 0, 182, 0, 182, 0];

const countryVector = JSON.parse(readFileSync(resolve(root, 'protocol/vectors/country-config-v1.json'), 'utf8'));
const countryRequest = { delivery: { protocolVersion: 1, bindingGeneration: 7, countryAlpha2: 'CN', countryRevision: '3',
  expectedFirmwareVersion: '1.2.3', document: countryVector.document }, firmwareVersion: '1.2.3', mtu: 67 };
const countryPrepared = codec('prepareCountryConfiguration', countryRequest);
assert.equal(countryPrepared.ok, true);
assert.equal(countryPrepared.result.blobKind, 8);
assert.equal(Buffer.from(countryPrepared.result.bytes).toString('hex'), countryVector.documentHex);
assert.equal(codec('prepareCountryConfiguration', { ...countryRequest, mtu: 66 }).ok, false);
assert.equal(codec('prepareCountryConfiguration', { ...countryRequest, firmwareVersion: 'old' }).ok, false);
assert.equal(codec('prepareCountryConfiguration', { ...countryRequest, delivery: { ...countryRequest.delivery, countryRevision: '2' } }).ok, false);
const countryPlan = codec('planEncryptedUploadV2SignedBlob', { blobKind: 8, writeId: 7, bytes: countryPrepared.result.bytes, capacity: 64, maximumBlobBytes: 264 });
assert.equal(countryPlan.ok, true);
assert.equal(codec('acceptEncryptedUploadV2SignedBlobResult', { blobKind: 8, writeId: 7, bytes: [100, 2, 8, 0, 7, 0, 0, 0, 0, 0] }).result, 'accepted');
assert.equal(codec('acceptEncryptedUploadV2SignedBlobResult', { blobKind: 8, writeId: 7, bytes: [100, 2, 8, 0, 8, 0, 0, 0, 0, 0] }).result, null);
assert.equal(codec('acceptEncryptedUploadV2SignedBlobResult', { blobKind: 8, writeId: 7, bytes: [100, 2, 8, 0, 7, 0, 0, 0, 14, 0] }).ok, false);

const handover = JSON.parse(readFileSync(resolve(root, 'core/device-sdk-core/tests/fixtures/local-wifi-handover.json'), 'utf8'));
const localRpc = input => codec('localWifiTransfer', input).result;
const handoverBytes = hex => [...Buffer.from(hex, 'hex')];
assert.equal(localRpc({ op: 'HandoverCapability', bytes: [1] }), false);
assert.equal(localRpc({ op: 'HandoverCapability', bytes: [2] }), true);
assert.equal(codec('localWifiTransfer', { op: 'HandoverCapability', bytes: [3] }).ok, false);
assert.equal(localRpc({ op: 'MarkerHttpsCapability', bytes: [1] }), true);
assert.equal(codec('localWifiTransfer', { op: 'MarkerHttpsCapability', bytes: [2] }).ok, false);
const pair = localRpc({ op: 'HandoverCreate', session_id: '7', owner_revision: 2,
  response_json: JSON.stringify(handover.grant_response) });
for (const [name, vector] of Object.entries(handover.operations)) {
  const body = handoverBytes(vector.request_hex);
  const message = localRpc({ op: 'HandoverPost', name, id: pair.id, prepared: handoverBytes(handover.prepared_hex),
    request_id: body.slice(32, 48), finish: name === 'finish' ? body.slice(48, 172) : [] });
  assert.deepEqual(message.body, body);
  assert.equal(message.path, vector.path);
  const bytes = handoverBytes(vector.response_hex);
  const result = localRpc({ op: 'HandoverResponse', id: pair.id, request: body, status: vector.http_status, bytes });
  assert.deepEqual(result.evidence, bytes.slice(56));
}
localRpc({ op: 'HandoverFree', id: pair.id });
localRpc({ op: 'ControlFree', id: pair.id });
const queryFrame = handoverBytes(handover.ble_history_query_hex);
const historySession = Buffer.from(queryFrame).readBigUInt64LE(4).toString();
assert.deepEqual(localRpc({ op: 'ResultQuery', session_id: historySession, old_session_id: '7',
  grant_id: pair.grantId }), queryFrame);
assert.equal(localRpc({ op: 'ResultRead', session_id: historySession, grant_id: pair.grantId,
  prepared: handoverBytes(handover.prepared_hex), bytes: handoverBytes(handover.ble_history_result_hex) }).link, 0);

const controlVector = JSON.parse(readFileSync(resolve(root, 'protocol/local-wifi-control-v1.vector.json'), 'utf8'));
const control = codec('localWifiTransfer', { op: 'ControlCreate', session_id: controlVector.sessionId, response_json: JSON.stringify(controlVector.response) });
assert.equal(control.ok, true);
const sealed = codec('localWifiTransfer', { op: 'ControlSeal', id: control.result.id, bytes: [...Buffer.from(controlVector.queryPlainHex, 'hex')] });
assert.equal(Buffer.from(sealed.result).toString('hex'), controlVector.queryWireHex);
const opened = codec('localWifiTransfer', { op: 'ControlOpen', id: control.result.id, bytes: [...Buffer.from(controlVector.replyWireHex, 'hex')] });
assert.equal(Buffer.from(opened.result).toString('hex'), controlVector.replyPlainHex);
assert.equal(codec('localWifiTransfer', { op: 'ControlOpen', id: control.result.id, bytes: [...Buffer.from(controlVector.replyWireHex, 'hex')] }).ok, false);
codec('localWifiTransfer', { op: 'ControlFree', id: control.result.id });

assert.equal(codec('localWifiTransfer', { op: 'Capabilities', bytes: localCapabilities, att_mtu: 185 }).ok, true);
assert.equal(codec('localWifiTransfer', { op: 'Capabilities', bytes: localCapabilities, att_mtu: 184 }).ok, false);
assert.equal(codec('localWifiTransfer', { op: 'Link', command: 0x10, session_id: '9007199254740993' }).ok, true);
const localRequest = { local_wifi: true, device, recording, recording_generation: 9, storage_format: 3,
  upload_session_uuid: Array(16).fill(0x11), owner_revision: 3, transport_session_id: '9007199254740993',
  material_id: 'material', sink_id: 'sink', selection: { policy: 'V2Preferred', profile: 'EncryptedUploadV2' },
  capabilities: v2Capabilities, window_packets: 16, data_payload_bytes: 244, ciphertext_length: '330', ciphertext_sha256: Array(32).fill(0x33) };
const localCreated = codec('localWifiTransfer', { op: 'Create', request: localRequest, authorization_sha256: Array(32).fill(4) });
assert.equal(localCreated.ok, true);
assert.equal(localCreated.result.frame.length, 84);
codec('localWifiTransfer', { op: 'Cancel', id: localCreated.result.id });
codec('localWifiTransfer', { op: 'Free', id: localCreated.result.id });
const localPlan = codec('planEncryptedUploadV2Request', { serialNumber: device,
  recording: { uuid: '22222222-2222-2222-2222-222222222222', generation: 9, ciphertextLength: '330', ciphertextSha256: '33'.repeat(32) },
  capabilityBytes: [1, 2, 24, 0, 127, 1, 0, 0, 0, 4, 0, 4, 244, 0, 16, 0, 8, 0, 0, 0, 16, 0, 0, 0],
  decision: { profile: 'encrypted_upload_v2', uploadSessionId: '11111111-1111-1111-1111-111111111111', ownerRevision: 3,
    securityPolicy: 'v2_preferred', materialRegistrationId: 'material' }, transportSessionId: '9007199254740993',
  sinkId: 'sink', maximumWriteBytes: 182, localWifi: true, localWifiCapabilityBytes: localCapabilities });
assert.equal(localPlan.ok, true); assert.equal(localPlan.result.local_wifi, true);
const managedLocalInput = { operationId: 'wifi-parity', scope: { apiOrigin: 'https://api.example.com', accountId: 'a', projectId: 'p',
  organizationId: '', environment: 'production', endUserId: 'eu_1', deviceId: 'dev_1', bindingGeneration: 1, serialNumber: device,
  nativeDeviceId: 'ble-id', scopeKey: 'a:p' }, recording: { uuid: '22222222-2222-2222-2222-222222222222', generation: 9,
  ciphertextLength: '330', ciphertextSha256: '33'.repeat(32), startedAtMs: '0', durationMs: '0', plaintextLength: '38', storageFormat: 3 },
  capability: { rawValueHex: '00'.repeat(24), flags: 0x37f, localWifiRawValueHex: Buffer.from(localCapabilities).toString('hex') } };
const managedLocal = codec('reduceManagedUpload', { input: managedLocalInput,
  event: { type: 'CreateSession', entry: { recordingId: 'rec_1' }, nonce: Array(16).fill(1) } });
assert.equal(managedLocal.ok, true);
const localBody = JSON.parse(managedLocal.result.value.bodyJSON);
assert.equal(localBody.channel, 'local_wifi'); assert.equal(localBody.local_wifi_capabilities_base64, Buffer.from(localCapabilities).toString('base64'));
const commands = [
  ['TransferRecording', { TransferEncryptedRecording: { request: localRequest } }],
  ['Discover', { DiscoverDevices: { timeout_ms: '5000', allow_duplicates: false } }],
  ['Connect', { Connect: { device, candidate } }],
  ['Connect', { ConnectSelected: { candidate } }],
  ['Reconnect', { Reconnect: { device, hint } }],
  ['Provision', { Provision: { device, material_id: 'material' } }],
  ['TransferRecording', { TransferRecording: { device, recording, sink_id: 'sink', total_units: '1024', confirm_on_completion: false } }],
  ['TransferRecording', { TransferEncryptedRecording: { request: { device, recording, recording_generation: 9, storage_format: 3,
    upload_session_uuid: Array(16).fill(0x11), owner_revision: 3, transport_session_id: '9007199254740993',
    material_id: 'material', sink_id: 'sink', selection: { policy: 'V2Preferred', profile: 'EncryptedUploadV2' },
    capabilities: v2Capabilities, window_packets: 16, data_payload_bytes: 244, ciphertext_length: '330', ciphertext_sha256: Array(32).fill(0x33) } } }],
  ['TransferRecording', { StreamRecording: { device, recording, sink_id: 'sink' } }],
  ['Upload', { UploadRecording: { device, recording, upload_id: 'upload', destination_id: 'destination' } }],
  ['UpdateFirmware', { UpdateFirmware: { device, image: { version: '1.2.3', size_bytes: 1024, crc32: 0x11223344 }, download_id: '9', reconnect_hint: hint } }],
  ['ReadDeviceLogs', { ReadDeviceLogs: { device } }],
  ['FactoryReset', { FactoryReset: { device, command_id: 'reset', grant_id: 'grant' } }],
  ['FactoryReset', { ResumeFactoryReset: { device, command_id: 'reset', expected_result: null } }],
];
let generation = 9007199254740993n;
for (const [operation, command] of commands) {
  const owner = { generation: (generation++).toString(), operation, cancellation_id: cancellation };
  const result = call({ version: 1, action: 'start', ...owner, command, capabilities });
  assert.equal(result.ok, true, `${Object.keys(command)[0]}: ${JSON.stringify(result)}`);
  const active = result.result.effects.find(effect => !effect.effect.Notify && !effect.effect.Progress);
  if (active) {
    call({ version: 1, action: 'dispatch', ...owner, cancellation_id: Array(16).fill(8),
      event: { request_id: active.request_id, kind: { Ble: 'WriteCompleted' } } });
  }
  call({ version: 1, action: 'cancel', ...owner });
}
engine.dispose();
const result = spawnSync('cargo', ['run', '--quiet', '--locked', '-p', 'bota-device-sdk-js', '--bin', 'js-trace'], {
  cwd: root, input: requests.map(request => JSON.stringify(request)).join('\n') + '\n',
  encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
});
if (result.error) throw result.error;
assert.equal(result.status, 0, result.stderr);
const actual = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
assert.equal(actual.length, expected.length);
for (let index = 0; index < actual.length; index++) assert.deepEqual(actual[index], expected[index], `Native Rust / generated JS divergence at request ${index}`);
console.log(`Native Rust and generated JavaScript agree on ${actual.length} RPCs across all ${commands.length} core commands.`);
