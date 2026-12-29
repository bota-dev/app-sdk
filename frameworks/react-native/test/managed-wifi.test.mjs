import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
const { createWiFiSetupSession } = createRequire(import.meta.url)('../lib/commonjs/runtime.js');

const config = { protocol_version: 1, binding_generation: 7, country_alpha2: 'CN', country_revision: '3',
  expected_firmware_version: '1.2.3', document: { format: 'bota-country-config-v1', encoding: 'base64url', data: 'fixture' } };
const accepted = { country_sync_result: 'accepted' };
const fresh = { ...accepted, country_config: config };
const bound = { state: 'paired', device_id: 'dev_demo', binding_generation: 7, country_config: config };
function setup() {
  const events = [], requests = [];
  const device = { id: 'ble', serialNumber: 'SERIAL', firmwareVersion: '1.2.3', capabilities: { wifiUpload: true } };
  const f = { events, requests, current: true, device, connected: device, version: 3 };
  const devices = {
    getConnectedDevices: () => [f.connected],
    isProvisioned: async () => f.paired ?? true,
    getStatus: async () => ({ state: 'idle', flags: { syncActive: f.busy === true } }),
    applyCountryConfiguration: async (owner, delivery) => {
      assert.equal(owner, device);
      events.push('apply');
      await f.duringApply?.();
      return { result: 0, bindingGeneration: 7, countryAlpha2: 'CN', countryRevision: delivery.countryRevision, ...f.receipt };
    },
    scanWiFiNetworks: async () => { events.push('scan'); return { networks: [] }; },
    readWiFiProvisioningVersion: async () => { events.push('version'); return f.version; },
    readAuthNonce: async () => { events.push('nonce'); return f.nonce ?? 'ac'.repeat(16); },
    configureSecureWiFi: async (_, credentials, grant) => {
      events.push(grant.action); f.credentials = credentials; return { success: true };
    },
    connectSavedWiFi: async (_, ssid) => { events.push('saved'); f.saved = ssid; return { success: true }; },
    readSavedWiFiCapabilities: async () => { events.push('capabilities'); return { list: true, forget: !f.readOnly }; },
    listSavedWiFi: async () => { events.push('list'); return { success: true }; },
    forgetWiFi: async () => { events.push('forget'); return { success: true }; },
    getWiFiStatus: async () => { events.push('status'); return { status: 'connecting' }; },
  };
  f.options = { devices, device, deviceId: 'dev_demo', bindingGeneration: 7, isCurrent: () => f.current,
    async post(path, body, signal) {
      assert(!signal.aborted);
      requests.push(body);
      if (path === '/api/devices/dev_demo/country-sync') {
        events.push(body.force ? 'sync' : 'report');
        if (f.country) return f.country(body, signal);
        return body.force ? fresh : accepted;
      }
      assert.equal(path, '/api/devices/dev_demo/wifi-config/grant');
      events.push('grant');
      await f.duringGrant?.();
      return { ...body, format: 'bota-wifi-config-v' + body.protocol_version, serial_number: 'SERIAL',
        expires_at: new Date(Date.now() + 60000).toISOString(), request_id: String(requests.length), key_base64: 'key',
        envelope_base64: 'envelope', ...f.grant };
    } };
  f.session = createWiFiSetupSession(f.options);
  return f;
}

