import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { loadSource } from './loadSource.mjs';

const { createGeneratedJsCore } = loadSource('core.ts');
const { createJsEncryptedUploadV2Backend } = loadSource('uploadBackendV2.ts');
const UUID = '00112233-4455-6677-8899-aabbccddeeff';
const SESSION = '11112233-4455-6677-8899-aabbccddeeff';
const SUCCESSOR = '22112233-4455-6677-8899-aabbccddeeff';
const hash = value => createHash('sha256').update(value).digest();
const hex = value => hash(value).toString('hex');
const authorization = Buffer.alloc(408, 7);
function signedAudio(issued = 1704067100n) {
  const value = Buffer.alloc(336, 8);
  value.write('BOTARCPT');
  value.writeUInt16LE(2, 8);
  value.writeUInt16LE(value.length, 10);
  value.writeBigUInt64LE(issued, 32);
  value.writeBigUInt64LE(issued + 30n * 86400n, 40);
  return value;
}
function signedMarker(audio) {
  const marker = Buffer.alloc(296, 4);
  marker.write('BOTAMRK1');
  marker.writeUInt16LE(1, 8);
  marker.writeUInt16LE(0x1002, 10);
  marker.writeUInt32LE(marker.length, 12);
  audio.copy(marker, 68, 32, 48);
  hash(audio).copy(marker, 124);
  audio.copy(marker, 156, 208, 240);
  return marker;
}
const receipt = signedAudio();
const manifest = Buffer.alloc(580, 9);
const ciphertext = Buffer.alloc(900, 10);
const ciphertextHash = hex(ciphertext);
const evidence = { ciphertext_length: '900', ciphertext_sha256: Array.from(hash(ciphertext)),
  manifest_length: 580, manifest_sha256: Array.from(hash(manifest)) };
function input(operationId = 'upload-1', extra = {}) {
  return { operationId, scope: { apiOrigin: 'https://api.example.com', apiBasePath: '/v1',
    accountId: 'a', projectId: 'p', organizationId: 'org', environment: 'production', endUserId: 'eu_1',
    deviceId: 'dev_1', bindingGeneration: 2, serialNumber: 'BOTA1', nativeDeviceId: 'ble-id', scopeKey: 'a:p:production' },
  recording: { uuid: UUID, generation: 3, ciphertextLength: '900', ciphertextSha256: ciphertextHash,
    startedAtMs: '1704067200123', durationMs: '1000', plaintextLength: '608', storageFormat: 3 },
  capability: { rawValueHex: '00'.repeat(24), flags: 0x37f }, ...extra };
}
function session(extra = {}) {
  return { profile: 'encrypted_upload_v2', session_id: SESSION, owner_revision: 2, policy: 'v2_required',
    authorization_base64: authorization.toString('base64'), authorization_sha256: hex(authorization),
    expires_at: '2030-01-01T00:00:00Z', state: 'staging', channel: 'ble', ciphertext_length: 900,
    ciphertext_sha256: ciphertextHash, ...extra };
}
function response(url, status, value, extra = {}) {
  return { url, status, async text() { return typeof value === 'string' ? value : JSON.stringify(value); }, ...extra };
}
function deferred() { let resolve, reject; const promise = new Promise((yes,no) => { resolve=yes;reject=no; }); return { promise,resolve,reject }; }
function fixture(handler, overrides = {}) {
  const core = createGeneratedJsCore();
  const journal = new Map();
  const calls = [], uploads = [], materials = new Map();
  const nonceState = { value: '01'.repeat(16), reads: 0 };
  const cleanup = { removals: 0, unregisters: 0 };
  const context = (operationId = 'upload-1', signal = new AbortController().signal) => ({ operationId,
    operation: 'EncryptedUploadV2', generation: '4', cancellationId: '1', requestId: '0', signal });
  const files = { async metadata() { return { durableUnits: '900' }; }, async read(_handle,offset,maximum) {
    return Uint8Array.from(ciphertext.subarray(Number(offset), Number(offset) + maximum)); } };
  const options = { core, files, context, now: () => 1704067200000, wait: async () => {},
    persistence: { namespace: 'a:p:production', async load(key) { return structuredClone(journal.get(key) ?? null); },
      async save(key, value) { journal.set(key, structuredClone(value)); }, async remove(key) { cleanup.removals++; journal.delete(key); } },
    requestCredentials: async () => 'fresh-app-token', readNonce: async () => { nonceState.reads++; return nonceState.value; },
    registerMaterial(operationId, material) { materials.set(operationId, material); return `material:${operationId}`; },
    unregisterMaterial(id) { cleanup.unregisters++; materials.delete(id.replace('material:', '')); },
    uploadFile: async (...args) => { uploads.push(args); },
    fetch: async (url, request) => { calls.push({ url, request }); return await handler(url, request, calls); }, ...overrides };
  return { backend: createJsEncryptedUploadV2Backend(options), options, core, journal, calls, uploads, materials, context, nonceState, cleanup,
    sink: { id: 'captured-file', kind: 'file', scope: options.persistence.namespace } };
}
function baseHandler(url, request) {
  if (url.endsWith('/recordings')) return response(url, 201, { id: 'rec_1' });
  if (url.endsWith('/sessions')) return response(url, 201, session());
  throw new Error('unexpected HTTP');
}

