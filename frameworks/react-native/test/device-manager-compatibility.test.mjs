import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterEach, test } from 'node:test';

const require = createRequire(import.meta.url);
const { DeviceManager } = require('../lib/commonjs/managers/DeviceManager.js');
const {
  backgroundBleOwners,
  reportCompatibilityDisconnection,
  setCompatibilityClientForTesting,
} = require(
  '../lib/commonjs/compatibility/runtime.js'
);

afterEach(() => setCompatibilityClientForTesting(null));

test('internal DeviceManager preserves scan and selected-device lifecycle', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  const events = [];
  manager.on('scanStarted', () => events.push('scanStarted'));
  manager.on('deviceDiscovered', (device) => events.push(['discovered', device.id]));
  manager.on('connectionStateChanged', (id, state) => events.push([id, state]));
  manager.on('deviceConnected', (device) => events.push(['connected', device.id]));
  manager.on('scanStopped', () => events.push('scanStopped'));

  await manager.startScan({ minRssi: -70 });
  fake.emitDiscovered(discoveredDevice);
  assert.deepEqual(manager.getDiscoveredDevices(), [discoveredDevice]);

  const connected = await manager.connect(discoveredDevice);
  assert.deepEqual(connected, connectedDevice);
  assert.deepEqual(manager.getConnectedDevices(), [connectedDevice]);
  assert.equal(manager.isConnected(connectedDevice.id), true);

  manager.stopScan();
  manager.stopScan();
  await tick();

  assert.deepEqual(events, [
    'scanStarted',
    ['discovered', discoveredDevice.id],
    [discoveredDevice.id, 'connecting'],
    [discoveredDevice.id, 'connected'],
    ['connected', connectedDevice.id],
    'scanStopped',
  ]);
  assert.equal(fake.scanSubscriptionRemovals, 1);
  assert.equal(fake.stopScanCalls, 1);
});

test('internal DeviceManager preserves WiFi lookup, cache, and idempotent teardown', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);

  const cacheEvents = [];
  const cacheSubscription = manager.onCachedDeviceStateChanged((serial, patch, state) => {
    cacheEvents.push([serial, patch, state]);
  });

  assert.deepEqual(
    await manager.configureWiFi(
      connectedDevice.id,
      { ssid: 'Bota', password: 'secret', securityType: 'WPA2' },
      { grantBlob: 'grant.test', expiresAt: new Date(0) }
    ),
    { success: true }
  );
  assert.deepEqual(await manager.getWiFiStatus(connectedDevice.id), wifiStatus);
  assert.deepEqual(manager.getCachedWiFiStatus(connectedDevice.serialNumber), wifiStatus);

  const statusSubscription = manager.subscribeToWiFiStatus(
    connectedDevice.id,
    (status) => cacheEvents.push(['callback', status])
  );
  await tick();
  fake.emitWiFiStatus({ status: 'disconnected' });
  statusSubscription.remove();
  statusSubscription.remove();
  cacheSubscription.remove();
  await tick();

  assert.deepEqual(fake.wifiConfiguration, {
    device: connectedDevice,
    credentials: { ssid: 'Bota', password: 'secret', securityType: 'WPA2' },
    grant: { grantBlob: 'grant.test', expiresAt: new Date(0) },
  });
  assert.equal(fake.wifiStatusSubscriptionRemovals, 1);
  assert.equal(cacheEvents.at(-1)[0], 'callback');
  assert.deepEqual(
    manager.getCachedWiFiStatus(connectedDevice.serialNumber),
    { status: 'disconnected', signalStrength: 87, ssid: 'Bota' }
  );
});

test('internal DeviceManager status subscriptions and destroy release native ownership once', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);
  const values = [];

  const remove = manager.subscribeToStatus(connectedDevice, (status) => values.push(status));
  await tick();
  fake.emitDeviceStatus(deviceStatus);
  remove();
  remove();
  manager.destroy();
  manager.destroy();
  await tick();

  assert.deepEqual(values, [deviceStatus]);
  assert.equal(fake.deviceStatusSubscriptionRemovals, 1);
  assert.equal(fake.stopScanCalls, 0);
});

test('internal DeviceManager delegates frozen provisioning and control commands', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);
  const publicKey = Uint8Array.from({ length: 32 }, (_, index) => index);

  assert.equal(await manager.isProvisioned(connectedDevice), true);
  assert.equal(await manager.readPublicKey(connectedDevice), 'ab'.repeat(64));
  assert.equal(await manager.readAuthNonce(connectedDevice), 'cd'.repeat(16));
  await manager.setApiEndpoint(connectedDevice, 'gamma');
  await manager.deliverCert(connectedDevice, 'cert', 'key');
  await manager.deliverBackendPubkey(connectedDevice, publicKey);
  await manager.writeGrant(connectedDevice, 'AQID');
  await manager.syncTime(connectedDevice.id);
  await manager.provisionEnvelope(connectedDevice, 'opaque-envelope', 'gamma');
  assert.deepEqual(
    await manager.deprovision(connectedDevice, 'AQID'),
    { success: true }
  );

  assert.deepEqual(fake.controlCalls, [
    ['isProvisioned', connectedDevice],
    ['readPublicKey', connectedDevice],
    ['readAuthNonce', connectedDevice],
    ['setApiEndpoint', connectedDevice, 'gamma'],
    ['deliverCertificate', connectedDevice, 'cert', 'key'],
    ['deliverBackendPublicKey', connectedDevice, publicKey],
    ['writeGrant', connectedDevice, 'AQID'],
    ['syncTime', connectedDevice],
  ]);
  assert.deepEqual(fake.provisioningCalls, [
    [
      'provision',
      connectedDevice,
      {
        apiEndpointCode: 2,
        deviceToken: '',
        credentialEnvelope: 'opaque-envelope',
        mtu: connectedDevice.mtu,
      },
    ],
    ['deprovision', connectedDevice, 'AQID'],
  ]);
});

