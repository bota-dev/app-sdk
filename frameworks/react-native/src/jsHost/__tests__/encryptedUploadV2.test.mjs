import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { markerDocs, markerDocument, markerFiles, markerFrames } from './markerFixtures.mjs';
import { loadSource } from './loadSource.mjs';

const { JsEncryptedUploadV2Host, JsEncryptedUploadV2Catalog, JsUploadContextExchange } = loadSource('encryptedUploadV2.ts');

function deferred() {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
}

function fixture() {
  let journal = null;
  const calls = [];
  const cleanups = [];
  const controller = new AbortController();
  const context = { operation: 'TransferRecording', operationId: 'transfer-1', requestId: '1',
    generation: '1', cancellationId: '01'.repeat(16), signal: controller.signal,
    async emit() { throw new Error('Checkpoint handler must return an exact-request event'); },
    addCleanup(cleanup) { cleanups.push(cleanup); } };
  const request = { device: 'BOTA-001', owner_revision: 7, recording_generation: 3 };
  const persistence = { namespace: 'account/project/enduser/production',
    async load(key) { calls.push(['load', key]); return journal; },
    async save(key, value) { calls.push(['save', key]); journal = value; },
    async remove(key) { calls.push(['remove', key]); journal = null; } };
  const files = { async truncate(handle, offset) { calls.push(['truncate', handle.id, offset]); },
    async remove() { throw new Error('Checkpoint host must never delete files'); } };
  const core = { codec(name, input) {
    calls.push(['codec', name]);
    if (name === 'validateEncryptedUploadV2HostIdentity') {
      if (input.effect?.LoadCheckpoint?.owner_revision === 99) throw Object.assign(new Error('identity_mismatch'), { code: 'identity_mismatch' });
      return null;
    }
    if (name === 'normalizeEncryptedUploadV2Checkpoint') {
      if (input.checkpoint !== null && input.checkpoint.owner_revision !== input.request.owner_revision) {
        throw Object.assign(new Error('identity_mismatch'), { code: 'identity_mismatch' });
      }
      return input.checkpoint;
    }
    throw new Error(`Unexpected codec ${name}`);
  } };
  let currentOwner = true;
  const host = new JsEncryptedUploadV2Host({ core, ports: { persistence, files }, request,
    journalKey: 'BOTA-001/recording-1/generation-3/upload-session-1/owner-7',
    sink: { id: 'sink-1', kind: 'file', scope: persistence.namespace },
    checkOwner() { if (!currentOwner) throw Object.assign(new Error('stale_host_owner'), { code: 'stale_host_owner' }); } });
  const checkpoint = { owner_revision: 7, next_ciphertext_offset: '9007199254740993',
    checkpoint_revision: 8, prefix_sha256: [1, 2, 3] };
  return { host, context, controller, checkpoint, persistence, files, core, calls, cleanups,
    setJournal(value) { journal = value; }, setCurrent(value) { currentOwner = value; } };
}

test('checkpoint save acknowledges only a durable readable replacement and keeps decimal offsets', async () => {
  const f = fixture();
  assert.deepEqual(await f.host.handle({ SaveCheckpoint: { checkpoint: f.checkpoint } }, f.context),
    { EncryptedUploadV2: 'CheckpointSaved' });
  assert.deepEqual(await f.host.handle({ LoadCheckpoint: {} }, { ...f.context, requestId: '2' }),
    { EncryptedUploadV2: { CheckpointLoaded: f.checkpoint } });
  assert.deepEqual(f.calls.filter(call => ['save', 'load'].includes(call[0])).map(call => call[0]), ['save', 'load', 'load']);
  assert.equal(f.cleanups.length, 1);
  await f.host.close();
});

test('a storage read-back mismatch cannot acknowledge a checkpoint', async () => {
  const f = fixture();
  f.persistence.load = async () => null;
  await assert.rejects(f.host.handle({ SaveCheckpoint: { checkpoint: f.checkpoint } }, f.context),
    { code: 'checkpoint_commit_mismatch' });
  await f.host.close();
});

test('storage cannot mutate receiver evidence while returning the expected coordinator checkpoint', async () => {
  const f = fixture();
  const save = f.persistence.save;
  f.persistence.save = async (key, value) => {
    value.receiverCheckpoint = { revision: 900, next_ciphertext_offset: '0' };
    await save(key, value);
  };
  await assert.rejects(f.host.handle({ SaveCheckpoint: { checkpoint: f.checkpoint } }, f.context),
    { code: 'checkpoint_commit_mismatch' });
  await f.host.close();
});

test('cross-scope and cross-owner checkpoints are rejected before workflow continuation', async () => {
  const f = fixture();
  f.setJournal({ version: 1, scope: 'other/project', checkpoint: f.checkpoint });
  await assert.rejects(f.host.handle({ LoadCheckpoint: {} }, f.context), { code: 'checkpoint_scope_mismatch' });
  f.setJournal({ version: 1, scope: f.persistence.namespace, checkpoint: { ...f.checkpoint, owner_revision: 99 } });
  await assert.rejects(f.host.handle({ LoadCheckpoint: {} }, f.context), { code: 'identity_mismatch' });
  await f.host.close();
});

test('Rust identity rejection precedes any checkpoint mutation', async () => {
  const f = fixture();
  await assert.rejects(f.host.handle({ LoadCheckpoint: { owner_revision: 99 } }, f.context), { code: 'identity_mismatch' });
  assert.equal(f.calls.some(call => ['load', 'save', 'remove', 'truncate'].includes(call[0])), false);
  await f.host.close();
});

test('sink truncation carries an opaque scoped handle and exact decimal offset', async () => {
  const f = fixture();
  assert.deepEqual(await f.host.handle({ TruncateSink: { sink_id: 'sink-1', next_ciphertext_offset: '9007199254740993' } }, f.context),
    { EncryptedUploadV2: 'SinkTruncated' });
  assert.deepEqual(f.calls.find(call => call[0] === 'truncate'), ['truncate', 'sink-1', '9007199254740993']);
  await f.host.close();
});

test('cancellation joins submitted persistence and suppresses a stale success event', async () => {
  const f = fixture();
  const entered = deferred();
  const release = deferred();
  f.persistence.save = async () => { entered.resolve(); await release.promise; };
  const pending = f.host.handle({ SaveCheckpoint: { checkpoint: f.checkpoint } }, f.context);
  await entered.promise;
  f.controller.abort();
  const closing = f.host.close();
  release.resolve();
  await assert.rejects(pending, { code: 'stale_host_owner' });
  await closing;
  assert.equal(f.calls.filter(call => call[0] === 'load').length, 0);
});

test('old operation generations and changed physical owners cannot delete a checkpoint', async () => {
  const f = fixture();
  await f.host.handle({ LoadCheckpoint: {} }, f.context);
  await assert.rejects(f.host.handle({ DeleteCheckpoint: {} }, { ...f.context, generation: '2' }), { code: 'stale_host_owner' });
  f.setCurrent(false);
  await assert.rejects(f.host.handle({ DeleteCheckpoint: {} }, f.context), { code: 'stale_host_owner' });
  assert.equal(f.calls.some(call => call[0] === 'remove'), false);
  await f.host.close();
});

test('metadata deletion and Abort preserve the physical device and opaque recording sink', async () => {
  const f = fixture();
  assert.equal(await f.host.handle({ DeleteCheckpoint: {} }, f.context), null);
  assert.equal(await f.host.handle({ AbortV2: { material_id: 'material-1' } }, f.context), null);
  assert.equal(f.calls.filter(call => call[0] === 'remove').length, 1);
  assert.equal(f.calls.some(call => call[0] === 'truncate'), false);
  await f.host.close();
});

test('protected transfer effects fail closed without invoking protected-byte or deletion ports', async () => {
  const f = fixture();
  for (const kind of ['PrepareSession', 'StartTransfer', 'RepairWindow', 'AcknowledgeWindow',
    'StageArtifacts', 'AwaitCompletionReceipt', 'ConfirmWithReceipt']) {
    await assert.rejects(f.host.handle({ [kind]: {} }, f.context), { code: 'encrypted_upload_v2_protected_host_unavailable' });
  }
  assert.equal(f.calls.some(call => ['load', 'save', 'remove', 'truncate'].includes(call[0])), false);
  await f.host.close();
});

function catalogFixture() {
  const calls = [];
  const listeners = new Map();
  const controller = new AbortController();
  const context = { operation: 'ListRecordings', operationId: 'list-1', requestId: '1',
    generation: '4', cancellationId: '04'.repeat(16), signal: controller.signal };
  const catalog = { entries: [{ uuid: 'rust-recording', generation: 3, ciphertextLength: '9007199254740993', ciphertextSha256: 'rust-hash' }], listRevision: 8 };
  let current = true;
  const core = { codec(name, input) {
    calls.push(['codec', name, input]);
    if (name === 'protocolMetadata') return { SERVICE_BOTA_STORAGE: 'storage',
      CHAR_RECORDING_LIST_V2: 'list', CHAR_RECORDING_TRANSFER_V2: 'data',
      CHAR_TRANSFER_CONTROL_V2: 'control', operationTimeoutMs: 1000 };
    if (name === 'decodeEncryptedUploadV2Catalog') return input.bytes[0] === 7 ? catalog : null;
    if (name === 'decodeEncryptedUploadV2CatalogError') return [9, 10].includes(input.bytes[0])
      ? { code: 'protocol_rejected', retryable: false, protocolStatus: input.bytes[0] === 10 ? 3 : 14 } : null;
    if (name === 'planEncryptedUploadV2Catalog') {
      if (input.attempt === 1 && input.previousError === null) return { command: [201], includeMarkers: true };
      if (input.attempt === 2 && input.previousError?.code === 'protocol_rejected' && input.previousError?.protocolStatus === 3) return { command: [202], includeMarkers: false };
      throw new Error('Rust refused LIST fallback');
    }
    if (name === 'resetEncryptedUploadV2Catalog') return null;
    throw new Error(`Unexpected catalog codec ${name}`);
  } };
  const ble = {
    async subscribe(address, callback) {
      calls.push(['subscribe', address.characteristicUuid]);
      listeners.set(address.characteristicUuid, callback);
      callback(Uint8Array.of(7)); // Before command, this stale startup value must be ignored.
      return { async remove() { calls.push(['remove', address.characteristicUuid]); listeners.delete(address.characteristicUuid); } };
    },
    async write(address, bytes, withResponse) {
      calls.push(['write', address.characteristicUuid, [...bytes], withResponse]);
      listeners.get('data')?.(Uint8Array.of(1)); // Rust owns the decision to ignore an older-session error.
      listeners.get('list')?.(Uint8Array.of(2));
      listeners.get('list')?.(Uint8Array.of(7));
    },
  };
  const reader = new JsEncryptedUploadV2Catalog({ core, ports: { ble }, peripheralId: 'peripheral-1',
    gatt: (_context, body) => body(), checkOwner() {
      if (!current) throw Object.assign(new Error('stale_host_owner'), { code: 'stale_host_owner' });
    } });
  return { reader, core, ble, calls, listeners, context, controller, catalog, setCurrent(value) { current = value; } };
}

test('v2 catalog installs both channels before LIST and returns only Rust-validated metadata', async () => {
  const f = catalogFixture();
  assert.deepEqual(await f.reader.read(f.context, '9007199254740993'), f.catalog);
  assert.deepEqual(f.calls.filter(call => ['subscribe', 'write', 'remove'].includes(call[0])),
    [['subscribe', 'list'], ['subscribe', 'data'], ['write', 'control', [201], true], ['remove', 'data'], ['remove', 'list']]);
  const decode = f.calls.filter(call => call[0] === 'codec' && call[1] === 'decodeEncryptedUploadV2Catalog');
  assert.deepEqual(decode.map(call => call[2].bytes), [[], [2], [7]]);
  assert.equal(decode[0][2].transportSessionId, '9007199254740993');
  assert.equal(f.calls.at(-1)[1], 'resetEncryptedUploadV2Catalog');
});

test('v2 catalog surfaces Rust LIST rejection with its exact protocol status', async () => {
  const f = catalogFixture();
  f.ble.write = async () => { f.listeners.get('data')(Uint8Array.of(9)); };
  await assert.rejects(f.reader.read(f.context, '7'), { code: 'protocol_rejected', protocolStatus: 14 });
  assert.deepEqual(f.calls.filter(call => call[0] === 'remove').map(call => call[1]), ['data', 'list']);
});

test('Rust admits a single basic LIST retry only after marked LIST subscriptions settle', async () => {
  const f = catalogFixture();
  const write = f.ble.write;
  f.ble.write = async (address, bytes, response) => {
    if (bytes[0] === 201) { f.calls.push(['write-marked']); f.listeners.get('data')(Uint8Array.of(10)); }
    else await write(address, bytes, response);
  };
  assert.deepEqual(await f.reader.read(f.context, '7'), f.catalog);
  assert.deepEqual(f.calls.filter(call => ['subscribe', 'remove', 'write-marked', 'write'].includes(call[0])).map(call => call[0]),
    ['subscribe', 'subscribe', 'write-marked', 'remove', 'remove', 'subscribe', 'subscribe', 'write', 'remove', 'remove']);
  assert.equal(f.calls.find(call => call[0] === 'write')[2][0], 202);
});

test('catalog transport failure during subscription prevents LIST and removes the exact acquired subscription', async () => {
  const f = catalogFixture();
  const failure = new Error('subscription disconnected');
  f.ble.subscribe = async (address, _callback, _context, onError) => {
    f.calls.push(['subscribe', address.characteristicUuid]); onError(failure);
    return { async remove() { f.calls.push(['remove', address.characteristicUuid]); } };
  };
  await assert.rejects(f.reader.read(f.context, '7'), error => error === failure);
  assert.deepEqual(f.calls.filter(call => ['subscribe', 'remove', 'write'].includes(call[0])), [['subscribe', 'list'], ['remove', 'list']]);
});

test('v2 catalog joins a pending LIST write before cancellation cleanup', async () => {
  const f = catalogFixture();
  const entered = deferred();
  const release = deferred();
  f.ble.write = async () => { entered.resolve(); await release.promise; };
  const pending = f.reader.read(f.context, '7');
  await entered.promise;
  f.controller.abort();
  assert.equal(f.calls.some(call => call[0] === 'remove'), false);
  release.resolve();
  await assert.rejects(pending, { code: 'operation_cancelled' });
  assert.equal(f.calls.filter(call => call[0] === 'remove').length, 2);
});

test('v2 catalog cleans a late subscription without LIST after cancellation during startup', async () => {
  const f = catalogFixture();
  const entered = deferred();
  const release = deferred();
  f.ble.subscribe = async () => {
    entered.resolve();
    await release.promise;
    return { async remove() { f.calls.push(['remove', 'late-list']); } };
  };
  const pending = f.reader.read(f.context, '7');
  await entered.promise;
  f.controller.abort();
  release.resolve();
  await assert.rejects(pending, { code: 'operation_cancelled' });
  assert.equal(f.calls.some(call => call[0] === 'write'), false);
  assert.equal(f.calls.filter(call => call[0] === 'remove').length, 1);
});

test('v2 catalog rejects changed physical ownership and preserves exact decoder cleanup', async () => {
  const f = catalogFixture();
  f.ble.write = async () => { f.setCurrent(false); f.listeners.get('list')(Uint8Array.of(7)); };
  await assert.rejects(f.reader.read(f.context, '7'), { code: 'stale_host_owner' });
  assert.equal(f.calls.filter(call => call[0] === 'remove').length, 2);
  const initialized = f.calls.find(call => call[1] === 'decodeEncryptedUploadV2Catalog');
  assert.equal(f.calls.at(-1)[2].decoderId, initialized[2].decoderId);
});