test('managed HTTP retries and receipt polling finish on the host clock without advancing JS timers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waits = [];
  let polls = 0;
  const f = fixture((url, request) => {
    if (!url.endsWith(SESSION)) return baseHandler(url, request);
    if (++polls === 1) return response(url, 503, {});
    if (polls === 2) return response(url, 200, session({ state: 'processing' }));
    return response(url, 200, session({ state: 'published', plaintext_length: 608,
      completion_receipt_base64: receipt.toString('base64'), completion_receipt_sha256: hex(receipt) }));
  }, { wait: undefined, lifecycle: {
    waitForBlePoll(ms, signal) {
      assert(!signal.aborted);
      if (ms >= 30_000) return undefined;
      waits.push(ms);
      return Promise.resolve();
    },
  } });
  try {
    await f.backend.prepare(JSON.stringify(input()));
    const material = f.materials.get('upload-1');
    const done = material.finalize(evidence, f.context());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(polls, 3);
    await done;
    assert.equal(waits.length, 2);
    assert.equal(waits[1], 2000);
    assert.deepEqual(Buffer.from(await material.completionReceipt(evidence, f.context())), receipt);
    assert.equal(f.journal.size, 1);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

for (const scenario of ['queued expiry', 'bad magic', 'expired BLE', 'not yet issued']) {
  test('managed receipt clock and framing: ' + scenario, async () => {
    let clock = 1704067200000;
    const audio = signedAudio(scenario === 'not yet issued' ? 1704067201n :
      scenario === 'expired BLE' ? 1704067200n - 30n * 86400n : 1704067100n);
    if (scenario === 'bad magic') audio[0] ^= 0x80;
    const f = fixture((url, req) => url.endsWith(SESSION) ? response(url, 200, session({
      state: 'published', plaintext_length: 608, completion_receipt_base64: audio.toString('base64'),
      completion_receipt_sha256: hex(audio),
    })) : baseHandler(url, req), { now: () => clock });
    try {
      await f.backend.prepare(JSON.stringify(input()));
      const material = f.materials.get('upload-1');
      const pending = { code: 'BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED' };
      if (scenario === 'queued expiry') {
        await material.finalize(evidence, f.context());
        clock = Number(audio.readBigUInt64LE(40)) * 1000;
        await assert.rejects(material.completionReceipt(evidence, f.context()), pending);
      } else {
        await assert.rejects(material.finalize(evidence, f.context()), scenario === 'expired BLE'
          ? pending : { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' });
      }
      await assert.rejects(material.confirmed(f.context()), { code: 'BOTA_UPLOAD_STATE' });
      assert.equal(f.calls.filter(call => call.url.endsWith('/delivery/receipts')).length, 0);
      assert.equal(f.journal.size, 1);
    } finally { await f.backend.dispose(); f.core.dispose(); }
  });
}

test('a cancelled native wait may resolve but cannot dispatch another session poll', async () => {
  let polls = 0, waiting = false;
  const f = fixture((url, request) => {
    if (!url.endsWith(SESSION)) return baseHandler(url, request);
    polls++;
    return response(url, 200, session({ state: 'processing' }));
  }, { wait: undefined, lifecycle: { waitForBlePoll(ms, signal) {
    if (ms !== 2000) return undefined;
    waiting = true;
    return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  } } });
  try {
    await f.backend.prepare(JSON.stringify(input()));
    const stopped = assert.rejects(f.materials.get('upload-1').finalize(evidence, f.context()), { code: 'BOTA_UPLOAD_CANCELLED' });
    await new Promise(resolve => setImmediate(resolve));
    await f.backend.cancel('upload-1');
    await stopped;
    assert.equal(waiting, true);
    assert.equal(polls, 1);
    assert.equal(f.journal.size, 1);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('HTTP deadlines use bounded native waits and cancel unused deadlines after response', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clocks = [];
  const f = fixture(baseHandler, { lifecycle: { waitForBlePoll(ms, signal) {
    assert(ms > 0 && ms <= 30000);
    const clock = deferred();
    clocks.push({ signal, ms, ...clock });
    signal.addEventListener('abort', clock.resolve, { once: true });
    return clock.promise;
  } } });
  try {
    await f.backend.prepare(JSON.stringify(input()));
    assert.equal(clocks.length, 2);
    assert(clocks.every(c => c.signal.aborted));
    assert(f.calls.every(c => !c.request.signal.aborted));
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('generated managed backend sends root and prefixed routes to the exact configured origin', async () => {
  for (const prefix of ['', '/v1', '/proxy/projects/proj_a']) {
    const f = fixture(baseHandler);
    try {
      const value = input(); value.scope.apiBasePath = prefix;
      await f.backend.prepare(JSON.stringify(value));
      assert.deepEqual(f.calls.map(call => call.url), [
        `https://api.example.com${prefix}/recordings`,
        `https://api.example.com${prefix}/recordings/rec_1/encrypted-upload-v2/sessions`,
      ]);
    } finally { await f.backend.dispose(); f.core.dispose?.(); }
  }
});

test('a mismatched Dashboard project cannot silently use legacy proxy writes', async () => {
  const f = fixture(baseHandler);
  try {
    const value = input();
    value.scope.apiBasePath = '/dashboard/projects/other';
    await assert.rejects(async () => f.backend.prepare(JSON.stringify(value)), { code: 'BOTA_UPLOAD_INVALID_INPUT' });
    assert.equal(f.calls.length, 0);
    assert.equal(f.journal.size, 0);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('generated managed policy performs strict create, manifest reconciliation, staging and receipt-gated journal removal', async () => {
  let submitted = false;
  const f = fixture((url, request) => {
    if (url.endsWith('/manifest')) {
      if (!submitted) { submitted = true; return response(url, 409, { error: { code: 'encrypted_upload_v2_staging_missing' } }); }
      return response(url, 200, {});
    }
    if (url.endsWith('/staging-url')) return response(url, 200, { url: 'https://storage.example.com/file?signature=1', method: 'PUT', headers: { 'X-Storage': '1' } });
    if (url.endsWith(SESSION)) return response(url, 200, session({ state: 'published', plaintext_length: 608,
      completion_receipt_base64: receipt.toString('base64'), completion_receipt_sha256: hex(receipt) }));
    return baseHandler(url, request);
  });
  try {
    const selection = JSON.parse(await f.backend.prepare(JSON.stringify(input())));
    assert.equal(selection.recordingId, 'rec_1');
    assert.equal(Object.keys(JSON.parse(f.calls[1].request.body)).length, 10);
    assert.equal(JSON.parse(f.calls[1].request.body).end_user_id, undefined);
    assert.ok(f.calls.every(call => call.request.redirect === 'error' && call.request.credentials === 'omit'));
    assert.equal(f.journal.size, 1);
    await assert.rejects(f.backend.complete('upload-1'), error => error.code === 'BOTA_UPLOAD_STATE');
    const material = f.materials.get('upload-1');
    assert.deepEqual(Buffer.from(await material.authorization(f.context())), authorization);
    assert.equal(await material.reconcileStaging(manifest, evidence, f.context()), true);
    await material.stageCiphertext(f.sink, evidence, f.context());
    assert.equal(f.uploads.length, 1);
    assert.equal(f.uploads[0][1], f.sink);
    assert.equal(f.uploads[0][0].headers.Authorization, undefined);
    await material.submitManifest(manifest, evidence, f.context());
    await material.finalize(evidence, f.context());
    assert.deepEqual(Buffer.from(await material.completionReceipt(evidence, f.context())), receipt);
    await assert.rejects(f.backend.complete('upload-1'), error => error.code === 'BOTA_UPLOAD_STATE');
    await material.confirmed(f.context());
    await Promise.all([f.backend.complete('upload-1'), f.backend.complete('upload-1')]);
    assert.equal(f.journal.size, 0); assert.equal(f.materials.size, 0);
    assert.equal(f.cleanup.removals, 1); assert.equal(f.cleanup.unregisters, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

function stagingFixture(renew, overrides = {}) {
  const waits = [];
  const f = fixture((url, request) => {
    if (url.endsWith('/manifest')) return response(url, 409, { error: { code: 'encrypted_upload_v2_staging_missing' } });
    if (url.endsWith('/staging-url')) return renew(url, request);
    if (url.endsWith('/sessions')) return response(url, 201, session({ channel: 'local_wifi' }));
    if (url.endsWith(SESSION)) return response(url, 200, session({ channel: 'local_wifi' }));
    return baseHandler(url, request);
  }, { wait: async ms => { waits.push(ms); }, ...overrides });
  return { ...f, waits, async stage(id = 'upload-1', signal) {
    const value = input(id);
    value.capability.localWifiRawValueHex = '020210001f0000000300b900b600b600';
    await f.backend.prepare(JSON.stringify(value));
    const material = f.materials.get(id);
    const context = f.context(id, signal);
    assert.equal(await material.reconcileStaging(manifest, evidence, context), true);
    await material.stageCiphertext(f.sink, evidence, context);
  } };
}

const renewedTarget = { url: 'https://storage.example.com/file', method: 'PUT', headers: {} };

test('staging renewal retries a non-JSON 502 and network failure on the same session before one PUT', async () => {
  let attempts = 0;
  const f = stagingFixture(url => {
    attempts++;
    if (attempts === 1) return response(url, 502, '<html>Bad Gateway</html>');
    if (attempts === 2) throw new TypeError('Network request failed');
    return response(url, 200, renewedTarget);
  });
  try {
    await f.stage();
    assert.deepEqual(f.waits, [2000, 8000]);
    assert.deepEqual(f.calls.map(c => c.url.split('/').at(-1)),
      ['recordings', 'sessions', 'manifest', 'staging-url', 'staging-url', 'staging-url']);
    for (const { url, request } of f.calls.slice(3)) {
      assert.ok(url.endsWith('/sessions/' + SESSION + '/staging-url'));
      assert.deepEqual(JSON.parse(request.body), { owner_revision: 2 });
    }
    assert.equal(f.uploads.length, 1);
    assert.equal(f.uploads[0][1], f.sink);
    assert.equal(f.journal.size, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('exhausted renewal keeps the error and journal for manual recovery without another create', async () => {
  let available = false;
  const f = stagingFixture(url => available ? response(url, 200, renewedTarget) : response(url, 504, 'Gateway timeout'));
  try {
    await assert.rejects(f.stage(), { message: 'BOTA_UPLOAD_HTTP_504', status: 504 });
    assert.deepEqual(f.waits, [2000, 8000, 20000, 30000]);
    assert.equal(f.uploads.length, 0);
    await f.backend.cancel('upload-1');
    assert.equal(f.journal.size, 1);
    available = true;
    await f.stage('upload-2');
    assert.equal(f.calls.filter(c => c.url.endsWith('/recordings') || c.url.endsWith('/sessions')).length, 2);
    assert.equal(f.uploads.length, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('renewal stops when cancelled or expired during backoff, without sending another request', async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    let now = 1704067200000;
    const f = stagingFixture(url => response(url, 503, ''), {
      now: () => now,
      wait: async () => { if (cancel) controller.abort(); else now = Date.parse('2030-01-01T00:00:00Z'); },
    });
    try {
      await assert.rejects(f.stage('upload-1', controller.signal), { code: cancel ? 'BOTA_UPLOAD_CANCELLED' : 'BOTA_UPLOAD_EXPIRED' });
      assert.equal(f.calls.filter(c => c.url.endsWith('/staging-url')).length, 1);
      assert.equal(f.uploads.length, 0);
    } finally { await f.backend.dispose(); f.core.dispose?.(); }
  }
});

test('Stop interrupts the real renewal timer and leaves the original journal available', async () => {
  const started = deferred();
  const f = stagingFixture(url => {
    started.resolve();
    return response(url, 502, '');
  }, { wait: undefined });
  try {
    const stopped = assert.rejects(f.stage(), { code: 'BOTA_UPLOAD_CANCELLED' });
    await started.promise;
    await new Promise(resolve => setImmediate(resolve));
    await f.backend.cancel('upload-1');
    await stopped;
    assert.equal(f.calls.filter(c => c.url.endsWith('/staging-url')).length, 1);
    assert.equal(f.uploads.length, 0);
    assert.equal(f.journal.size, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('renewal never retries ownership conflicts or replays an uncertain file upload', async () => {
  for (const conflict of [true, false]) {
    let puts = 0;
    const f = stagingFixture(url => conflict
      ? response(url, 409, {}, { async text() { throw new Error('truncated response'); } })
      : response(url, 200, renewedTarget), {
      uploadFile: async () => { puts++; throw new Error('uncertain PUT'); },
    });
    try {
      await assert.rejects(f.stage(), conflict ? /BOTA_UPLOAD_HTTP_409/ : /uncertain PUT/);
      assert.deepEqual(f.waits, []);
      assert.equal(puts, conflict ? 0 : 1);
    } finally { await f.backend.dispose(); f.core.dispose?.(); }
  }
});

test('expiry during credential refresh or file verification prevents the next network write', async () => {
  for (const during of ['credentials', 'file']) {
    let now = 1704067200000;
    const expire = () => { now = Date.parse('2030-01-01T00:00:00Z'); };
    let renewing = false;
    const f = stagingFixture(url => response(url, 200, renewedTarget), {
      now: () => now,
      requestCredentials: async () => {
        if (renewing && during === 'credentials') expire();
        return 'token';
      },
      files: {
        async metadata() { return { durableUnits: '900' }; },
        async read() { expire(); return Uint8Array.from(ciphertext); },
      },
    });
    try {
      const value = input();
      value.capability.localWifiRawValueHex = '020210001f0000000300b900b600b600';
      await f.backend.prepare(JSON.stringify(value));
      renewing = true;
      await assert.rejects(f.materials.get('upload-1').stageCiphertext(f.sink, evidence, f.context()),
        { code: 'BOTA_UPLOAD_EXPIRED' });
      assert.equal(f.calls.filter(c => c.url.endsWith('/staging-url')).length, during === 'credentials' ? 0 : 1);
      assert.equal(f.uploads.length, 0);
      assert.deepEqual(f.waits, []);
    } finally { await f.backend.dispose(); f.core.dispose?.(); }
  }
});

test('permanent native transport failures stop immediately and expose only bounded diagnostics', async () => {
  for (const reason of ['tls', 'policy', 'file_read', 'private provider text']) {
    const f = stagingFixture(() => {
      throw Object.assign(new Error('private provider text'), { code: 'http_transport_failed', retryable: false, reason });
    });
    try {
      await assert.rejects(f.stage(), error => error.code === 'http_transport_failed' && !error.retryable
        && error.reason === (reason.startsWith('private') ? 'unknown' : reason) && !error.message.includes('private'));
      assert.deepEqual(f.waits, []);
      assert.equal(f.uploads.length, 0);
    } finally { await f.backend.dispose(); f.core.dispose?.(); }
  }
});

test('external staging sends the complete file with the renewed method before the manifest', async () => {
  const document = Buffer.from(authorization);
  document[30] |= 0x10;
  const target = { method: 'POST', url: 'https://storage.example.com/file', headers: { 'content-type': 'application/octet-stream' } };
  const f = fixture((url, request) => {
    if (url.endsWith('/sessions')) return response(url, 201, session({ authorization_base64: document.toString('base64'), authorization_sha256: hex(document) }));
    if (url.endsWith('/staging-url')) return response(url, 200, target);
    if (url.endsWith('/manifest')) return response(url, 200, {});
    return baseHandler(url, request);
  });
  try {
    const req = input();
    req.capability.flags |= 0x0400;
    await f.backend.prepare(JSON.stringify(req));
    const material = f.materials.get('upload-1');
    assert.equal(await material.reconcileStaging(manifest, evidence, f.context()), true);
    assert.ok(!f.calls.some(call => call.url.endsWith('/manifest')));
    await material.stageCiphertext(f.sink, evidence, f.context());
    assert.deepEqual(f.uploads[0][0], target);
    assert.equal(f.uploads[0][1], f.sink);
    await material.submitManifest(manifest, evidence, f.context());
    assert.ok(f.calls.at(-1).url.endsWith('/manifest'));
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('successful manifest reconciliation never repeats PUT after an uncertain prior upload', async () => {
  const f = fixture((url, request) => url.endsWith('/manifest') ? response(url, 200, {}) : baseHandler(url, request));
  try {
    await f.backend.prepare(JSON.stringify(input()));
    const material = f.materials.get('upload-1');
    assert.equal(await material.reconcileStaging(manifest, evidence, f.context()), false);
    await material.stageCiphertext(f.sink, evidence, f.context());
    await material.submitManifest(manifest, evidence, f.context());
    assert.equal(f.uploads.length, 0);
    assert.equal(f.calls.filter(call => call.url.endsWith('/manifest')).length, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('lost create response remains durably unknown and a later operation cannot create a duplicate', async () => {
  const f = fixture(async () => { throw new Error('lost response after dispatch'); });
  try {
    await assert.rejects(f.backend.prepare(JSON.stringify(input())), error => error.code === 'BOTA_UPLOAD_TRANSPORT');
    assert.equal([...f.journal.values()][0].phase, 'recording_create_unknown');
    await assert.rejects(f.backend.prepare(JSON.stringify(input('upload-2'))), error => error.code === 'BOTA_UPLOAD_PENDING');
    assert.equal(f.calls.length, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('a retained V2 capture in a fresh namespace conflicts without creating another cloud recording', async () => {
  let duplicateCreates = 0;
  const f = fixture((url, request) => {
    if (url.endsWith('/recordings')) {
      const body = JSON.parse(request.body);
      // The existing backend's exact identity conflict is deliberately not a resume API.
      if (body.device_id === 'dev_1' && body.recording_uuid === UUID && body.recording_generation === 3) {
        return response(url, 409, { error: { code: 'conflict', message: 'Recording identity already exists with a different upload format' } });
      }
      duplicateCreates++;
      return response(url, 201, { id: 'rec_duplicate' });
    }
    return baseHandler(url, request);
  });
  try {
    assert.equal(f.journal.size, 0);
    await assert.rejects(f.backend.prepare(JSON.stringify(input())), /BOTA_UPLOAD_HTTP_409/);
    assert.equal(duplicateCreates, 0);
    assert.equal(f.calls.length, 1);
    assert.equal(f.uploads.length, 0);
    assert.equal(f.materials.size, 0);
    assert.equal([...f.journal.values()][0].phase, 'recording_create_unknown');
    await assert.rejects(f.backend.prepare(JSON.stringify(input('upload-after-restart'))), /BOTA_UPLOAD_PENDING/);
    assert.equal(f.calls.length, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('cancellation joins an ignored create abort and commits returned identity before the operation releases', async () => {
  const held = deferred(), dispatched = deferred();
  const f = fixture(async (url) => { dispatched.resolve(); return held.promise; });
  try {
    const operation = f.backend.prepare(JSON.stringify(input()));
    void operation.catch(() => {});
    await dispatched.promise;
    let cancelled = false;
    const cancellation = f.backend.cancel('upload-1').then(() => { cancelled = true; });
    await new Promise(resolve => setImmediate(resolve)); assert.equal(cancelled, false);
    held.resolve(response('https://api.example.com/v1/recordings', 201, { id: 'rec_known' }));
    await cancellation;
    await assert.rejects(operation, error => error.code === 'BOTA_UPLOAD_CANCELLED');
    const saved = [...f.journal.values()][0];
    assert.equal(saved.phase, 'ready'); assert.equal(saved.entry.recordingId, 'rec_known');
    assert.equal(f.calls.length, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('exact authorization rejection rolls back uncertainty while other failures preserve it', async () => {
  for (const status of [401,403,409,503]) {
    const f = fixture((url) => response(url, status, { error: { code: 'denied' } }));
    try {
      await assert.rejects(f.backend.prepare(JSON.stringify(input())), new RegExp(`BOTA_UPLOAD_HTTP_${status}`));
      assert.equal(f.journal.size, status === 401 || status === 403 ? 0 : 1);
    } finally { await f.backend.dispose(); f.core.dispose?.(); }
  }
});

for (const { name, rotated, offset, successor } of [
  { name: 'same nonce and durable checkpoint', rotated: false, offset: 216, successor: false },
  { name: 'rotated nonce and durable checkpoint', rotated: true, offset: 216, successor: false },
  { name: 'rotated nonce before the first window', rotated: true, offset: 0, successor: true },
  { name: 'rotated nonce without a checkpoint', rotated: true, offset: null, successor: true },
]) test('restoring an interrupted BLE session: ' + name, async () => {
  const f = fixture((url, request) => {
    if (url.endsWith('/recover')) return response(url, 200, session({ session_id: SUCCESSOR, owner_revision: 3 }));
    if (url.endsWith(SUCCESSOR)) {
      const renewed = Buffer.from(authorization);
      renewed.fill(2, 136, 152);
      return response(url, 200, session({ session_id: SUCCESSOR, owner_revision: 3,
        authorization_base64: renewed.toString('base64'), authorization_sha256: hex(renewed) }));
    }
    if (url.endsWith(SESSION)) return response(url, 200, session());
    return baseHandler(url, request);
  });
  try {
    f.nonceState.value = authorization.subarray(136, 152).toString('hex');
    await f.backend.prepare(JSON.stringify(input()));
    await f.backend.cancel('upload-1');
    if (rotated) f.nonceState.value = '02'.repeat(16);
    const checkpoint = offset === null ? null : { version: 1, uploadSessionId: SESSION, ownerRevision: 2,
      revision: offset > 0 ? 1 : 0, nextCiphertextOffset: String(offset),
      prefixSha256: hex(ciphertext.subarray(0, offset)), highestContiguousSequence: offset > 0 ? 1 : null,
      transportSessionId: '7', sinkRegistrationId: 'sink', windowPackets: 16, dataPayloadBytes: 216 };
    const result = JSON.parse(await f.backend.prepare(JSON.stringify(input('upload-2', { checkpoint }))));
    assert.equal(result.recordingId, 'rec_1');
    assert.equal(result.uploadSessionId, successor ? SUCCESSOR : SESSION);
    assert.equal(result.ownerRevision, successor ? 3 : 2);
    if (!successor) {
      const material = f.materials.get('upload-2');
      assert.deepEqual(Buffer.from(await material.authorization(f.context('upload-2'))), authorization);
    }
    assert(f.calls.some(call => call.url.endsWith(SESSION) && call.request.method === 'GET'));
    assert.equal(f.calls.filter(call => call.url.endsWith('/recordings')).length, 1);
    assert.equal(f.calls.filter(call => call.url.endsWith('/sessions')).length, 1);
    const recover = f.calls.find(call => call.url.endsWith('/recover'));
    if (successor) assert.equal(JSON.parse(recover.request.body).reason, 'nonce_changed');
    else assert.equal(recover, undefined);
    assert.equal([...f.journal.values()][0].entry.sessionId, result.uploadSessionId);
    assert.equal([...f.journal.values()][0].recoveryNonceBase64, undefined);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

for (const nextAttempt of ['successor', 'owner changed', 'nonce reverted', 'published']) test(
  'retained authorization expiry survives offline restart: ' + nextAttempt, async () => {
    let offline = false, restarted = false;
    const f = fixture((url, request) => {
      if (offline) return response(url, 403, {});
      if (url.endsWith('/recover') || url.endsWith(SUCCESSOR)) {
        const renewed = Buffer.from(authorization);
        renewed.fill(3, 136, 152);
        return response(url, 200, session({ session_id: SUCCESSOR, owner_revision: 3,
          authorization_base64: renewed.toString('base64'), authorization_sha256: hex(renewed) }));
      }
      if (url.endsWith(SESSION)) {
        const status = session();
        if (restarted && nextAttempt === 'owner changed') status.owner_revision++;
        if (restarted && nextAttempt === 'published') status.state = 'published';
        return response(url, 200, status);
      }
      return baseHandler(url, request);
    });
    let backend = f.backend;
    try {
      const originalNonce = authorization.subarray(136, 152).toString('hex');
      f.nonceState.value = originalNonce;
      await backend.prepare(JSON.stringify(input()));
      assert.equal(f.materials.get('upload-1').retainedAuthorizationExpired, undefined);
      await backend.cancel('upload-1');
      f.nonceState.value = '02'.repeat(16);
      const checkpoint = { version: 1, uploadSessionId: SESSION, ownerRevision: 2, revision: 1,
        nextCiphertextOffset: '216', prefixSha256: hex(ciphertext.subarray(0, 216)), highestContiguousSequence: 1,
        transportSessionId: '7', sinkRegistrationId: 'sink', windowPackets: 16, dataPayloadBytes: 216 };
      const select = id => backend.prepare(JSON.stringify(input(id, { checkpoint })));
      const selection = JSON.parse(await select('retry'));
      assert.equal(selection.uploadSessionId, SESSION);
      const requests = f.calls.length, reads = f.nonceState.reads;
      offline = true;
      const material = f.materials.get('retry');
      await material.retainedAuthorizationExpired(f.context('retry'));
      await material.retainedAuthorizationExpired(f.context('retry'));
      assert.equal(f.calls.length, requests);
      assert.equal(f.nonceState.reads, reads);
      const journal = () => [...f.journal.values()][0];
      assert.equal(journal().entry.sessionId, SESSION);
      assert.equal(journal().retainedAuthorizationExpired, true);
      await backend.dispose();

      backend = createJsEncryptedUploadV2Backend(f.options);
      await assert.rejects(select('still-offline'), /BOTA_UPLOAD_HTTP_403/);
      assert.equal(journal().retainedAuthorizationExpired, true);
      await backend.dispose();

      offline = false;
      restarted = true;
      backend = createJsEncryptedUploadV2Backend(f.options);
      f.nonceState.value = nextAttempt === 'nonce reverted' ? originalNonce : '03'.repeat(16);
      const retry = select('online');
      if (nextAttempt !== 'successor') {
        await assert.rejects(retry, { code: nextAttempt === 'owner changed' ? 'BOTA_UPLOAD_IDENTITY_CONFLICT' : 'BOTA_UPLOAD_EXPIRED' });
        assert.equal(f.calls.some(call => call.url.endsWith('/recover')), false);
        assert.equal(journal().retainedAuthorizationExpired, true);
        return;
      }
      assert.equal(JSON.parse(await retry).uploadSessionId, SUCCESSOR);
      const recovery = f.calls.filter(call => call.url.endsWith('/recover'));
      assert.equal(recovery.length, 1);
      assert.equal(JSON.parse(recovery[0].request.body).auth_nonce_base64, Buffer.alloc(16, 3).toString('base64'));
      assert.equal(journal().entry.sessionId, SUCCESSOR);
      assert.equal(journal().retainedAuthorizationExpired, undefined);
    } finally { await backend.dispose(); f.core.dispose?.(); }
  });

test('wrong evidence, response redirect and namespace mutation never upload or remove a journal', async () => {
  const f = fixture(baseHandler);
  try {
    await f.backend.prepare(JSON.stringify(input()));
    const material = f.materials.get('upload-1');
    await assert.rejects(material.stageCiphertext(f.sink, { ...evidence, ciphertext_length: '901' }, f.context()),
      error => error.code === 'BOTA_UPLOAD_IDENTITY_CONFLICT');
    assert.equal(f.uploads.length, 0);
    f.options.persistence.namespace = 'other-scope';
    await assert.rejects(f.backend.complete('upload-1'), error => error.code === 'BOTA_UPLOAD_IDENTITY_CONFLICT');
    assert.equal(f.journal.size, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
  const redirected = fixture((url) => response(url, 200, { id: 'rec_1' }, { redirected: true }));
  try { await assert.rejects(redirected.backend.prepare(JSON.stringify(input())), error => error.code === 'BOTA_UPLOAD_INVALID_DOCUMENT'); }
  finally { await redirected.backend.dispose(); redirected.core.dispose?.(); }
});

test('signed context exchange is exact to its initial context and never exposes documents publicly', async () => {
  const challenge = Buffer.alloc(196, 5), result = Buffer.alloc(264, 6), proof = Buffer.alloc(116, 1);
  const initial = { context_id: UUID, state: 'challenge', challenge_base64: challenge.toString('base64'), expires_at: '2030-01-01T00:00:00Z' };
  const f = fixture((url, request) => {
    if (url.endsWith('/contexts')) return response(url, 200, initial);
    if (url.endsWith('/proof')) return response(url, 200, { ...initial, state: 'complete', result_base64: result.toString('base64') });
    return baseHandler(url, request);
  });
  try {
    await f.backend.prepare(JSON.stringify(input()));
    const material = f.materials.get('upload-1');
    assert.deepEqual(Buffer.from(await material.uploadContext.challenge(7, Buffer.alloc(16), f.context())), challenge);
    assert.deepEqual(Buffer.from(await material.uploadContext.result(7, proof, f.context())), result);
    assert.equal(f.journal.size, 1);
    assert.ok(!JSON.stringify([...f.journal.values()]).includes(challenge.toString('base64')));
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('durable journal readback mismatch stops before authenticated creation', async () => {
  const f = fixture(baseHandler);
  f.options.persistence.save = async () => {};
  try {
    await assert.rejects(f.backend.prepare(JSON.stringify(input())), error => error.code === 'BOTA_UPLOAD_JOURNAL');
    assert.equal(f.calls.length, 0);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('the exact generated workflow owner cancellation aborts submitted HTTP and schedules no retry', async () => {
  const held = deferred(), submitted = deferred();
  let activeSignal;
  const f = fixture((url, request) => {
    if (url.endsWith('/manifest')) { activeSignal = request.signal; submitted.resolve(); return held.promise; }
    return baseHandler(url, request);
  });
  try {
    await f.backend.prepare(JSON.stringify(input()));
    const controller = new AbortController();
    const context = f.context('upload-1', controller.signal);
    const work = f.materials.get('upload-1').reconcileStaging(manifest, evidence, context);
    void work.catch(() => {});
    await submitted.promise;
    controller.abort();
    assert.equal(activeSignal.aborted, true);
    held.resolve(response('https://api.example.com/v1/recordings/rec_1/encrypted-upload-v2/sessions/' + SESSION + '/manifest', 503, {}));
    await assert.rejects(work, error => error.code === 'BOTA_UPLOAD_CANCELLED');
    assert.equal(f.calls.filter(call => call.url.endsWith('/manifest')).length, 1);
    assert.equal(f.journal.size, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

for (const scenario of ['ble', 'local_wifi', 'ready', 'processing', 'renew', 'foreign renewal', 'unpaired renewal', 'mismatched renewal', 'wrong ttl renewal']) test('marked relay sends both signed documents and retries a missing batch after manifest acceptance: ' + scenario, async () => {
  const local = scenario !== 'ble';
  const renewing = scenario.includes('renew');
  const retry = renewing || ['ready', 'processing'].includes(scenario);
  const prior = renewing ? signedAudio(1704067000n - 30n * 86400n) : receipt;
  const newer = signedAudio();
  if (scenario === 'foreign renewal') newer[80] ^= 1;
  if (scenario === 'wrong ttl renewal') newer[40] ^= 1;
  const markerReceipt = signedMarker(prior), renewedMarker = signedMarker(newer);
  if (scenario === 'unpaired renewal') renewedMarker[124] ^= 1;
  if (scenario === 'mismatched renewal') renewedMarker[76] ^= 1;
  const contextDocument = Buffer.alloc(176, 2), markerAuthorization = Buffer.alloc(280, 3);
  const seal = Buffer.alloc(200, 1), page = Buffer.alloc(216, 2);
  const channel = local ? { channel: 'local_wifi', markers_required: true } : {};
  let admitted = false, submitted = false;
  const f = fixture((url, request) => {
    if (retry && url.endsWith(preparePath)) {
      admitted = true;
      return response(url, 200, prepared({ ...channel, state: renewing ? 'ready' : scenario }));
    }
    if (url.endsWith('/sessions')) {
      assert.equal(JSON.parse(request.body).markers_required, local ? true : undefined);
      return response(url, 201, session());
    }
    if (local && url.endsWith(SESSION) && !admitted) {
      admitted = true;
      return response(url, 200, session(channel));
    }
    if (url.includes('/markers/authorization?')) return response(url, 200, { profile: 'recording-markers/1',
      context_base64: contextDocument.toString('base64'), authorization_base64: markerAuthorization.toString('base64'),
      authorization_sha256: hex(markerAuthorization) });
    if (url.endsWith('/markers/batch')) { submitted = true; return response(url, 202, {}); }
    if (retry && !submitted) return response(url, 409, conflict);
    if (url.endsWith('/delivery/receipts')) {
      assert.deepEqual(JSON.parse(request.body), {owner_revision:2,original_sha256:hex(prior)});
      const marker = renewedMarker;
      return response(url,200,{owner_revision:2,session_id:SESSION,original_sha256:hex(prior),
        completion_receipt_base64:newer.toString('base64'), completion_receipt_sha256:hex(newer),
        marker_completion_receipt_base64:marker.toString('base64'), marker_completion_receipt_sha256:hex(marker)});
    }
    if (url.endsWith(SESSION)) return response(url, 200, session({ ...channel, state: 'published', plaintext_length: 608,
      completion_receipt_base64: prior.toString('base64'), completion_receipt_sha256: hex(prior),
      marker_completion_receipt_base64: markerReceipt.toString('base64'), marker_completion_receipt_sha256: hex(markerReceipt) }));
    return baseHandler(url, request);
  });
  const documents = [seal, page].map((bytes, index) => ({ index, count: 2, sha256: Array.from(hash(bytes)),
    handle: { id: `marker-${index}`, kind: 'file', scope: f.options.persistence.namespace } }));
  f.options.files.metadata = async handle => ({ durableUnits: String(handle.id === 'marker-0' ? seal.length : page.length) });
  f.options.files.read = async handle => Uint8Array.from(handle.id === 'marker-0' ? seal : page);
  try {
    const request = retry ? dashboardInput('upload-1') : input();
    request.recording.markersRequired = true;
    if (local) request.capability.localWifiRawValueHex = wifiCaps;
    await f.backend.prepare(JSON.stringify(request));
    const material = f.materials.get('upload-1');
    assert.equal((await material.authorization(f.context())).length, 864);
    if (retry) {
      assert.deepEqual(material.transfer, { transport: 'local_wifi', published: false });
      assert.equal(await material.reconcileStaging(manifest, evidence, f.context()), false);
      await material.submitManifest(manifest, evidence, f.context());
      assert.equal(f.nonceState.reads, 0);
      assert.equal(f.uploads.length, 0);
    }
    await material.submitMarkers(documents, evidence, f.context());
    const body = JSON.parse(f.calls.find(call => call.url.endsWith('/markers/batch')).request.body);
    assert.equal(body.seal_base64, seal.toString('base64')); assert.deepEqual(body.pages_base64, [page.toString('base64')]);
    if (renewing && scenario !== 'renew') {
      await assert.rejects(material.finalize(evidence, f.context()), e=>e.code==='BOTA_UPLOAD_IDENTITY_CONFLICT');
      return;
    }
    await material.finalize(evidence, f.context());
    const pair = await material.completionReceipt(evidence, f.context());
    assert.equal(pair.length, 632);
    if (renewing) assert.deepEqual(Buffer.from(pair),Buffer.concat([newer,renewedMarker]));
    assert.ok(!JSON.stringify([...f.journal.values()]).includes(markerAuthorization.toString('base64')));
    await material.confirmed(f.context()); await f.backend.complete('upload-1');
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('ciphertext changed during a provider callback is rejected before PUT', async () => {
  const f = fixture((url, request) => url.endsWith('/staging-url')
    ? response(url, 200, { url: 'https://storage.example.com/file', method: 'PUT', headers: {} }) : baseHandler(url, request));
  try {
    await f.backend.prepare(JSON.stringify(input()));
    f.options.files.read = async () => Uint8Array.from(Buffer.alloc(900, 99));
    await assert.rejects(f.materials.get('upload-1').stageCiphertext(f.sink, evidence, f.context()),
      error => error.code === 'BOTA_UPLOAD_IDENTITY_CONFLICT');
    assert.equal(f.uploads.length, 0); assert.equal(f.journal.size, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('cancellation joins a dispatched durable completion before a newer journal owner can prepare', async () => {
  const removing = deferred(), finish = deferred();
  const f = fixture((url, request) => url.endsWith(SESSION)
    ? response(url, 200, session({ state: 'published', plaintext_length: 608,
      completion_receipt_base64: receipt.toString('base64'), completion_receipt_sha256: hex(receipt) }))
    : baseHandler(url, request));
  f.options.persistence.remove = async key => { removing.resolve(); await finish.promise; f.cleanup.removals++; f.journal.delete(key); };
  try {
    await f.backend.prepare(JSON.stringify(input()));
    const material = f.materials.get('upload-1');
    await material.finalize(evidence, f.context()); await material.completionReceipt(evidence, f.context()); await material.confirmed(f.context());
    const complete = f.backend.complete('upload-1');
    await removing.promise;
    let drained = false;
    const cancel = f.backend.cancel('upload-1').then(() => { drained = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(drained, false); assert.equal(f.cleanup.unregisters, 0);
    assert.throws(() => f.backend.prepare(JSON.stringify(input('new-owner'))), error => error.code === 'BOTA_UPLOAD_STATE');
    finish.resolve(); await complete; await cancel;
    assert.equal(f.cleanup.removals, 1); assert.equal(f.cleanup.unregisters, 1); assert.equal(f.journal.size, 0);
  } finally { finish.resolve(); await f.backend.dispose(); f.core.dispose(); }
});

test('failed material unregistration still removes every captured abort observer and rejects stale material access', async () => {
  const tracked = () => {
    const controller = new AbortController(), signal = controller.signal, counts = { adds: 0, removes: 0 };
    const add = signal.addEventListener.bind(signal), remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = (...args) => { if (args[0] === 'abort') counts.adds++; add(...args); };
    signal.removeEventListener = (...args) => { if (args[0] === 'abort') counts.removes++; remove(...args); };
    return { signal, counts };
  };
  const lifetime = tracked(), owner = tracked(), cleanupFailure = new Error('host cleanup failed');
  const f = fixture(baseHandler, { signal: lifetime.signal, unregisterMaterial: async () => { throw cleanupFailure; } });
  try {
    await f.backend.prepare(JSON.stringify(input()));
    const material = f.materials.get('upload-1');
    await material.authorization(f.context('upload-1', owner.signal));
    await assert.rejects(f.backend.dispose(), error => error === cleanupFailure);
    assert.deepEqual(lifetime.counts, { adds: 1, removes: 1 }); assert.deepEqual(owner.counts, { adds: 1, removes: 1 });
    await assert.rejects(material.authorization(f.context()), error => error.code === 'BOTA_UPLOAD_CANCELLED');
  } finally { await f.backend.dispose().catch(() => {}); f.core.dispose(); }
});

 test('local control uses a fresh nonce after session authorization and never journals its key response', async () => {
   const grant={format:'bota-local-wifi-control-v1',control_key_base64:Buffer.alloc(32,7).toString('base64'),envelope_base64:Buffer.alloc(509,8).toString('base64'),expires_in_seconds:300};
   const f=fixture((url,request)=>{
     if(url.endsWith('/control-grant'))return response(url,200,grant);
     if(url.endsWith('/sessions'))return response(url,201,session({channel:'local_wifi'}));
     return baseHandler(url,request);
   });
   try {
     const value=input();value.capability.localWifiRawValueHex='020210001f0000000300b900b600b600';
     await f.backend.prepare(JSON.stringify(value));f.nonceState.value='09'.repeat(16);
     const result=await f.materials.get('upload-1').localWifiControlGrant('41',f.context());
     assert.deepEqual(JSON.parse(result),grant);
     assert.equal(f.calls.at(-1).url,'https://api.example.com/v1/devices/dev_1/local-wifi/control-grant');
     assert.deepEqual(JSON.parse(f.calls.at(-1).request.body),{binding_generation:2,session_id:'41',auth_nonce_base64:Buffer.alloc(16,9).toString('base64')});
     assert.ok(!JSON.stringify([...f.journal]).includes(grant.control_key_base64));
   } finally {await f.backend.dispose();f.core.dispose?.();}
 });

function dashboardInput(id) {
  const value = input(id);
  value.scope.apiBasePath = '/dashboard/projects/' + value.scope.projectId;
  return value;
}
test('unscoped customer proxies do not acquire the Dashboard reconciliation contract', async () => {
  const f = fixture((url, request) => url.endsWith(SESSION) ? response(url, 404, {}) : baseHandler(url, request));
  try {
    await f.backend.prepare(JSON.stringify(input('first'))); await f.backend.cancel('first');
    await assert.rejects(f.backend.prepare(JSON.stringify(input('again'))), /BOTA_UPLOAD_HTTP_404/);
    assert.equal(f.calls.length, 3);
    assert.equal([...f.journal.values()][0].phase, 'ready');
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('managed relay preserves each extended grant, capabilities and manifest and refuses undersized devices', async () => {
  for (const [authLength, manifestLength, ...suite] of [
    [441, 613, 16, 1, 3, 2], [473, 645, 17, 2, 3, 2], [670, 692, 0, 0, 0, 3],
  ]) {
    const raw = Buffer.from('010218007f0f000000040004640004000800000004000000', 'hex');
    raw.writeUInt16LE(authLength, 8);
    raw.writeUInt16LE(manifestLength, 10);
    const grant = Buffer.alloc(authLength);
    grant.write('BOTAAUT2'); grant[8] = 2; grant.writeUInt16LE(authLength, 10); grant[30] = 17;
    const document = Buffer.alloc(manifestLength);
    document.write('BOTAMNF2'); document[8] = 2; document.writeUInt16LE(manifestLength, 10);
    [20, 22, 24, 28].forEach((offset, i) => {
      grant.writeUInt16LE(suite[i], offset); document.writeUInt16LE(suite[i], offset - 2);
    });
    hash(grant).copy(document, 228);
    const proof = { ...evidence, manifest_length: manifestLength, manifest_sha256: [...hash(document)] };
    const handler = (url, request) => {
      if (url.endsWith('/sessions')) {
        assert.equal(JSON.parse(request.body).capabilities_base64, raw.toString('base64'));
        return response(url, 201, session({ authorization_base64: grant.toString('base64'), authorization_sha256: hex(grant) }));
      }
      if (url.endsWith('/manifest')) {
        assert.equal(JSON.parse(request.body).manifest_base64, document.toString('base64'));
        return response(url, 202, {});
      }
      return baseHandler(url, request);
    };
    const prepare = f => f.backend.prepare(JSON.stringify(input('upload-1', {
      capability: { rawValueHex: raw.toString('hex'), flags: 0xf7f },
    })));
    const f = fixture(handler);
    try {
      await prepare(f);
      const material = f.materials.get('upload-1');
      assert.deepEqual(Buffer.from(await material.authorization(f.context())), grant);
      f.core.codec('validateEncryptedUploadV2Manifest', { authorization: [...grant], manifest: [...document] });
      const altered = Buffer.from(document); altered[228] ^= 1;
      assert.throws(() => f.core.codec('validateEncryptedUploadV2Manifest', { authorization: [...grant], manifest: [...altered] }));
      await material.submitManifest(document, proof, f.context());
      assert.ok(f.calls.some(call => call.url.endsWith('/manifest')));
    } finally { await f.backend.dispose(); f.core.dispose?.(); }
    raw.writeUInt16LE(manifestLength - 1, 10);
    const limited = fixture(handler);
    try {
      await assert.rejects(prepare(limited));
      assert.equal(limited.materials.size, 0);
    } finally { await limited.backend.dispose(); limited.core.dispose?.(); }
  }
});

const preparePath = '/dashboard/projects/p/devices/dev_1/encrypted-upload-v2/prepare';
const challenge = { needs_nonce: true };
const conflict = { error: { code: 'encrypted_upload_v2_session_conflict' } };
const published = { state: 'published', plaintext_length: 608,
  completion_receipt_base64: receipt.toString('base64'), completion_receipt_sha256: hex(receipt) };
const original = { recordingId: 'rec_1', sessionId: SESSION, ownerRevision: 2 };
const wifiCaps = '020210001f0000000300b900b600b600';
const requestFor = (id, channel = 'ble', priorJournalEntry) => {
  const value = dashboardInput(id);
  if (channel === 'local_wifi') value.capability.localWifiRawValueHex = wifiCaps;
  if (priorJournalEntry) value.priorJournalEntry = priorJournalEntry;
  return JSON.stringify(value);
};
const prepared = (extra = {}, nonce = 7) => {
  const auth = Buffer.from(authorization).fill(nonce, 136, 152);
  return { recording_id: 'rec_1', ...session({ authorization_base64: auth.toString('base64'), authorization_sha256: hex(auth), ...extra }) };
};
const owner = f => [...f.journal].find(([key]) => key.startsWith('managed-encrypted-v2/'))?.[1];
const inspect = (f, id = 'inspect') => {
  const { scope, recording } = dashboardInput(id);
  return f.backend.inspectManagedRecovery(JSON.stringify({ scope, recording }), new AbortController().signal);
};

for (const lost of [false, true]) test('Dashboard prepares one recording by capture and re-enters after restart, lost reply: ' + lost, async () => {
  let created = false;
  const f = fixture((url, req) => {
    const body = JSON.parse(req.body);
    if (created) return response(url, 200, prepared());
    if (!body.auth_nonce_base64) return response(url, 200, challenge);
    created = true;
    if (lost) throw new TypeError('response lost');
    return response(url, 201, prepared());
  });
  try {
    f.nonceState.value = '07'.repeat(16);
    const first = f.backend.prepare(requestFor('first'));
    if (lost) {
      await assert.rejects(first, { code: 'BOTA_UPLOAD_TRANSPORT' });
      assert.equal(owner(f).phase, 'recording_create_unknown');
      assert.equal(await inspect(f), undefined);
    } else {
      assert.equal(JSON.parse(await first).recordingId, 'rec_1');
      await f.backend.cancel('first');
    }
    await f.backend.dispose();
    f.backend = createJsEncryptedUploadV2Backend(f.options);
    assert.equal(JSON.parse(await f.backend.prepare(requestFor('again'))).uploadSessionId, SESSION);
    assert.equal(f.calls.length, 3);
    assert.ok(f.calls.every(call => call.url.endsWith(preparePath)));
    const [lookup, issued, resumed] = f.calls.map(call => JSON.parse(call.request.body));
    assert.deepEqual(lookup, { binding_generation: 2, recording_uuid: UUID, recording_generation: 3,
      storage_format: 'bota_enc_v2', channel: 'ble', capabilities_base64: Buffer.alloc(24).toString('base64'),
      ciphertext_length: 900, ciphertext_sha256: ciphertextHash, end_user_id: 'eu_1', allow_create: true,
      metadata: { started_at: '2024-01-01T00:00:00.123Z', ended_at: '2024-01-01T00:00:01.123Z' } });
    assert.deepEqual(issued, { ...lookup, auth_nonce_base64: Buffer.alloc(16, 7).toString('base64') });
    assert.equal(resumed.allow_create, lost);
    assert.equal(resumed.expected_recording_id, lost ? undefined : 'rec_1');
    assert.deepEqual(await inspect(f), { transport: 'ble' });
    assert.deepEqual(owner(f).entry, original);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('a legacy recording-only pointer constrains creation to that ID and accepts a concurrent winner', async () => {
  const f = fixture((url, req) => response(url, 200, JSON.parse(req.body).auth_nonce_base64 ? prepared() : challenge));
  try {
    f.nonceState.value = '07'.repeat(16);
    const result = await f.backend.prepareWithRecovery(requestFor('legacy', 'ble', { recordingId: 'rec_1' }), 'session_create_unknown');
    assert.equal(JSON.parse(result).uploadSessionId, SESSION);
    assert.equal(f.calls.length, 2);
    for (const call of f.calls) assert.equal(JSON.parse(call.request.body).expected_recording_id, 'rec_1');
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

for (const [status, body, expected] of [
  [404, {}, /BOTA_UPLOAD_HTTP_404/], [409, { error: { code: 'another_conflict' } }, /BOTA_UPLOAD_HTTP_409/],
  [409, conflict, { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' }], [200, null, { code: 'BOTA_UPLOAD_INVALID_DOCUMENT' }],
  [200, prepared({ recording_id: 'rec_other' }), { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' }],
  [200, prepared({ ciphertext_length: 901 }), { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' }],
  [200, prepared({ session_id: SUCCESSOR }), { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' }],
  [200, prepared({ channel: 'wifi' }), { code: 'BOTA_UPLOAD_DIRECT_OWNER' }],
  [200, challenge, { code: 'BOTA_UPLOAD_INVALID_DOCUMENT' }],
  [201, prepared(), { code: 'BOTA_UPLOAD_INVALID_DOCUMENT' }],
]) test('unsafe or unsupported prepare never falls back to a second write: ' + status + ' ' + (body?.channel ?? body?.error?.code ?? body?.recording_id ?? 'empty'), async () => {
  const f = fixture(url => response(url, status, body));
  try {
    await assert.rejects(f.backend.prepare(requestFor('closed', 'ble', original)), expected);
    assert.equal(f.calls.length, 1);
    assert.equal(JSON.parse(f.calls[0].request.body).allow_create, false);
    assert.equal(f.nonceState.reads, 0);
    assert.deepEqual(owner(f).entry, original);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('app publication evidence forbids creation even with no local pointer', async () => {
  const f = fixture(url => response(url, 200, challenge));
  try {
    await assert.rejects(f.backend.prepareWithRecovery(requestFor('closed'), undefined, undefined, { allowCreate: false }),
      { code: 'BOTA_UPLOAD_INVALID_DOCUMENT' });
    assert.equal(JSON.parse(f.calls[0].request.body).allow_create, false);
    assert.equal(f.nonceState.reads, 0);
    assert.equal(f.journal.size, 0);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('an exact tombstone persists without a pointer and stops later attempts', async () => {
  const f = fixture(url => response(url, 410, { error: { code: 'encrypted_upload_v2_recording_deleted' } }));
  try {
    for (const id of ['first', 'again']) await assert.rejects(f.backend.prepare(requestFor(id)), { code: 'BOTA_UPLOAD_RECORDING_DELETED' });
    assert.equal(f.calls.length, 1);
    assert.equal(owner(f).phase, 'recording_deleted');
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

for (const [target, marked] of [['ble', false], ['local_wifi', false], ['local_wifi', true]]) {
test('signed handoff and restart retain the exact prior owner when switching to ' + target + (marked ? ' marked' : ''), async () => {
  const source = target === 'ble' ? 'local_wifi' : 'ble';
  const request = (id, entry) => {
    const input = JSON.parse(requestFor(id, target, entry));
    if (marked) input.recording.markersRequired = true;
    return JSON.stringify(input);
  };
  const old = prepared({ channel: source });
  const next = { channel: target, session_id: SUCCESSOR, owner_revision: 3, ...(marked ? { markers_required: true } : {}) };
  const child = prepared(next);
  let moved = false, wrongNonce = true;
  const f = fixture((url, req) => {
    if (url.endsWith(preparePath)) return response(url, 200, moved ? child : old);
    if (url.endsWith(SESSION)) return response(url, 200, { ...old, state: 'expired' });
    if (url.endsWith('/recover')) { moved = true; return response(url, 200, child); }
    if (url.endsWith(SUCCESSOR)) return response(url, 200, wrongNonce ?
      prepared(next, 3) : child);
    if (marked && url.endsWith(SUCCESSOR + '/markers/authorization?owner_revision=3')) {
      const marker = Buffer.alloc(280, 3);
      return response(url, 200, { profile: 'recording-markers/1', context_base64: Buffer.alloc(176, 2).toString('base64'),
        authorization_base64: marker.toString('base64'), authorization_sha256: hex(marker) });
    }
    throw new Error('unexpected request');
  });
  try {
    f.nonceState.value = '07'.repeat(16);
    await assert.rejects(f.backend.prepare(request('lost')), { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' });
    assert.deepEqual(owner(f).entry, original);
    assert.equal(owner(f).recoveryRoute.channel, target);
    assert.equal(owner(f).localRecoveryParents, undefined);
    wrongNonce = false;
    await f.backend.dispose();
    f.backend = createJsEncryptedUploadV2Backend(f.options);
    const imported = { priorAuthorizationNonceSha256: hex(Buffer.alloc(16, 7)), priorRecoveryNonceBase64: Buffer.alloc(16, 9).toString('base64') };
    for (const id of ['retry', 'restart']) {
      const result = JSON.parse(await f.backend.prepareWithRecovery(request(id, original), undefined, undefined, imported));
      assert.equal(result.uploadSessionId, SUCCESSOR);
      assert.deepEqual(f.materials.get(id).transfer, { transport: target, published: false, previousOwner: { sessionId: SESSION, ownerRevision: 2 } });
      await f.backend.cancel(id);
    }
    const writes = f.calls.filter(call => call.url.endsWith('/recover'));
    assert.equal(writes.length, 2);
    assert.deepEqual(JSON.parse(writes[0].request.body), JSON.parse(writes[1].request.body));
    const body = JSON.parse(writes[0].request.body);
    assert.equal(body.reason, 'channel_changed');
    assert.equal(body.channel, target);
    assert.equal(body.owner_revision, 2);
    assert.equal(body.local_wifi_capabilities_base64, target === 'local_wifi' ? Buffer.from(wifiCaps, 'hex').toString('base64') : undefined);
    assert.equal(owner(f).recoveryNonceBase64, undefined);
    assert.equal(owner(f).recoveryRoute, undefined);
    assert.deepEqual(owner(f).localRecoveryParents, [original]);
    const { scope, recording } = JSON.parse(request('inspect'));
    assert.deepEqual(await f.backend.inspectManagedRecovery(JSON.stringify({ scope, recording }), new AbortController().signal),
      { transport: target });
  } finally { await f.backend.dispose(); f.core.dispose(); }
});
}

for (const source of ['ble', 'local_wifi']) test('published ' + source + ' uses the original confirmation route and receipt, no cloud replay', async () => {
  let corrupt = true;
  const f = fixture(url => response(url, 200, prepared({ channel: source, ...published,
    ...(corrupt ? { completion_receipt_sha256: '00'.repeat(32) } : {}) })));
  try {
    const states = [];
    const request = id => requestFor(id, source === 'ble' ? 'local_wifi' : 'ble');
    await f.backend.prepareWithRecovery(request('bad'), undefined, async state => states.push(state));
    assert.deepEqual(states, ['reconciling', 'awaiting_device_confirmation']);
    await assert.rejects(f.materials.get('bad').finalize(evidence, f.context('bad')), { code: 'BOTA_UPLOAD_INVALID_DOCUMENT' });
    await f.backend.cancel('bad');
    assert.equal(f.journal.size, 1);
    corrupt = false;
    await f.backend.prepare(request('good'));
    const m = f.materials.get('good'), ctx = f.context('good');
    assert.deepEqual(m.transfer, { transport: source, published: true });
    assert.equal(await m.reconcileStaging(manifest, evidence, ctx), false);
    await m.stageCiphertext(f.sink, evidence, ctx);
    await m.submitManifest(manifest, evidence, ctx);
    await m.finalize(evidence, ctx);
    assert.deepEqual(Buffer.from(await m.completionReceipt(evidence, ctx)), receipt);
    await assert.rejects(f.backend.complete('good'), { code: 'BOTA_UPLOAD_STATE' });
    await m.confirmed(ctx);
    await f.backend.complete('good');
    assert.equal(f.journal.size, 0);
    assert.equal(f.uploads.length, 0);
    assert.equal(f.nonceState.reads, 0);
    assert.equal(f.calls.length, 2);
    assert.ok(f.calls.every(call => call.url.endsWith(preparePath)));
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('processing waits for publication under the same owner before any device or upload work', async () => {
  const f = fixture((url, request, calls) => response(url, 200, prepared({ channel: 'local_wifi',
    ...(calls.length < 3 ? { state: calls.length === 1 ? 'ready' : 'processing' } : published) })));
  try {
    await f.backend.prepare(requestFor('wait'));
    assert.deepEqual(f.calls.map(c => c.request.method), ['POST', 'GET', 'GET']);
    assert.equal(f.nonceState.reads, 0);
    assert.deepEqual(f.materials.get('wait').transfer, { transport: 'local_wifi', published: true });
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

for (const [status, second, expected] of [
  [200, challenge, 'BOTA_UPLOAD_INVALID_DOCUMENT'],
  [201, prepared({}, 8), 'BOTA_UPLOAD_IDENTITY_CONFLICT'],
]) test('new creation cannot loop or adopt a grant for another nonce (' + status + ')', async () => {
  const f = fixture((url, req) => JSON.parse(req.body).auth_nonce_base64
    ? response(url, status, second) : response(url, 200, challenge));
  try {
    f.nonceState.value = '07'.repeat(16);
    await assert.rejects(f.backend.prepare(requestFor('issue')), { code: expected });
    assert.equal(f.calls.length, 2);
    assert.equal(f.materials.size, 0);
    assert.equal(owner(f).phase, 'recording_create_unknown');
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('import native recovery evidence once, including a lost same-channel response', async () => {
  const child = prepared({ session_id: SUCCESSOR, owner_revision: 3 }, 9);
  const f = fixture(url => {
    if (url.endsWith(preparePath) || url.endsWith(SUCCESSOR) || url.endsWith('/recover')) return response(url, 200, child);
    if (url.endsWith(SESSION)) return response(url, 200, prepared({ state: 'expired' }));
    throw new Error('unexpected request');
  });
  try {
    f.nonceState.value = '09'.repeat(16);
    const imported = { priorAuthorizationNonceSha256: hex(Buffer.alloc(16, 7)),
      priorRecoveryNonceBase64: Buffer.alloc(16, 9).toString('base64') };
    for (const id of ['import', 'again']) {
      await f.backend.prepareWithRecovery(requestFor(id, 'ble', original), undefined, undefined, imported);
      assert.equal(owner(f).entry.sessionId, SUCCESSOR);
      assert.equal(owner(f).recoveryNonceBase64, undefined);
      await f.backend.cancel(id);
    }
    const replays = f.calls.filter(call => call.url.endsWith('/recover'));
    assert.equal(replays.length, 1);
    assert.equal(JSON.parse(replays[0].request.body).auth_nonce_base64, imported.priorRecoveryNonceBase64);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('a failed app publication write stops before device material handoff and retains the owner', async () => {
  const f = fixture(url => response(url, 200, prepared(published)));
  try {
    await assert.rejects(f.backend.prepareWithRecovery(requestFor('stopped'), undefined, async state => {
      if (state === 'awaiting_device_confirmation') throw new Error('cannot save app state');
    }), /cannot save app state/);
    assert.deepEqual(owner(f).entry, original);
    assert.equal(f.materials.size, 0);
    await f.backend.prepare(requestFor('again'));
    assert.equal(f.materials.get('again').transfer.published, true);
    assert.equal(f.calls.length, 2);
    assert.equal(JSON.parse(f.calls[1].request.body).allow_create, false);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

function retainWifiCheckpoint(f) {
  const value = dashboardInput('checkpoint'), scope = f.options.persistence.namespace;
  const identity = f.core.codec('encryptedUploadV2LocalIdentity', { scope, serialNumber: value.scope.serialNumber, recording: value.recording });
  const checkpoint = { version: 1, upload_session_uuid: [...Buffer.from(SESSION.replaceAll('-', ''), 'hex')],
    recording_uuid: [...Buffer.from(UUID.replaceAll('-', ''), 'hex')], recording_generation: 3, owner_revision: 2,
    ciphertext_length: '900', ciphertext_sha256: [...hash(ciphertext)], manifest_sha256: [...hash(manifest)],
    next_ciphertext_offset: '900', prefix_sha256: [...hash(ciphertext)] };
  const key = 'encrypted-upload-v2/' + identity.journalKey + '/local-wifi';
  f.journal.set(key, { scope, sinkId: 'opaque-file', checkpoint });
  return { key, checkpoint };
}

test('a stranded Wi-Fi checkpoint cannot authorize another rotation without a proven parent', async () => {
  const child = prepared({ channel: 'local_wifi', session_id: SUCCESSOR, owner_revision: 3 });
  const f = fixture(url => response(url, 200, child));
  const { key, checkpoint } = retainWifiCheckpoint(f);
  try {
    for (const id of ['missing', 'restart']) {
      await assert.rejects(f.backend.prepare(requestFor(id)), { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' });
      assert.deepEqual(f.journal.get(key).checkpoint, checkpoint);
    }
    assert.equal(f.calls.length, 2);
    assert.ok(f.calls.every(c => c.url.endsWith(preparePath) && !JSON.parse(c.request.body).allow_create));
    assert.equal(f.nonceState.reads, 0);
    assert.equal(f.materials.size, 0);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('an imported recovery nonce can prove a retained Wi-Fi parent after a lost reply', async () => {
  const child = prepared({ channel: 'local_wifi', session_id: SUCCESSOR, owner_revision: 3 }, 9);
  const f = fixture(url => response(url, 200, url.endsWith(SESSION) ? prepared({ channel: 'local_wifi', state: 'expired' }) : child));
  const { checkpoint } = retainWifiCheckpoint(f);
  try {
    f.nonceState.value = '09'.repeat(16);
    await f.backend.prepareWithRecovery(requestFor('resume', 'local_wifi', original), undefined, undefined, {
      priorAuthorizationNonceSha256: hex(Buffer.alloc(16, 7)), priorRecoveryNonceBase64: Buffer.alloc(16, 9).toString('base64') });
    const recovery = await f.materials.get('resume').localWifiRecovery(checkpoint, f.context('resume'));
    assert.equal(recovery.previous_owner_revision, 2);
    assert.equal(recovery.owner_revision, 3);
    assert.equal(f.calls.filter(c => c.url.endsWith('/recover')).length, 1);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

for (const scenario of ['valid', 'replaced', 'short', 'malformed', 'grew', 'cancelled']) {
  test('managed PUT rechecks native source proof: ' + scenario, async () => {
    const stop = new AbortController();
    const calls = [];
    const f = stagingFixture(url => response(url, 200, renewedTarget), { files: {
      async metadata() { assert.fail('source proof unexpectedly requested a full metadata scan'); },
      async read() { assert.fail('source proof crossed the JS bridge'); },
      async durableLength() {
        calls.push('length');
        return scenario === 'grew' && calls.length > 1 ? '901' : '900';
      },
      async inspectPrefix(handle, prefix) {
        assert.equal(handle, f.sink);
        assert.equal(prefix, '900');
        calls.push('inspect');
        if (scenario === 'cancelled') stop.abort();
        return { durableUnits: scenario === 'short' ? '899' : '900',
          sha256: scenario === 'replaced' ? '00'.repeat(32) : scenario === 'malformed' ? 'bad' : ciphertextHash };
      },
    } });
    try {
      const operation = f.stage('upload-1', stop.signal);
      if (scenario === 'valid') {
        await operation;
        assert.deepEqual(calls, ['length', 'inspect', 'length']);
        assert.equal(f.uploads.length, 1);
      } else {
        await assert.rejects(operation);
        assert(calls.includes('inspect'));
        assert.equal(f.uploads.length, 0);
      }
    } finally { await f.backend.dispose(); f.core.dispose?.(); }
  });
}

for (const echoed of [true, false, undefined]) test('Dashboard marked local WiFi admission checks the persisted requirement: ' + echoed, async () => {
  const marker = Buffer.alloc(280, 3);
  const f = fixture((url, req) => {
    if (url.endsWith(preparePath)) {
      const body = JSON.parse(req.body);
      assert.equal(body.channel, 'local_wifi');
      assert.equal(body.markers_required, true);
      assert.equal(body.local_wifi_capabilities_base64, Buffer.from(wifiCaps, 'hex').toString('base64'));
      if (!body.auth_nonce_base64) return response(url, 200, challenge);
      return response(url, 201, prepared({ channel: 'local_wifi', markers_required: echoed }));
    }
    if (url.includes('/markers/authorization?')) return response(url, 200, { profile: 'recording-markers/1',
      context_base64: Buffer.alloc(176, 2).toString('base64'), authorization_base64: marker.toString('base64'),
      authorization_sha256: hex(marker) });
    throw new Error('unexpected request');
  });
  try {
    f.nonceState.value = '07'.repeat(16);
    const input = JSON.parse(requestFor('marked-wifi', 'local_wifi'));
    input.recording.markersRequired = true;
    const task = f.backend.prepare(JSON.stringify(input));
    if (echoed) {
      await task;
      const material = f.materials.get('marked-wifi');
      assert.equal((await material.authorization(f.context('marked-wifi'))).length, 864);
    } else {
      await assert.rejects(task, { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' });
      assert.equal(f.materials.size, 0);
      assert.equal(f.calls.some(c => c.url.includes('/markers/')), false);
    }
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

for (const target of ['local_wifi', 'ble']) test('marked channel change retains the marker requirement when switching to ' + target, async () => {
  const source = target === 'ble' ? 'local_wifi' : 'ble';
  const channel = name => ({ channel: name, ...(name === 'local_wifi' ? { markers_required: true } : {}) });
  const child = prepared({ ...channel(target), session_id: SUCCESSOR, owner_revision: 3 });
  const marker = Buffer.alloc(280, 3);
  const f = fixture((url, req) => {
    if (url.endsWith(preparePath)) return response(url, 200, prepared(channel(source)));
    if (url.endsWith('/recover')) return response(url, 200, child);
    if (url.endsWith(SUCCESSOR)) return response(url, 200, child);
    if (url.endsWith(SUCCESSOR + '/markers/authorization?owner_revision=3')) return response(url, 200, {
      profile: 'recording-markers/1', context_base64: Buffer.alloc(176, 2).toString('base64'),
      authorization_base64: marker.toString('base64'), authorization_sha256: hex(marker) });
    throw new Error('unexpected request ' + req.method);
  });
  try {
    f.nonceState.value = '07'.repeat(16);
    const request = JSON.parse(requestFor('switch', target));
    request.recording.markersRequired = true;
    await f.backend.prepare(JSON.stringify(request));
    const writes = f.calls.filter(call => call.url.endsWith('/recover'));
    assert.equal(writes.length, 1);
    const body = JSON.parse(writes[0].request.body);
    assert.equal(body.reason, 'channel_changed');
    assert.equal(body.channel, target);
    assert.equal(body.markers_required, target === 'local_wifi' ? true : undefined);
    assert.deepEqual(owner(f).localRecoveryParents, [original]);
    const m = f.materials.get('switch');
    assert.equal((await m.authorization(f.context('switch'))).length, 864);
    assert.equal(m.transfer.transport, target);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('marked BLE resumes on its verified parent after a denied local switch', async () => {
  const marker = Buffer.alloc(280, 3);
  let rejected = 0;
  const f = fixture((url, req) => {
    if (url.endsWith(preparePath)) return response(url, 200, prepared());
    if (url.endsWith('/recover')) {
      const body = JSON.parse(req.body);
      assert.equal(body.channel, 'local_wifi');
      assert.equal(body.markers_required, true);
      rejected++;
      return response(url, 503, { error: { code: 'encrypted_upload_v2_unavailable' } });
    }
    if (url.endsWith(SESSION + '/markers/authorization?owner_revision=2')) return response(url, 200, {
      profile: 'recording-markers/1', context_base64: Buffer.alloc(176, 2).toString('base64'),
      authorization_base64: marker.toString('base64'), authorization_sha256: hex(marker) });
    throw new Error('Unexpected request');
  });
  const marked = (id, target) => {
    const request = JSON.parse(requestFor(id, target));
    request.recording.markersRequired = true;
    return JSON.stringify(request);
  };
  try {
    f.nonceState.value = '07'.repeat(16);
    await f.backend.prepare(marked('before', 'ble'));
    await f.backend.cancel('before');
    await assert.rejects(f.backend.prepare(marked('disabled', 'local_wifi')), { status: 503 });
    assert.equal(owner(f).recoveryRoute.channel, 'local_wifi');
    const failedAttempts = rejected;
    assert.ok(failedAttempts > 0);
    await f.backend.dispose();
    f.backend = createJsEncryptedUploadV2Backend(f.options);
    const result = await f.backend.prepare(marked('after', 'ble'));
    assert.equal(JSON.parse(result).uploadSessionId, SESSION);
    assert.equal(rejected, failedAttempts);
    assert.equal(owner(f).recoveryRoute, undefined);
    assert.equal(owner(f).recoveryNonceBase64, undefined);
    assert.equal(f.materials.get('after').transfer.transport, 'ble');
    assert.equal((await f.materials.get('after').authorization(f.context('after'))).length, 864);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('marked BLE retry cannot wait forever for a local batch missing after manifest acceptance', async () => {
  const f = fixture(url => response(url, 200, prepared({ channel: 'local_wifi', markers_required: true, state: 'ready' })));
  try {
    const request = dashboardInput('resume');
    request.recording.markersRequired = true;
    await assert.rejects(f.backend.prepare(JSON.stringify(request)), { code: 'BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED' });
    assert.equal(f.calls.length, 1);
    assert.equal(owner(f).transport, 'local_wifi');
    assert.equal(f.nonceState.reads, 0);
    assert.equal(f.materials.size, 0);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('Dashboard keeps legacy grants unless both the app and server opt in', async () => {
  for (const [config, server] of [[{}, true], [{ blePrefixResume: true }, true], [{ relayLease: true }, false]]) {
    const f = fixture((url, req) => {
      assert.ok(url.endsWith(preparePath));
      assert.equal(req.headers['X-Bota-Upload-Lease'], config.relayLease ? '1' : undefined);
      assert.equal(req.headers['X-Bota-Wifi-Handover'], config.relayLease ? '2' : undefined);
      return response(url, 200, prepared(server ? { lease_supported: true } : {}));
    }, config);
    try {
      f.nonceState.value = '07'.repeat(16);
      f.options.fetch.supportsFileRange = true;
      await f.backend.prepare(requestFor('legacy'));
      assert.equal(f.backend.remainingRelayMs('legacy'), undefined);
      assert.equal(f.materials.get('legacy').onDurableProgress, undefined);
      assert.equal(f.materials.get('legacy').transfer.blePrefixResume, undefined);
    } finally { await f.backend.dispose(); f.core.dispose(); }
  }
});

test('Dashboard renewable relay uses the original owner, observes durable offset and renews before expiry', async () => {
  let clock = 1704067200000;
  let count = 0;
  const expires = clock + 900000;
  const f = fixture((url, req) => {
    assert.equal(req.headers['X-Bota-Upload-Lease'], '1');
    assert.equal(req.headers['X-Bota-Wifi-Handover'], url.endsWith(preparePath) ? '2' : undefined);
    if (url.endsWith(preparePath)) return response(url, 200, prepared({ lease_supported: true, expires_at: new Date(expires).toISOString() }));
    assert.ok(url.endsWith(SESSION + '/lease'));
    count++;
    assert.deepEqual(JSON.parse(req.body), { owner_revision: 2, phase: 'device', completed_bytes: 500 });
    return response(url, 200, { session_id: SESSION, owner_revision: 2, expires_at: new Date(clock + 900000).toISOString() });
  }, { relayLease: true, now: () => clock });
  try {
    f.nonceState.value = '07'.repeat(16);
    await f.backend.prepare(requestFor('relay'));
    const material = f.materials.get('relay');
    await material.onDurableProgress('250', f.context('relay'));
    assert.equal(count, 0);
    clock += 730000;
    await material.onDurableProgress('500', f.context('relay'));
    await material.onDurableProgress('500', f.context('relay'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(count, 1);
    assert.ok(f.backend.remainingRelayMs('relay') > 890000);
    assert.equal(owner(f).entry.sessionId, SESSION);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

for (const restored of [false,true]) test('Dashboard file range starts at the cloud offset and replays only the lost final acknowledgement '+restored, async () => {
  const size = 2097169;
  const digest = hex(Buffer.alloc(size, 7));
  const capture = dashboardInput('range');
  Object.assign(capture.recording, { ciphertextLength: String(size), ciphertextSha256: digest, plaintextLength: String(size - 292) });
  const proof = { ...evidence, ciphertext_length: String(size), ciphertext_sha256: Array.from(Buffer.from(digest, 'hex')) };
  const sent = [];
  const f = fixture((url, req) => {
    if (url.endsWith(preparePath)) return response(url, 200, prepared({ lease_supported: true, ciphertext_length: size, ciphertext_sha256: digest }));
    if (url.endsWith('/manifest')) return response(url, 409, { error: { code: 'encrypted_upload_v2_staging_missing' } });
    if (url.endsWith('/parts/restore')) {
      assert.equal(restored,true);
      assert.deepEqual(JSON.parse(req.body),{action:'restore'});
      return response(url,200,{upload_id:SESSION,writer_epoch:1,current_offset:1048576,complete:false,restore_pending:false});
    }
    assert.ok(url.endsWith(SESSION + '/parts'));
    assert.equal(req.headers['X-Bota-Owner-Revision'], '2');
    const ack = { upload_id: SESSION, writer_epoch: 1, complete: false };
    if (req.method === 'GET') return response(url, 200, { ...ack, current_offset: restored?0:1048576, restore_pending:restored });
    assert.equal(req.headers['Content-Type'], 'application/octet-stream');
    assert.equal(req.headers['X-Bota-Upload-Offset'], req.fileRange.offset);
    assert.equal(req.body, undefined);
    assert.equal(req.fileRange.handle, f.sink);
    sent.push([req.fileRange.offset, req.fileRange.length]);
    if (sent.length === 2) throw new TypeError('Lost response');
    const end = Number(req.fileRange.offset) + req.fileRange.length;
    return response(url, 200, { ...ack, current_offset: end, complete: end === size, result: end === size ? 'staged' : 'accepted' });
  }, { relayLease: true, files: { async metadata() { return { durableUnits: String(size) }; },
    async inspectPrefix() { return { durableUnits: String(size), sha256: digest }; } } });
  try {
    f.options.fetch.supportsFileRange = true;
    f.nonceState.value = '07'.repeat(16);
    await f.backend.prepare(JSON.stringify(capture));
    const material = f.materials.get('range');
    assert.equal(await material.reconcileStaging(manifest, proof, f.context('range')), true);
    await material.stageCiphertext(f.sink, proof, f.context('range'));
    assert.deepEqual(sent, [['1048576', 1048576], ['2097152', 17], ['2097152', 17]]);
    assert.equal(f.uploads.length, 0);
    await assert.rejects(f.backend.complete('range'), { code: 'BOTA_UPLOAD_STATE' });
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

for (const [option, lease, allowed] of [[true, true, true], [false, true, false], [true, false, false]]) {
  test('Wi-Fi proposal with no BLE history requires both gates, option=' + option + ', lease=' + lease, async () => {
    const prior = prepared({ channel: 'local_wifi' }, 6);
    const child = prepared({ session_id: SUCCESSOR, owner_revision: 3, lease_supported: lease });
    const f = fixture(url => response(url, 200, url.endsWith(preparePath) || url.endsWith(SESSION) ? prior : child),
      { relayLease: true, blePrefixResume: true, wifiPrefixResume: option });
    try {
      const { checkpoint } = retainWifiCheckpoint(f);
      Object.assign(checkpoint, { next_ciphertext_offset: '640', prefix_sha256: [...hash(ciphertext.subarray(0, 640))] });
      f.nonceState.value = '07'.repeat(16);
      const result = JSON.parse(await f.backend.prepare(requestFor('wifi-only')));
      assert.equal(result.uploadSessionId, SUCCESSOR);
      assert.equal(JSON.parse(f.calls[0].request.body).allow_create, false);
      assert.equal(f.calls.filter(row => row.url.endsWith('/recover')).length, 1);
      const transfer = f.materials.get('wifi-only').transfer;
      assert.equal(transfer.wifiPrefixResume === true, allowed);
      const negotiate=f.materials.get('wifi-only').negotiatePrefix;
      if (lease) {
        assert.equal(negotiate(3).wifiPrefixResume,true);
        assert.equal(negotiate(1).wifiPrefixResume,undefined);
        assert.equal(negotiate(0).blePrefixResume,undefined);
      } else assert.equal(negotiate,undefined);
      assert.deepEqual(transfer.previousOwner, { sessionId: SESSION, ownerRevision: 2 });
      assert.equal(transfer.previousBleOwner, undefined);
    } finally { await f.backend.dispose(); f.core.dispose(); }
  });
}

test('a round trip proves the retained BLE owner and Wi-Fi owner independently across restarts', async () => {
  const last = '33112233-4455-6677-8899-aabbccddeeff';
  const grants = [
    prepared({ lease_supported: true }, 6),
    prepared({ channel: 'local_wifi', session_id: SUCCESSOR, owner_revision: 3, lease_supported: true }),
    prepared({ session_id: last, owner_revision: 4, lease_supported: true }, 8),
  ];
  let index = 0;
  const f = fixture((url, req) => {
    if (url.endsWith('/recover')) {
      assert.equal(JSON.parse(req.body).owner_revision, index + 2);
      index++;
    }
    return response(url, 200, grants[index]);
  }, { relayLease: true, blePrefixResume: true, wifiPrefixResume: true });
  const capture = dashboardInput('round-trip');
  const local = { scope: f.options.persistence.namespace, serialNumber: capture.scope.serialNumber, recording: capture.recording };
  const { sinkId, journalKey } = f.core.codec('encryptedUploadV2LocalIdentity', local);
  const key = 'encrypted-upload-v2/' + journalKey;
  const parent = { sessionId: SESSION, ownerRevision: 2 };
  const wifi = { sessionId: SUCCESSOR, ownerRevision: 3 };
  const restart = async id => {
    await f.backend.cancel(id);
    await f.backend.dispose();
    f.backend = createJsEncryptedUploadV2Backend(f.options);
  };
  try {
    const prefix = { next_ciphertext_offset: '216', prefix_sha256: [...hash(ciphertext.subarray(0, 216))] };
    const checkpoint = { ...prefix, device: local.serialNumber, recording: [...Buffer.from(UUID.replaceAll('-', ''), 'hex')],
      recording_generation: 3, upload_session_uuid: [...Buffer.from(SESSION.replaceAll('-', ''), 'hex')],
      owner_revision: 2, transport_session_id: '17', checkpoint_revision: 1, window_packets: 16, data_payload_bytes: 216 };
    f.journal.set(key, { version: 1, scope: local.scope, sinkRegistrationId: sinkId, checkpoint,
      receiverCheckpoint: { ...prefix, revision: 1, highest_contiguous_sequence: 1 } });
    f.nonceState.value = '07'.repeat(16);
    await f.backend.prepare(requestFor('out', 'local_wifi'));
    assert.deepEqual(f.materials.get('out').transfer, { transport: 'local_wifi', published: false,
      blePrefixResume: true, previousOwner: parent });
    await restart('out');
    const retained = retainWifiCheckpoint(f);
    f.journal.get(retained.key).sinkId = sinkId;
    Object.assign(retained.checkpoint, { upload_session_uuid: [...Buffer.from(SUCCESSOR.replaceAll('-', ''), 'hex')],
      owner_revision: 3, next_ciphertext_offset: '640', prefix_sha256: [...hash(ciphertext.subarray(0, 640))] });
    f.nonceState.value = '08'.repeat(16);
    for (const id of ['back', 'reopened']) {
      await f.backend.prepare(requestFor(id));
      assert.deepEqual(f.materials.get(id).transfer, { transport: 'ble', published: false,
        blePrefixResume: true, wifiPrefixResume: true, previousOwner: wifi, previousBleOwner: parent });
      await restart(id);
    }
    assert.equal(index, 2);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('opted-in BLE owner recovery retains exact authorized predecessor through process restart', async () => {
  const prior = prepared({ state: 'expired' });
  const child = prepared({ session_id: SUCCESSOR, owner_revision: 3, lease_supported: true });
  let replaced = false;
  const f = fixture((url, req) => {
    assert.equal(req.headers['X-Bota-Upload-Lease'], '1');
    assert.equal(req.headers['X-Bota-Wifi-Handover'], '2');
    if (url.endsWith(preparePath)) return response(url, 200, replaced ? child : prior);
    if (url.endsWith(SESSION + '/recover')) {
      assert.equal(JSON.parse(req.body).owner_revision, 2);
      replaced = true;
      return response(url, 200, child);
    }
    if (url.endsWith(SUCCESSOR)) return response(url, 200, child);
    throw new Error('Unrelated request');
  }, { relayLease: true, blePrefixResume: true });
  try {
    f.nonceState.value = '07'.repeat(16);
    for (const id of ['recover-grant', 'reopen-grant']) {
      const selection = JSON.parse(await f.backend.prepare(requestFor(id)));
      assert.equal(selection.uploadSessionId, SUCCESSOR);
      assert.deepEqual(f.materials.get(id).transfer, { transport: 'ble', published: false, blePrefixResume: true,
        previousOwner: { sessionId: SESSION, ownerRevision: 2 } });
      await f.backend.cancel(id);
      await f.backend.dispose();
      f.backend = createJsEncryptedUploadV2Backend(f.options);
    }
    assert.equal(f.calls.filter(row => row.url.endsWith('/recover')).length, 1);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});


test('0009 is connection scoped and treats malformed or failed reads as errors',async t=>{
  const {readPrefixFlags}=loadSource('transferCheckpoint.ts');
  const core = createGeneratedJsCore();
  t.after(() => core.dispose());
  const metadata = core.codec('protocolMetadata', {});
  const endpoint = { peripheralId: 'phone', serviceUuid: metadata.SERVICE_BOTA_LOCAL_WIFI,
    characteristicUuid: metadata.CHAR_LOCAL_WIFI_PREFIX };
  const read=effect=>readPrefixFlags(endpoint,effect,{operation:'TransferRecording'});
  for(const flags of [0,1,3])assert.equal(await read(async address=>{
    assert.match(address.characteristicUuid,/^B07A000B-0009-/);
    return Uint8Array.of(1,flags);
  }),flags);
  const missing={code:'characteristic_not_found'};
  assert.equal(await read(async a=>{throw {...a,...missing};}),undefined);
  await assert.rejects(read(async a=>{throw {...a,...missing,peripheralId:'old'};}));
  for(const value of [[1,2],[1,4],[1],[2,3]])await assert.rejects(read(async()=>Uint8Array.from(value)));
});

test('B1 cumulative hashes stay independent when a JS file port lacks inspectPrefix',async()=>{
  const {JsEncryptedUploadV2Host}=loadSource('encryptedUploadV2.ts');
  const core=createGeneratedJsCore(), hosts=[];
  const ctx={operationId:'batch',operation:'TransferRecording',generation:'1',cancellationId:'c',
    signal:new AbortController().signal,addCleanup(){}};
  try {
    for(const k of ['head','second']){
      const sink={scope:'ns',kind:'file',id:k};
      const host=new JsEncryptedUploadV2Host({core,ports:{files:{metadata:async()=>({durableUnits:'0'})},
        persistence:{namespace:'ns'}},journalKey:k,sink,
        request:{local_wifi:true,transport_session_id:k==='head'?'1':'2'},checkOwner(){}});
      host.claim(ctx);
      hosts.push(host);
      await host.inspectFile(sink,'0',false,ctx,true);
    }
  } finally {for(const host of hosts)await host.close();core.dispose();}
});

test('offline replay keeps successful siblings and propagates a single failed action',async()=>{
  const {createManagedEncryptedUploadV2Backend}=loadSource('../encryptedUploadV2Backend.ts');
  const backend=createManagedEncryptedUploadV2Backend({onCredentialsRequested:()=>({remove(){}}),
    async listOfflineDeliveries(){return ['one','two'].map(key=>JSON.stringify({key,
      input:{recording:{uuid:key,generation:1},scope:{serialNumber:'S'}}}));},
    async resumeOfflineDelivery(body){if(JSON.parse(body).recording.uuid==='one')throw Error('offline');return 'pending_confirmation';}
  },{},{baseUrl:'https://example.test/dashboard/projects/p',scopeKey:'p',signal:new AbortController().signal});
  const target={deviceId:'d',serialNumber:'S',bindingGeneration:1,wake:true};
  try{
    const rows=await backend.resumeLocalWifiDeliveries(target);
    assert.deepEqual(rows.map(r=>r.captureKey),['two']);
    await assert.rejects(backend.resumeLocalWifiDeliveries({...target,shouldResume:key=>key==='one'}),/offline/);
  }finally{await backend.dispose();}
});

test('B1 managed sibling keeps the parent registration and owns a separate scoped journal',async()=>{
  const rows=[];
  const second={...input().recording,uuid:'02020202-1234-1234-1234-123456789abc'};
  let batchRequest;
  const f=fixture((url,request)=>{
    if (url.endsWith(SESSION + '/delivery/batch-grant')) {
      batchRequest = request;
      return response(url,409,{});
    }
    assert.ok(url.endsWith(preparePath));
    const tail=JSON.parse(request.body).recording_uuid===second.uuid;
    return response(url,200,prepared({channel:'local_wifi',lease_supported:true,offline_delivery_v1:true,batch_max_items:2,
      ...(tail?{recording_id:'rec_2',session_id:SUCCESSOR,owner_revision:3}:{})}));
  },{relayLease:true,localWifiHandover:true,checkScope(){}});
  f.options.fetch.supportsFileRange=true;
  f.options.files.open=async()=>assert.fail();
  try {
    f.nonceState.value='07'.repeat(16);
    await f.backend.prepareWithRecovery(requestFor('head','local_wifi'),undefined,undefined,{
      batch:{recordings:[second],onState:async(i,s)=>rows.push([i,s]),onAccepted:async()=>{},onStored:async()=>{}}});
    const head=f.materials.get('head');
    const child=await head.batch.prepare(0);
    assert.equal(child.material.recordingId,'rec_2');
    assert.equal(child.decision.uploadSessionId,SUCCESSOR);
    assert.equal(child.decision.ownerRevision,3);
    assert.deepEqual(rows,[[0,'reconciling']]);
    assert.equal(f.materials.get('head'),head);
    await assert.rejects(head.batch.prepare(0));
    const items = [SESSION, SUCCESSOR].map((sessionId, i) => ({
      sessionId, id:String(i), path:String(i), recordingId:'rec_' + (i+1), revision:i+2,
      deliveryId:String(i+1).repeat(32), authorizationSha256:'1'.repeat(64), manifestSha256:'2'.repeat(64),
      envelopeSha256:'3'.repeat(64), descriptorSha256:null, marked:false, deadline:5000,
    }));
    const owner = {batchId:'f'.repeat(32),items,joinBy:3000,deadline:5000,checkOwner(){},now:()=>1};
    await assert.rejects(f.backend.downloadAcceptedBatch(owner, f.context('head')));
    assert.equal(batchRequest.method,'POST');
    assert.equal(batchRequest.headers['X-Bota-Wifi-Handover'],'2');
    assert.equal(JSON.parse(batchRequest.body).items.length,2);
    await f.backend.cancel('head');
    assert.equal(f.materials.size,0);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

for(const channel of ['local_wifi','ble'])test('direct return verifies the successor nonce and recovers after a lost response via '+channel,async()=>{
  const request_id='8'.repeat(32);
  let state='pending', attempts=0;
  const target=prepared({session_id:SUCCESSOR,owner_revision:4,channel,lease_supported:true,offline_delivery_v1:true},9);
  const f=fixture((url,request)=>{
    if (url.endsWith(preparePath)) return response(url,200,prepared({channel:'local_wifi',lease_supported:true,offline_delivery_v1:true,direct_delivery_v1:true}));
    if (url.endsWith('/delivery/direct')){
      if (request.method==='GET') return response(url,200,{state,request_id});
      const body=JSON.parse(request.body);
      assert.equal(body.request_id,request_id);
      if(body.action==='release')return response(url,200,{state,request_id});
      assert.equal(body.channel,channel);
      assert.equal(body.auth_nonce_base64,Buffer.alloc(16,9).toString('base64'));
      state='phone';
      if (++attempts===1) throw new Error('lost return response');
      return response(url,200,{state,request_id,profile:target.profile,session_id:SUCCESSOR,owner_revision:4});
    }
    assert.ok(url.endsWith(SUCCESSOR));
    return response(url,200,target);
  },{relayLease:true,localWifiHandover:true,checkScope(){}});
  f.options.fetch.supportsFileRange=true;
  f.options.files.open=async()=>assert.fail();
  try {
    f.nonceState.value='07'.repeat(16);
    await f.backend.prepare(requestFor('source','local_wifi'));
    const registration=f.materials.get('source').localWifiDelivery;
    registration.onDispatch();registration.onActive();
    await registration.releaseDirect({action:'release',request_id,reader_released:true,
      identity:{session_id:SESSION,owner_revision:2}},f.context('source'));
    await f.backend.cancel('source');
    state='device';
    await assert.rejects(f.backend.prepare(requestFor('owned',channel)),{code:'BOTA_UPLOAD_DIRECT_OWNER'});
    assert.equal(await f.backend.resumeOfflineDelivery(requestFor('poll-device','local_wifi'),true),'await_device_return');
    state='returning';
    assert.equal(await f.backend.resumeOfflineDelivery(requestFor('poll-ready','local_wifi'),true),'return_ble');
    f.nonceState.value='09'.repeat(16);
    const recovered=JSON.parse(await f.backend.prepare(requestFor('return',channel)));
    assert.equal(recovered.uploadSessionId,SUCCESSOR);
    assert.equal(recovered.ownerRevision,4);
    assert.equal(attempts,2);
    assert.equal([...f.journal.keys()].some(k=>k.endsWith('/direct')),false);
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('a direct publication retires only the matching source after the host acknowledges it',async()=>{
  const request_id='8'.repeat(32);
  let state='pending',revision=1;
  const f=fixture((url)=>{
    if(url.endsWith(preparePath)) return response(url,200,prepared({channel:'local_wifi',lease_supported:true,
      offline_delivery_v1:true,direct_delivery_v1:true}));
    assert.ok(url.endsWith('/delivery/direct'));
    return response(url,200,{state,request_id,profile:'encrypted_upload_v2',recording_id:'rec_1',
      session_id:SUCCESSOR,owner_revision:3,source_session_id:SESSION,source_owner_revision:revision,
      completion_receipt_sha256:hex(receipt)});
  },{relayLease:true,localWifiHandover:true,checkScope(){}});
  f.options.fetch.supportsFileRange=true;
  f.options.files.open=async()=>assert.fail();
  try {
    f.nonceState.value='07'.repeat(16);
    await f.backend.prepare(requestFor('source','local_wifi'));
    const registration=f.materials.get('source').localWifiDelivery;
    registration.onDispatch();registration.onActive();
    await registration.releaseDirect({action:'release',request_id,reader_released:true,
      identity:{session_id:SESSION,owner_revision:2}},f.context('source'));
    await f.backend.cancel('source');
    state='published';
    const poll=(op,retire)=>f.backend.resumeOfflineDelivery(requestFor(op,'local_wifi'),true,retire);
    await assert.rejects(poll('stale',assert.fail),{code:'BOTA_UPLOAD_IDENTITY_CONFLICT'});
    revision=2;
    assert.equal(await poll('paused',async()=>false),'direct_published');
    assert.equal([...f.journal.keys()].some(k=>k.endsWith('/direct')),true);
    assert.equal(await poll('retire',async()=>true),'direct_published');
    assert.equal([...f.journal.keys()].some(k=>k.endsWith('/direct')),false);
  } finally {await f.backend.dispose();f.core.dispose();}
});

for (const off of [false,true]) test('BLE recovery of a preaccepted Wi-Fi reader requires scoped OFF '+off,async()=>{
  const prior=prepared({channel:'local_wifi',lease_supported:true,offline_delivery_v1:true});
  const child=prepared({channel:'ble',session_id:SUCCESSOR,owner_revision:3,lease_supported:true},9);
  const acceptance={identity:{session_id:SESSION,owner_revision:2,authorization_sha256:prior.authorization_sha256,
    manifest_sha256:hex(manifest)},state:'accepted',delivery_id:'a'.repeat(32)};
  let probes=0,requests=0;
  const f=fixture((url,req)=>{
    if(url.endsWith(preparePath)||url.endsWith(SESSION))return response(url,200,prior);
    if(url.endsWith('/delivery'))return response(url,200,{...acceptance,committed_bytes:'0'});
    if(url.endsWith('/recover')){
      requests++;
      assert.equal(req.headers['X-Bota-Off-Grant'],'08'.repeat(16));
      assert.equal(req.headers['X-Bota-Partial-Delivery'],acceptance.delivery_id);
      assert.equal(JSON.parse(req.body).channel,'ble');
      return response(url,200,child);
    }
    assert.ok(url.endsWith(SUCCESSOR));
    return response(url,200,child);
  },{relayLease:true,localWifiHandover:true,checkScope(){},verifyWifiOff:async (op,grant)=>{
    probes++;
    assert.equal(op,'ble-resume');
    assert.equal(Buffer.from(grant).toString('hex'),'08'.repeat(16));
    if(!off)throw Object.assign(new Error(),{code:'BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED'});
  }});
  f.options.fetch.supportsFileRange=true;
  f.options.files.open=async()=>assert.fail();
  try {
    const input=requestFor('hotspot','local_wifi');
    f.nonceState.value='07'.repeat(16);
    await f.backend.prepare(input);
    await f.backend.cancel('hotspot');
    const {scope,recording}=JSON.parse(input);
    const {journalKey}=f.core.codec('encryptedUploadV2LocalIdentity',{scope:scope.scopeKey,serialNumber:scope.serialNumber,recording});
    const key='encrypted-upload-v2/'+journalKey+'/local-wifi/';
    const meta={namespace:scope.scopeKey,scope:scope.scopeKey,sinkId:f.sink.id};
    f.journal.set(key+'delivery',{...meta,delivery:{acceptance}});
    f.journal.set(key+'handover',{...meta,phase:'active',grantId:Array(16).fill(8)});
    f.nonceState.value='09'.repeat(16);
    const resume=f.backend.prepare(requestFor('ble-resume','ble'));
    if(!off)await assert.rejects(resume,{code:'BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED'});
    else assert.equal(JSON.parse(await resume).uploadSessionId,SUCCESSOR);
    assert.equal(probes,1);
    assert.equal(requests,off?1:0);
  } finally {await f.backend.dispose();f.core.dispose();}
});

test('offline preaccept requires negotiated managed WiFi and resolves a lost POST via the same session', async () => {
  for (const [client, server] of [[true,true],[false,true],[true,false]]) {
    const ack = { state:'accepted', delivery_id:'a'.repeat(32), identity: { session_id:SESSION, owner_revision:2,
      authorization_sha256:hex(authorization), manifest_sha256:hex(manifest) } };
    const f = fixture((url, request) => {
      if (url.endsWith(preparePath)) return response(url, 200, prepared({ channel:'local_wifi', lease_supported:true,
        offline_delivery_v1:server }));
      assert.ok(url.endsWith('/sessions/' + SESSION + '/preaccept-manifest'));
      if (request.method === 'POST') { assert.equal(JSON.parse(request.body).manifest_base64, manifest.toString('base64')); throw new Error('timeout'); }
      return response(url, 200, ack);
    }, {relayLease:true, preacceptLocalWifiManifest:client, checkScope(){}});
    f.options.fetch.supportsFileRange = true;
    f.options.files.inspectPrefix = async () => assert.fail();
    f.options.files.open = async () => assert.fail();
    try {
      f.nonceState.value = '07'.repeat(16);
      await f.backend.prepare(requestFor('register','local_wifi'));
      const registration = f.materials.get('register').localWifiDelivery;
      if (!client || !server) {assert.equal(registration, undefined); continue;}
      const request = {identity:ack.identity, manifest_base64:manifest.toString('base64')};
      assert.deepEqual(await registration.accept(request, f.context('register')), ack);
      assert.deepEqual(f.calls.slice(-2).map(x => x.request.method), ['POST','GET']);
      await assert.rejects(registration.accept({...request,identity:{...ack.identity,owner_revision:1}}, f.context('register')));
      assert.equal(f.calls.at(-1).request.method, 'GET');
    } finally {await f.backend.dispose();f.core.dispose?.();}
  }
});

test('only verified device confirmation retires the matching delivery journal for a published object', async () => {
  for (const matching of [true, false]) {
    const f = fixture(url => response(url, 200, prepared({channel:'local_wifi',...published})),
      {relayLease:true,preacceptLocalWifiManifest:true});
    try {
      const input = requestFor('finish','local_wifi');
      const {scope,recording} = JSON.parse(input);
      const {journalKey} = f.core.codec('encryptedUploadV2LocalIdentity',
        {scope:scope.scopeKey,serialNumber:scope.serialNumber,recording});
      const key = 'encrypted-upload-v2/' + journalKey + '/local-wifi/delivery';
      const row = {scope:scope.scopeKey, namespace:scope.scopeKey, sinkId:f.sink.id,
        delivery:{ acceptance:{identity:{session_id:matching ? SESSION : SUCCESSOR,owner_revision:2}} }};
      f.journal.set(key, row);
      await f.backend.prepare(input);
      const material = f.materials.get('finish'), ctx = f.context('finish');
      await material.finalize(evidence,ctx);
      await material.completionReceipt(evidence,ctx);
      await assert.rejects(f.backend.complete('finish'), {code:'BOTA_UPLOAD_STATE'});
      assert.deepEqual(f.journal.get(key),row);
      await material.confirmed(ctx);
      await f.backend.complete('finish');
      assert.equal(f.journal.has(key), !matching);
    } finally { await f.backend.dispose();f.core.dispose(); }
  }
});

test('negotiated preacceptance refuses a host that cannot reopen, verify and resume the scoped file', async () => {
  for (const missing of ['scope','range','inspect','open']) {
    const f = fixture(url => response(url, 200, prepared({
      channel:'local_wifi',lease_supported:true,offline_delivery_v1:true,
    })), { relayLease:true,preacceptLocalWifiManifest:true,checkScope:missing === 'scope' ? undefined : () => {} });
    f.nonceState.value = '07'.repeat(16);
    f.options.fetch.supportsFileRange = missing !== 'range';
    if (missing !== 'inspect') f.options.files.inspectPrefix = async () => assert.fail();
    else delete f.options.files.read; // Neither native proof nor streaming readback.
    if (missing !== 'open') f.options.files.open = async () => assert.fail();
    try {
      await assert.rejects(f.backend.prepare(requestFor('wifi','local_wifi')), {code:'unsupported_capability'});
      assert.equal(f.materials.size,0);
    } finally {await f.backend.dispose();f.core.dispose();}
  }
});

test('missing offline journal requests discovery without creating a session or assuming device data loss', async () => {
  const f = fixture(() => assert.fail(), { relayLease:true,preacceptLocalWifiManifest:true,checkScope(){} });
  try {
    assert.equal(await f.backend.resumeOfflineDelivery(requestFor('reinstall','local_wifi'), true), 'needs_reconciliation');
    assert.equal(f.calls.length, 0);
    assert.equal(f.nonceState.reads, 0);
    assert.equal(f.journal.size, 0);
  } finally {await f.backend.dispose();f.core.dispose();}
});

test('reconcile a complete local file with lost FINISH before rotating its owner',async()=>{
  const prior=prepared({channel:'local_wifi',lease_supported:true,offline_delivery_v1:true});
  const child=prepared({channel:'local_wifi',session_id:SUCCESSOR,owner_revision:3,lease_supported:true,offline_delivery_v1:true},9);
  const acceptance={identity:{session_id:SESSION,owner_revision:2,authorization_sha256:prior.authorization_sha256,
    manifest_sha256:hex(manifest)},state:'accepted',delivery_id:'a'.repeat(32)};
  const f=fixture((url,request)=>{
    if(url.endsWith(preparePath)||url.endsWith(SESSION))return response(url,200,prior);
    if(url.endsWith('/recover'))return response(url,200,child);
    assert.ok(url.endsWith(SUCCESSOR));
    return response(url,200,child);
  },{relayLease:true,localWifiHandover:true,checkScope(){}});
  f.options.fetch.supportsFileRange=true;
  f.options.files.open=async()=>assert.fail();
  try {
    const input=requestFor('wifi-start','local_wifi');
    f.nonceState.value='07'.repeat(16);
    await f.backend.prepare(input);
    await f.backend.cancel('wifi-start');
    const {scope,recording}=JSON.parse(input);
    const {journalKey}=f.core.codec('encryptedUploadV2LocalIdentity',{scope:scope.scopeKey,serialNumber:scope.serialNumber,recording});
    const key='encrypted-upload-v2/'+journalKey+'/local-wifi/';
    const meta={namespace:scope.scopeKey,scope:scope.scopeKey,sinkId:f.sink.id};
    f.journal.set(key+'delivery',{...meta,delivery:{acceptance,eof:null,local_bytes:recording.ciphertextLength,
      config:{ciphertext_length:recording.ciphertextLength,prepare:{owner_revision:2,transport_session_id:'7'}}}});
    f.journal.set(key+'handover',{...meta,phase:'active',grantId:Array(16).fill(8),sessionId:'7'});
    f.nonceState.value='09'.repeat(16);
    const current=JSON.parse(await f.backend.prepare(requestFor('wifi-again','local_wifi')));
    assert.equal(f.calls.filter(c=>c.url.endsWith('/recover')).length, 0);
    assert.equal(f.materials.get('wifi-again').transfer.recoveryOnly, 'history');
    assert.equal(current.ownerRevision,2);
  } finally {await f.backend.dispose();f.core.dispose();}
});

test('confirmation-only admission checks the scoped publication without a create, rotation or change of route', async () => {
  let terminal = false;
  const f = fixture(url => response(url, 200, prepared({channel:'local_wifi', ...(terminal ? published : {})})));
  try {
    const check = id => f.backend.prepareWithRecovery(requestFor(id,'local_wifi'),undefined,undefined,
      {confirmationOnly:true,allowCreate:false});
    await assert.rejects(check('missing'));
    assert.equal(f.calls.length,0);
    f.nonceState.value='07'.repeat(16);
    await f.backend.prepare(requestFor('original','local_wifi'));
    await f.backend.cancel('original');
    f.calls.length = 0;
    await assert.rejects(check('not-yet'),{code:'BOTA_UPLOAD_PENDING'});
    terminal = true;
    const preparedOwner = JSON.parse(await check('published'));
    assert.equal(preparedOwner.ownerRevision, 2);
    assert.deepEqual(f.materials.get('published').transfer,
      {transport:'local_wifi',published:true,recoveryOnly:'confirmation'});
    assert.equal(f.calls.length,2);
    assert.ok(f.calls.every(c=>c.url.endsWith(SESSION) && c.request.method==='GET'));
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('a released marked writer cannot cause a phone takeover without a matching identity and original EOF', async () => {
  const request_id = '8'.repeat(32);
  const original = prepared({ channel:'local_wifi', markers_required:true, lease_supported:true,
    marked_offline_delivery_v1:true, marked_direct_v1:true,marked_ble_recovery_v1:true });
  const marker = Buffer.alloc(280, 3);
  const released = { state:'needs_reconciliation', request_id, profile:'encrypted_upload_v2',
    recording_id:'rec_1', session_id:SESSION, owner_revision:2, can_resume_with_eof:true, writer_epoch:'3' };
  const f = fixture((url, req) => {
    if (url.endsWith(preparePath)) return response(url,200,original);
    if (url.includes('/markers/authorization?')) return response(url,200,{ profile:'recording-markers/1',
      context_base64:Buffer.alloc(176,2).toString('base64'), authorization_base64:marker.toString('base64'),
      authorization_sha256:hex(marker) });
    assert.ok(url.endsWith('/delivery/direct'));
    return response(url,200,req.method === 'GET' ? released : { state:'pending', request_id });
  }, { relayLease:true, localWifiHandover:true, checkScope() {}, verifyWifiOff:assert.fail });
  const marked = id => {
    const request = JSON.parse(requestFor(id,'local_wifi'));
    request.recording.markersRequired = true;
    return JSON.stringify(request);
  };
  f.options.fetch.supportsFileRange = true;
  f.options.files.open = async () => assert.fail();
  try {
    f.nonceState.value = '07'.repeat(16);
    delete original.marked_ble_recovery_v1;
    await f.backend.prepare(marked('old-service'));
    assert.equal(f.materials.get('old-service').localWifiDelivery.releaseDirect, undefined);
    await f.backend.cancel('old-service');
    original.marked_ble_recovery_v1 = true;
    await f.backend.prepare(marked('source'));
    const registration = f.materials.get('source').localWifiDelivery;
    registration.onDispatch();
    registration.onActive();
    await registration.releaseDirect({action:'release', request_id, reader_released:true, descriptor_sha256:'1'.repeat(64),
      identity:{ session_id:SESSION, owner_revision:2 }}, f.context('source'));
    await f.backend.cancel('source');
    const {scope,recording} = JSON.parse(marked('read'));
    const {journalKey} = f.core.codec('encryptedUploadV2LocalIdentity',{scope:scope.scopeKey,serialNumber:scope.serialNumber,recording});
    const key = 'encrypted-upload-v2/'+journalKey+'/local-wifi/delivery';
    f.journal.set(key,{namespace:scope.scopeKey,scope:scope.scopeKey,sinkId:f.sink.id,delivery:{eof:null}});
    f.calls.length = 0;
    const poll = op => f.backend.resumeOfflineDelivery(marked(op),true,assert.fail);
    released.owner_revision = 3;
    await assert.rejects(poll('wrong-owner'),{code:'BOTA_UPLOAD_IDENTITY_CONFLICT'});
    released.owner_revision = 2;
    released.writer_epoch = '0';
    await assert.rejects(poll('stale-epoch'),{code:'BOTA_UPLOAD_IDENTITY_CONFLICT'});
    released.writer_epoch = '3';
    assert.equal(await poll('no-eof'),'needs_reconciliation');
    assert.equal(f.calls.length,3);
    assert.ok(f.calls.every(c => c.url.endsWith('/delivery/direct') && c.request.method === 'GET'));
    assert.ok(f.journal.has(key));
  } finally { await f.backend.dispose(); f.core.dispose(); }
});

test('expired marked grant returns via a trusted OFF probe and replays one nonce-bound BLE successor after response loss', async () => {
  const request_id='8'.repeat(32), descriptor_sha256='c'.repeat(64), delivery_id='a'.repeat(32);
  const source=prepared({channel:'local_wifi',markers_required:true,lease_supported:true,
    marked_offline_delivery_v1:true,marked_direct_v1:true,marked_ble_recovery_v1:true});
  const target=prepared({channel:'ble',session_id:SUCCESSOR,owner_revision:3,lease_supported:true},9);
  const marker=Buffer.alloc(280,3);
  const acceptance={state:'accepted',delivery_id,identity:{session_id:SESSION,owner_revision:2,
    authorization_sha256:source.authorization_sha256,manifest_sha256:hex(manifest)}};
  const expired={state:'needs_reconciliation',request_id,descriptor_sha256,delivery_id,can_resume_with_eof:true,
    can_reauthorize_ble:true,writer_epoch:'2',profile:source.profile,recording_id:'rec_1',session_id:SESSION,owner_revision:2};
  const returned={state:'phone',request_id,writer_epoch:'2',marked_ble_return:true,profile:target.profile,
    session_id:SUCCESSOR,owner_revision:3,recording_id:'rec_1'};
  let status=expired, off=false, attempts=0, verified=0, lost=true, swapped=0;
  const f=fixture((url,req)=>{
    if (url.endsWith(preparePath)) return response(url,200,source);
    if (url.includes('/markers/authorization?')) return response(url,200,{profile:'recording-markers/1',
      context_base64:Buffer.alloc(176,2).toString('base64'),authorization_base64:marker.toString('base64'),authorization_sha256:hex(marker)});
    if (url.endsWith('/delivery/direct')) {
      if (req.method==='GET') return response(url,200,status);
      const body=JSON.parse(req.body);
      if (body.action==='release') return response(url,200,{state:'pending',request_id});
      assert.ok(off);
      assert.deepEqual(body,{action:'reauthorize_marked_ble',request_id,descriptor_sha256,delivery_id,off:true,
        writer_epoch:'2',auth_nonce_base64:Buffer.alloc(16,9).toString('base64')});
      attempts++;
      status=returned;
      if (lost) throw new Error('response lost');
      return response(url,200,returned);
    }
    assert.ok(url.endsWith(SUCCESSOR),url);
    return response(url,200,target);
  },{relayLease:true,localWifiHandover:true,checkScope(){},
    async verifyWifiOff(_,grant){
      assert.equal(Buffer.from(grant).toString('hex'),request_id);
      if (!off) throw new Error('unknown OFF');
      verified++;
    }});
  f.options.fetch.supportsFileRange=true;
  f.options.files.open=async()=>assert.fail();
  const marked=(op,channel='local_wifi')=>{
    const data=JSON.parse(requestFor(op,channel));
    data.recording.markersRequired=true;
    return JSON.stringify(data);
  };
  try {
    f.nonceState.value='07'.repeat(16);
    await f.backend.prepare(marked('source'));
    const registration=f.materials.get('source').localWifiDelivery;
    registration.onDispatch();registration.onActive();
    await registration.releaseDirect({...acceptance,action:'release',request_id,reader_released:true,descriptor_sha256},f.context('source'));
    await f.backend.cancel('source');
    const {scope,recording}=JSON.parse(marked('old'));
    const {journalKey}=f.core.codec('encryptedUploadV2LocalIdentity',{scope:scope.scopeKey,serialNumber:scope.serialNumber,recording});
    const key='encrypted-upload-v2/'+journalKey+'/local-wifi/delivery';
    const direct=[...f.journal.keys()].find(k=>k.endsWith('/direct'));
    const directReturnKey=direct.split('/')[1];
    const restore=op=>f.backend.prepareWithRecovery(marked(op,'ble'),undefined,undefined,
      {allowCreate:false,directReturnKey,async onDirectReturned(){swapped++;}});
    f.journal.set(key,{namespace:scope.scopeKey,scope:scope.scopeKey,sinkId:f.sink.id,delivery:{acceptance,eof:null}});
    status={...expired,descriptor_sha256:'2'.repeat(64)};
    await assert.rejects(restore('stale'),{code:'BOTA_UPLOAD_IDENTITY_CONFLICT'});
    status=expired;
    assert.equal(await f.backend.resumeOfflineDelivery(marked('poll'),true),'return_marked_ble');
    f.journal.get(key).delivery.eof=Array(128).fill(0);
    await assert.rejects(restore('full-unverified'),{code:'BOTA_UPLOAD_IDENTITY_CONFLICT'});
    f.journal.get(key).delivery.eof=Array(127).fill(4);
    assert.equal(await f.backend.resumeOfflineDelivery(marked('truncated'),true),'return_marked_ble');
    await assert.rejects(restore('still-on'),{code:'BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED'});
    assert.equal(attempts,0);
    off=true;
    f.nonceState.value='09'.repeat(16);
    await assert.rejects(restore('lost'));
    assert.ok(attempts>0);
    assert.equal(swapped,0);
    assert.ok(f.journal.has(key) && f.journal.has(direct));
    assert.equal(await f.backend.resumeOfflineDelivery(marked('resume'),true),'return_marked_ble');
    lost=false;
    f.nonceState.value='0a'.repeat(16);
    const next=JSON.parse(await restore('reconnect'));
    assert.equal(next.uploadSessionId,SUCCESSOR);
    assert.equal(next.ownerRevision,3);
    assert.equal(swapped,1);
    assert.equal(verified,1);
    assert.equal(f.journal.has(key)||f.journal.has(direct),false);
    assert.equal(f.calls.filter(c=>c.url.endsWith(preparePath)).length,1);
    assert.equal(f.calls.some(c=>c.url.endsWith('/resume-cloud')),false);
  } finally {await f.backend.dispose();f.core.dispose();}
});