test('internal DeviceManager covers remaining status, settings, log, WiFi, and cache methods', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();

  await manager.initialize();
  await manager.connect(discoveredDevice);
  assert.deepEqual(manager.getKnownBleIds(), {
    [connectedDevice.serialNumber]: connectedDevice.id,
  });
  assert.deepEqual(await manager.getStatus(connectedDevice), deviceStatus);
  assert.deepEqual(
    await manager.readConnectionSettings(connectedDevice),
    connectionSettings
  );
  await manager.writeConnectionSettings(connectedDevice, connectionSettings);
  assert.deepEqual(fake.connectionSettingsWrites, [
    [connectedDevice, connectionSettings],
  ]);
  assert.deepEqual(await manager.disconnectWiFi(connectedDevice.id), {
    success: true,
  });
  assert.deepEqual(await manager.scanWiFiNetworks(connectedDevice), {
    networks: [],
    currentSsid: null,
  });

  const stopLogs = await manager.subscribeToDeviceLogs(
    connectedDevice,
    () => undefined
  );
  stopLogs();
  stopLogs();
  await tick();
  assert.equal(fake.logSubscriptionRemovals, 1);

  manager.updateCachedDeviceState(connectedDevice.serialNumber, {
    wifiStatus,
  });
  assert.deepEqual(
    manager.getCachedDeviceState(connectedDevice.serialNumber)?.wifiStatus,
    wifiStatus
  );
  manager.clearCachedDeviceState(connectedDevice.serialNumber);
  assert.equal(manager.getCachedDeviceState(connectedDevice.serialNumber), null);
  manager.updateCachedDeviceState(connectedDevice.serialNumber, {
    wifiStatus,
  });
  manager.clearAllCachedDeviceStates();
  assert.equal(manager.getCachedDeviceState(connectedDevice.serialNumber), null);
  manager.destroy();
});

test('internal DeviceManager recovers ALREADY_PAIRED with nonce-bound deprovision', async () => {
  const fake = createFakeClient();
  fake.provisioningFailures.push(Object.assign(new Error('already paired'), {
    protocolStatus: 4,
  }));
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);
  const nonces = [];

  await manager.provisionEnvelope(connectedDevice, 'opaque-envelope', 'production', {
    fetchDeprovisionGrant: async (nonce) => {
      nonces.push(nonce);
      return 'retry-grant';
    },
  });

  assert.deepEqual(nonces, ['cd'.repeat(16)]);
  assert.deepEqual(fake.provisioningCalls, [
    [
      'provision',
      connectedDevice,
      { apiEndpointCode: 1, deviceToken: '', credentialEnvelope: 'opaque-envelope', mtu: connectedDevice.mtu },
    ],
    ['deprovision', connectedDevice, 'retry-grant'],
    [
      'provision',
      connectedDevice,
      { apiEndpointCode: 1, deviceToken: '', credentialEnvelope: 'opaque-envelope', mtu: connectedDevice.mtu },
    ],
  ]);
});

test('older adapters cannot fall through to another command for Pause or Resume', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  const device = await manager.connect(discoveredDevice);
  for (const action of ['Pause', 'Resume']) {
    const result = await manager[`request${action}Recording`](device, '01'.repeat(16), () => assert.fail('unexpected grant'));
    assert.deepEqual(result, { success: false, error: 'unsupported_capability' });
  }
  assert.deepEqual(fake.recordingControlCalls, []);
});

test('internal DeviceManager preserves recording grant overloads and pending state precedence', async () => {
  const fake = createFakeClient();
  const command = deferred();
  fake.startRecordingResult = command.promise;
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);

  const start = manager.requestStartRecording(connectedDevice, 'start-grant');
  const pendingState = manager.getRecordingState(connectedDevice);
  assert.equal(fake.recordingStateReadCalls, 0);
  command.resolve({ success: true });

  assert.deepEqual(await start, { success: true });
  assert.deepEqual(await pendingState, recordingState);
  assert.equal(fake.recordingStateReadCalls, 1);

  const stop = await manager.requestStopRecording(
    connectedDevice,
    async (nonce) => `stop-grant:${nonce}`
  );
  assert.deepEqual(stop, { success: false, error: 'not_recording' });
  assert.deepEqual(fake.recordingControlCalls, [
    ['requestStartRecording', connectedDevice, 'start-grant'],
    ['requestStopRecording', connectedDevice, `stop-grant:${'cd'.repeat(16)}`],
  ]);
  assert.deepEqual(fake.controlCalls.at(-1), ['readAuthNonce', connectedDevice]);
});