test('confirmation, reconnect, ordinary heartbeat and scan deliver through one scoped session', async () => {
  const f = setup();
  await f.session.onBound(bound);
  await f.session.onReconnect();
  await f.session.handleHeartbeat({ status: 'ok' });
  await f.session.handleHeartbeat({ ...fresh, country_config: { ...config, country_revision: '4' } });
  await f.session.scan();
  assert.deepEqual(f.events, ['apply','report','sync','apply','report','apply','report','sync','apply','report','scan']);
  assert.deepEqual(f.requests[3].state, { status: 'applied', country_revision: '4', country_alpha2: 'CN' });
});
for (const version of [2, 3]) test('v' + version + ' forces each join and never sends network data to the backend', async () => {
  const f = setup(); f.version = version;
  await f.session.connect('Private network', 'secret password');
  await f.session.connectSaved('Private network');
  await f.session.disconnect();
  assert.equal((await f.session.status()).status, 'connecting');
  assert.deepEqual(f.events, ['sync','apply','report','version','nonce','grant','set',
    'sync','apply','report','version','nonce','grant','saved','version','nonce','grant','disconnect','status']);
  assert.doesNotMatch(JSON.stringify(f.requests), /Private network|secret password|ssid/);
  assert.equal(f.requests.at(-1).protocol_version, version);
});
test('missing, invalid or stale country and mismatched receipts cannot acquire authority', async () => {
  for (const reply of [accepted, { ...fresh, country_sync_result: 'stale_binding' }, {error:{code:'forbidden'}},
    ...[{binding_generation:8}, {expected_firmware_version:'old'}, {country_revision:'03'}, {document:null}]
      .map(patch => ({ ...fresh, country_config: { ...config, ...patch } }))]) {
    const f = setup(); f.country = () => reply;
    await assert.rejects(f.session.connectSaved('local'));
    assert.deepEqual(f.events, ['sync']);
  }
  const f = setup(); f.receipt = {countryRevision:'9'};
  await assert.rejects(f.session.connect('local','')); assert.deepEqual(f.events, ['sync','apply']);
});
test('offline scans never override lost ownership or busy admission', async () => {
  const f = setup(); f.country = () => { throw Error('network'); };
  await f.session.scan(); await assert.rejects(f.session.connectSaved('local'));
  assert.deepEqual(f.events, ['sync','scan','sync']);
  for (const code of ['stale_binding', 'not_found', 'forbidden']) {
    const g = setup(); g.country = () => ({error:{code}});
    await assert.rejects(g.session.scan()); assert.deepEqual(g.events, ['sync']);
  }
  for (const patch of [{paired:false}, {busy:true}, {current:false}]) {
    const g = Object.assign(setup(), patch);
    await assert.rejects(g.session.scan()); assert.deepEqual(g.events, []);
  }
});
test('only a definitive protocol rejection is reported as failed', async () => {
  for (const code of ['protocol_rejected','timeout','cleanup_incomplete']) {
    const f = setup(); f.duringApply = () => { throw Object.assign(Error(), { code, protocolStatus:255 }); };
    await assert.rejects(f.session.connectSaved('local'), { code });
    if (code === 'protocol_rejected') assert.deepEqual(f.requests[1].state, { status:'failed', attempted_revision:'3', result:255 });
    else assert.equal(f.requests.length, 1);
    assert(!f.events.includes('nonce'));
  }
});
test('lost report is carried to the next sync, stale acknowledgement fences the grant', async () => {
  const f = setup(); f.country = body => { if (!body.force) throw Error(); return fresh; };
  await f.session.connect('open', '');
  f.country = body => body.force ? fresh : {error:{code:'stale_binding'}};
  await assert.rejects(f.session.connectSaved('open'));
  assert.equal(f.requests[3].state.status, 'applied');
  assert.equal(f.events.filter(e => e === 'grant').length, 1);
});
test('reject malformed, expired and wrong authority before dispatch', async () => {
  for (const grant of [{expires_at:'bad'}, {expires_at:'2020-01-01'}, {serial_number:'other'}, {format:'bota-wifi-config-v2'},
    {action:'disconnect'}, {binding_generation:3}, {auth_nonce:'00'}, {key_base64:''}]) {
    const f = setup(); f.grant = grant;
    await assert.rejects(f.session.connect('local','')); assert(!f.events.includes('set'));
  }
});
test('replacement BLE link, retired account and overlap do not reuse authority', async () => {
  const f = setup(); f.duringApply = () => { f.connected = { ...f.device }; };
  await assert.rejects(f.session.connectSaved('local')); assert.deepEqual(f.events, ['sync','apply']);
  const g = setup(); g.duringGrant = () => { g.current = false; };
  const first = g.session.connectSaved('local');
  await assert.rejects(g.session.disconnect(), {code:'operation_in_progress'});
  await assert.rejects(first); assert(!g.events.includes('saved'));
});
test('close cancels HTTP and fences all future work', async () => {
  const f = setup();
  f.country = (_, signal) => new Promise(resolve => {
    queueMicrotask(() => { f.session.close(); assert(signal.aborted); resolve(fresh); });
  });
  await assert.rejects(f.session.scan()); await assert.rejects(f.session.status());
  assert.deepEqual(f.events, ['sync']);
});

test('consumed request IDs cannot be replayed across sessions, even if a receipt was lost', async () => {
  const f = setup(); f.grant = { request_id: '18446744073709551615' };
  f.options.devices.configureSecureWiFi = async () => { f.events.push('write'); throw Error('receipt lost'); };
  await assert.rejects(f.session.connect('open', ''), /receipt lost/);
  const next = createWiFiSetupSession(f.options);
  await assert.rejects(f.session.status(), { code: 'stale_binding' });
  await assert.rejects(next.connect('open', ''), { code: 'invalid_grant' });
  assert.equal(f.events.filter(e => e === 'write').length, 1);
});
test('list and forget probe capabilities independently and skip country delivery', async () => {
  const f = setup();
  await f.session.listSaved();
  await f.session.forget({ snapshotId:'5', ssid:'private', ref:1 });
  f.readOnly = true;
  await assert.rejects(f.session.forget({ snapshotId:'6', ssid:'private', ref:1 }), {code:'unsupported_capability'});
  assert.deepEqual(f.events, ['capabilities','version','nonce','grant','list','capabilities','version','nonce','grant','forget','capabilities']);
  assert.doesNotMatch(JSON.stringify(f.requests), /private|snapshotId/);
});
test('missing password never implies saved credentials and explicit revocation retires the session', async () => {
  const f = setup();
  await assert.rejects(f.session.connect('open'), {code:'invalid_input'});
  await assert.rejects(f.session.handleHeartbeat({error:{code:'forbidden'}}), {code:'stale_binding'});
  await assert.rejects(f.session.onBound(bound), {code:'stale_binding'});
  assert.deepEqual(f.events, []);
});
test('a temporarily unavailable report is carried forward without replaying a BLE operation', async () => {
  const f = setup();
  f.country = body => body.force ? fresh : { country_sync_result:'unavailable' };
  await f.session.connectSaved('local');
  await f.session.onReconnect();
  assert.equal(f.requests[3].state.country_revision, '3');
  assert.equal(f.events.filter(e => e === 'grant').length, 1);
});
