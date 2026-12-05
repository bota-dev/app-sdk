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
const receipt = Buffer.alloc(336, 8);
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

test('generated managed backend sends root and prefixed routes to the exact configured origin', async () => {
  for (const prefix of ['', '/v1', '/dashboard/projects/proj_a']) {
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
    if (url.endsWith(SUCCESSOR)) return response(url, 200, session({ session_id: SUCCESSOR, owner_revision: 3 }));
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

test('marked admission and completion relay both signed documents while marker upload uses scoped file handles', async () => {
  const contextDocument = Buffer.alloc(176, 2), markerAuthorization = Buffer.alloc(280, 3), markerReceipt = Buffer.alloc(296, 4);
  const seal = Buffer.alloc(200, 1), page = Buffer.alloc(216, 2);
  const f = fixture((url, request) => {
    if (url.includes('/markers/authorization?')) return response(url, 200, { profile: 'recording-markers/1',
      context_base64: contextDocument.toString('base64'), authorization_base64: markerAuthorization.toString('base64'),
      authorization_sha256: hex(markerAuthorization) });
    if (url.endsWith('/markers/batch')) return response(url, 200, {});
    if (url.endsWith(SESSION)) return response(url, 200, session({ state: 'published', plaintext_length: 608,
      completion_receipt_base64: receipt.toString('base64'), completion_receipt_sha256: hex(receipt),
      marker_completion_receipt_base64: markerReceipt.toString('base64'), marker_completion_receipt_sha256: hex(markerReceipt) }));
    return baseHandler(url, request);
  });
  const documents = [seal, page].map((bytes, index) => ({ index, count: 2, sha256: Array.from(hash(bytes)),
    handle: { id: `marker-${index}`, kind: 'file', scope: f.options.persistence.namespace } }));
  f.options.files.metadata = async handle => ({ durableUnits: String(handle.id === 'marker-0' ? seal.length : page.length) });
  f.options.files.read = async handle => Uint8Array.from(handle.id === 'marker-0' ? seal : page);
  try {
    const request = input(); request.recording.markersRequired = true;
    await f.backend.prepare(JSON.stringify(request));
    const material = f.materials.get('upload-1');
    assert.equal((await material.authorization(f.context())).length, 864);
    await material.submitMarkers(documents, evidence, f.context());
    const body = JSON.parse(f.calls.find(call => call.url.endsWith('/markers/batch')).request.body);
    assert.equal(body.seal_base64, seal.toString('base64')); assert.deepEqual(body.pages_base64, [page.toString('base64')]);
    await material.finalize(evidence, f.context());
    assert.equal((await material.completionReceipt(evidence, f.context())).length, 632);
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
function reconciliationPointer(sessionId, ownerRevision) {
  return { profile: 'encrypted_upload_v2', recording_id: 'rec_1', session_id: sessionId, owner_revision: ownerRevision };
}

test('dashboard restore separates confirmed deletion from an unavailable recording and retains the device evidence', async () => {
  let confirmed = false;
  const f = fixture((url, request) => {
    if (url.endsWith(SESSION)) return response(url, 404, {});
    if (url.endsWith('/reconcile?include_deleted=true')) {
      assert.equal(request.method, 'POST');
      assert.deepEqual(JSON.parse(request.body), { binding_generation: 2, recording_uuid: UUID, recording_generation: 3,
        storage_format: 'bota_enc_v2', channel: 'ble', capabilities_base64: Buffer.alloc(24).toString('base64'),
        ciphertext_length: 900, ciphertext_sha256: ciphertextHash });
      return confirmed ? response(url, 410, { error: { code: 'encrypted_upload_v2_recording_deleted' } }) : response(url, 200, null);
    }
    return baseHandler(url, request);
  });
  try {
    await f.backend.prepare(JSON.stringify(dashboardInput('first')));
    await f.backend.cancel('first');
    await assert.rejects(f.backend.prepare(JSON.stringify(dashboardInput('absent'))), { code: 'BOTA_UPLOAD_RECORDING_UNAVAILABLE' });
    assert.equal([...f.journal.values()][0].entry.sessionId, SESSION);
    confirmed = true;
    await assert.rejects(f.backend.prepare(JSON.stringify(dashboardInput('deleted'))), { code: 'BOTA_UPLOAD_RECORDING_DELETED' });
    assert.equal(f.calls.filter(c => c.url.endsWith(SESSION)).length, 1);
    const calls = f.calls.length;
    await assert.rejects(f.backend.prepare(JSON.stringify(dashboardInput('again'))), { code: 'BOTA_UPLOAD_RECORDING_DELETED' });
    assert.equal(f.calls.length, calls);
    assert.equal(f.cleanup.removals, 0);
    assert.equal(f.uploads.length, 0);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('dashboard restore creates only a session for the same confirmed pending recording using a fresh nonce', async () => {
  let created = 0;
  const f = fixture((url, request) => {
    if (url.endsWith(SESSION)) return response(url, 404, {});
    if (url.endsWith('/reconcile?include_deleted=true')) return response(url, 200, reconciliationPointer(null, null));
    if (url.endsWith('/sessions') && ++created > 1) {
      assert.equal(JSON.parse(request.body).auth_nonce_base64, Buffer.alloc(16, 4).toString('base64'));
      return response(url, 201, session({ session_id: SUCCESSOR, owner_revision: 1 }));
    }
    return baseHandler(url, request);
  });
  try {
    await f.backend.prepare(JSON.stringify(dashboardInput('first'))); await f.backend.cancel('first');
    f.nonceState.value = '04'.repeat(16);
    const selected = JSON.parse(await f.backend.prepare(JSON.stringify(dashboardInput('resume'))));
    assert.equal(selected.uploadSessionId, SUCCESSOR);
    assert.equal(f.calls.filter(c => c.url.endsWith('/recordings')).length, 1);
    assert.equal([...f.journal.values()][0].authorizationNonceSha256, hex(Buffer.alloc(16, 4)));
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('dashboard restore validates the authoritative successor and resumes using its own authorization nonce', async () => {
  const f = fixture((url, request) => {
    if (url.endsWith(SESSION)) return response(url, 404, {});
    if (url.endsWith('/reconcile?include_deleted=true')) return response(url, 200, reconciliationPointer(SUCCESSOR, 3));
    if (url.endsWith(SUCCESSOR)) return response(url, 200, session({ session_id: SUCCESSOR, owner_revision: 3 }));
    return baseHandler(url, request);
  });
  try {
    await f.backend.prepare(JSON.stringify(dashboardInput('first'))); await f.backend.cancel('first');
    f.nonceState.value = '07'.repeat(16);
    assert.equal(JSON.parse(await f.backend.prepare(JSON.stringify(dashboardInput('resume')))).uploadSessionId, SUCCESSOR);
    assert.equal([...f.journal.values()][0].authorizationNonceSha256, hex(Buffer.alloc(16, 7)));
    assert.equal(f.calls.filter(c => c.url.endsWith('/sessions')).length, 1);
    assert.equal(f.calls.filter(c => c.url.endsWith(SUCCESSOR)).length, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('restore rejects unverifiable responses without replacing a prior owner', async () => {
  for (const [status, value, code] of [
    [410, { error: { code: 'another_error' } }, 'BOTA_UPLOAD_HTTP_410'],
    [403, {}, 'BOTA_UPLOAD_HTTP_403'],
    [404, {}, 'BOTA_UPLOAD_HTTP_404'],
    [200, { profile: 'encrypted_upload_v2', recording_id: 'rec_1' }, 'BOTA_UPLOAD_INVALID_DOCUMENT'],
    [200, { ...reconciliationPointer(null, null), recording_id: 'rec_other' }, 'BOTA_UPLOAD_IDENTITY_CONFLICT'],
    [200, reconciliationPointer(SUCCESSOR, 2), 'BOTA_UPLOAD_IDENTITY_CONFLICT'],
  ]) {
    const f = fixture((url, request) => url.endsWith(SESSION) ? response(url, 404, {}) :
      url.endsWith('/reconcile?include_deleted=true') ? response(url, status, value) : baseHandler(url, request));
    try {
      await f.backend.prepare(JSON.stringify(dashboardInput('first'))); await f.backend.cancel('first');
      const before = [...f.journal.values()][0];
      await assert.rejects(f.backend.prepare(JSON.stringify(dashboardInput('again'))), err => (err.code || err.message) === code);
      assert.deepEqual([...f.journal.values()][0], before);
      assert.equal(f.calls.length, 4);
    } finally { await f.backend.dispose(); f.core.dispose?.(); }
  }
});

test('a dangling Dashboard pointer cannot restart cloud creation or repeat the stale initial GET', async () => {
  const f = fixture((url, request) => url.endsWith(SESSION) ? response(url, 404, {}) :
    url.endsWith('/reconcile?include_deleted=true') ? response(url, 200, reconciliationPointer(SESSION, 2)) : baseHandler(url, request));
  try {
    await f.backend.prepare(JSON.stringify(dashboardInput('first'))); await f.backend.cancel('first');
    for (const attempt of ['second', 'third']) {
      await assert.rejects(f.backend.prepare(JSON.stringify(dashboardInput(attempt))), { code: 'BOTA_UPLOAD_RECORDING_UNAVAILABLE' });
    }
    assert.equal(f.calls.filter(c => c.url.endsWith('/sessions')).length, 1);
    assert.equal(f.calls.filter(c => c.url.endsWith(SESSION)).length, 3);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('dashboard cannot move a BLE checkpoint to another owner or a sessionless recording', async () => {
  for (const pointer of [reconciliationPointer(null, null), reconciliationPointer(SUCCESSOR, 3)]) {
    const f = fixture((url, request) => url.endsWith(SESSION) ? response(url, 404, {}) :
      url.endsWith('/reconcile?include_deleted=true') ? response(url, 200, pointer) : baseHandler(url, request));
    try {
      await f.backend.prepare(JSON.stringify(dashboardInput('first'))); await f.backend.cancel('first');
      const value = dashboardInput('again');
      value.checkpoint = { version: 1, uploadSessionId: SESSION, ownerRevision: 2, revision: 1,
        nextCiphertextOffset: '100', prefixSha256: 'aa'.repeat(32), highestContiguousSequence: 1,
        transportSessionId: '1', sinkRegistrationId: 'sink', windowPackets: 16, dataPayloadBytes: 100 };
      await assert.rejects(f.backend.prepare(JSON.stringify(value)), { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' });
      assert.equal([...f.journal.values()][0].entry.sessionId, SESSION);
      assert.equal(f.calls.length, 4);
    } finally { await f.backend.dispose(); f.core.dispose?.(); }
  }
});

test('unscoped customer proxies do not acquire the Dashboard reconciliation contract', async () => {
  const f = fixture((url, request) => url.endsWith(SESSION) ? response(url, 404, {}) : baseHandler(url, request));
  try {
    await f.backend.prepare(JSON.stringify(input('first'))); await f.backend.cancel('first');
    await assert.rejects(f.backend.prepare(JSON.stringify(input('again'))), /BOTA_UPLOAD_HTTP_404/);
    assert.equal(f.calls.length, 3);
    assert.equal([...f.journal.values()][0].phase, 'ready');
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('a reconciled successor with mismatched capture bytes cannot change the journal', async () => {
  const f = fixture((url, request) => {
    if (url.endsWith(SESSION)) return response(url, 404, {});
    if (url.endsWith('/reconcile?include_deleted=true')) return response(url, 200, reconciliationPointer(SUCCESSOR, 3));
    if (url.endsWith(SUCCESSOR)) return response(url, 200, session({ session_id: SUCCESSOR, owner_revision: 3, ciphertext_length: 901 }));
    return baseHandler(url, request);
  });
  try {
    await f.backend.prepare(JSON.stringify(dashboardInput('first'))); await f.backend.cancel('first');
    const saved = [...f.journal.values()][0];
    await assert.rejects(f.backend.prepare(JSON.stringify(dashboardInput('again'))), { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT' });
    assert.deepEqual([...f.journal.values()][0], saved);
    assert.equal(f.calls.filter(c => c.url.endsWith('/sessions')).length, 1);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('cancellation before deletion confirmation cannot mark the journal deleted', async () => {
  const started = deferred(), held = deferred();
  const f = fixture((url, request) => {
    if (url.endsWith(SESSION)) return response(url, 404, {});
    if (url.endsWith('/reconcile?include_deleted=true')) { started.resolve(url); return held.promise; }
    return baseHandler(url, request);
  });
  try {
    await f.backend.prepare(JSON.stringify(dashboardInput('first'))); await f.backend.cancel('first');
    const saved = [...f.journal.values()][0];
    const attempt = f.backend.prepare(JSON.stringify(dashboardInput('again')));
    const rejected = assert.rejects(attempt, { code: 'BOTA_UPLOAD_CANCELLED' });
    const url = await started.promise;
    const cancelled = f.backend.cancel('again');
    held.resolve(response(url, 410, { error: { code: 'encrypted_upload_v2_recording_deleted' } }));
    await cancelled; await rejected;
    assert.deepEqual([...f.journal.values()][0], saved);
  } finally { await f.backend.dispose(); f.core.dispose?.(); }
});

test('a 404 from nonce recovery never triggers the missing-status fallback', async () => {
  const f = fixture((url, request) => {
    if (url.endsWith(SESSION)) return response(url, 200, session());
    if (url.endsWith('/recover')) return response(url, 404, {});
    return baseHandler(url, request);
  });
  try {
    await f.backend.prepare(JSON.stringify(dashboardInput('first'))); await f.backend.cancel('first');
    f.nonceState.value = '02'.repeat(16);
    await assert.rejects(f.backend.prepare(JSON.stringify(dashboardInput('retry'))), /BOTA_UPLOAD_HTTP_404/);
    assert.equal(f.calls.filter(c => c.url.includes('/reconcile')).length, 0);
    assert.equal([...f.journal.values()][0].entry.sessionId, SESSION);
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