for (const action of ['Start', 'Stop']) {
  test(`${action} returns its ACK while the recording-state read is still pending`, async () => {
    const fake = createFakeClient();
    const read = deferred();
    const received = { success: true };
    fake[`${action.toLowerCase()}RecordingResult`] = Promise.resolve(received);
    fake.recordingState = read.promise;
    setCompatibilityClientForTesting(fake.client);
    const manager = new DeviceManager();
    const device = await manager.connect(discoveredDevice);

    let result;
    const command = manager[`request${action}Recording`](device, 'grant')
      .then(value => { result = value; });
    const status = manager.getRecordingState(device);
    await tick();
    try {
      assert.deepEqual(result, received);
      assert.equal(fake.recordingStateReadCalls, 1);
    } finally {
      read.reject(new Error('Operation was rejected'));
      await Promise.allSettled([command, status]);
    }
    assert.deepEqual(await status, { active: false, initiatedBy: 'local' });
    assert.equal(fake.recordingControlCalls.length, 1);
  });

  test(`${action} preserves the device rejection and original command transport error`, async () => {
    const fake = createFakeClient();
    const rejected = { success: false, error: 'invalid_grant' };
    fake[`${action.toLowerCase()}RecordingResult`] = Promise.resolve(rejected);
    fake.recordingStateError = new Error('Operation was rejected');
    setCompatibilityClientForTesting(fake.client);
    const manager = new DeviceManager();
    const device = await manager.connect(discoveredDevice);
    const request = () => manager[`request${action}Recording`](device, 'grant');
    assert.deepEqual(await request(), rejected);
    const disconnected = new Error('disconnected during grant write');
    fake[`${action.toLowerCase()}RecordingResult`] = Promise.reject(disconnected);
    await assert.rejects(request(), error => error === disconnected);
    assert.equal(fake.recordingStateReadCalls, 0);
    assert.equal(fake.recordingControlCalls.length, 2);
  });
}

test('a delayed Start read cannot replace the state cached by a later Stop', async () => {
  const fake = createFakeClient();
  const firstRead = deferred();
  fake.recordingState = firstRead.promise;
  fake.stopRecordingResult = Promise.resolve({ success: true });
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  const device = await manager.connect(discoveredDevice);
  const start = manager.requestStartRecording(device, 'grant');
  const afterStart = manager.getRecordingState(device);
  await tick();
  const stopped = { active: false, initiatedBy: 'remote' };
  fake.recordingState = stopped;
  await manager.requestStopRecording(device, 'grant');
  assert.deepEqual(await manager.getRecordingState(device), stopped);
  firstRead.resolve(recordingState);
  await Promise.all([start, afterStart]);
  fake.recordingStateError = new Error('read failed');
  assert.deepEqual(await manager.getRecordingState(device), stopped);
});

test('a recording-state read remains scoped to the connection that started it', async () => {
  const fake = createFakeClient();
  fake.client.devices.connect = async () => ({ ...connectedDevice });
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  const original = await manager.connect(discoveredDevice);
  assert.deepEqual(await manager.getRecordingState(original), recordingState);
  const delayed = deferred();
  fake.recordingState = delayed.promise;
  await manager.requestStartRecording(original, 'grant');
  const originalRead = manager.getRecordingState(original);
  await tick();

  reportCompatibilityDisconnection(fake.client, new Error('disconnected'));
  const replacement = await manager.connect(discoveredDevice);
  const stopped = { active: false, initiatedBy: 'remote' };
  fake.recordingState = stopped;
  assert.deepEqual(await manager.getRecordingState(replacement), stopped);
  delayed.reject(new Error('old link closed'));
  assert.deepEqual(await originalRead, recordingState);
  fake.recordingStateError = new Error('read failed');
  assert.deepEqual(await manager.getRecordingState(replacement), stopped);
});

test('internal DeviceManager caches recording state and falls back to frozen idle state', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);

  assert.deepEqual(await manager.getRecordingState(connectedDevice), recordingState);
  fake.recordingStateError = new Error('read failed');
  assert.deepEqual(await manager.getRecordingState(connectedDevice), recordingState);

  const uncachedFake = createFakeClient();
  uncachedFake.recordingStateError = new Error('read failed');
  setCompatibilityClientForTesting(uncachedFake.client);
  const uncachedManager = new DeviceManager();
  await uncachedManager.connect(discoveredDevice);
  assert.deepEqual(await uncachedManager.getRecordingState(connectedDevice), {
    active: false,
    initiatedBy: 'local',
  });
});