function protectedFixture({ repair = false, blockSave = false, blockAppend = false, timeout = 1000, restartFrom = false, requestFields = {} } = {}) {
  const calls = [];
  const cleanupFailures = [];
  const saved = deferred(), saveRelease = deferred(), appended = deferred(), appendRelease = deferred();
  const completed = deferred();
  const listeners = new Map();
  const controller = new AbortController();
  const scope = 'account/project/user/production';
  const sink = { id: 'sink', kind: 'file', scope };
  const buffers = new Map([['sink', Buffer.alloc(0)]]);
  const hash = value => [...createHash('sha256').update(value).digest()];
  const ciphertext = Buffer.from('abcd');
  const manifest = Buffer.alloc(580);
  const request = { device: 'BOTA-001', recording: Array(16).fill(2), recording_generation: 3,
    upload_session_uuid: Array(16).fill(1), owner_revision: 7, transport_session_id: '9',
    sink_id: 'sink', material_id: 'material', window_packets: 4, data_payload_bytes: 8,
    ciphertext_length: '4', ciphertext_sha256: hash(ciphertext), capabilities: { maximum_missing_sequences: 4,
      maximum_signed_blob_bytes: 1024, durable_checkpoint_interval_blocks: 8 }, ...requestFields };
  const native = { revision: 1, next_ciphertext_offset: '4', prefix_sha256: hash(ciphertext), highest_contiguous_sequence: 1 };
  const evidence = { ciphertext_length: '4', ciphertext_sha256: hash(ciphertext), manifest_length: 580,
    manifest_sha256: hash(manifest), block_count: 1 };
  let journal = null;
  let contextState = 0;
  let terminal = false;
  const hashers = new Map();
  const core = { codec(name, input) {
    calls.push(['codec', name, input]);
    switch (name) {
      case 'protocolMetadata': return { SERVICE_BOTA_STORAGE: 'storage', CHAR_TRANSFER_CONTROL_V2: 'control',
        CHAR_RECORDING_TRANSFER_V2: 'data', CHAR_TRANSFER_SIGNED_BLOB_V2: 'signed', CHAR_UPLOAD_CONTEXT_V2: 'context', operationTimeoutMs: timeout };
      case 'validateEncryptedUploadV2HostIdentity': return null;
      case 'localWifiTransfer': assert.equal(input.op, 'ValidateBleRestart'); return null;
      case 'normalizeEncryptedUploadV2Checkpoint': return input.checkpoint;
      case 'validateEncryptedUploadV2Authorization': return { blobKind: 1, markersRequired: false, sha256: Array(32).fill(7) };
      case 'validateEncryptedUploadV2Receipt': return { blobKind: 2, sha256: Array(32).fill(8) };
      case 'encodeUploadContextBegin': return [50];
      case 'acceptUploadContextSnapshot': return input.expectedState === contextState ? [contextState] : null;
      case 'validateUploadContextDocument': return null;
      case 'planEncryptedUploadV2SignedBlob': return { frames: [[31, input.blobKind], [32, input.blobKind]], abortFrame: [33, input.blobKind] };
      case 'acceptEncryptedUploadV2SignedBlobResult': return 'accepted';
      case 'planEncryptedUploadV2Opening': return [input.checkpoint ? 22 : 20];
      case 'acceptEncryptedUploadV2Opening': return input.bytes[0] === 23 ? 'resume_rejected' : 'opened';
      case 'initialEncryptedUploadV2ReceiverCheckpoint': return { revision: 0, next_ciphertext_offset: '0', prefix_sha256: hash(Buffer.alloc(0)), highest_contiguous_sequence: null };
      case 'createEncryptedUploadV2Receiver': terminal = false; return { receiverId: 1 };
      case 'startEncryptedUploadV2Receiver': return { InspectSink: { request_id: '1', prefix_length: '0', flush: false } };
      case 'receiveEncryptedUploadV2Receiver':
        if (terminal) throw new Error('receiver retired');
        if (input.bytes[0] === 5) return { Control: { frame: [43] } };
        if (input.bytes[0] === 2) return { AppendCiphertext: { request_id: '2', offset: '0', bytes: [...ciphertext] } };
        if (input.bytes[0] === 4) return { InspectSink: { request_id: '5', prefix_length: '4', flush: true } };
        return 'None';
      case 'applyEncryptedUploadV2Receiver': {
        const fields = Object.values(input.event)[0];
        if (restartFrom && fields.request_id === '1' && fields.byte_length === '3') return { TruncateSink: { request_id: '0', length: '0' } };
        if (fields.request_id === '2') return { InspectSink: { request_id: '3', prefix_length: '4', flush: true } };
        if (fields.request_id === '3') return { PersistCheckpoint: { request_id: '4', checkpoint: native } };
        if (fields.request_id === '4') return { Control: { frame: [42] } };
        if (fields.request_id === '5') return { Complete: { manifest: [...manifest], evidence, marker_evidence: null } };
        return 'None';
      }
      case 'decodeEncryptedUploadV2Transfer': return [2, 5].includes(input.bytes[0])
        ? { kind: 'window_end', checkpointRevision: 1, nextCiphertextOffset: '4', prefixSha256: hash(ciphertext), lastSequence: 1 }
        : input.bytes[0] === 43 ? { kind: 'window_ack', missingSequences: [2] } : { kind: 'data' };
      case 'planEncryptedUploadV2Confirm': return [60];
      case 'acceptEncryptedUploadV2Confirm': return null;
      case 'planEncryptedUploadV2Abort': return [61];
      case 'cancelEncryptedUploadV2Receiver': terminal = true; return null;
      case 'freeEncryptedUploadV2Receiver': terminal = true; return null;
      case 'hasherNew': hashers.set(input.decoderId, []); return null;
      case 'hasherUpdate': hashers.get(input.decoderId).push(...input.bytes); return null;
      case 'hasherSnapshot': return { sha256: hash(Buffer.from(hashers.get(input.decoderId))) };
      case 'hasherFree': hashers.delete(input.decoderId); return null;
      case 'encryptedUploadV2Failure': return { EncryptedUploadV2: { Failed: { error: input } } };
    }
    throw new Error(`Missing protected fixture codec ${name}`);
  } };
  const ports = { persistence: { namespace: scope,
    async load() { calls.push(['load']); return journal; },
    async save(_key, value) { calls.push(['save']); saved.resolve(); if (blockSave) await saveRelease.promise; journal = value; },
    async remove() { calls.push(['remove-checkpoint']); journal = null; } },
    randomBytes: length => Uint8Array.from({ length }, () => 1),
    files: { async open(id) { if (!buffers.has(id)) buffers.set(id, Buffer.alloc(0)); return { id, kind: 'file', scope }; },
      async metadata(handle) { return { durableUnits: buffers.get(handle.id).length.toString() }; },
      async truncate(handle, length) { buffers.set(handle.id, buffers.get(handle.id).subarray(0, Number(length))); calls.push(['truncate', length]); },
      async append(handle, offset, value) { calls.push(['append', offset]); appended.resolve(); if (blockAppend) await appendRelease.promise;
        buffers.set(handle.id, Buffer.concat([buffers.get(handle.id).subarray(0, Number(offset)), Buffer.from(value)]));
        return { durableUnits: buffers.get(handle.id).length.toString() }; },
      async flush() { calls.push(['flush']); },
      async read(handle, offset, count) { calls.push(['read-file', offset, count]); return Uint8Array.from(buffers.get(handle.id).subarray(Number(offset), Number(offset) + count)); },
      async remove() { throw new Error('No device or local-file deletion before verified completion'); } },
    ble: { async read() { return Uint8Array.of(contextState); },
      async subscribe(address, notify) { calls.push(['subscribe', address.characteristicUuid]); listeners.set(address.characteristicUuid, notify);
        return { async remove() { calls.push(['unsubscribe', address.characteristicUuid]); listeners.delete(address.characteristicUuid); } }; },
      async write(address, value) {
        calls.push(['write', address.characteristicUuid, [...value]]);
        if (value[0] === 50) contextState = 1;
        if (value[0] === 32) { if (value[1] === 3) contextState = 2; if (value[1] === 4) contextState = 3; listeners.get('signed')(Uint8Array.of(34)); }
        if (value[0] === 20) { listeners.get('data')(Uint8Array.of(21)); listeners.get('data')(Uint8Array.of(1)); listeners.get('data')(Uint8Array.of(repair ? 5 : 2)); }
        if (value[0] === 22) listeners.get('data')(Uint8Array.of(23));
        if (value[0] === 43) { listeners.get('data')(Uint8Array.of(6)); listeners.get('data')(Uint8Array.of(2)); }
        if (value[0] === 42) { listeners.get('data')(Uint8Array.of(3)); listeners.get('data')(Uint8Array.of(4)); }
      } },
  };
  const material = { async authorization() { return Uint8Array.of(77); },
    uploadContext: { async challenge() { return Uint8Array.of(78); }, async result() { return Uint8Array.of(79); } },
    async stageCiphertext() { calls.push(['stage']); }, async submitManifest() { calls.push(['manifest']); },
    async finalize() { calls.push(['finalize']); }, async completionReceipt() { calls.push(['receipt']); return Uint8Array.of(80); },
    async confirmed() { calls.push(['confirmed']); }, async cancel() { calls.push(['cancel']); } };
  let host;
  let work = Promise.resolve();
  const events = [];
  const context = { operation: 'TransferRecording', operationId: 'transfer', requestId: 'start', generation: '1',
    cancellationId: '01'.repeat(16), signal: controller.signal, addCleanup() {}, async emit(value) {
      events.push({ requestId: this.requestId, value });
      const staged = value.EncryptedUploadV2?.WindowStaged;
      if (staged) work = work.then(async () => {
        if (staged.missing_sequences.length) await host.handle({ RepairWindow: { missing_sequences: staged.missing_sequences } }, { ...context, requestId: 'repair' });
        else {
          await host.handle({ SaveCheckpoint: { checkpoint: staged.checkpoint } }, { ...context, requestId: 'save' });
          await host.handle({ AcknowledgeWindow: { checkpoint: staged.checkpoint } }, { ...context, requestId: 'ack' });
        }
      });
      if (value.EncryptedUploadV2?.TransferCompleted) completed.resolve(value.EncryptedUploadV2.TransferCompleted);
      if (value.EncryptedUploadV2?.Failed) completed.resolve(value);
    } };
  let savedTransfer;
  if (restartFrom) {
    journal = { scope, sinkId: sink.id, checkpoint: { owner_revision: 6 } };
    savedTransfer = { transport: restartFrom === 'ble' ? 'ble' : 'local_wifi', journal, checkpoint: journal.checkpoint, native: null };
    material.transfer = { transport: 'ble', published: false,
      previousOwner: { sessionId: '03030303-0303-0303-0303-030303030303', ownerRevision: 6 } };
    buffers.set(sink.id, Buffer.from('old'));
  }
  host = new JsEncryptedUploadV2Host({ core, ports, request, sink, journalKey: 'exact-session', material, savedTransfer,
    priorCheckpoint: savedTransfer?.transport === 'ble' ? savedTransfer.checkpoint : null,
    peripheralId: 'peripheral', maximumWriteBytes: 244, gatt: (_context, body) => body(),
    checkOwner(ctx) { if (ctx.signal.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' }); },
    onCleanupFailure(error) { cleanupFailures.push(error); } });
  return { host, core, ports, material, context, controller, request, evidence, native, calls, events, buffers, listeners,
    saved, saveRelease, appended, appendRelease, completed, cleanupFailures,
    setJournal(value) { journal = value; }, settled() { return work; } };
}

test('marker file restart replaces only an exact retained prefix and flushes before acknowledgement', async () => {
  const { createGeneratedJsCore } = loadSource('core.ts');
  const generated = createGeneratedJsCore();
  for (const retained of [Buffer.from([1, 2]), Buffer.from([9, 2])]) {
    const f = protectedFixture();
    const codec = f.core.codec;
    f.core.codec = (name, input) => name === 'planEncryptedUploadV2MarkerFileRecovery' ? generated.codec(name, input) : codec(name, input);
    await f.host.handle({ LoadCheckpoint: {} }, f.context);
    const document = Buffer.from([1, 2, 3, 4]);
    const path = `${f.host.key}/marker/0`;
    f.buffers.set(path, retained);
    const action = { AppendMarkerDocument: { request_id: '99', document_index: 0, document_count: 1,
      document: [...document], document_sha256: [...createHash('sha256').update(document).digest()] } };
    if (retained[0] === 1) {
      await f.host.applyAction(action, f.context);
      assert.deepEqual(f.buffers.get(path), document);
      assert.ok(f.calls.some(call => call[0] === 'truncate' && call[1] === '0'));
      assert.ok(f.calls.some(call => call[0] === 'flush'));
      assert.equal(f.host.markers.length, 1);
    } else {
      await assert.rejects(f.host.applyAction(action, f.context), { code: 'integrity_failed' });
      assert.equal(f.calls.some(call => call[0] === 'truncate'), false);
      assert.equal(f.host.markers.length, 0);
    }
    await f.host.close();
  }
  generated.dispose();
});

test('protected pump maps Rust persistence through coordinator Save/ACK and completes without a fabricated CONFIRM ACK', async () => {
  const f = protectedFixture({ blockSave: true });
  const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
  await f.host.handle({ StartTransfer: { request: f.request, checkpoint: null, authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } }, f.context);
  await f.saved.promise;
  assert.equal(f.calls.some(call => call[0] === 'write' && call[2][0] === 42), false);
  f.saveRelease.resolve();
  assert.deepEqual(await f.completed.promise, f.evidence);
  await f.settled();
  await f.host.handle({ StageArtifacts: { sink_id: 'sink', material_id: 'material', evidence: f.evidence } }, f.context);
  const receipt = await f.host.handle({ AwaitCompletionReceipt: { material_id: 'material', evidence: f.evidence } }, f.context);
  assert.deepEqual(await f.host.handle({ ConfirmWithReceipt: { material_id: 'material', receipt_sha256: receipt.EncryptedUploadV2.CompletionReceiptAccepted.receipt_sha256 } }, f.context),
    { EncryptedUploadV2: 'RecordingConfirmed' });
  assert.deepEqual(f.calls.filter(call => ['stage', 'manifest', 'finalize', 'receipt', 'confirmed'].includes(call[0])).map(call => call[0]),
    ['stage', 'manifest', 'finalize', 'receipt', 'confirmed']);
  assert.deepEqual([...f.buffers.get('sink')], [...Buffer.from('abcd')]);
  assert.equal(f.calls.some(call => call[0] === 'write' && call[2][0] === 61), false);
  assert.equal(f.calls.filter(call => call[0] === 'read-file').length, 1);
  await f.host.close();
});

test('Rust repair action is routed to the exact Repair request before restored Start request accepts completion', async () => {
  const f = protectedFixture({ repair: true });
  const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
  await f.host.handle({ StartTransfer: { request: f.request, checkpoint: null, authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } }, f.context);
  assert.deepEqual(await f.completed.promise, f.evidence);
  await f.settled();
  const windows = f.events.filter(item => item.value.EncryptedUploadV2?.WindowStaged);
  assert.deepEqual(windows.map(item => item.requestId), ['start', 'repair']);
  assert.equal(f.events.find(item => item.value.EncryptedUploadV2?.TransferCompleted).requestId, 'start');
  assert.deepEqual(f.calls.filter(call => call[0] === 'write' && [43, 42].includes(call[2][0])).map(call => call[2]), [[43], [42]]);
  await f.host.close();
});

test('abort joins a submitted ciphertext append before unsubscribe, preserves bytes, and sends no checkpoint ACK', async () => {
  const f = protectedFixture({ blockAppend: true });
  const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
  await f.host.handle({ StartTransfer: { request: f.request, checkpoint: null, authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } }, f.context);
  await f.appended.promise;
  f.controller.abort();
  const pending = f.host.handle({ AbortV2: { material_id: 'material' } }, { ...f.context, signal: new AbortController().signal });
  assert.equal(f.calls.some(call => call[0] === 'unsubscribe' && call[1] === 'data'), false);
  f.appendRelease.resolve();
  await pending;
  assert.equal(f.calls.some(call => call[0] === 'write' && call[2][0] === 42), false);
  assert.equal(f.calls.filter(call => call[0] === 'unsubscribe' && call[1] === 'data').length, 1);
  await f.host.close();
});

test('context deadline suppresses a late provider document without emitting authorization or transfer effects', async () => {
  const f = protectedFixture({ timeout: 25 });
  const entered = deferred(), release = deferred();
  f.material.uploadContext.challenge = async () => { entered.resolve(); return release.promise; };
  const pending = f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
  await entered.promise;
  await assert.rejects(pending, { code: 'timeout' });
  const bytes = Uint8Array.of(77, 88, 99);
  release.resolve(bytes);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual([...bytes], [0, 0, 0]);
  assert.equal(f.calls.some(call => call[0] === 'write' && call[1] === 'signed'), false);
  await f.host.close();
});

test('catalog cleanup failure invokes shared owner retention and blocks a second read without BLE IO', async () => {
  const f = catalogFixture();
  const failure = new Error('unsubscribe_failed');
  let retained;
  const reader = new JsEncryptedUploadV2Catalog({ core: f.core, ports: { ble: {
    ...f.ble, async subscribe(address, callback) {
      const original = await f.ble.subscribe(address, callback);
      return { async remove() { await original.remove(); throw failure; } };
    },
  } }, peripheralId: 'peripheral', checkOwner() {}, gatt: (_context, body) => body(),
    onCleanupFailure(error) { retained = error; } });
  await assert.rejects(reader.read(f.context, '7'), error => error === failure);
  assert.equal(retained, failure);
  const before = f.calls.length;
  await assert.rejects(reader.read(f.context, '8'), error => error === failure);
  assert.equal(f.calls.length, before);
});

test('ordinary uploads reuse one context exchanger over only BLE/random ports with exact generation fencing', async () => {
  const f = protectedFixture();
  const exchanger = new JsUploadContextExchange({ core: f.core, ports: { ble: f.ports.ble, randomBytes: f.ports.randomBytes },
    peripheralId: 'physical', maximumWriteBytes: 244, maximumSignedBlobBytes: 1024,
    gatt: (_context, body) => body(), checkOwner() {} });
  await exchanger.refresh(f.material.uploadContext, f.context);
  await exchanger.sendSignedBlob(1, Uint8Array.of(77), f.context);
  const before = f.calls.length;
  await assert.rejects(async () => exchanger.sendSignedBlob(1, Uint8Array.of(77), { ...f.context, generation: '2' }), { code: 'stale_host_owner' });
  assert.equal(f.calls.length, before);
  assert.equal(f.calls.some(call => ['load', 'save', 'read-file', 'stage'].includes(call[0])), false);
  await exchanger.close();
  await f.host.close();
});

for (const retired of [false, true]) test(retired
  ? 'signed-blob cleanup releases local subscriptions after the captured BLE link is gone'
  : 'uncertain signed-blob ABORT on a live link still fences the owner', async () => {
  const f = protectedFixture();
  const interrupted = new Error('commit interrupted'), failedAbort = new Error('abort write uncertain');
  let linkLost = false, abortSent = false;
  const failures = [];
  const exchanger = new JsUploadContextExchange({
    core: f.core, ports: { randomBytes: f.ports.randomBytes, ble: {
      ...f.ports.ble,
      async write(address, value) {
        if (value[0] === 32) { linkLost = retired; throw interrupted; }
        if (value[0] === 33) { abortSent = true; throw failedAbort; }
        return f.ports.ble.write(address, value);
      },
    } },
    peripheralId: 'physical', maximumWriteBytes: 244, maximumSignedBlobBytes: 1024,
    gatt: (_context, body) => body(),
    checkOwner() { if (linkLost) throw new Error('owner disconnected'); },
    isLinkRetired: () => linkLost, onCleanupFailure: error => failures.push(error),
  });
  await assert.rejects(exchanger.sendSignedBlob(1, Uint8Array.of(77), f.context),
    error => error === (retired ? interrupted : failedAbort));
  assert.equal(abortSent, !retired);
  assert.deepEqual(failures, retired ? [] : [failedAbort]);
  assert(f.calls.some(([operation, characteristic]) => operation === 'unsubscribe' && characteristic === 'signed'));
  await exchanger.close();
  await f.host.close();
});

test('a broken random port cannot spin indefinitely or write a context command', async () => {
  const f = protectedFixture();
  const exchanger = new JsUploadContextExchange({ core: f.core, ports: { ble: f.ports.ble, randomBytes: length => new Uint8Array(length) },
    peripheralId: 'physical', maximumWriteBytes: 244, maximumSignedBlobBytes: 1024,
    gatt: (_context, body) => body(), checkOwner() {} });
  await assert.rejects(exchanger.refresh(f.material.uploadContext, f.context), { code: 'invalid_entropy' });
  assert.equal(f.calls.some(call => call[0] === 'write'), false);
  await exchanger.close();
  await f.host.close();
});

test('a failed attempted CONFIRM is ownership-unknown and cannot issue an ABORT', async () => {
  const f = protectedFixture();
  const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
  await f.host.handle({ StartTransfer: { request: f.request, checkpoint: null, authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } }, f.context);
  await f.completed.promise; await f.settled();
  const receipt = await f.host.handle({ AwaitCompletionReceipt: { material_id: 'material', evidence: f.evidence } }, f.context);
  const failure = new Error('write result lost');
  const write = f.ports.ble.write;
  f.ports.ble.write = async (address, value) => {
    if (value[0] === 60) { f.calls.push(['confirm-attempt']); throw failure; }
    return write(address, value);
  };
  await assert.rejects(f.host.handle({ ConfirmWithReceipt: { material_id: 'material', receipt_sha256: receipt.EncryptedUploadV2.CompletionReceiptAccepted.receipt_sha256 } }, f.context),
    error => error.code === 'upload_ownership_unknown' && error.cause === failure);
  await f.host.handle({ AbortV2: { material_id: 'material' } }, f.context);
  assert.equal(f.calls.some(call => call[0] === 'write' && call[2][0] === 61), false);
  assert.equal(f.calls.some(call => call[0] === 'confirmed'), false);
  await f.host.close();
});

test('manifest reconciliation prevents an unnecessary ciphertext PUT before submission', async () => {
  const f = protectedFixture();
  const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
  await f.host.handle({ StartTransfer: { request: f.request, checkpoint: null, authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } }, f.context);
  await f.completed.promise; await f.settled();
  f.material.reconcileStaging = async () => { f.calls.push(['reconcile']); return false; };
  await f.host.handle({ StageArtifacts: { sink_id: 'sink', material_id: 'material', evidence: f.evidence } }, f.context);
  assert.deepEqual(f.calls.filter(call => ['stage', 'manifest', 'reconcile'].includes(call[0])).map(call => call[0]), ['reconcile', 'manifest']);
  await f.host.close();
});

for (const [length, resume, deadline] of [
  [16_777_215, true, 30_000], [16_777_216, true, 90_000],
  [30_025_365, true, 90_000], [30_025_365, false, 30_000],
]) test(`BLE opening deadline for ${resume ? 'RESUME' : 'START'} at ${length} bytes`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = protectedFixture({ timeout: 30_000, requestFields: { ciphertext_length: String(length) } });
  const checkpoint = resume ? f.host.coreCheckpoint(f.native) : null;
  const journal = checkpoint && { version: 1, scope: f.ports.persistence.namespace, sinkRegistrationId: 'sink',
    checkpoint, receiverCheckpoint: f.native };
  f.setJournal(journal);
  if (resume) f.buffers.set('sink', Buffer.from('abcd'));
  const write = f.ports.ble.write;
  const sent = deferred();
  f.ports.ble.write = async (address, bytes, ...args) => {
    if (bytes[0] !== (resume ? 22 : 20)) return write(address, bytes, ...args);
    sent.resolve();
  };
  try {
    await f.host.handle({ LoadCheckpoint: {} }, f.context);
    const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
    const operation = f.host.handle({ StartTransfer: { request: f.request, checkpoint,
      authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } }, f.context);
    let ended = false;
    const observed = operation.catch(error => { ended = true; return error; });
    await Promise.race([sent.promise, operation]);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(deadline - 1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ended, false);
    t.mock.timers.tick(1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ended, true);
    assert.equal((await observed).code, 'operation_timeout');
    assert.deepEqual(await f.ports.persistence.load(), journal);
    assert.equal(f.buffers.get('sink').length, resume ? 4 : 0);
  } finally { await f.host.close(); }
});

test('BLE retries revision 45 at 330928 with revision 44 at 323232 on transport 0x16', async () => {
  const generated = loadSource('core.ts').createGeneratedJsCore();
  const vectors = JSON.parse(readFileSync(new URL('../../../../../protocol/vectors/encrypted-upload-v2.json', import.meta.url), 'utf8'));
  const capability = Buffer.from(vectors.cases.find(value => value.name === 'capability').inputHex, 'hex');
  const retained = Buffer.alloc(330928);
  for (let i = 0; i < retained.length; i++) retained[i] = i % 251;
  const hash = length => [...createHash('sha256').update(retained.subarray(0, length)).digest()];
  const f = protectedFixture({ requestFields: { device: 'C8SU2XXWHI', storage_format: 3, transport_session_id: '22',
    selection: { policy: 'V2Required', profile: 'EncryptedUploadV2' }, capabilities: generated.codec('decodeEncryptedUploadV2Capabilities', { bytes: [...capability] }),
    ciphertext_length: '330928', ciphertext_sha256: hash(330928), window_packets: 16, data_payload_bytes: 216 } });
  const codec = f.core.codec;
  f.core.codec = (name, input) => name === 'planEncryptedUploadV2Opening' || name === 'acceptEncryptedUploadV2Opening' || name.startsWith('hasher')
    ? generated.codec(name, input) : codec(name, input);
  const { device, recording, recording_generation, upload_session_uuid, owner_revision, transport_session_id, window_packets, data_payload_bytes } = f.request;
  const checkpoint = { device, recording, recording_generation, upload_session_uuid, owner_revision, transport_session_id, window_packets, data_payload_bytes,
    checkpoint_revision: 45, next_ciphertext_offset: '330928', prefix_sha256: hash(330928) };
  f.setJournal({ version: 1, scope: f.ports.persistence.namespace, sinkRegistrationId: 'sink', checkpoint,
    receiverCheckpoint: { revision: 45, next_ciphertext_offset: '330928', prefix_sha256: hash(330928), highest_contiguous_sequence: 16 } });
  f.buffers.set('sink', retained);
  const resumes = [];
  const write = f.ports.ble.write;
  f.ports.ble.write = async (address, bytes, ...rest) => {
    if (bytes[0] !== 0x22) return write(address, bytes, ...rest);
    resumes.push(generated.codec('decodeEncryptedUploadV2Transfer', { bytes: [...bytes] }));
    if (resumes.length === 1) {
      const reject = Buffer.alloc(60);
      reject[0] = 0x46; reject[1] = 2; reject.writeBigUInt64LE(0x16n, 4); reject.writeUInt16LE(15, 12);
      reject.writeUInt32LE(44, 16); reject.writeBigUInt64LE(323232n, 20); Buffer.from(hash(323232)).copy(reject, 28);
      f.listeners.get('data')(reject);
    } else {
      const ack = Buffer.from(bytes); ack[0] = 0x45;
      f.listeners.get('data')(ack);
    }
  };
  try {
    await f.host.handle({ LoadCheckpoint: {} }, f.context);
    const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
    const start = checkpoint => f.host.handle({ StartTransfer: { request: f.request, checkpoint,
      authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } }, f.context);
    const lower = (await start(checkpoint)).EncryptedUploadV2.ResumeReconciled.checkpoint;
    assert.deepEqual(f.calls.filter(call => call[0] === 'read-file').map(call => call.slice(1)),
      [['0', 65536], ['65536', 65536], ['131072', 65536], ['196608', 65536], ['262144', 61088]]);
    await f.host.handle({ SaveCheckpoint: { checkpoint: lower } }, f.context);
    await f.host.handle({ TruncateSink: { next_ciphertext_offset: lower.next_ciphertext_offset } }, f.context);
    await start(lower);
    assert.deepEqual(resumes.map(({ checkpointRevision, nextCiphertextOffset, prefixSha256, transportSessionId }) =>
      [checkpointRevision, nextCiphertextOffset, prefixSha256, transportSessionId]),
    [[45, '330928', hash(330928), '22'], [44, '323232', hash(323232), '22']]);
    assert.equal(retained.length - f.buffers.get('sink').length, 7696);
  } finally { await f.host.close(); generated.dispose(); }
});

for (const failure of ['disconnect while reading', 'old journal on readback']) {
  test(`checkpoint reconciliation preserves retained ciphertext on ${failure}`, async () => {
    const f = protectedFixture();
    const retained = Buffer.from('abcd');
    const { device, recording, recording_generation, upload_session_uuid, owner_revision, transport_session_id, window_packets, data_payload_bytes } = f.request;
    const checkpoint = { device, recording, recording_generation, upload_session_uuid, owner_revision, transport_session_id, window_packets, data_payload_bytes,
      checkpoint_revision: 2, next_ciphertext_offset: '4', prefix_sha256: f.native.prefix_sha256 };
    const entry = { version: 1, scope: f.ports.persistence.namespace, sinkRegistrationId: 'sink', checkpoint,
      receiverCheckpoint: { ...f.native, revision: 2 } };
    f.setJournal(entry);
    f.buffers.set('sink', retained);
    const codec = f.core.codec;
    f.core.codec = (name, input) => {
      if (name !== 'acceptEncryptedUploadV2Opening') return codec(name, input);
      assert.equal(input.includeRejectedCheckpoint, true);
      return { resumeRejected: { revision: 1, next_ciphertext_offset: '2', highest_contiguous_sequence: 0,
        prefix_sha256: [...createHash('sha256').update('ab').digest()] } };
    };
    await f.host.handle({ LoadCheckpoint: {} }, f.context);
    const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
    const start = { StartTransfer: { request: f.request, checkpoint, authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } };
    if (failure === 'disconnect while reading') {
      const read = f.ports.files.read;
      f.ports.files.read = async (...args) => { const bytes = await read(...args); f.controller.abort(); return bytes; };
      await assert.rejects(f.host.handle(start, f.context), { code: 'stale_host_owner' });
    } else {
      const event = await f.host.handle(start, f.context);
      const lower = event.EncryptedUploadV2.ResumeReconciled.checkpoint;
      assert.equal(lower.next_ciphertext_offset, '2');
      f.ports.persistence.save = async () => {}; // The subsequent read still returns the old journal.
      await assert.rejects(f.host.handle({ SaveCheckpoint: { checkpoint: lower } }, f.context), { code: 'checkpoint_commit_mismatch' });
    }
    assert.deepEqual(await f.ports.persistence.load(), entry);
    assert.deepEqual(f.buffers.get('sink'), Buffer.from('abcd'));
    assert.equal(f.calls.some(call => call[0] === 'truncate' || call[0] === 'remove-checkpoint'), false);
    await f.host.close();
  });
}

for (const { name, interrupt, rejectedStatus, transportFailure, rollback, native, duplicate, successor, wifiFallback, roundTrip, proposal, deviceOffset, marked, lostStart, wait, width = 16, controlWindow } of [
  { name: 'lost whole-file START preserves the prior Wi-Fi bytes', proposal: 'zero', lostStart: true },
  { name: 'marked whole-file START requires both receipts', proposal: 'zero', marked: 'complete' },
  { name: 'a new owner advances past revision 2185 with revision 1', proposal: 'accepted', deviceOffset: 108, native: 'proposal' },
  { name: 'a matching BLE point keeps revision 2185 on the new owner', proposal: 'accepted', deviceOffset: 208, native: 'proposal' },
  { name: 'a strict device retains revision 2185 on the reconciled retry', proposal: 'older', deviceOffset: 108, native: 'proposal' },
  { name: 'foreign blob successes cannot open ordinary BLE', proposal: 'uncorrelated-auth' },
  { name: 'foreign blob successes cannot open marked BLE', proposal: 'uncorrelated-auth', marked: 'complete' },
  ...['complete', 'audio-only', 'rejected-receipt', 'wrong-session', 'lost-notification', 'no-terminal',
    'wrong-version', 'wrong-result', 'wrong-length', 'wrong-progress', 'wrong-profile', 'reserved', 'truncated'].map(marked => ({
    name: 'marked Wi-Fi to BLE confirmation ' + marked, proposal: 'accepted', marked,
  })),
  ...[16, 64].flatMap(width => ['accepted', 'older', 'same-offset', 'zero'].map(proposal => ({
    name: 'D' + width + ' Wi-Fi proposal ' + proposal, width, proposal, native: 'proposal',
  }))),
  ...['identical', 'bad-zero', 'initial', 'ahead', 'wrong-reason', 'wrong-transport', 'bad-hash', 'repeat',
    'lost', 'failed-readback', 'bad-source', 'not-replacement', 'stale-accept', 'before-first-window',
    'lost-first-ack', 'failed-first-save', 'opening-timeout', 'lost-offer-reply', 'damaged-offer'].map(proposal => ({
    name: 'Wi-Fi proposal retains source on ' + proposal, proposal,
  })),
  ...[16, 64].flatMap(width => [undefined, 'valid', 'zero'].map(rollback => ({
    name: 'D' + width + ' round trip via retained BLE window ' + (rollback ?? 'accepted'),
    width, roundTrip: true, successor: 'resume', rollback,
  }))),
  ...['missing-result', 'bad-wifi-tail', 'save-failure', 'retire-failure', 'stage-failure'].map(successor => ({
    name: 'round trip preserves data on ' + successor, width: 64, roundTrip: true, successor,
  })),
  ...['slow manifest', 'slow manifest on EOF resume', 'partial transfer idle', 'manifest deadline',
    'stalled manifest chunks', 'cancel during preparation'].map(wait => ({
      name: wait, wait, wifiFallback: wait === 'slow manifest' || wait === 'manifest deadline',
    })),
  ...[16, 64].map(width => ({
    name: 'D' + width + ' Wi-Fi fallback starts at zero then resumes the first durable BLE window',
    width, wifiFallback: true, interrupt: true,
  })),
  ...[16, 64].flatMap(width => ['resume', 'complete'].map(successor => ({
    name: 'D' + width + ' successor ' + successor, width, successor,
  }))),
  ...['not-replacement', 'device-rejected', 'bad-prefix', 'stale-accept', 'wrong-size', 'wrong-prefix',
    'missing-result', 'save-failure', 'stale-readback'].map(successor => ({
    name: 'preserve durable parent on successor ' + successor, width: 64, successor,
  })),
  { name: 'D64 successor reconciles an older durable checkpoint', width: 64, successor: 'resume', rollback: 'valid' },
  ...[16, 64].flatMap(width => ['end', 'full', 'changed', 'stale', 'writeFailure'].map(duplicate => ({
    name: 'D' + width + ' duplicate END ' + duplicate, width, duplicate,
  }))),
  { name: 'commit a durable append and independently check EOF from disk', native: 'fresh' },
  { name: 'verify the retained prefix natively before resuming a lost connection', interrupt: true, native: 'resume' },
  { name: 'verify a shorter native prefix before truncating on RESUME_REJECT', rollback: 'valid', native: 'rollback' },
  { name: 'keep the original file on a rejected native rollback proof', rollback: 'bad_digest', native: 'rollback' },
  { name: 'reject a short durable append before ACK', native: 'short' },
  { name: 'reject a malformed native digest before ACK', native: 'malformed' },
  { name: 'reject a different well-formed native digest before ACK', native: 'wrong' },
  { name: 'detect post-append file mutation through independent native EOF verification', native: 'corrupt' },
  { name: 'fall back to bounded JS reads with only a length port', native: 'length' },
  { name: 'complete a fresh transfer', interrupt: false },
  { name: 'complete the original file after recording and Find commands during an open data window', controlWindow: 'initial' },
  { name: 'D64 replays a verified window after concurrent recording and Find commands', width: 64, duplicate: 'full', controlWindow: 'replay' },
  { name: 'D64 resumes a durable window and completes with concurrent recording and Find commands', width: 64, successor: 'resume', controlWindow: 'resumed' },
  { name: 'resume at a verified older nonzero device checkpoint', rollback: 'valid' },
  { name: 'retain the journal on an incorrect older prefix digest', rollback: 'bad_digest' },
  { name: 'restart safely from a saved reconciled checkpoint after an interrupted truncate', rollback: 'interrupted' },
  { name: 'stop after a second older rejection', rollback: 'repeated' },
  { name: 'start only after verifying a device checkpoint at canonical zero', rollback: 'zero' },
  { name: 'resume the original upload at its durable offset after physical loss', interrupt: true },
  { name: 'retain the checkpoint when the device rejects the old authorization', interrupt: true, rejectedStatus: 13 },
  { name: 'report correlated expiry before opening the old transfer', interrupt: true, rejectedStatus: 6 },
  { name: 'ignore expiry-shaped GATT failure without a matching device RESULT', interrupt: true, rejectedStatus: 6, transportFailure: true },
]) test('generated Rust BLE transfer: ' + name, { timeout: 30000 }, async t => {
  const resumedAtEnd = wait === 'slow manifest on EOF resume';
  const lostOffer = proposal === 'lost-offer-reply' || proposal === 'damaged-offer';
  const completeCheckpoint = resumedAtEnd || successor === 'complete';
  const retryAtEnd = wait === 'manifest deadline' ? deferred() : undefined;
  let clockMs = 0;
  if (wait || proposal === 'opening-timeout' || proposal === 'uncorrelated-auth') {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(performance, 'now', () => clockMs);
  }
  const firstAck = deferred(), openWindow = deferred();
  let finishWindow, recorderActive = false;
  const { createGeneratedJsCore } = loadSource('core.ts');
  const { BotaJsHostExecutor } = loadSource('executor.ts');
  const core = createGeneratedJsCore();
  const metadata = core.codec('protocolMetadata', {});
  const vectors = JSON.parse(readFileSync(new URL('../../../../../protocol/vectors/encrypted-upload-v2.json', import.meta.url), 'utf8'));
  const vector = name => Buffer.from(vectors.cases.find(value => value.name === name).inputHex, 'hex');
  const ciphertext = vector('storage-partial-block'), manifest = vector('manifest-hpke');
  const digest = value => createHash('sha256').update(value).digest();
  const session = 18838586676582n;
  const capability = vector('capability'); capability.writeUInt32LE(successor || wifiFallback || proposal ? 895 : 383, 4);
  capability.writeUInt16LE(width, 14);
  capability.writeUInt16LE(width, 20);
  const request = { device: 'C8SU2XXWHI', recording: [...Buffer.from('00112233445566778899aabbccddeeff', 'hex')],
    recording_generation: 9, storage_format: 3, upload_session_uuid: [...Buffer.from('101112131415161718191a1b1c1d1e1f', 'hex')],
    owner_revision: 3, transport_session_id: session.toString(), material_id: 'material', sink_id: 'sink',
    selection: { policy: 'V2Required', profile: 'EncryptedUploadV2' }, capabilities: core.codec('decodeEncryptedUploadV2Capabilities', { bytes: [...capability] }),
    window_packets: width, data_payload_bytes: 216, ciphertext_length: '330', ciphertext_sha256: [...digest(ciphertext)] };
  const scope = 'account/project/user/production';
  const local = { scope, serialNumber: request.device, recording: { uuid: '00112233-4455-6677-8899-aabbccddeeff',
    generation: request.recording_generation, ciphertextLength: request.ciphertext_length, ciphertextSha256: digest(ciphertext).toString('hex') } };
  request.sink_id = core.codec('encryptedUploadV2LocalIdentity', local).sinkId;
  const sink = { id: successor === 'retire-failure' ? 'opaque-file-handle' : request.sink_id, kind: 'file', scope };
  const calls = [], saved = new Map(), listeners = new Map(), buffers = new Map([[sink.id, Buffer.alloc(0)]]);
  const wifiKey = 'encrypted-upload-v2/canonical-transfer/local-wifi';
  const admittedProgress = [];
  let retryFirstWindow = false;
  const { readTransferCheckpoint, bleSource, planBleCheckpoint } = loadSource('transferCheckpoint.ts');
  const readSaved = finish => readTransferCheckpoint({ codec: (name, value) =>
    name === 'encryptedUploadV2LocalIdentity' ? { journalKey: 'canonical-transfer', sinkId: request.sink_id } : core.codec(name, value) },
    ports.persistence, local, { signal: new AbortController().signal, operation: 'TransferRecording' }, finish);
  const transferListeners = [];
  let attempt = 0, contextState = 0, connectedGeneration = 1;
  let interruptedTruncate = false;
  // This is a simulated firmware producer. Production parses and frames only through Rust.
  const frame = (type, size) => { const value = Buffer.alloc(size); value[0] = type; value[1] = 2; value.writeBigUInt64LE(session, 4); return value; };
  const status = () => {
    const bytes = frame(2, 24);
    bytes[1] = marked === 'no-terminal' ? 8 : 9;
    if (marked === 'wrong-session') bytes[4] ^= 1;
    bytes.writeBigUInt64LE(BigInt(ciphertext.length), 12);
    bytes[20] = 100;
    bytes[21] = 3;
    if (marked === 'wrong-version') bytes[0] = 1;
    if (marked === 'wrong-result') bytes.writeUInt16LE(1, 2);
    if (marked === 'wrong-length') bytes[12] ^= 1;
    if (marked === 'wrong-progress') bytes[20] = 99;
    if (marked === 'wrong-profile') bytes[21] = 2;
    if (marked === 'reserved') bytes[22] = 1;
    if (marked === 'truncated') return bytes.subarray(0, 23);
    return bytes;
  };
  const notify = value => listeners.get(metadata.CHAR_RECORDING_TRANSFER_V2)(Uint8Array.from(value));
  const durableProgress = [];
  let lastEnd, originalAck, report;
  const streamWindow = (from, until, revision, firstSequence) => {
    let sequence = firstSequence - 1;
    const chunkSize = duplicate ? 320 / width : 216;
    for (let offset = from; offset < until; offset += chunkSize) {
      const chunk = ciphertext.subarray(offset, Math.min(offset + chunkSize, until)), data = frame(0x41, 28 + chunk.length);
      data.writeUInt32LE(++sequence, 12); data.writeBigUInt64LE(BigInt(offset), 16); data.writeUInt16LE(chunk.length, 24); chunk.copy(data, 28); notify(data);
    }
    const end = frame(0x42, 68); end.writeUInt32LE(revision, 12); end.writeUInt32LE(firstSequence, 16); end.writeUInt32LE(sequence, 20);
    end.writeBigUInt64LE(BigInt(until), 24); digest(ciphertext.subarray(0, until)).copy(end, 32); end.writeUInt32LE(revision, 64);
    lastEnd = end;
    if (controlWindow && !finishWindow && (controlWindow !== 'replay' || originalAck)) {
      finishWindow = () => notify(end);
      openWindow.resolve();
    } else notify(end);
  };
  const streamManifest = (firstChunkOnly = false) => {
    for (let offset = 0; offset < manifest.length; offset += 128) {
      const chunk = manifest.subarray(offset, offset + 128), data = frame(0x43, 52 + chunk.length);
      data.writeUInt16LE(manifest.length, 12); data.writeUInt16LE(offset, 14); data.writeUInt16LE(chunk.length, 16);
      digest(manifest).copy(data, 20); chunk.copy(data, 52); notify(data);
      if (firstChunkOnly) return;
    }
    if (marked) markerFrames(frame(0x4a, 12), markerDocs).forEach(notify);
    const eof = frame(0x44, 92);
    const finalSequence = completeCheckpoint || retryAtEnd ? 0 : duplicate ? width + Math.ceil(10 / (320 / width))
      : interrupt || (proposal && proposal !== 'older' && proposal !== 'zero' && !lostOffer) || (successor && !rollback) ? 1 : 2;
    eof.writeUInt32LE(finalSequence, 12); eof.writeUInt32LE(1, 16); eof.writeBigUInt64LE(330n, 20);
    digest(ciphertext).copy(eof, 28); digest(manifest).copy(eof, 60); notify(eof);
  };
  const document = (magic, size) => { const bytes = Buffer.alloc(size); bytes.write(magic); bytes.writeUInt16LE(1, 8); bytes.writeUInt16LE(size, 10); return bytes; };
  const ports = { platform: 'test', randomBytes: length => new Uint8Array(length).fill(1),
    persistence: { namespace: scope, async load(key) { return saved.get(key) ?? null; },
      async save(key, value) {
        if (key === wifiKey && successor === 'stage-failure') return;
        if (key === wifiKey && proposal === 'failed-readback' && value.bleProposal.accepted) return;
        if (key === 'encrypted-upload-v2/canonical-transfer') {
          if (deviceOffset) {
            assert.equal(saved.get(key).checkpoint.checkpoint_revision, 2185);
            assert.equal(value.checkpoint.checkpoint_revision, proposal === 'older' || deviceOffset === 208 ? 2186 : 2);
          }
          if (proposal === 'failed-first-save' && !retryFirstWindow) throw new Error('failed first window save');
          if (successor === 'save-failure') throw new Error('failed before commit');
          if (successor === 'stale-readback') return;
          if (successor) {
            assert.ok(calls.includes('resume_request'));
            assert.deepEqual(value.checkpoint.upload_session_uuid, request.upload_session_uuid);
            assert.equal(value.checkpoint.owner_revision, request.owner_revision);
            assert.equal(value.checkpoint.transport_session_id, request.transport_session_id);
          }
          calls.push('durable-checkpoint');
        }
        saved.set(key, value);
      }, async remove(key) {
        if (key === wifiKey && successor === 'retire-failure') return;
        saved.delete(key);
      } },
    files: { async open(id) { return { id, scope, kind: 'file' }; }, async flush() {},
      async truncate(handle, length) {
        if (successor) assert(calls.includes('durable-checkpoint'), 'no early truncation of a prior owner');
        if (roundTrip) assert(!saved.has(wifiKey), 'commit both journals before truncation');
        if (proposal === 'zero') {
          assert.equal(length, '0');
          assert(calls.includes('start'));
          assert(!saved.has(wifiKey));
        } else if (proposal && !retryFirstWindow) {
          const journal = saved.get(wifiKey);
          assert.equal(journal.bleProposal.accepted, true);
          assert.equal(journal.checkpoint.next_ciphertext_offset, length);
          assert.equal(saved.has('encrypted-upload-v2/canonical-transfer'), !!deviceOffset);
        }
        if (rollback && length === '108') {
          const entry = saved.get('encrypted-upload-v2/canonical-transfer');
          assert.equal(entry.checkpoint.next_ciphertext_offset, length);
          assert.equal(entry.receiverCheckpoint.next_ciphertext_offset, length);
          if (rollback === 'interrupted' && !interruptedTruncate) {
            interruptedTruncate = true;
            throw new Error('unavailable before sink truncate');
          }
        }
        buffers.set(handle.id, buffers.get(handle.id).subarray(0, Number(length)));
      },
      async metadata(handle) { return { durableUnits: buffers.get(handle.id).length.toString() }; },
      async append(handle, offset, bytes) { buffers.set(handle.id, Buffer.concat([buffers.get(handle.id).subarray(0, Number(offset)), Buffer.from(bytes)])); return { durableUnits: buffers.get(handle.id).length.toString() }; },
      async read(handle, offset, count) { return Uint8Array.from(buffers.get(handle.id).subarray(Number(offset), Number(offset) + count)); },
      async remove() { throw new Error('Physical/local deletion is outside this transfer test'); } },
    ble: { async subscribe(address, callback, _context, onError) {
        listeners.set(address.characteristicUuid, callback);
        if (address.characteristicUuid === metadata.CHAR_RECORDING_TRANSFER_V2) transferListeners.push({ callback, onError });
        return { async remove() { calls.push('unsubscribe'); listeners.delete(address.characteristicUuid); } };
      },
      async connect() {}, async disconnect() {}, async discoverServices() {},
      async read(address) {
        if (address.characteristicUuid === metadata.CHAR_SERIAL_NUMBER) return Buffer.from(request.device);
        if (address.characteristicUuid === metadata.CHAR_FIND_CAPABILITIES) return Uint8Array.of(2, 31, 30, 10, 1, 0, 0, 0);
        if (address.characteristicUuid === metadata.CHAR_TRANSFER_STATUS_V2) {
          calls.push('status-read');
          return status();
        }
        const payload = contextState === 1 ? Buffer.alloc(16, connectedGeneration) : contextState === 2 ? Buffer.alloc(116, 8) : Buffer.alloc(0);
        const bytes = Buffer.alloc(12 + payload.length); bytes[0] = 0x66; bytes[1] = 2; bytes[2] = contextState;
        bytes.writeUInt32LE(attempt, 4); bytes.writeUInt16LE(payload.length, 10); payload.copy(bytes, 12); return bytes; },
      async write(address, bytes) {
        if (address.characteristicUuid === metadata.CHAR_DEVICE_COMMAND) return;
        if (address.characteristicUuid === metadata.CHAR_RECORDING_CONTROL) {
          recorderActive = bytes[0] === 0x10;
          listeners.get(metadata.CHAR_RECORDING_STATUS)(Uint8Array.of(Number(recorderActive), 0, 0, 0, 0, 0)); return;
        }
        if (address.characteristicUuid === metadata.CHAR_FIND_GRANT) return;
        if (address.characteristicUuid === metadata.CHAR_FIND_CONTROL) {
          const status = new Uint8Array(24); status[0] = 2;
          if (recorderActive && bytes[1] === 1) { status[2] = 2; status[3] = 3; }
          else status[1] = Number(bytes[1] === 1);
          status.set(bytes.slice(4), 4);
          listeners.get(metadata.CHAR_FIND_STATUS)(status); return;
        }
        if (address.characteristicUuid === metadata.CHAR_UPLOAD_CONTEXT_V2) { attempt = Buffer.from(bytes).readUInt32LE(4); contextState = 1; return; }
        if (address.characteristicUuid === metadata.CHAR_TRANSFER_SIGNED_BLOB_V2) {
          if (bytes[0] === vector('ble-blob-commit')[0]) {
            const result = vector('ble-blob-result'); result[2] = bytes[2]; Buffer.from(bytes).copy(result, 4, 4, 8); result.writeUInt16LE(0, 8);
            if (bytes[2] === 3) contextState = 2; if (bytes[2] === 4) contextState = 3;
            const notifyBlob = value => listeners.get(metadata.CHAR_TRANSFER_SIGNED_BLOB_V2)(Uint8Array.from(value));
            if (proposal === 'uncorrelated-auth' && bytes[2] === (marked ? 5 : 1)) {
              const wrongKind = Buffer.from(result);
              wrongKind[2] = marked ? 1 : 5;
              notifyBlob(wrongKind);
              result[4] ^= 1;
              notifyBlob(result);
              firstAck.resolve();
              return;
            }
            if (bytes[2] === 1 && successor === 'device-rejected') result.writeUInt16LE(13, 8);
            if (bytes[2] === 6 && marked === 'rejected-receipt') result.writeUInt16LE(6, 8);
            if (bytes[2] === 1 && connectedGeneration === 2) {
              if (transportFailure) throw Object.assign(new Error('GATT write failed'), { code: 'protocol_rejected', protocolStatus: 6 });
              // Stale notifications cannot authorize either the resume or fallback.
              const foreign = Buffer.from(result);
              foreign.writeUInt16LE(6, 8);
              foreign.writeUInt32LE(foreign.readUInt32LE(4) + 1, 4);
              notifyBlob(foreign);
              result.writeUInt16LE(rejectedStatus ?? 0, 8);
            }
            calls.push('blob-result-' + bytes[2]);
            notifyBlob(result);
          }
          return;
        }
        const parsed = core.codec('decodeEncryptedUploadV2Transfer', { bytes: [...bytes] });
        calls.push(parsed.kind);
        if (marked && parsed.kind === 'confirm') {
          const listener = listeners.get(metadata.CHAR_TRANSFER_STATUS_V2);
          if (listener && !['lost-notification', 'no-terminal'].includes(marked)) setImmediate(() => {
            calls.push('status-notification');
            listener(status());
          });
        }
        if (parsed.kind === 'start') {
          if (proposal === 'zero') {
            assert.equal(parsed.nextCiphertextOffset, '0');
            assert.equal(parsed.checkpointRevision, 0);
            assert.deepEqual(saved.get(wifiKey).checkpoint, savedTransfer.checkpoint);
            assert.deepEqual(buffers.get(sink.id), ciphertext.subarray(0, 208));
            if (lostStart) throw new Error('START response lost');
          } else assert(!proposal);
          if (wifiFallback) {
            // A Wi-Fi readback is not a peer-acknowledged BLE window.
            assert.equal(parsed.checkpointRevision, 0);
            assert.equal(parsed.nextCiphertextOffset, '0');
            assert.deepEqual(Buffer.from(parsed.prefixSha256), digest(Buffer.alloc(0)));
            assert.equal(parsed.windowPackets, width);
            assert.deepEqual([...bytes.slice(12, 28)], request.upload_session_uuid);
            assert.deepEqual(saved.get(wifiKey), savedTransfer.journal);
            assert.deepEqual(buffers.get(sink.id), ciphertext.subarray(0, 208));
          }
          assert(!rollback || rollback === 'zero', 'a nonzero resume rejection cannot authorize START from zero');
          if (rollback === 'zero') {
            assert.equal(saved.get('encrypted-upload-v2/canonical-transfer').checkpoint.next_ciphertext_offset, '0');
            assert.equal(buffers.get(sink.id).length, 0);
          }
          const ack = vector('ble-start-ack'); ack.writeUInt16LE(width, 88); ack.writeUInt16LE(216, 90); notify(ack);
          const partial = interrupt || wait === 'partial transfer idle';
          streamWindow(0, duplicate ? 320 : partial ? 216 : ciphertext.length, 1, 1);
        }
        if (parsed.kind === 'resume_request') {
          if (proposal) {
            if (proposal === 'opening-timeout') { firstAck.resolve(); return; }
            if (retryFirstWindow && proposal === 'lost-first-ack') {
              if (parsed.nextCiphertextOffset === '270') {
                assert.equal(parsed.checkpointRevision, 2);
                const reject = frame(0x46, 60);
                reject.writeUInt16LE(15, 12);
                reject.writeUInt32LE(1, 16);
                reject.writeBigUInt64LE(208n, 20);
                digest(ciphertext.subarray(0, 208)).copy(reject, 28);
                notify(reject);
                return;
              }
              assert.equal(parsed.nextCiphertextOffset, '208');
              assert.equal(parsed.checkpointRevision, 1);
              const ack = Buffer.from(bytes); ack[0] = 0x45; notify(ack);
              streamWindow(208, ciphertext.length, 2, 1);
              return;
            }
            const first = retryFirstWindow || calls.filter(call => call === 'resume_request').length === 1;
            const offset = first || proposal === 'same-offset' ? 208 : 108;
            const revision = first && deviceOffset !== 208 ? 1 : 2185;
            const journal = saved.get(wifiKey);
            assert.equal(journal.bleProposal.accepted, false);
            assert.equal(journal.bleProposal.point.next_ciphertext_offset, String(offset));
            assert.equal(saved.has('encrypted-upload-v2/canonical-transfer'), !!deviceOffset);
            assert.deepEqual(buffers.get(sink.id), ciphertext.subarray(0, retryFirstWindow ? 270 : 208));
            assert.equal(parsed.nextCiphertextOffset, String(offset));
            assert.equal(parsed.checkpointRevision, revision);
            assert.deepEqual(Buffer.from(parsed.prefixSha256), digest(ciphertext.subarray(0, offset)));
            if (proposal === 'lost') throw new Error('lost before acceptance');
            if (lostOffer && calls.filter(call => call === 'resume_request').length === 2) throw new Error('lost second reply');
            if (proposal === 'repeat' || (first && (lostOffer || ['older', 'same-offset', 'identical', 'zero', 'bad-zero', 'initial',
              'ahead', 'wrong-reason', 'wrong-transport', 'bad-hash'].includes(proposal)))) {
              const reject = frame(0x46, 60);
              const position = ['identical', 'same-offset'].includes(proposal) ? 208 : proposal === 'ahead' ? 209
                : ['zero', 'bad-zero', 'initial'].includes(proposal) ? 0 : first ? 108 : 54;
              reject.writeUInt16LE(proposal === 'wrong-reason' ? 14 : 15, 12);
              reject.writeUInt32LE(['identical', 'initial'].includes(proposal) ? 1 : ['zero','bad-zero'].includes(proposal) ? 0 : first ? 2185 : 2184, 16);
              reject.writeBigUInt64LE(BigInt(position), 20);
              digest(ciphertext.subarray(0, position)).copy(reject, 28);
              if (proposal === 'wrong-transport') reject[4] ^= 1;
              if (proposal === 'bad-hash' || proposal === 'bad-zero') reject[28] ^= 1;
              notify(reject);
              return;
            }
            const ack = Buffer.from(bytes);
            ack[0] = 0x45;
            if (proposal === 'stale-accept') ack[48] ^= 1;
            notify(ack);
            if (proposal === 'before-first-window') notify(Buffer.from([0xff]));
            else if (!retryFirstWindow && ['failed-first-save', 'lost-first-ack'].includes(proposal)) streamWindow(offset, 270, 2, 1);
            else streamWindow(offset, ciphertext.length, revision + 1, 1);
            return;
          }
          if (roundTrip && !calls.includes('durable-checkpoint')) {
            assert.deepEqual(saved.get(wifiKey), savedTransfer.journal);
            assert.deepEqual(buffers.get(sink.id), ciphertext.subarray(0, 280));
            assert.equal(parsed.nextCiphertextOffset, '216');
          }
          assert.equal(Buffer.from(bytes).readBigUInt64LE(4), session);
          assert.deepEqual([...Buffer.from(bytes).subarray(12, 28)], request.upload_session_uuid);
          if (resumedAtEnd || retryAtEnd) {
            assert.equal(parsed.nextCiphertextOffset, String(ciphertext.length));
            assert.deepEqual(parsed.prefixSha256, [...digest(ciphertext)]);
            const ack = Buffer.from(bytes); ack[0] = 0x45; notify(ack);
            (retryAtEnd ?? firstAck).resolve();
            return;
          }
          if (successor && !rollback) {
            assert.deepEqual(saved.get('encrypted-upload-v2/canonical-transfer').checkpoint, prior);
            assert.equal(parsed.nextCiphertextOffset, prior.next_ciphertext_offset);
            assert.equal(parsed.checkpointRevision, prior.checkpoint_revision);
            assert.deepEqual(parsed.prefixSha256, prior.prefix_sha256);
            assert.equal(Buffer.from(bytes).readUInt16LE(92), width);
            if (successor === 'missing-result') throw new Error('disconnected before 0x45');
            const ack = Buffer.from(bytes); ack[0] = 0x45;
            if (successor === 'stale-accept') ack.writeBigUInt64LE(17n, 4);
            if (successor === 'wrong-size') ack.writeUInt16LE(16, 92);
            if (successor === 'wrong-prefix') ack[60] ^= 1;
            notify(ack);
            if (successor === 'complete') streamManifest();
            else streamWindow(216, ciphertext.length, 46, 1);
            return;
          }
          if (rollback) {
            const first = calls.filter(value => value === 'resume_request').length === 1;
            assert.equal(parsed.nextCiphertextOffset, first ? '216' : '108');
            assert.equal(parsed.checkpointRevision, first ? 45 : 44);
            assert.deepEqual(Buffer.from(parsed.prefixSha256), digest(ciphertext.subarray(0, first ? 216 : 108)));
            if (first || rollback === 'repeated') {
              const offset = rollback === 'zero' ? 0 : first ? 108 : 54;
              const rejected = frame(0x46, 60);
              rejected.writeUInt16LE(15, 12);
              rejected.writeUInt32LE(rollback === 'zero' ? 0 : first ? 44 : 43, 16);
              rejected.writeBigUInt64LE(BigInt(offset), 20);
              const hash = digest(ciphertext.subarray(0, offset));
              if (rollback === 'bad_digest') hash[0] ^= 1;
              hash.copy(rejected, 28);
              notify(rejected);
            } else {
              assert.deepEqual(buffers.get(sink.id), ciphertext.subarray(0, 108));
              if (rollback === 'valid') {
                assert.equal(transferListeners.length, 2);
                transferListeners[0].callback(Uint8Array.of(0xff));
                transferListeners[0].onError(new Error('late response from first opening'));
              }
              const ack = Buffer.from(bytes); ack[0] = 0x45; notify(ack);
              streamWindow(108, ciphertext.length, 45, 1);
            }
            return;
          }
          assert.equal(parsed.nextCiphertextOffset, '216');
          assert.equal(parsed.checkpointRevision, 1);
          const ack = Buffer.from(bytes); ack[0] = 0x45; notify(ack);
          streamWindow(216, ciphertext.length, 2, 1);
        }
        if (parsed.kind === 'window_ack') {
          assert(saved.has('encrypted-upload-v2/canonical-transfer')); assert.equal(parsed.missingSequences.length, 0);
          if (proposal === 'lost-first-ack' && !retryFirstWindow) throw new Error('lost first ACK');
          if (duplicate && parsed.checkpointRevision === 1) {
            if (!originalAck) {
              originalAck = Buffer.from(bytes);
              if (duplicate === 'changed') lastEnd[32] ^= 1;
              if (duplicate === 'stale') saved.get('encrypted-upload-v2/canonical-transfer').receiverCheckpoint.revision++;
              if (duplicate === 'full') streamWindow(0, 320, 1, 1);
              else notify(lastEnd);
            } else {
              assert.deepEqual(Buffer.from(bytes), originalAck);
              if (duplicate === 'writeFailure') throw new Error('link lost during duplicate ACK');
              streamWindow(320, ciphertext.length, 2, width + 1);
            }
            return;
          }
          if (wait || (interrupt && !calls.includes('resume_request'))) firstAck.resolve();
          else streamManifest();
        }
      },
    } };
  if (duplicate) ports.onBleWindowTimings = value => { report = value; };
  const documents = marked && markerFiles(ports.files, calls, marked);
  const proofs = [];
  if (native) {
    ports.files.metadata = async () => assert.fail('full metadata scan');
    ports.files.durableLength = async handle => String(buffers.get(handle.id).length);
    if (native !== 'length') {
      ports.files.read = async () => assert.fail('unexpected JS file read');
      ports.files.inspectPrefix = async (handle, prefix) => {
        const file = buffers.get(handle.id);
        proofs.push(['inspect', Number(prefix), file.length]);
        return { durableUnits: String(file.length), sha256: digest(file.subarray(0, Number(prefix))).toString('hex') };
      };
      ports.files.appendVerified = async (handle, offset, bytes) => {
        assert.equal(buffers.get(handle.id).length, Number(offset));
        await ports.files.append(handle, offset, bytes);
        const file = buffers.get(handle.id);
        proofs.push(['append', Number(offset), file.length]);
        const sha256 = digest(file).toString('hex');
        if (native === 'corrupt') file[0] ^= 1;
        return { durableUnits: native === 'short' ? '329' : String(file.length),
          sha256: native === 'malformed' ? 'invalid' : native === 'wrong' ? '00'.repeat(32) : sha256 };
      };
    }
  }
  const material = { async authorization() {
      const bytes = vector('authorization-development');
      // Simulated admission only. Firmware verifies signed replacement documents on real devices.
      if (wifiFallback || (successor && successor !== 'not-replacement') || (proposal && proposal !== 'not-replacement')) {
        bytes.writeUInt16LE(bytes.readUInt16LE(30) | 8, 30);
      }
      return marked ? Buffer.concat([bytes, Buffer.alloc(176, 4), markerDocument(0x1003, 280, 4)]) : Uint8Array.from(bytes);
    },
    async onDurableProgress(bytes, context) {
      assert(!context.signal.aborted);
      assert.equal(calls.at(-1), 'window_ack');
      assert.equal(saved.get('encrypted-upload-v2/canonical-transfer').checkpoint.next_ciphertext_offset, bytes);
      durableProgress.push(bytes);
    },
    async retainedAuthorizationExpired() { calls.push('expired-retained-authorization'); },
    uploadContext: { async challenge(_attempt, nonce) {
      assert.deepEqual(Buffer.from(nonce), Buffer.alloc(16, connectedGeneration));
      return Uint8Array.from(document('BOTACTXQ', 196)); }, async result() { return Uint8Array.from(document('BOTACTXR', 264)); } },
    async reconcileStaging(bytes) { assert.deepEqual(Buffer.from(bytes), manifest); calls.push('reconcile-manifest'); return true; },
    async stageCiphertext(handle) { assert.deepEqual(buffers.get(handle.id), ciphertext); calls.push('ciphertext-put'); },
    async submitManifest(bytes) { assert.deepEqual(Buffer.from(bytes), manifest); calls.push('manifest-submit'); },
    async finalize() { calls.push('finalize'); }, async completionReceipt() { calls.push('receipt'); return Uint8Array.from(vector('completion-receipt')); },
    async confirmed() { calls.push('confirmed'); }, async cancel() { calls.push('cancel'); } };
  if (marked) {
    material.submitMarkers = async handles => {
      assert.deepEqual(handles.map(({ handle }) => documents.get(handle.id)), markerDocs);
      calls.push('submit-markers');
    };
    material.completionReceipt = async () => {
      calls.push('receipt');
      const audio = vector('completion-receipt');
      return marked === 'audio-only' ? audio : Buffer.concat([audio, markerDocument(0x1002, 296, 5)]);
    };
  }
  const executor = new BotaJsHostExecutor(core, ports);
  const makeHost = (generation, priorCheckpoint) => new JsEncryptedUploadV2Host({ core, ports, request, sink, journalKey: 'canonical-transfer', material,
    priorCheckpoint, savedTransfer, expectedMarkersRequired: !!marked,
    onTransferProgress: (completed, total) => admittedProgress.push([completed, total]),
    isLinkRetired: () => connectedGeneration !== generation,
    peripheralId: 'physical', maximumWriteBytes: wifiFallback ? 509 : 244, gatt: (context, body) => executor.gatt(context, body),
    checkOwner(context) {
      executor.check(context);
      if (generation !== connectedGeneration) throw new Error('old physical connection');
    },
    onCleanupFailure: error => executor.markCleanupFailed(error),
  });
  let prior, savedTransfer;
  if (wifiFallback || proposal) {
    const prefix = ciphertext.subarray(0, 208);
    const checkpoint = { version: 1, upload_session_uuid: Array(16).fill(3), owner_revision: 2,
      recording_uuid: request.recording, recording_generation: request.recording_generation,
      ciphertext_length: request.ciphertext_length, ciphertext_sha256: request.ciphertext_sha256,
      manifest_sha256: Array(32).fill(7), next_ciphertext_offset: String(prefix.length), prefix_sha256: [...digest(prefix)] };
    const journal = { scope, sinkId: sink.id, checkpoint };
    saved.set(wifiKey, journal);
    buffers.set(sink.id, Buffer.from(prefix));
    savedTransfer = { transport: 'local_wifi', journal, checkpoint, native: null };
    material.transfer = { transport: 'ble', published: false, blePrefixResume: true,
      previousOwner: { sessionId: '03030303-0303-0303-0303-030303030303', ownerRevision: 2 } };
    if (proposal) material.transfer.wifiPrefixResume = true;
    if (deviceOffset) {
      const prefix = { next_ciphertext_offset: String(deviceOffset), prefix_sha256: [...digest(ciphertext.subarray(0, deviceOffset))] };
      saved.set('encrypted-upload-v2/canonical-transfer', { version: 1, scope, sinkRegistrationId: sink.id,
        checkpoint: { ...prefix, device: request.device, recording: request.recording, recording_generation: request.recording_generation,
          upload_session_uuid: Array(16).fill(2), owner_revision: 1, transport_session_id: '17', checkpoint_revision: 2185,
          window_packets: width, data_payload_bytes: 216 },
        receiverCheckpoint: { ...prefix, revision: 2185, highest_contiguous_sequence: 1 } });
      material.transfer.previousBleOwner = { sessionId: '02020202-0202-0202-0202-020202020202', ownerRevision: 1 };
      savedTransfer = await readSaved(true);
    }
    if (proposal === 'bad-source') buffers.get(sink.id)[0] ^= 1;
  }
  if (rollback || successor || resumedAtEnd) {
    const { device, recording, recording_generation, upload_session_uuid, owner_revision, transport_session_id, window_packets, data_payload_bytes } = request;
    prior = { device, recording, recording_generation, upload_session_uuid, owner_revision, transport_session_id, window_packets, data_payload_bytes,
      checkpoint_revision: 45, next_ciphertext_offset: '216', prefix_sha256: [...digest(ciphertext.subarray(0, 216))] };
    if (successor) {
      prior.upload_session_uuid = Array(16).fill(3);
      prior.owner_revision = roundTrip ? 1 : 2;
      prior.transport_session_id = '17';
    }
    if (completeCheckpoint) {
      prior.next_ciphertext_offset = String(ciphertext.length);
      prior.prefix_sha256 = [...digest(ciphertext)];
    }
    const journal = { version: 1, scope, sinkRegistrationId: request.sink_id,
      checkpoint: prior, receiverCheckpoint: { revision: 45, next_ciphertext_offset: prior.next_ciphertext_offset,
        prefix_sha256: prior.prefix_sha256, highest_contiguous_sequence: 16 } };
    saved.set('encrypted-upload-v2/canonical-transfer', journal);
    buffers.set(sink.id, Buffer.from(ciphertext.subarray(0, Number(prior.next_ciphertext_offset))));
    if (successor) {
      if (successor === 'bad-prefix') buffers.get(sink.id)[0] ^= 1;
      savedTransfer = { transport: 'ble', journal, checkpoint: prior,
        native: core.codec('nativeEncryptedUploadV2Checkpoint', { ...local, journal }) };
      material.transfer = { transport: 'ble', published: false, blePrefixResume: true,
        previousOwner: { sessionId: '03030303-0303-0303-0303-030303030303', ownerRevision: 2 } };
    }
  }
  if (roundTrip) {
    const prefix = Buffer.from(ciphertext.subarray(0, 280));
    const checkpoint = { version: 1, upload_session_uuid: Array(16).fill(4), owner_revision: 2,
      recording_uuid: request.recording, recording_generation: request.recording_generation,
      ciphertext_length: request.ciphertext_length, ciphertext_sha256: request.ciphertext_sha256,
      manifest_sha256: Array(32).fill(7), next_ciphertext_offset: '280', prefix_sha256: [...digest(prefix)] };
    saved.set(wifiKey, { scope, sinkId: sink.id, checkpoint });
    if (successor === 'bad-wifi-tail') prefix[279] ^= 1;
    buffers.set(sink.id, prefix);
    savedTransfer = await readSaved(false);
    const transfer = material.transfer;
    transfer.previousOwner = { sessionId: '04040404-0404-0404-0404-040404040404', ownerRevision: 2 };
    assert.throws(() => bleSource(savedTransfer, transfer), { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' });
    transfer.previousBleOwner = { sessionId: '03030303-0303-0303-0303-030303030303', ownerRevision: 1 };
    assert.equal(bleSource(savedTransfer, { ...transfer, blePrefixResume: false }), undefined);
    const source = bleSource(savedTransfer, transfer);
    const plan = planBleCheckpoint(source.native, transfer, {
      uploadSessionId: '10111213-1415-1617-1819-1a1b1c1d1e1f', ownerRevision: 3,
    }, request.transport_session_id);
    assert.equal(plan.nextCiphertextOffset, '216');
    assert.equal(plan.ownerRevision, 3);
    prior = source.checkpoint;
  }
  let host = makeHost(connectedGeneration, prior);
  executor.registerHandler('EncryptedUploadV2', (effect, context) => host.handle(effect, context));
  const connect = () => executor.run({ Connect: { device: request.device, candidate: {
    peripheral_id: 'physical', name: null, advertised_address: null, rssi: -64,
  } } }, { operation: 'Connect' });
  const sync = id => executor.run({ TransferEncryptedRecording: { request } }, { operation: 'TransferRecording', operationId: id,
    capabilities: ['Ble', 'Persistence', 'Progress', 'HostMaterial', 'RecordingSink', 'NetworkTransfer'] });
  if (interrupt) await connect();
  const retained = Buffer.from(buffers.get(sink.id));
  let operation = sync('canonical');
  if (controlWindow) {
    await openWindow.promise;
    const priorAckCount = controlWindow === 'replay' ? 1 : 0;
    assert.equal(calls.filter(call => call === 'window_ack').length, priorAckCount);
    if (controlWindow === 'resumed') assert.ok(calls.includes('resume_request'));
    const { JsDeviceControls } = loadSource('deviceControls.ts');
    const device = { id: 'physical', serialNumber: request.device, mtu: 247 };
    const connection = { device, generation: '1' };
    const controls = new JsDeviceControls({ ports, core, connection: () => connection, emit() {},
      gatt: (context, work) => executor.gatt(context, work) });
    const grant = Buffer.alloc(193); grant[0] = 4;
    const send = (name, args) => executor.duringFileTransfer('canonical', context => controls.execute(name, [device, ...args], context));
    const find = (action, requestId) => send('requestFindDevice', [{
      action, durationSeconds: action === 'start' ? 10 : 0, protocolVersion: 2,
      requestId: requestId.repeat(16), grantBlob: grant.toString('base64'),
    }]);
    const recordingGrant = Buffer.alloc(171).toString('base64');
    assert.equal((await find('start', '01')).active, true);
    assert.equal((await find('stop', '02')).active, false);
    assert.equal((await send('requestStartRecording', [recordingGrant])).success, true);
    const refused = await find('start', '03');
    assert.equal(refused.success, false); assert.equal(refused.reason, 'recording');
    assert.equal((await send('requestStopRecording', [recordingGrant])).success, true);
    assert.equal(calls.filter(call => call === 'window_ack').length, priorAckCount);
    assert.equal(calls.includes('abort'), false);
    await controls.close();
    finishWindow();
  }
  if (proposal === 'uncorrelated-auth') {
    await Promise.race([firstAck.promise, operation]);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(metadata.operationTimeoutMs);
    await assert.rejects(operation);
    assert.ok(!calls.some(item => ['start', 'resume_request', 'window_ack', 'confirm'].includes(item)));
    assert.deepEqual(buffers.get(sink.id), retained);
    assert.deepEqual(saved.get(wifiKey), savedTransfer.journal);
    assert.equal(listeners.size, 0);
    await executor.destroy();
    return;
  }
  if (marked) {
    const success = ['complete', 'lost-notification'].includes(marked);
    if (success) assert.ok((await operation).notifications.some(value => value.Completed));
    else await assert.rejects(operation);
    const expected = ['blob-result-5', 'resume_request', ...(proposal === 'zero' ? ['start'] : []), 'window_ack', 'manifest-submit', 'submit-markers', 'finalize', 'receipt'];
    if (marked !== 'audio-only') expected.push('blob-result-6');
    if (!['audio-only', 'rejected-receipt'].includes(marked)) {
      expected.push('confirm', ['lost-notification', 'no-terminal'].includes(marked) ? 'status-read' : 'status-notification');
    }
    if (success) expected.push('confirmed', ...markerDocs.map(() => 'marker-remove'));
    const observed = new Set([...expected, 'start', 'blob-result-6', 'confirm', 'confirmed', 'marker-remove', 'status-read', 'status-notification']);
    assert.deepEqual(calls.filter(value => observed.has(value)), expected);
    assert.equal(documents.size, success ? 0 : markerDocs.length);
    assert.equal(saved.has('encrypted-upload-v2/canonical-transfer'), !success);
    assert.deepEqual(buffers.get(sink.id), ciphertext);
    assert.equal(listeners.size, 0);
    await executor.destroy();
    return;
  }
  if (wait) {
    let finished = false;
    const observed = operation.then(() => { finished = true; }, () => { finished = true; });
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const advance = async ms => {
      clockMs += ms;
      t.mock.timers.tick(ms);
      await settle();
    };
    await Promise.race([firstAck.promise, operation]);
    await settle();
    const incomplete = wait === 'partial transfer idle';
    const key = 'encrypted-upload-v2/canonical-transfer';
    const expected = incomplete ? ciphertext.subarray(0, 216) : ciphertext;
    assert.equal(saved.get(key).checkpoint.next_ciphertext_offset, String(expected.length));
    if (wait === 'slow manifest' || resumedAtEnd) {
      // The device needed 55.419 seconds to prepare the manifest on a 30 MB capture.
      await advance(55_419);
      assert.equal(finished, false);
      streamManifest();
    } else {
      if (wait === 'stalled manifest chunks') {
        await advance(55_419);
        assert.equal(finished, false);
        streamManifest(true);
        await settle();
      }
      if (wait === 'cancel during preparation') {
        await advance(1_000);
        await executor.cancel('canonical');
        await assert.rejects(operation, error => ['cancelled', 'operation_cancelled'].includes(error.code));
      } else {
        if (retryAtEnd) {
          await advance(60_000);
          assert.equal(finished, false);
          notify(lastEnd);
          await settle();
          assert.equal(calls.filter(call => call === 'window_ack').length, 2);
        }
        // The duplicate final ACK cannot extend the absolute 90-second budget.
        await advance(29_999);
        assert.equal(finished, false);
        await advance(1);
        assert.equal(finished, true);
        await assert.rejects(operation, { code: 'timeout', retryable: true });
      }
      await observed;
      assert.ok(!calls.some(call => ['ciphertext-put', 'receipt', 'confirm'].includes(call)));
      assert.equal(saved.get(key).checkpoint.next_ciphertext_offset, String(expected.length));
      assert.deepEqual(buffers.get(sink.id), expected);
      assert.equal(listeners.size, 0);
      if (retryAtEnd) {
        // Use the journal from this exact timeout. No new audio or START is needed.
        const journal = saved.get(key);
        savedTransfer = { transport: 'ble', journal, checkpoint: journal.checkpoint,
          native: core.codec('nativeEncryptedUploadV2Checkpoint', { ...local, journal }) };
        host = makeHost(connectedGeneration, journal.checkpoint);
        const next = sync('retry-after-manifest-timeout');
        await Promise.race([retryAtEnd.promise, next]);
        await settle();
        await advance(55_419);
        streamManifest();
        assert.ok((await next).notifications.some(value => value.Completed));
        assert.deepEqual(calls.filter(value => ['start', 'resume_request', 'window_ack', 'receipt', 'confirm', 'confirmed'].includes(value)),
          ['start', 'window_ack', 'window_ack', 'resume_request', 'receipt', 'confirm', 'confirmed']);
        assert.equal(saved.has(key) || saved.has(wifiKey), false);
        assert.equal(listeners.size, 0);
      }
      await executor.destroy();
      return;
    }
  }
  if (proposal === 'opening-timeout') {
    let ended = false;
    const observed = operation.catch(() => { ended = true; });
    await Promise.race([firstAck.promise, observed]);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(89_999);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ended, false);
    t.mock.timers.tick(1);
    await observed;
  }
  if (lostOffer) {
    await assert.rejects(operation);
    savedTransfer = await readSaved(true);
    const pending = savedTransfer.journal.bleProposal;
    assert.equal(pending.accepted, false);
    assert.equal(pending.point.next_ciphertext_offset, '108');
    assert.equal(savedTransfer.checkpoint.next_ciphertext_offset, '208');
    assert.deepEqual(buffers.get(sink.id), retained);
    if (proposal === 'damaged-offer') pending.point.prefix_sha256[0] ^= 1;
    host = makeHost(connectedGeneration, null);
    const retry = sync('resume-pending-offer');
    if (proposal === 'damaged-offer') {
      await assert.rejects(retry);
      assert.equal(calls.filter(c => c === 'resume_request').length, 2);
      assert.deepEqual(buffers.get(sink.id), retained);
    } else {
      assert.ok((await retry).notifications.some(value => value.Completed));
      assert.equal(calls.filter(c => c === 'resume_request').length, 3);
      assert.deepEqual(admittedProgress, [['108', '330']]);
      assert.deepEqual(buffers.get(sink.id), ciphertext);
    }
    assert.equal(calls.includes('start'), false);
    await executor.destroy();
    return;
  }
  if (['failed-first-save', 'lost-first-ack'].includes(proposal)) {
    await assert.rejects(operation);
    assert.deepEqual(buffers.get(sink.id), ciphertext.subarray(0, 270));
    assert.deepEqual(durableProgress, []);
    savedTransfer = await readSaved(true);
    const savedWindow = proposal === 'lost-first-ack';
    assert.equal(savedTransfer.transport, savedWindow ? 'ble' : 'local_wifi');
    assert.equal(savedTransfer.checkpoint.next_ciphertext_offset, savedWindow ? '270' : '208');
    retryFirstWindow = true;
    host = makeHost(connectedGeneration, savedWindow ? savedTransfer.checkpoint : null);
    const result = await sync('retry-first-window');
    assert.ok(result.notifications.some(value => value.Completed));
    assert.equal(calls.includes('start'), false);
    assert.deepEqual(durableProgress, ['330']);
    assert.deepEqual(buffers.get(sink.id), ciphertext);
    await executor.destroy();
    return;
  }
  if (lostStart) {
    await assert.rejects(operation);
    assert.deepEqual(saved.get(wifiKey).checkpoint, savedTransfer.checkpoint);
    assert.deepEqual(buffers.get(sink.id), retained);
    assert.deepEqual(calls.filter(c => c === 'resume_request' || c === 'start'), ['resume_request', 'start']);
    assert(!calls.includes('confirm'));
    await executor.destroy();
    return;
  }
  if (proposal && !['accepted', 'older', 'same-offset', 'zero'].includes(proposal)) {
    await assert.rejects(operation);
    const recovered = await readSaved(false);
    assert.deepEqual(recovered.checkpoint, savedTransfer.checkpoint);
    assert.deepEqual(buffers.get(sink.id), retained);
    assert(!calls.some(value => ['start', 'window_ack', 'durable-checkpoint', 'confirm'].includes(value)));
    assert.equal(calls.filter(value => value === 'resume_request').length, ['not-replacement', 'bad-source'].includes(proposal)
      ? 0 : proposal === 'repeat' ? 2 : 1);
    if (proposal === 'before-first-window') assert.equal(recovered.journal.bleProposal.accepted, true);
    if (recovered.journal.bleProposal) {
      assert.throws(() => bleSource(recovered, { ...material.transfer, wifiPrefixResume: false }), { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' });
    }
    await executor.destroy();
    return;
  }
  if (successor === 'retire-failure') {
    await assert.rejects(operation);
    assert.deepEqual(buffers.get(sink.id), retained);
    assert(!calls.some(value => ['start', 'window_ack', 'confirm'].includes(value)));
    const staged = saved.get(wifiKey);
    saved.set(wifiKey, savedTransfer.journal);
    await assert.rejects(readSaved(true), { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' });
    saved.set(wifiKey, staged);
    assert.equal((await readSaved(false)).transport, 'ble');
    assert(saved.has(wifiKey));
    ports.persistence.remove = async key => saved.delete(key);
    assert.equal((await readSaved(true)).checkpoint.owner_revision, 3);
    assert(!saved.has(wifiKey));
    await executor.destroy();
    return;
  }
  if (successor && !['resume', 'complete'].includes(successor)) {
    await assert.rejects(operation);
    if (roundTrip) {
      const recovered = await readSaved(true);
      assert.deepEqual(recovered.checkpoint, savedTransfer.checkpoint);
      assert.deepEqual(recovered.priorBle.checkpoint, prior);
    }
    assert.deepEqual(saved.get('encrypted-upload-v2/canonical-transfer').checkpoint, prior);
    assert.deepEqual(buffers.get(sink.id), retained);
    assert.equal(calls.includes('resume_request'), !['not-replacement', 'device-rejected', 'bad-prefix', 'bad-wifi-tail'].includes(successor));
    assert(!calls.some(value => ['start', 'durable-checkpoint', 'window_ack', 'confirm'].includes(value)));
    assert.deepEqual(durableProgress, []);
    await executor.destroy();
    return;
  }
  if (interrupt) {
    await firstAck.promise;
    connectedGeneration++;
    const stopped = assert.rejects(operation, { code: 'connection_failed' });
    await executor.peripheralDisconnected('physical');
    await stopped;
    const savedCheckpoint = saved.get('encrypted-upload-v2/canonical-transfer').checkpoint;
    assert.equal(savedCheckpoint.next_ciphertext_offset, '216');
    if (wifiFallback) {
      assert.equal(saved.has(wifiKey), false);
      assert.equal(savedCheckpoint.owner_revision, request.owner_revision);
      assert.deepEqual(savedCheckpoint.upload_session_uuid, request.upload_session_uuid);
      const journal = saved.get('encrypted-upload-v2/canonical-transfer');
      savedTransfer = { transport: 'ble', journal, checkpoint: savedCheckpoint,
        native: core.codec('nativeEncryptedUploadV2Checkpoint', { ...local, journal }) };
    }
    assert.deepEqual(buffers.get(sink.id), ciphertext.subarray(0, 216));
    assert.equal(listeners.size, 0);
    assert.equal(calls.includes('abort'), false);
    await connect();
    host = makeHost(connectedGeneration, savedCheckpoint);
    const restart = calls.length;
    operation = sync('retry-with-same-cloud-session');
    if (rejectedStatus !== undefined) {
      await assert.rejects(operation, { code: 'protocol_rejected', protocolStatus: rejectedStatus });
      const retryCalls = calls.slice(restart);
      assert.deepEqual(retryCalls.filter(value => value.startsWith('blob-result-')), transportFailure
        ? ['blob-result-3', 'blob-result-4'] : ['blob-result-3', 'blob-result-4', 'blob-result-1']);
      assert.equal(retryCalls.includes('start') || retryCalls.includes('resume_request'), false);
      assert.equal(retryCalls.includes('expired-retained-authorization'), rejectedStatus === 6 && !transportFailure);
      assert.deepEqual(saved.get('encrypted-upload-v2/canonical-transfer').checkpoint, savedCheckpoint);
      assert.deepEqual(buffers.get(sink.id), ciphertext.subarray(0, 216));
      assert.equal(listeners.size, 0);
      await executor.destroy();
      return;
    }
  }
  if (['changed', 'stale', 'writeFailure'].includes(duplicate)) {
    await assert.rejects(operation);
    assert.equal(calls.filter(c => c === 'window_ack').length, duplicate === 'writeFailure' ? 2 : 1);
    assert.equal(calls.filter(c => c === 'durable-checkpoint').length, 1);
    assert.equal(saved.get('encrypted-upload-v2/canonical-transfer').checkpoint.next_ciphertext_offset, '320');
    assert.deepEqual(buffers.get(sink.id), ciphertext.subarray(0, 320));
    assert(!calls.includes('confirm'));
    await executor.destroy();
    return;
  }
  if (['short', 'malformed', 'wrong', 'corrupt'].includes(native)) {
    await assert.rejects(operation);
    assert.equal(calls.includes('window_ack'), native === 'corrupt');
    assert.equal(calls.includes('ciphertext-put'), false);
    assert.equal(calls.includes('confirm'), false);
    assert.equal(proofs.some(([step, prefix]) => step === 'inspect' && prefix === 330), native === 'corrupt');
    await executor.destroy();
    return;
  }
  if (rollback === 'interrupted') {
    await assert.rejects(operation);
    assert(interruptedTruncate);
    assert.deepEqual(buffers.get(sink.id), ciphertext.subarray(0, 216));
    const entry = saved.get('encrypted-upload-v2/canonical-transfer');
    assert.equal(entry.checkpoint.next_ciphertext_offset, '108');
    const checkpoint = core.codec('nativeEncryptedUploadV2Checkpoint', { ...local, journal: entry });
    assert.equal(checkpoint.nextCiphertextOffset, '108');
    host = makeHost(connectedGeneration, entry.checkpoint);
    operation = sync('restart-from-lower-durable-offset');
  }
  if (rollback === 'bad_digest' || rollback === 'repeated') {
    await assert.rejects(operation);
    const offset = rollback === 'bad_digest' ? 216 : 108;
    assert.equal(saved.get('encrypted-upload-v2/canonical-transfer').checkpoint.next_ciphertext_offset, String(offset));
    assert.deepEqual(buffers.get(sink.id), ciphertext.subarray(0, offset));
    assert.equal(calls.filter(value => value === 'resume_request').length, rollback === 'bad_digest' ? 1 : 2);
    assert(!calls.includes('start'));
    await executor.destroy();
    return;
  }
  const result = await operation;
  assert.ok(result.notifications.some(value => value.Completed));
  if (wifiFallback) {
    assert.deepEqual(calls.filter(value => ['start', 'resume_request'].includes(value)),
      interrupt ? ['start', 'resume_request'] : ['start']);
    assert.equal(saved.has(wifiKey), false);
    assert.equal(saved.has('encrypted-upload-v2/canonical-transfer'), false);
  }
  if (native === 'fresh') assert.deepEqual(proofs, [['inspect', 0, 0], ['append', 0, 330], ['inspect', 330, 330]]);
  if (native === 'resume') assert.deepEqual(proofs, [
    ['inspect', 0, 0], ['append', 0, 216], ['inspect', 216, 216], ['append', 216, 330], ['inspect', 330, 330],
  ]);
  if (native === 'rollback') assert.deepEqual(proofs, [
    ['inspect', 216, 216], ['inspect', 108, 216], ['inspect', 108, 108], ['append', 108, 330], ['inspect', 330, 330],
  ]);
  if (proposal === 'zero') {
    assert.deepEqual(calls.filter(c => c === 'resume_request' || c === 'start'), ['resume_request', 'start']);
    assert.deepEqual(proofs.filter(row => row[0] === 'append'), [['append', 0, 330]]);
    assert.equal(saved.has(wifiKey) || saved.has('encrypted-upload-v2/canonical-transfer'), false);
  } else if (proposal) {
    assert.deepEqual(admittedProgress, [[proposal === 'older' ? '108' : '208', '330']]);
    assert.equal(saved.has(wifiKey) || saved.has('encrypted-upload-v2/canonical-transfer'), false);
    assert.equal(calls.includes('start'), false);
    assert.deepEqual(proofs.filter(row => row[0] === 'append'), [['append', proposal === 'older' ? 108 : 208, 330]]);
  }
  const opening = interrupt || rollback || successor || resumedAtEnd || proposal ? 'resume_request' : 'start';
  const beforeOpening = calls.slice(0, calls.indexOf(opening));
  assert.deepEqual(beforeOpening.filter(call => call.startsWith('blob-result-')).slice(-3),
    ['blob-result-3', 'blob-result-4', 'blob-result-1']);
  assert.equal(calls.includes('expired-retained-authorization'), false);
  const resumedOpening = rollback === 'zero' ? 'start' : 'resume_request';
  const expected = [
    ...(proposal === 'zero' ? ['resume_request', 'start'] : proposal ? Array(proposal === 'accepted' ? 1 : 2).fill('resume_request') : []),
    ...(successor && !rollback ? ['resume_request', 'durable-checkpoint'] : []),
    ...(rollback ? ['resume_request', 'durable-checkpoint', resumedOpening] : []),
    ...(interrupt ? ['durable-checkpoint', 'window_ack', 'resume_request'] : []),
    ...(duplicate ? ['durable-checkpoint', 'window_ack', 'window_ack'] : []),
    ...(completeCheckpoint ? [] : ['durable-checkpoint', 'window_ack']),
    'reconcile-manifest', 'ciphertext-put', 'manifest-submit', 'finalize', 'receipt', 'confirm', 'confirmed',
  ];
  assert.deepEqual(calls.filter(value => expected.includes(value)), expected);
  // Interrupted writes retire their GATT generation before the write callback.
  // Neither these nor a duplicate ACK can renew a lease.
  assert.deepEqual(durableProgress, completeCheckpoint ? [] : duplicate ? ['320', '330'] : ['330']);
  if (successor) assert.equal(calls.includes('start'), rollback === 'zero');
  if (roundTrip) assert.equal(saved.has(wifiKey), false);
  if (duplicate) {
    assert.equal(report.replayedAcks, 1);
    assert.deepEqual(report.rows.map(row => row[1]), [width, Math.ceil(10 / (320 / width))]);
  }
  assert.equal(calls.includes('abort'), false);
  assert.equal(calls.includes('cancel'), Boolean(interrupt || rollback === 'interrupted'));
  assert.equal(listeners.size, 0);
  await executor.destroy();
});

for (const origin of ['local_wifi', 'ble']) for (const fault of ['lost start', 'failed retirement', 'none']) test(`${origin} to new BLE owner waits for accepted START before replacing the file (${fault})`, async () => {
  const f = protectedFixture({ restartFrom: origin });
  const write = f.ports.ble.write;
  f.ports.ble.write = async (...args) => {
    if (args[1][0] === 20) {
      assert.deepEqual(f.buffers.get('sink'), Buffer.from('old'));
      assert.ok(await f.ports.persistence.load());
      if (fault === 'lost start') throw new Error('lost start');
    }
    return write(...args);
  };
  if (fault === 'failed retirement') f.ports.persistence.remove = async () => {};
  try {
    await f.host.handle({ LoadCheckpoint: {} }, f.context);
    await f.host.handle({ TruncateSink: { next_ciphertext_offset: '0' } }, f.context);
    const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
    const opening = f.host.handle({ StartTransfer: { request: f.request, checkpoint: null,
      authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } }, f.context);
    if (fault !== 'none') {
      await assert.rejects(opening);
      assert.ok(await f.ports.persistence.load());
      assert.deepEqual(f.buffers.get('sink'), Buffer.from('old'));
      assert.ok(!f.calls.some(([kind]) => kind === 'truncate' || kind === 'append'));
    } else {
      await opening;
      assert.deepEqual(await f.completed.promise, f.evidence);
      await f.settled();
      assert.deepEqual(f.buffers.get('sink'), Buffer.from('abcd'));
      const order = f.calls.map(([kind]) => kind);
      assert.ok(order.indexOf('remove-checkpoint') > 0 && order.indexOf('truncate') > order.indexOf('remove-checkpoint'));
    }
  } finally { await f.host.close(); }
});

test('LIST allows a bounded grace period only for Rust-admitted entries, without reissuing LIST', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  for (const mode of ['late-end', 'empty', 'silent', 'stalled', 'limit', 'cancel']) {
    const f = catalogFixture();
    let writes = 0;
    const entry = () => f.listeners.get('list')(Uint8Array.of(2));
    f.ble.write = async () => {
      writes++;
      if (mode === 'empty') f.listeners.get('list')(new Uint8Array());
      else if (mode !== 'silent') entry();
    };
    const result = f.reader.read(f.context, '42');
    void result.catch(() => {});
    await tick();
    t.mock.timers.tick(2500);
    await tick();
    if (mode === 'empty' || mode === 'silent') {
      assert.equal(f.listeners.size, 0);
      await assert.rejects(result, { code: 'operation_timeout' });
    } else {
      assert.equal(f.listeners.size, 2);
      if (mode === 'late-end') {
        f.listeners.get('list')(Uint8Array.of(7));
        assert.equal(await result, f.catalog);
      } else if (mode === 'cancel') {
        f.controller.abort();
        await assert.rejects(result, { code: 'operation_cancelled' });
      } else {
        if (mode === 'limit') entry();
        t.mock.timers.tick(499);
        await tick();
        assert.equal(f.listeners.size, 2);
        if (mode === 'limit') entry();
        t.mock.timers.tick(1);
        await assert.rejects(result, { code: 'operation_timeout' });
      }
    }
    assert.equal(writes, 1);
    assert.equal(f.listeners.size, 0);
  }
});

test('LIST accepts the 30 MB board’s late first entry and completes without resending', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = catalogFixture();
  let writes = 0;
  f.ble.write = async () => { writes++; };
  const result = f.reader.read(f.context, '42');
  void result.catch(() => {});
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(1650);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.listeners.size, 2);
  f.listeners.get('list')(Uint8Array.of(2));
  t.mock.timers.tick(350);
  await new Promise(resolve => setImmediate(resolve));
  f.listeners.get('list')(Uint8Array.of(7));
  assert.equal(await result, f.catalog);
  assert.equal(writes, 1);
  assert.equal(f.listeners.size, 0);
});

test('upload context waits on the native BLE clock while a transfer is leased', async () => {
  const f = protectedFixture();
  let reads = 0, waits = 0;
  const core = { codec(name, input) {
    if (name === 'acceptUploadContextSnapshot' && reads++ === 0) return null;
    const value = f.core.codec(name, input);
    return name === 'protocolMetadata' ? { ...value, contextPollIntervalMs: 120 } : value;
  } };
  const exchanger = new JsUploadContextExchange({ core, ports: {
    ble: f.ports.ble, randomBytes: f.ports.randomBytes,
    lifecycle: { async waitForBlePoll(ms, signal) { assert.equal(ms, 120); assert(!signal.aborted); waits++; } },
  }, peripheralId: 'physical', maximumWriteBytes: 244, maximumSignedBlobBytes: 1024,
    gatt: (_context, body) => body(), checkOwner() {} });
  await exchanger.refresh(f.material.uploadContext, f.context);
  assert.equal(waits, 1);
  await exchanger.close();
  await f.host.close();
});

test('binary ingress consumes DATA exactly once, preserves END and waits for durable ACK', async () => {
  const f = protectedFixture({ blockSave: true });
  const seen = [];
  f.core.tryReceiveData = (id, frame) => {
    assert.equal(id, 1);
    seen.push(frame[0]);
    return frame[0] === 1 ? 'None' : null;
  };
  const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
  await f.host.handle({ StartTransfer: { request: f.request, checkpoint: null,
    authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } }, f.context);
  await f.saved.promise;
  assert.deepEqual(seen, [1, 2]);
  assert.equal(f.calls.some(c => c[0] === 'write' && c[2][0] === 42), false);
  for (const codec of ['decodeEncryptedUploadV2Transfer', 'receiveEncryptedUploadV2Receiver']) {
    const frames = f.calls.filter(c => c[0] === 'codec' && c[1] === codec).map(c => c[2].bytes[0]);
    assert.deepEqual(frames, [2]);
  }
  f.saveRelease.resolve();
  assert.deepEqual(await f.completed.promise, f.evidence);
  await f.settled();
  assert.equal(f.calls.filter(c => c[0] === 'write' && c[2][0] === 42).length, 1);
  await f.host.close();
});

test('binary ingress never retries rejected DATA through JSON or acknowledges the window', async () => {
  const f = protectedFixture();
  let rejected;
  f.core.tryReceiveData = (_id, frame) => {
    assert.equal(frame[0], 1);
    rejected = frame;
    throw new Error('invalid DATA');
  };
  const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
  await f.host.handle({ StartTransfer: { request: f.request, checkpoint: null,
    authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } }, f.context);
  assert.ok((await f.completed.promise).EncryptedUploadV2.Failed);
  assert.ok(rejected.every(byte => byte === 0));
  assert.equal(f.calls.some(c => c[0] === 'codec' &&
    ['decodeEncryptedUploadV2Transfer', 'receiveEncryptedUploadV2Receiver'].includes(c[1])), false);
  assert.equal(f.calls.some(c => c[0] === 'write' && c[2][0] === 42), false);
  await f.host.close();
});

for (const corrupted of [false, true]) {
  test('binary window commits exactly once and ' + (corrupted ? 'rejects stale readback' : 'waits for real readback before ACK'), async () => {
    const f = protectedFixture({ blockSave: true });
    const buf = Uint8Array.from(Buffer.from('abcd'));
    const traces = [];
    f.ports.onBleWindowTimings = (report) => { traces.push(report); throw Error('observer'); };
    f.core.receiveWindow = (_id, frame) => {
      assert.equal(frame[0], 2);
      return { action: { AppendCiphertext: { request_id: '2', offset: '0' } }, ciphertext: buf };
    };
    const validations = [];
    f.core.validateWindow = (request, effect) => {
      assert.deepEqual(request, f.request);
      validations.push(Object.keys(effect)[0]);
      return structuredClone(Object.values(effect)[0].checkpoint);
    };
    let commits = 0;
    f.ports.persistence.saveAndReadBack = async (key, journal) => {
      commits++;
      await f.ports.persistence.save(key, journal);
      const actual = await f.ports.persistence.load(key);
      return corrupted ? { ...actual, receiverCheckpoint: { ...actual.receiverCheckpoint, revision: 33 } } : actual;
    };
    const prepared = await f.host.handle({ PrepareSession: { material_id: 'material' } }, f.context);
    await f.host.handle({ StartTransfer: { request: f.request, checkpoint: null,
      authorization_sha256: prepared.EncryptedUploadV2.SessionPrepared.authorization_sha256 } }, f.context);
    await f.saved.promise;
    const acks = () => f.calls.filter(c => c[0] === 'write' && c[2][0] === 42).length;
    assert.equal(acks(), 0);
    const pending = f.settled();
    f.saveRelease.resolve();
    if (corrupted) {
      await assert.rejects(pending, {code:'checkpoint_commit_mismatch'});
      assert.equal(acks(), 0);
    } else {
      await pending;
      assert.deepEqual(await f.completed.promise, f.evidence);
      assert.equal(acks(), 1);
      assert.equal(traces.length, 1);
      const trace = traces[0];
      assert.ok(trace.rows[0].every(Number.isFinite));
      assert.equal(trace.rows[0].length, trace.columns.length);
      assert.equal(trace.ciphertextBytes, 4);
      for (const key of ['saveEffectEntered', 'storeRequested', 'storeResolved', 'ackEffectEntered']) {
        assert.ok(trace.rows[0][trace.columns.indexOf(key)] >= 0);
      }
    }
    assert.equal(commits, 1);
    assert.deepEqual(validations, corrupted ? ['SaveCheckpoint'] : ['SaveCheckpoint', 'AcknowledgeWindow']);
    assert.equal(f.calls.filter(c => c[1] === 'normalizeEncryptedUploadV2Checkpoint').length, 0);
    assert.ok(buf.every(x => x === 0));
    await f.host.close();
  });
}

test('typed window validation agrees with Rust identity and normalization for save and ACK', () => {
  const core = loadSource('core.ts').createGeneratedJsCore();
  try {
    const vectors = JSON.parse(readFileSync(new URL('../../../../../protocol/vectors/encrypted-upload-v2.json', import.meta.url), 'utf8'));
    const capability = Buffer.from(vectors.cases.find(v => v.name === 'capability').inputHex, 'hex');
    capability.writeUInt32LE(383, 4);
    const request = { device: 'C8SU2XXWHI', recording: Array(16).fill(2), recording_generation: 9,
      storage_format: 3, upload_session_uuid: Array(16).fill(3), owner_revision: 3,
      transport_session_id: '18446744073709551111', material_id: 'material', sink_id: 'sink',
      selection: { policy: 'V2Required', profile: 'EncryptedUploadV2' },
      capabilities: core.codec('decodeEncryptedUploadV2Capabilities', { bytes: [...capability] }),
      window_packets: 16, data_payload_bytes: 216, ciphertext_length: '330', ciphertext_sha256: Array(32).fill(6) };
    const { device, recording, recording_generation, upload_session_uuid, owner_revision, transport_session_id,
      window_packets, data_payload_bytes } = request;
    const checkpoint = { device, recording, recording_generation, upload_session_uuid, owner_revision,
      transport_session_id, window_packets, data_payload_bytes, checkpoint_revision: 1,
      next_ciphertext_offset: '216', prefix_sha256: Array(32).fill(7) };
    const normalized = core.codec('normalizeEncryptedUploadV2Checkpoint', { request, checkpoint });
    assert.deepEqual(normalized, checkpoint);
    for (const kind of ['SaveCheckpoint', 'AcknowledgeWindow']) {
      const effect = { [kind]: { checkpoint } };
      core.codec('validateEncryptedUploadV2HostIdentity', { request, effect });
      assert.deepEqual(core.validateWindow(request, effect), normalized);
      const numeric = { [kind]: { checkpoint: { ...checkpoint, next_ciphertext_offset: 216 } } };
      core.codec('validateEncryptedUploadV2HostIdentity', { request, effect: numeric });
      assert.deepEqual(core.validateWindow(request, numeric), normalized);
      for (const patch of [{ device: 'C8SU2XXWHJ' }, { recording_generation: 10 }, { owner_revision: 4 },
        { transport_session_id: '4' }, { prefix_sha256: [] }, { next_ciphertext_offset: '331' },
        { next_ciphertext_offset: '0216' }, { next_ciphertext_offset: 9007199254740992 }, { window_packets: 8 }]) {
        const wrong = { [kind]: { checkpoint: { ...checkpoint, ...patch } } };
        assert.throws(() => core.codec('validateEncryptedUploadV2HostIdentity', { request, effect: wrong }), JSON.stringify(patch));
        assert.throws(() => core.validateWindow(request, wrong), JSON.stringify(patch));
      }
    }
    assert.throws(() => core.validateWindow(request, { PrepareSession: { material_id: 'material' } }));
  } finally { core.dispose(); }
});

test('an uncertain Wi-Fi proposal keeps its BLE sizes across policy and MTU changes', async () => {
  const { planWifiProposal, bleResumeWriteBytes } = loadSource('transferCheckpoint.ts');
  const core = loadSource('core.ts').createGeneratedJsCore();
  try {
    const vectors = JSON.parse(readFileSync(new URL('../../../../../protocol/vectors/encrypted-upload-v2.json', import.meta.url), 'utf8'));
    const capability = Buffer.from(vectors.cases.find(v => v.name === 'capability').inputHex, 'hex');
    capability.writeUInt32LE(383, 4);
    capability.writeUInt16LE(481, 12);
    capability.writeUInt16LE(64, 14);
    capability.writeUInt16LE(64, 20);
    const meta = core.codec('nativeEncryptedUploadV2Capability', { bytes: [...capability] });
    const decision = { profile: 'encrypted_upload_v2', uploadSessionId: '11111111-1111-1111-1111-111111111111',
      ownerRevision: 3, securityPolicy: 'v2_preferred', materialRegistrationId: 'material' };
    const local = { scope: 'account', serialNumber: 'C8SU2XXWHI',
      recording: { uuid: '22222222-2222-2222-2222-222222222222', generation: 9, ciphertextLength: '5000000',
        ciphertextSha256: '33'.repeat(32) } };
    for (const [width, payload, limit] of [[16, 216, 64], [64, 481, 16]]) {
      const proposal = { accepted: false, point: {
        device: local.serialNumber, recording: Array(16).fill(34), recording_generation: 9,
        upload_session_uuid: Array(16).fill(17), owner_revision: 3, transport_session_id: '42',
        checkpoint_revision: 1, next_ciphertext_offset: '108', prefix_sha256: Array(32).fill(77),
        window_packets: width, data_payload_bytes: payload,
      } };
      const checkpoint = planWifiProposal(core, local, proposal, decision, '43');
      const plan = core.codec('planEncryptedUploadV2Request', { serialNumber: local.serialNumber, recording: local.recording,
        capabilityBytes: [...capability], decision, transportSessionId: '43', sinkId: checkpoint.sinkRegistrationId,
        maximumWriteBytes: await bleResumeWriteBytes(checkpoint, meta, decision, 512), bleWindowLimit: limit, checkpoint });
      assert.equal(plan.window_packets, width);
      assert.equal(plan.data_payload_bytes, payload);
      assert.equal(plan.transport_session_id, '43');
      assert.equal(proposal.point.transport_session_id, '42');
      assert.throws(() => planWifiProposal(core, local, proposal, decision, '42'));
      assert.throws(() => planWifiProposal(core, local, proposal, { ...decision, uploadSessionId: local.recording.uuid }, '43'));
      assert.equal(planWifiProposal(core, local, proposal, { ...decision, ownerRevision: 4 }, '43'), null);
      await assert.rejects(bleResumeWriteBytes(checkpoint, meta, decision, 100), { code: 'BOTA_UPLOAD_BLE_RESUME_MTU' });
    }
  } finally { core.dispose(); }
});

test('BLE recovery keeps original window and payload within the live link, independently of new-session policy', async () => {
  const { bleResumeWriteBytes } = loadSource('transferCheckpoint.ts');
  const core = loadSource('core.ts').createGeneratedJsCore();
  try {
    const vectors = JSON.parse(readFileSync(new URL('../../../../../protocol/vectors/encrypted-upload-v2.json', import.meta.url), 'utf8'));
    const capability = Buffer.from(vectors.cases.find(v => v.name === 'capability').inputHex, 'hex');
    capability.writeUInt32LE(383, 4);
    capability.writeUInt16LE(481, 12);
    const decision = { profile: 'encrypted_upload_v2', uploadSessionId: '11111111-1111-1111-1111-111111111111',
      ownerRevision: 3, securityPolicy: 'v2_preferred', materialRegistrationId: 'material' };
    const recording = { uuid: '22222222-2222-2222-2222-222222222222', generation: 9, ciphertextLength: '5000000',
      ciphertextSha256: '33'.repeat(32) };
    for (const [old, limit, cap, missing, mtu, fresh, expected] of [
      [0,64,64,64,512,null,64], [0,64,64,16,512,null,16], [0,16,64,64,512,null,16],
      [16,64,64,64,512,null,16], [64,16,64,64,512,null,64], [64,16,64,64,247,512,64],
      [16,64,64,64,23,517,16], [64,64,16,64,512,null,'BOTA_UPLOAD_BLE_RESUME_CAPABILITY'],
      [64,64,64,16,512,null,'BOTA_UPLOAD_BLE_RESUME_CAPABILITY'],
      [64,64,64,64,247,247,'BOTA_UPLOAD_BLE_RESUME_MTU'], [64,64,64,64,247,518,'invalid_mtu'],
    ]) {
      capability.writeUInt16LE(cap,14);
      capability.writeUInt16LE(missing,20);
      const meta = core.codec('nativeEncryptedUploadV2Capability', { bytes: [...capability] });
      const checkpoint = old ? Object.freeze({ version: 1, uploadSessionId: decision.uploadSessionId, ownerRevision: 3,
        revision: 2, nextCiphertextOffset: String(2 * old * 481), prefixSha256: '77'.repeat(32), highestContiguousSequence: 2*old,
        transportSessionId: '55', sinkRegistrationId: 'saved', windowPackets: old, dataPayloadBytes: 481 }) : null;
      let probes = 0;
      const capacity = bleResumeWriteBytes(checkpoint, meta, decision, mtu, async () => { probes++; return fresh; });
      if (typeof expected === 'string') await assert.rejects(capacity, { code: expected });
      else {
        const plan = core.codec('planEncryptedUploadV2Request', { serialNumber: 'C8SU2XXWHI', recording,
          capabilityBytes: [...capability], decision, transportSessionId: '65', sinkId: 'fresh',
          maximumWriteBytes: await capacity, bleWindowLimit: limit, checkpoint });
        assert.equal(plan.window_packets, expected);
        assert.equal(plan.transport_session_id, old ? '55' : '65');
        assert.equal(plan.data_payload_bytes, 481);
      }
      assert.equal(probes, Number(fresh !== null));
    }
    const old = { uploadSessionId: decision.uploadSessionId, ownerRevision: 3, windowPackets: 64, dataPayloadBytes: 481 };
    const cap = { maximumWindowPackets: 64, maximumMissingSequences: 64, maximumDataPayloadBytes: 481 };
    await assert.rejects(bleResumeWriteBytes(old, cap, decision, 247), { code: 'BOTA_UPLOAD_BLE_RESUME_MTU' });
    await assert.rejects(bleResumeWriteBytes(old, cap, decision, 247, async () => { throw new Error('disconnected'); }), /disconnected/);
    assert.equal(await bleResumeWriteBytes(old, cap, { ...decision, ownerRevision: 4 }, 247, assert.fail), 244);
    await assert.rejects(bleResumeWriteBytes({ ...old, dataPayloadBytes: 216 }, cap, decision, 247), { code: 'BOTA_UPLOAD_BLE_RESUME_MTU' });
    await assert.rejects(bleResumeWriteBytes(old, { ...cap, maximumDataPayloadBytes: 216 }, decision, 512), { code: 'BOTA_UPLOAD_BLE_RESUME_CAPABILITY' });
  } finally { core.dispose(); }
});

test('BLE successor planning requires the authenticated parent and a fresh transport with live capacity', async () => {
  const { planBleCheckpoint, bleResumeWriteBytes } = loadSource('transferCheckpoint.ts');
  const { createGeneratedJsCore } = loadSource('core.ts');
  const core = createGeneratedJsCore();
  try {
    const decision = { profile: 'encrypted_upload_v2', uploadSessionId: '44444444-4444-4444-4444-444444444444',
      ownerRevision: 4, securityPolicy: 'v2_preferred', materialRegistrationId: 'material' };
    const parent = { sessionId: '33333333-3333-3333-3333-333333333333', ownerRevision: 3 };
    const owner = { transport: 'ble', published: false, blePrefixResume: true, previousOwner: parent };
    const checkpoint = Object.freeze({ version: 1, uploadSessionId: parent.sessionId, ownerRevision: parent.ownerRevision,
      revision: 2, nextCiphertextOffset: '61568', prefixSha256: '77'.repeat(32), highestContiguousSequence: 128,
      transportSessionId: '42', sinkRegistrationId: 'saved', windowPackets: 64, dataPayloadBytes: 481 });
    for (const ignored of [undefined, { ...owner, blePrefixResume: false }, { ...owner, published: true },
      { ...owner, transport: 'local_wifi' }]) {
      assert.equal(planBleCheckpoint(checkpoint, ignored, decision, '43'), checkpoint);
    }
    for (const [prior, next, transport] of [
      [undefined, decision, '43'], [{ ...parent, ownerRevision: 1 }, decision, '43'],
      [{ ...parent, sessionId: decision.uploadSessionId }, decision, '43'],
      [parent, { ...decision, uploadSessionId: parent.sessionId }, '43'],
      [parent, { ...decision, ownerRevision: 1 }, '43'], [parent, decision, '42'],
    ]) {
      assert.throws(() => planBleCheckpoint(checkpoint, { ...owner, previousOwner: prior }, next, transport),
        { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' });
    }
    const candidate = planBleCheckpoint(checkpoint, owner, decision, '43');
    const vectors = JSON.parse(readFileSync(new URL('../../../../../protocol/vectors/encrypted-upload-v2.json', import.meta.url), 'utf8'));
    const capability = Buffer.from(vectors.cases.find(v => v.name === 'capability').inputHex, 'hex');
    capability.writeUInt32LE(895, 4);
    capability.writeUInt16LE(481, 12);
    capability.writeUInt16LE(64, 14);
    capability.writeUInt16LE(64, 20);
    const meta = core.codec('nativeEncryptedUploadV2Capability', { bytes: [...capability] });
    await assert.rejects(bleResumeWriteBytes(candidate, meta, decision, 247), { code: 'BOTA_UPLOAD_BLE_RESUME_MTU' });
    await assert.rejects(bleResumeWriteBytes(candidate, { ...meta, maximumMissingSequences: 16 }, decision, 512),
      { code: 'BOTA_UPLOAD_BLE_RESUME_CAPABILITY' });
    const plan = core.codec('planEncryptedUploadV2Request', { serialNumber: 'C8SU2XXWHI',
      recording: { uuid: '22222222-2222-2222-2222-222222222222', generation: 9, ciphertextLength: '5000000',
        ciphertextSha256: '33'.repeat(32) },
      capabilityBytes: [...capability], decision, transportSessionId: '43', sinkId: 'saved',
      maximumWriteBytes: await bleResumeWriteBytes(candidate, meta, decision, 247, async () => 512),
      bleWindowLimit: 16, checkpoint: candidate });
    assert.equal(plan.owner_revision, 4);
    assert.equal(plan.transport_session_id, '43');
    assert.equal(plan.window_packets, 64);
    assert.equal(plan.data_payload_bytes, 481);
    assert.equal(checkpoint.ownerRevision, 3);
    assert.equal(checkpoint.transportSessionId, '42');
  } finally { core.dispose(); }
});