test('internal DeviceManager recording subscriptions are synchronous and release native ownership once', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);
  const values = [];

  const remove = manager.subscribeToRecordingState(
    connectedDevice,
    (state) => values.push(state)
  );
  assert.equal(typeof remove, 'function');
  await tick();
  fake.emitRecordingState(recordingState);
  remove();
  remove();
  await tick();

  assert.deepEqual(values, [recordingState]);
  assert.equal(fake.recordingStateSubscriptionRemovals, 1);
});

test('internal DeviceManager preserves authenticated reset and reinstall resume results', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);
  const persisted = [];

  const reset = await manager.bleFactoryReset(
    connectedDevice,
    'reset-grant',
    async (result) => persisted.push(['reset', result])
  );
  const resumed = await manager.resumeBleFactoryReset(
    connectedDevice,
    async (result) => persisted.push(['resume', result])
  );

  assert.deepEqual(reset, { success: true, localRecordingsDeleted: 7 });
  assert.deepEqual(resumed, { success: true, localRecordingsDeleted: 7 });
  assert.deepEqual(persisted, [
    ['reset', { success: true, localRecordingsDeleted: 7 }],
    ['resume', { success: true, localRecordingsDeleted: 7 }],
  ]);
  assert.equal(fake.factoryResetCalls[0][0], 'factoryReset');
  assert.equal(fake.factoryResetCalls[0][2].bindingGeneration, 0);
  assert.equal(fake.factoryResetCalls[0][3], 'reset-grant');
  assert.equal(fake.factoryResetCalls[1][0], 'resumePendingFactoryReset');
  assert.equal(fake.factoryResetCalls[1][2], 0);
});

test('internal DeviceManager maps factory-reset firmware rejection to frozen result', async () => {
  const fake = createFakeClient();
  fake.factoryResetFailure = Object.assign(new Error('rejected'), {
    protocolStatus: 1,
  });
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);

  const result = await manager.bleFactoryReset(
    connectedDevice,
    'reset-grant',
    async () => assert.fail('rejected reset must not persist')
  );

  assert.deepEqual(result, { success: false, error: 'invalid_token' });
});

test('factory reset and resume expose an authenticated device-busy rejection', async () => {
  const fake = createFakeClient();
  fake.factoryResetFailure = Object.assign(new Error('rejected'), {
    code: 'device_busy', operation: 'factory_reset', protocolStatus: 5,
  });
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);
  const persist = async () => assert.fail('busy reset must not persist');
  assert.deepEqual(await manager.bleFactoryReset(connectedDevice, 'grant', persist), { success: false, error: 'device_busy' });
  assert.deepEqual(await manager.resumeBleFactoryReset(connectedDevice, persist), { success: false, error: 'device_busy' });
});

test('internal DeviceManager serializes reconnects and shares duplicate serial attempts', async () => {
  const fake = createFakeClient();
  const first = deferred();
  fake.reconnectImplementation = async (serialNumber) => {
    if (serialNumber === 'FIRST') await first.promise;
    return {
      ...connectedDevice,
      id: `device-${serialNumber}`,
      serialNumber,
    };
  };
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();

  const firstAttempt = manager.reconnect('FIRST');
  const duplicateAttempt = manager.reconnect('FIRST');
  const secondAttempt = manager.reconnect('SECOND');
  await tick();

  assert.deepEqual(fake.reconnectCalls, ['FIRST']);
  assert.equal(fake.maximumReconnectsInFlight, 1);
  first.resolve();
  assert.deepEqual(await firstAttempt, await duplicateAttempt);
  assert.equal((await secondAttempt).serialNumber, 'SECOND');
  assert.deepEqual(fake.reconnectCalls, ['FIRST', 'SECOND']);
  assert.equal(fake.maximumReconnectsInFlight, 1);
});

test('internal DeviceManager auto reconnect starts immediately and user disconnect pauses it', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();

  manager.enableAutoReconnect('EVFXXW67KP');
  await tick();
  await tick();
  assert.deepEqual(fake.reconnectCalls, ['EVFXXW67KP']);

  await manager.disconnect(connectedDevice);
  await tick();
  assert.deepEqual(fake.reconnectCalls, ['EVFXXW67KP']);
  manager.disableAutoReconnect();
  manager.destroy();
});

for (const failed of [false, true]) test(`pausing reconnect waits for a native attempt to settle (${failed ? 'failure' : 'success'})`, async () => {
  const fake = createFakeClient();
  const reconnect = deferred();
  fake.reconnectImplementation = () => reconnect.promise;
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  manager.enableAutoReconnect(connectedDevice.serialNumber);
  await tick();
  let paused = false;
  const pause = manager.pauseAutoReconnect().then(() => { paused = true; });
  try {
    await tick();
    assert.equal(paused, false, 'workspace teardown must wait for the native attempt');
  } finally {
    if (failed) reconnect.reject(new Error('device unavailable'));
    else reconnect.resolve(connectedDevice);
    try {
      await pause;
      assert.deepEqual(manager.getConnectedDevices(), failed ? [] : [connectedDevice]);
    } finally { manager.destroy(); }
  }
  assert.equal(paused, true);
  assert.deepEqual(fake.reconnectCalls, [connectedDevice.serialNumber]);
});

test('internal DeviceManager restarts auto reconnect after a native link loss', async () => {
  const fake = createFakeClient();
  const reconnect = deferred();
  fake.reconnectImplementation = async () => reconnect.promise;
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  const disconnects = [];
  manager.on('deviceDisconnected', (deviceId, error) => {
    disconnects.push([deviceId, error?.message]);
  });

  await manager.connect(discoveredDevice);
  manager.enableAutoReconnect(connectedDevice.serialNumber);
  await tick();
  reportCompatibilityDisconnection(fake.client, new Error('link lost'));
  await tick();

  assert.deepEqual(disconnects, [[connectedDevice.id, 'link lost']]);
  assert.equal(manager.isConnected(connectedDevice.id), false);
  assert.deepEqual(fake.reconnectCalls, [connectedDevice.serialNumber]);
  assert.equal(fake.deviceStatusSubscriptionRemovals, 1);

  reconnect.resolve(connectedDevice);
  await tick();
  await tick();
  assert.equal(manager.isConnected(connectedDevice.id), true);
  manager.destroy();
});

test('internal DeviceManager refuses the deprecated unauthenticated reset opcode', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);

  await assert.rejects(
    manager.factoryReset(connectedDevice),
    (error) => error.code === 'INVALID_TOKEN'
  );
  assert.deepEqual(fake.factoryResetCalls, []);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const discoveredDevice = {
  id: 'selected',
  name: 'Bota Note',
  deviceType: 'bota_note',
  firmwareVersion: '1.0.17',
  macAddress: null,
  pairingState: 'paired',
  rssi: -50,
  discoveredAt: new Date(1_000),
};

const connectedDevice = {
  id: 'selected',
  serialNumber: 'EVFXXW67KP',
  deviceType: 'bota_note',
  firmwareVersion: '1.0.17',
  isProvisioned: true,
  connectionState: 'connected',
  mtu: 247,
};

const wifiStatus = { status: 'connected', signalStrength: 87, ssid: 'Bota' };

const deviceStatus = {
  batteryLevel: 80,
  storageTotalMb: 1024,
  storageUsedMb: 128,
  state: 'idle',
  pendingRecordings: 0,
  lastTimeSyncAt: null,
  flags: {
    charging: false,
    lowBattery: false,
    storageFull: false,
    wifiConnected: true,
    lteConnected: false,
    syncActive: false,
  },
  timestamp: 1,
};

const recordingState = {
  active: true,
  recordingId: '00112233-4455-6677-8899-aabbccddeeff',
  initiatedBy: 'remote',
};

const connectionSettings = {
  enabled_connections: { wifi: true, cellular: false },
  heartbeat_enabled_connections: { wifi: true, cellular: false },
  upload_network_preference: ['wifi', 'ble'],
  power_management: {
    wifi_idle_timeout_seconds: 180,
    cellular_idle_timeout_seconds: 0,
  },
  streaming_enabled: false,
  streaming_flush_interval_seconds: 60,
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

function createFakeClient() {
  let onDiscovered;
  let onWiFiStatus;
  let onDeviceStatus;
  let onRecordingState;
  const fake = {
    scanSubscriptionRemovals: 0,
    stopScanCalls: 0,
    wifiStatusSubscriptionRemovals: 0,
    deviceStatusSubscriptionRemovals: 0,
    logSubscriptionRemovals: 0,
    recordingStateSubscriptionRemovals: 0,
    recordingStateReadCalls: 0,
    recordingStateError: null,
    recordingState: recordingState,
    startRecordingResult: Promise.resolve({ success: true }),
    stopRecordingResult: Promise.resolve({ success: false, error: 'not_recording' }),
    recordingControlCalls: [],
    wifiConfiguration: null,
    controlCalls: [],
    provisioningCalls: [],
    provisioningFailures: [],
    connectionSettingsWrites: [],
    factoryResetCalls: [],
    factoryResetFailure: null,
    reconnectCalls: [],
    reconnectsInFlight: 0,
    maximumReconnectsInFlight: 0,
    reconnectImplementation: null,
    emitDiscovered: (device) => onDiscovered?.(device),
    emitWiFiStatus: (status) => onWiFiStatus?.(status),
    emitDeviceStatus: (status) => onDeviceStatus?.(status),
    emitRecordingState: (state) => onRecordingState?.(state),
  };

  fake.client = {
    devices: {
      async startScan(_options, callback) {
        onDiscovered = callback;
        return { remove: () => { fake.scanSubscriptionRemovals += 1; } };
      },
      async stopScan() { fake.stopScanCalls += 1; },
      async connect() { return connectedDevice; },
      async reconnect(serialNumber) {
        fake.reconnectCalls.push(serialNumber);
        fake.reconnectsInFlight += 1;
        fake.maximumReconnectsInFlight = Math.max(
          fake.maximumReconnectsInFlight,
          fake.reconnectsInFlight
        );
        try {
          if (fake.reconnectImplementation) {
            return await fake.reconnectImplementation(serialNumber);
          }
          return { ...connectedDevice, serialNumber };
        } finally {
          fake.reconnectsInFlight -= 1;
        }
      },
      async disconnect() {},
      async readStatus() { return deviceStatus; },
      async subscribeToStatus(callback) {
        onDeviceStatus = callback;
        return {
          async remove() { fake.deviceStatusSubscriptionRemovals += 1; },
        };
      },
    },
    wifi: {
      async configure(device, credentials, grant) {
        fake.wifiConfiguration = { device, credentials, grant };
        return { success: true };
      },
      async disconnect() { return { success: true }; },
      async readStatus() { return wifiStatus; },
      async subscribeToStatus(_device, callback) {
        onWiFiStatus = callback;
        return {
          async remove() { fake.wifiStatusSubscriptionRemovals += 1; },
        };
      },
      async scanNetworks() { return { networks: [], currentSsid: null }; },
    },
    logs: {
      async subscribe() {
        return {
          async remove() { fake.logSubscriptionRemovals += 1; },
        };
      },
    },
    provisioning: {
      async provision(device, provider) {
        const request = {
          serialNumber: device.serialNumber,
          nonce: 'cd'.repeat(16),
          devicePublicKey: 'ab'.repeat(64),
        };
        const material = await provider(request);
        fake.provisioningCalls.push([
          'provision',
          device,
          {
            apiEndpointCode: material.apiEndpoint.charCodeAt(0),
            deviceToken: material.deviceToken,
            credentialEnvelope: material.credentialEnvelope,
            mtu: material.mtu,
          },
        ]);
        const failure = fake.provisioningFailures.shift();
        if (failure) throw failure;
      },
      async deprovision(device, grantBlob) {
        fake.provisioningCalls.push(['deprovision', device, grantBlob]);
        return { success: true };
      },
      async readConnectionSettings() { return connectionSettings; },
      async writeConnectionSettings(device, settings) {
        fake.connectionSettingsWrites.push([device, settings]);
      },
    },
    controls: {
      async isProvisioned(device) {
        fake.controlCalls.push(['isProvisioned', device]);
        return true;
      },
      async readPublicKey(device) {
        fake.controlCalls.push(['readPublicKey', device]);
        return 'ab'.repeat(64);
      },
      async readAuthNonce(device) {
        fake.controlCalls.push(['readAuthNonce', device]);
        return 'cd'.repeat(16);
      },
      async setApiEndpoint(device, environment) {
        fake.controlCalls.push(['setApiEndpoint', device, environment]);
      },
      async deliverCertificate(device, certificatePem, privateKeyPem) {
        fake.controlCalls.push(['deliverCertificate', device, certificatePem, privateKeyPem]);
      },
      async deliverBackendPublicKey(device, publicKey) {
        fake.controlCalls.push(['deliverBackendPublicKey', device, publicKey]);
      },
      async writeGrant(device, grantBlob) {
        fake.controlCalls.push(['writeGrant', device, grantBlob]);
      },
      async syncTime(device) {
        fake.controlCalls.push(['syncTime', device]);
      },
      async requestStartRecording(device, grantBlob) {
        fake.recordingControlCalls.push(['requestStartRecording', device, grantBlob]);
        return fake.startRecordingResult;
      },
      async requestStopRecording(device, grantBlob) {
        fake.recordingControlCalls.push(['requestStopRecording', device, grantBlob]);
        return fake.stopRecordingResult;
      },
      async readRecordingState() {
        fake.recordingStateReadCalls += 1;
        if (fake.recordingStateError) throw fake.recordingStateError;
        return fake.recordingState;
      },
      async subscribeToRecordingState(_device, callback) {
        onRecordingState = callback;
        return {
          async remove() { fake.recordingStateSubscriptionRemovals += 1; },
        };
      },
    },
    factoryReset: {
      async factoryReset(device, options, provider, persistResult) {
        const grant = await provider({
          serialNumber: device.serialNumber,
          nonce: 'ef'.repeat(16),
          commandId: options.commandId,
          bindingGeneration: options.bindingGeneration,
        });
        fake.factoryResetCalls.push(['factoryReset', device, options, grant]);
        if (fake.factoryResetFailure) throw fake.factoryResetFailure;
        await persistResult?.({ success: true, localRecordingsDeleted: 7 });
        return options;
      },
      async resumePendingFactoryReset(device, bindingGeneration, persistResult) {
        fake.factoryResetCalls.push([
          'resumePendingFactoryReset',
          device,
          bindingGeneration,
        ]);
        if (fake.factoryResetFailure) throw fake.factoryResetFailure;
        await persistResult?.({ success: true, localRecordingsDeleted: 7 });
        return { commandId: 'resumed-reset', bindingGeneration };
      },
    },
    recordings: {},
    ota: {},
    async configure() {},
    async destroy() {},
    async getCapabilities() { return {}; },
    async getState() { return 'ready'; },
  };
  return fake;
}

test('invalid plaintext provisioning rejects without dispatching a provider or BLE operation', async () => {
  const fake = createFakeClient();
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  await manager.connect(discoveredDevice);
  await assert.rejects(manager.provision(connectedDevice, 'dtok_\ninvalid', 'production'));
  assert.deepEqual(fake.provisioningCalls, []);
  manager.destroy();
});

for (const cancel of [false, true]) {
  test(`bound session joins a screen retry and fences notifications (cancel=${cancel})`, async () => {
    const fake = createFakeClient();
    const pending = deferred();
    const requests = [], monitors = [], statuses = [];
    fake.client.devices.subscribeToStatus = async callback => {
      monitors.push(callback);
      return { async remove() {} };
    };
    backgroundBleOwners.set(fake.client, {
      setActive() {},
      connect(serial, id, signal) {
        requests.push([serial, id]);
        signal.addEventListener('abort', () => pending.reject(new Error('cancelled')), { once: true });
        return pending.promise;
      },
    });
    setCompatibilityClientForTesting(fake.client);
    const manager = new DeviceManager();
    try {
      const original = await manager.connect(discoveredDevice);
      manager.enableAutoReconnect(original.serialNumber);
      manager.subscribeToStatus(original, value => statuses.push(value));
      monitors[0](deviceStatus);
      let joined;
      manager.on('deviceDisconnected', () => { joined = manager.reconnect(original.serialNumber); });
      reportCompatibilityDisconnection(fake.client, new Error('out of range'));
      await tick();
      assert.deepEqual(requests, [[original.serialNumber, original.id]]);
      assert.deepEqual(fake.reconnectCalls, []);
      monitors[0]({ batteryLevel: 0 });
      if (cancel) {
        const stopped = assert.rejects(joined, /cancelled/);
        await manager.pauseAutoReconnect();
        await stopped;
        assert.deepEqual(manager.getConnectedDevices(), []);
        assert.equal(monitors.length, 1);
      } else {
        pending.resolve({ ...original });
        await joined;
        assert.equal(monitors.length, 2);
        monitors[0]({ batteryLevel: 0 });
        monitors[1]({ batteryLevel: 1 });
      }
      assert.deepEqual(statuses, cancel ? [deviceStatus] : [deviceStatus, { batteryLevel: 1 }]);
    } finally { manager.destroy(); }
  });
}

const { setCompatibilityBluetoothState } = require('../lib/commonjs/compatibility/bluetoothState.js');

test('a hidden Android session waits for foreground and reuses one retry for the registered serial', async t => {
  const fake = createFakeClient(), reconnect = deferred(), states = [];
  let visible = false, power;
  const serial = connectedDevice.serialNumber;
  fake.reconnectImplementation = () => reconnect.promise;
  backgroundBleOwners.set(fake.client, {
    setActive() {}, canRecover: () => false, canScan: () => visible,
    async connect() { throw new Error('not available'); },
  });
  setCompatibilityBluetoothState(fake.client, {
    watch(listener) { power = listener; return { remove() {} }; },
  });
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  t.after(() => manager.destroy());
  const subscription = manager.onAutoReconnectStateChanged((target, value) => states.push([target, value]));
  manager.onAutoReconnectStateChanged(() => { throw new Error('UI callback failed'); });
  await manager.connect(discoveredDevice);
  manager.enableAutoReconnect(serial);
  reportCompatibilityDisconnection(fake.client);
  await tick();
  assert.equal(manager.getAutoReconnectState(serial), 'waiting');
  manager.retryAutoReconnect(serial);
  power('poweredOff');
  visible = true;
  manager.retryAutoReconnect(serial);
  await tick();
  assert.deepEqual(fake.reconnectCalls, []);
  visible = false;
  power('poweredOn');
  visible = true;
  manager.retryAutoReconnect('OTHER');
  assert.equal(manager.getAutoReconnectState('OTHER'), 'idle');
  assert.equal(manager.getAutoReconnectState(serial), 'waiting');
  manager.retryAutoReconnect(serial);
  manager.retryAutoReconnect(serial);
  await tick();
  assert.deepEqual(fake.reconnectCalls, [serial]);
  assert.equal(manager.getAutoReconnectState(serial), 'searching');
  reconnect.resolve({ ...connectedDevice });
  await tick();
  assert.equal(manager.getAutoReconnectState(serial), 'connected');
  await manager.disconnect(connectedDevice);
  manager.retryAutoReconnect(serial);
  await tick();
  assert.deepEqual(states, ['connected', 'waiting', 'searching', 'connected', 'idle'].map(value => [serial, value]));
  assert.deepEqual(fake.reconnectCalls, [serial]);
  subscription.remove();
});

for (const outcome of ['ready', 'failed', 'paused']) {
  test(`foreground fallback joins cleanup and rechecks ownership (${outcome})`, async t => {
    const fake = createFakeClient(), cleanup = deferred();
    const serial = connectedDevice.serialNumber;
    fake.client.devices.subscribeToStatus = async () => ({ remove: () => cleanup.promise });
    backgroundBleOwners.set(fake.client, { setActive() {}, canRecover: () => false });
    setCompatibilityClientForTesting(fake.client);
    const manager = new DeviceManager();
    t.after(() => manager.destroy());
    await manager.connect(discoveredDevice);
    manager.enableAutoReconnect(serial);
    await tick();
    reportCompatibilityDisconnection(fake.client);
    await tick();
    assert.deepEqual(fake.reconnectCalls, []);
    const pause = outcome === 'paused' ? manager.pauseAutoReconnect() : undefined;
    if (outcome === 'failed') cleanup.reject(new Error('cleanup uncertain'));
    else cleanup.resolve();
    await pause;
    await tick();
    manager.retryAutoReconnect(serial);
    await tick();
    assert.deepEqual(fake.reconnectCalls, outcome === 'ready' ? [serial] : []);
    if (outcome === 'failed') await assert.rejects(manager.pauseAutoReconnect(), /cleanup uncertain/);
  });
}

for (const code of ['identity_mismatch', 'cleanup_incomplete', 'ble_security_required']) {
  test(`a known-device ${code} cannot fall through to a foreground scan`, async t => {
    const fake = createFakeClient();
    const serial = connectedDevice.serialNumber;
    let attempts = 0;
    backgroundBleOwners.set(fake.client, {
      setActive() {}, async connect() { attempts++; throw Object.assign(new Error(code), { code }); },
    });
    setCompatibilityClientForTesting(fake.client);
    const manager = new DeviceManager();
    t.after(() => manager.destroy());
    await manager.connect(discoveredDevice);
    manager.enableAutoReconnect(serial);
    reportCompatibilityDisconnection(fake.client);
    await tick();
    assert.equal(manager.getAutoReconnectState(serial), 'waiting');
    manager.retryAutoReconnect(serial);
    await tick();
    assert.equal(attempts, 1);
    assert.deepEqual(fake.reconnectCalls, []);
  });
}

for (const transition of ['radio', 're-enable', 'new serial']) {
  test(`foreground recovery survives ${transition} while an earlier scan settles`, async t => {
    const fake = createFakeClient(), old = deferred();
    const serial = connectedDevice.serialNumber;
    const target = transition === 'new serial' ? 'NEW0000001' : serial;
    let power;
    setCompatibilityBluetoothState(fake.client, {
      watch(listener) { power = listener; return { remove() {} }; },
    });
    fake.reconnectImplementation = current => fake.reconnectCalls.length === 1
      ? old.promise : { ...connectedDevice, serialNumber: current };
    setCompatibilityClientForTesting(fake.client);
    const manager = new DeviceManager();
    t.after(() => manager.destroy());
    manager.enableAutoReconnect(serial);
    await tick();
    if (transition === 'radio') { power('poweredOff'); power('poweredOn'); }
    else { manager.disableAutoReconnect(); manager.enableAutoReconnect(target); }
    assert.deepEqual(fake.reconnectCalls, [serial]);
    if (target === serial) old.reject(new Error('disconnected'));
    else old.resolve(connectedDevice);
    await tick();
    assert.deepEqual(fake.reconnectCalls, [serial, target]);
    assert.equal(fake.maximumReconnectsInFlight, 1);
    assert.equal(manager.getAutoReconnectState(target), 'connected');
    assert.deepEqual(manager.getConnectedDevices().map(device => device.serialNumber), [target]);
  });
}

for (const loss of ['immediate', 'watchdog']) {
  test(`a second loss during ${loss} adoption re-arms the same owner`, async t => {
    const fake = createFakeClient(), serial = connectedDevice.serialNumber;
    let attempts = 0, monitors = 0;
    if (loss === 'watchdog') {
      backgroundBleOwners.set(fake.client, {
        setActive() {}, async connect() { attempts++; return { ...connectedDevice }; },
      });
      fake.client.devices.subscribeToStatus = async () => {
        if (++monitors === 2) reportCompatibilityDisconnection(fake.client);
        return { async remove() {} };
      };
    }
    setCompatibilityClientForTesting(fake.client);
    const manager = new DeviceManager();
    t.after(() => manager.destroy());
    if (loss === 'immediate') manager.once('deviceConnected', () => reportCompatibilityDisconnection(fake.client));
    manager.enableAutoReconnect(serial);
    await tick();
    if (loss === 'watchdog') reportCompatibilityDisconnection(fake.client);
    await tick();
    assert.equal(loss === 'watchdog' ? attempts : fake.reconnectCalls.length, 2);
    assert.equal(manager.getAutoReconnectState(serial), 'connected');
  });
}

test('permission failure stops the timer but allows retry after the host grants permission', async t => {
  const fake = createFakeClient(), serial = connectedDevice.serialNumber;
  fake.reconnectImplementation = async () => {
    if (fake.reconnectCalls.length === 1) throw Object.assign(new Error('missing permission'), { code: 'ble_permission_required' });
    return connectedDevice;
  };
  setCompatibilityClientForTesting(fake.client);
  const manager = new DeviceManager();
  t.after(() => manager.destroy());
  manager.enableAutoReconnect(serial);
  await tick();
  assert.equal(manager.getAutoReconnectState(serial), 'waiting');
  manager.retryAutoReconnect(serial);
  await tick();
  assert.equal(manager.getAutoReconnectState(serial), 'connected');
});
