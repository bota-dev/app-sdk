import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { createBotaDeviceSDK } = require('../lib/commonjs/client.js');
const sdkPackage = require('../package.json');

test('presence delegates native identity and sequence without additional device effects', async () => {
  const calls = [];
  let report = { schemaVersion: 1, sessionId: 'f5dd6f48-1f35-4f67-aac1-7d90888da169', sequence: 3,
    platform: 'ios', sdkPackage: 'BotaAppSDK', sdkVersion: 'native-version' };
  const client = createBotaDeviceSDK({ async nextClientPresence(deviceId) {
    calls.push(deviceId);
    return report;
  } });
  assert.deepEqual(await client.clientPresence.nextReport('device-1'), {
    ...report, sdkPackage: sdkPackage.name, sdkVersion: sdkPackage.version,
  });
  report = null;
  assert.equal(await client.clientPresence.nextReport('device-1'), null);
  assert.deepEqual(calls, ['device-1', 'device-1']);
  await assert.rejects(createBotaDeviceSDK(null).clientPresence.nextReport('device-1'),
    { code: 'native_module_unavailable' });
});

test('destroy rejects late presence results without creating a JS session', async () => {
  let finish;
  let calls = 0;
  const client = createBotaDeviceSDK({
    async nextClientPresence() { calls++; return new Promise(resolve => { finish = resolve; }); },
    async destroy() {},
  });
  const pending = client.clientPresence.nextReport('device-1');
  await client.destroy();
  finish({ schemaVersion: 1, sessionId: 'old', sequence: 1, platform: 'ios' });
  assert.equal(await pending, null);
  assert.equal(await client.clientPresence.nextReport('device-1'), null);
  assert.equal(calls, 1);
});
const { subscribeToCompatibilityDisconnections } = require(
  '../lib/commonjs/compatibility/runtime.js'
);

const discovered = {
  id: 'peripheral-1',
  name: 'Bota Pin',
  deviceType: 'bota_pin',
  firmwareVersion: '1.0.11',
  macAddress: 'aabbccddeeff',
  pairingState: 'unpaired',
  rssi: -42,
  discoveredAtMs: 1_788_200_000_000,
};

const connected = {
  id: 'peripheral-1',
  serialNumber: 'EVFXXW67KP',
  deviceType: 'bota_pin',
  firmwareVersion: '1.0.11',
  isProvisioned: false,
  connectionState: 'connected',
  mtu: 247,
};

const encryptedUploadV2Recording = {
  uuid: '00112233-4455-6677-8899-aabbccddeeff',
  generation: 4,
  ciphertextLength: '4096',
  ciphertextSha256: '5a'.repeat(32),
};

const encryptedUploadV2ProviderContext = {
  recording: encryptedUploadV2Recording,
  capability: {
    encodingVersion: 1,
    transferProfileVersion: 2,
    rawValueHex: '010218007f0000000004000400001000080001000010000000',
    sha256Hex: '6b'.repeat(32),
    flags: 0x7f,
    maximumSignedBlobBytes: 1024,
    maximumManifestBytes: 1024,
    maximumDataPayloadBytes: 4096,
    maximumWindowPackets: 8,
    durableCheckpointIntervalBlocks: 256,
    maximumMissingSequences: 16,
  },
  checkpoint: {
    version: 1,
    uploadSessionId: '10213243-5465-7687-98a9-bacbdcedfe0f',
    ownerRevision: 2,
    revision: 3,
    nextCiphertextOffset: '2048',
    prefixSha256: '7c'.repeat(32),
    highestContiguousSequence: 7,
    transportSessionId: '72623859790382856',
    sinkRegistrationId: 'native-sink-1',
    windowPackets: 8,
    dataPayloadBytes: 512,
  },
};

const status = {
  batteryLevel: 72,
  batteryMv: 3_842,
  storageTotalMb: 8_192,
  storageUsedMb: 512,
  state: 'idle',
  pendingRecordings: 2,
  lastTimeSyncAtMs: 1_788_200_000_000,
  signalStrength: 4,
  flags: {
    charging: false,
    lowBattery: false,
    storageFull: false,
    wifiConnected: true,
    lteConnected: false,
    syncActive: false,
  },
  timestamp: 1_788_200_000,
  lteStatus: 'off',
  lteSignalQuality: 99,
  wifiStatus: 'connected',
  modemInfo: {
    imei: '234108029872409',
    roaming: false,
  },
};

function nativeFixture() {
  const calls = [];
  let discoveryHandler = null;
  let disconnectionHandler = null;
  let statusHandler = null;
  let recordingStateHandler = null;
  let provisioningHandler = null;
  let factoryResetHandler = null;
  let factoryResetPersistenceHandler = null;
  let recordingProgressHandler = null;
  let encryptedUploadV2ProfileHandler = null;
  let encryptedUploadV2ProgressHandler = null;
  let uploadOwnershipProgressHandler = null;
  let firmwareUpdateProgressHandler = null;
  let deviceLogHandler = null;
  let wifiStatusHandler = null;
  let provisioningResolve = null;
  let provisioningReject = null;
  let factoryResetResolve = null;
  let factoryResetReject = null;
  let factoryResetCommandId = null;
  let factoryResetBindingGeneration = null;
  let factoryResetRequiresPersistence = false;
  let encryptedUploadV2Resolve = null;
  let encryptedUploadV2Reject = null;
  let removed = false;
  return {
    calls,
    get removed() {
      return removed;
    },
    emitDiscovery(value) {
      discoveryHandler?.(value);
    },
    emitDisconnection(value) {
      disconnectionHandler?.(value);
    },
    emitStatus(value) {
      statusHandler?.(value);
    },
    emitRecordingState(value) {
      recordingStateHandler?.(value);
    },
    emitWiFiStatus(value) {
      wifiStatusHandler?.(value);
    },
    module: {
      async configure() {},
      async destroy() {},
      async getCapabilities() {
        return {};
      },
      async getState() {
        return 'ready';
      },
      onDeviceDiscovered(handler) {
        discoveryHandler = handler;
        return {
          remove() {
            removed = true;
            discoveryHandler = null;
          },
        };
      },
      onDeviceDisconnected(handler) {
        disconnectionHandler = handler;
        return {
          remove() {
            disconnectionHandler = null;
          },
        };
      },
      onDeviceStatusUpdated(handler) {
        statusHandler = handler;
        return {
          remove() {
            statusHandler = null;
          },
        };
      },
      onRecordingStateUpdated(handler) {
        recordingStateHandler = handler;
        return {
          remove() {
            recordingStateHandler = null;
          },
        };
      },
      onProvisioningMaterialRequested(handler) {
        provisioningHandler = handler;
        return {
          remove() {
            provisioningHandler = null;
          },
        };
      },
      onFactoryResetGrantRequested(handler) {
        factoryResetHandler = handler;
        return {
          remove() {
            factoryResetHandler = null;
          },
        };
      },
      onFactoryResetResultPersistenceRequested(handler) {
        factoryResetPersistenceHandler = handler;
        return {
          remove() {
            factoryResetPersistenceHandler = null;
          },
        };
      },
      onRecordingTransferProgress(handler) {
        recordingProgressHandler = handler;
        return {
          remove() {
            recordingProgressHandler = null;
          },
        };
      },
      onEncryptedUploadV2ProfileRequested(handler) {
        encryptedUploadV2ProfileHandler = handler;
        return {
          remove() {
            encryptedUploadV2ProfileHandler = null;
          },
        };
      },
      onEncryptedUploadV2Progress(handler) {
        encryptedUploadV2ProgressHandler = handler;
        return {
          remove() {
            encryptedUploadV2ProgressHandler = null;
          },
        };
      },
      onUploadOwnershipProgress(handler) {
        uploadOwnershipProgressHandler = handler;
        return {
          remove() {
            uploadOwnershipProgressHandler = null;
          },
        };
      },
      onFirmwareUpdateProgress(handler) {
        firmwareUpdateProgressHandler = handler;
        return {
          remove() {
            firmwareUpdateProgressHandler = null;
          },
        };
      },
      onDeviceLog(handler) {
        deviceLogHandler = handler;
        return {
          remove() {
            deviceLogHandler = null;
          },
        };
      },
      onWiFiStatusUpdated(handler) {
        wifiStatusHandler = handler;
        return {
          remove() {
            wifiStatusHandler = null;
          },
        };
      },
      async startScan(timeoutMs, allowDuplicates) {
        calls.push(['startScan', timeoutMs, allowDuplicates]);
      },
      async stopScan() {
        calls.push(['stopScan']);
      },
      async connectSelected(device) {
        calls.push(['connectSelected', device]);
        return connected;
      },
      async reconnect(serialNumber, options) {
        calls.push(['reconnect', serialNumber, options]);
        return { ...connected, serialNumber };
      },
      async disconnect() {
        calls.push(['disconnect']);
      },
      async readStatus() {
        calls.push(['readStatus']);
        return status;
      },
      async isProvisioned(device) {
        calls.push(['isProvisioned', device]);
        return true;
      },
      async readPublicKey(device) {
        calls.push(['readPublicKey', device]);
        return 'ab'.repeat(64);
      },
      async readAuthNonce(device) {
        calls.push(['readAuthNonce', device]);
        return 'cd'.repeat(16);
      },
      async setApiEndpoint(device, environment) {
        calls.push(['setApiEndpoint', device, environment]);
      },
      async deliverCertificate(device, certificatePem, privateKeyPem) {
        calls.push(['deliverCertificate', device, certificatePem, privateKeyPem]);
      },
      async deliverBackendPublicKey(device, publicKeyHex) {
        calls.push(['deliverBackendPublicKey', device, publicKeyHex]);
      },
      async writeGrant(device, grantBlob) {
        calls.push(['writeGrant', device, grantBlob]);
      },
      async syncTime(device) {
        calls.push(['syncTime', device]);
      },
      async requestStartRecording(device, grantBlob) {
        calls.push(['requestStartRecording', device, grantBlob]);
        return { success: true };
      },
      async requestStopRecording(device, grantBlob) {
        calls.push(['requestStopRecording', device, grantBlob]);
        return { success: false, error: 'not_recording' };
      },
      async readRecordingState(device) {
        calls.push(['readRecordingState', device]);
        return {
          active: true,
          recordingId: 'recording-1',
          initiatedBy: 'remote',
        };
      },
      async startRecordingStateUpdates(device) {
        calls.push(['startRecordingStateUpdates', device]);
      },
      async stopRecordingStateUpdates() {
        calls.push(['stopRecordingStateUpdates']);
      },
      async startStatusUpdates() {
        calls.push(['startStatusUpdates']);
      },
      async stopStatusUpdates() {
        calls.push(['stopStatusUpdates']);
      },
      async provision(device) {
        calls.push(['provision', device]);
        queueMicrotask(() => {
          provisioningHandler?.({
            requestId: 'material-request',
            serialNumber: device.serialNumber,
            nonce: '00112233',
            devicePublicKey: 'aabbccdd',
          });
        });
        return new Promise((resolve, reject) => {
          provisioningResolve = resolve;
          provisioningReject = reject;
        });
      },
      async resolveProvisioningMaterial(requestId, material) {
        calls.push(['resolveProvisioningMaterial', requestId, material]);
        provisioningResolve?.();
      },
      async rejectApplicationMaterial(requestId, message) {
        calls.push(['rejectApplicationMaterial', requestId, message]);
        if (requestId === 'factory-reset-request' || requestId === 'factory-reset-persistence') {
          factoryResetReject?.(new Error(message));
        } else {
          provisioningReject?.(new Error(message));
        }
      },
      async deprovision(device, grantBlob) {
        calls.push(['deprovision', device, grantBlob]);
        return { success: false, error: 'invalid_token' };
      },
      async writeConnectionSettings(device, settings) {
        calls.push(['writeConnectionSettings', device, settings]);
      },
      async readConnectionSettings(device) {
        calls.push(['readConnectionSettings', device]);
        return {
          enabledConnections: { wifi: true, cellular: false },
          heartbeatEnabledConnections: { wifi: true, cellular: true },
          uploadNetworkPreference: ['wifi', 'ble'],
          powerManagement: {
            wifiIdleTimeoutSeconds: 0,
            cellularIdleTimeoutSeconds: -1,
          },
          streamingEnabled: false,
          streamingFlushIntervalSeconds: 30,
        };
      },
      async factoryReset(device, commandId, bindingGeneration, requiresPersistence) {
        calls.push(['factoryReset', device, commandId, bindingGeneration, requiresPersistence]);
        factoryResetCommandId = commandId;
        factoryResetBindingGeneration = bindingGeneration;
        factoryResetRequiresPersistence = requiresPersistence;
        queueMicrotask(() => {
          factoryResetHandler?.({
            requestId: 'factory-reset-request',
            serialNumber: device.serialNumber,
            nonce: '44556677',
            commandId,
            bindingGeneration,
          });
        });
        return new Promise((resolve, reject) => {
          factoryResetResolve = resolve;
          factoryResetReject = reject;
        });
      },
      async resolveFactoryResetGrant(requestId, grantBlob) {
        calls.push(['resolveFactoryResetGrant', requestId, grantBlob]);
        if (factoryResetRequiresPersistence) {
          queueMicrotask(() => {
            factoryResetPersistenceHandler?.({
              requestId: 'factory-reset-persistence',
              commandId: factoryResetCommandId,
              localRecordingsDeleted: 7,
            });
          });
          return;
        }
        factoryResetResolve?.({
          commandId: factoryResetCommandId,
          bindingGeneration: factoryResetBindingGeneration,
        });
      },
      async resolveFactoryResetResultPersistence(requestId) {
        calls.push(['resolveFactoryResetResultPersistence', requestId]);
        factoryResetResolve?.({
          commandId: factoryResetCommandId,
          bindingGeneration: factoryResetBindingGeneration,
        });
      },
      async resumePendingFactoryReset(device, bindingGeneration, requiresPersistence) {
        calls.push(['resumePendingFactoryReset', device, bindingGeneration, requiresPersistence]);
        if (requiresPersistence) {
          factoryResetCommandId = 'reset-command-1';
          factoryResetBindingGeneration = bindingGeneration;
          return new Promise((resolve, reject) => {
            factoryResetResolve = resolve;
            factoryResetReject = reject;
            queueMicrotask(() => {
              factoryResetPersistenceHandler?.({
                requestId: 'factory-reset-persistence',
                commandId: factoryResetCommandId,
                localRecordingsDeleted: 7,
              });
            });
          });
        }
        return {
          commandId: 'reset-command-1',
          bindingGeneration,
        };
      },
      async listRecordings(device) {
        calls.push(['listRecordings', device]);
        return [
          {
            uuid: 'recording-1',
            startedAtMs: 1_788_200_000_000,
            durationMs: 12_000,
            fileSize: 48_000,
            codec: 'opus_16k',
            isEncrypted: true,
          },
        ];
      },
      async syncRecording(device, recording) {
        calls.push(['syncRecording', device, recording]);
        recordingProgressHandler?.({ completedUnits: 24_000, totalUnits: 48_000 });
        return '/tmp/bota-recordings/recording-1.ogg';
      },
      async syncEncryptedRecordingV2(device, recording, operationId) {
        calls.push(['syncEncryptedRecordingV2', device, recording, operationId]);
        queueMicrotask(() => {
          encryptedUploadV2ProgressHandler?.({
            operationId,
            recordingUuid: recording.uuid,
            phase: 'profile_requested',
            completedBytes: '2048',
            totalBytes: recording.ciphertextLength,
            checkpointRevision: 3,
          });
          encryptedUploadV2ProfileHandler?.({
            requestId: 'v2-profile-request',
            operationId,
            ...encryptedUploadV2ProviderContext,
          });
        });
        return new Promise((resolve, reject) => {
          encryptedUploadV2Resolve = resolve;
          encryptedUploadV2Reject = reject;
        });
      },
      async resolveEncryptedUploadV2Profile(requestId, decision) {
        calls.push(['resolveEncryptedUploadV2Profile', requestId, decision]);
        const operationId = calls.find(
          ([name]) => name === 'syncEncryptedRecordingV2'
        )[3];
        encryptedUploadV2ProgressHandler?.({
          operationId,
          recordingUuid: encryptedUploadV2Recording.uuid,
          phase: 'transferring',
          completedBytes: '2048',
          totalBytes: encryptedUploadV2Recording.ciphertextLength,
          checkpointRevision: 3,
        });
        encryptedUploadV2ProgressHandler?.({
          operationId,
          recordingUuid: encryptedUploadV2Recording.uuid,
          phase: 'completed',
          completedBytes: encryptedUploadV2Recording.ciphertextLength,
          totalBytes: encryptedUploadV2Recording.ciphertextLength,
        });
        encryptedUploadV2Resolve?.();
      },
      async rejectEncryptedUploadV2Profile(requestId, errorCode) {
        calls.push(['rejectEncryptedUploadV2Profile', requestId, errorCode]);
        encryptedUploadV2Reject?.(new Error('encrypted upload v2 material was rejected'));
      },
      async cancelEncryptedRecordingV2() {},
      async releaseEncryptedUploadV2Material() {},
      async cancelFirmwareUpdate() {},
      async observeUploadOwnership(device, request) {
        calls.push(['observeUploadOwnership', device, request]);
        uploadOwnershipProgressHandler?.({
          completedUnits: 32_000,
          totalUnits: 48_000,
        });
        return {
          kind: 'bluetooth_fallback',
          recordingUuid: request.recordingUuid,
          uploadId: request.uploadId,
          destinationId: request.destinationId,
        };
      },
      async updateFirmware(device, image) {
        calls.push(['updateFirmware', device, image]);
        firmwareUpdateProgressHandler?.({
          phase: 'downloading',
          completedUnits: 512_000,
          totalUnits: 1_024_000,
        });
        firmwareUpdateProgressHandler?.({
          phase: 'complete',
          completedUnits: 1_024_000,
          totalUnits: 1_024_000,
        });
      },
      async startDeviceLogs(device) {
        calls.push(['startDeviceLogs', device]);
        deviceLogHandler?.({ message: 'boot pass', isBacklog: true });
      },
      async stopDeviceLogs() {
        calls.push(['stopDeviceLogs']);
      },
      async configureWiFi(device, ssid, password, grantBlob) {
        calls.push(['configureWiFi', device, ssid, password, grantBlob]);
        return { success: true };
      },
      async disconnectWiFi(device) {
        calls.push(['disconnectWiFi', device]);
        return { success: false, error: 'storage_error' };
      },
      async readWiFiStatus(device) {
        calls.push(['readWiFiStatus', device]);
        return { status: 'future_status', signalStrength: 87, ssid: 'Bota' };
      },
      async startWiFiStatusUpdates(device) {
        calls.push(['startWiFiStatusUpdates', device]);
      },
      async stopWiFiStatusUpdates() {
        calls.push(['stopWiFiStatusUpdates']);
      },
      async scanWiFiNetworks(device) {
        calls.push(['scanWiFiNetworks', device]);
        return {
          networks: [
            { ssid: 'Bota', quality: 100, isCurrent: true, isOpen: false },
            { ssid: 'Guest', quality: 50, isCurrent: false, isOpen: true },
          ],
          currentSsid: 'Bota',
        };
      },
    },
  };
}

test('device scan maps native discovery and owns its subscription', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const devices = [];

  const subscription = await client.devices.startScan(
    { timeout: 5_000, allowDuplicates: true },
    (device) => devices.push(device)
  );
  fixture.emitDiscovery(discovered);

  assert.deepEqual(fixture.calls, [['startScan', 5_000, true]]);
  assert.equal(devices[0].id, 'peripheral-1');
  assert.deepEqual(
    devices[0].discoveredAt,
    new Date(1_788_200_000_000)
  );

  subscription.remove();
  assert.equal(fixture.removed, true);
});

test('device scan trusts only an explicit model from structured advertisement metadata', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const devices = [];

  await client.devices.startScan({}, (device) => devices.push(device));
  fixture.emitDiscovery({
    ...discovered,
    name: 'Bota Note 67KP',
    deviceType: undefined,
  });
  fixture.emitDiscovery({
    ...discovered,
    id: 'explicit-pin',
    name: 'Bota Note 67KP',
    deviceType: 'bota_pin',
  });
  fixture.emitDiscovery({
    ...discovered,
    id: 'note-without-suffix',
    name: 'Bota Note',
    deviceType: undefined,
  });
  fixture.emitDiscovery({
    ...discovered,
    id: 'unknown-name',
    name: 'Bota Notebook 67KP',
    deviceType: undefined,
  });
  assert.equal(devices[0].deviceType, 'bota_pin');
  assert.equal(devices[1].deviceType, 'bota_pin');
  assert.equal(devices[2].deviceType, 'bota_pin');
  assert.equal(devices[3].deviceType, 'bota_pin');
});

test('device scan preserves the frozen JavaScript filters', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const devices = [];

  await client.devices.startScan(
    {
      deviceTypes: ['bota_note'],
      pairingState: 'paired',
      minRssi: -50,
    },
    (device) => devices.push(device)
  );
  fixture.emitDiscovery(discovered);
  fixture.emitDiscovery({
    ...discovered,
    id: 'note-weak',
    deviceType: 'bota_note',
    pairingState: 'paired',
    rssi: -70,
  });
  fixture.emitDiscovery({
    ...discovered,
    id: 'note-ready',
    deviceType: 'bota_note',
    pairingState: 'paired',
    rssi: -48,
  });

  assert.deepEqual(devices.map((device) => device.id), ['note-ready']);
});

test('device scan exposes advertised MACs in the legacy registration format', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const devices = [];
  const subscription = await client.devices.startScan({}, device => devices.push(device));
  const cases = [
    ['aabbccddeeff', 'AA:BB:CC:DD:EE:FF'],
    ['00112233440a', '00:11:22:33:44:0A'],
    ['aa:bb:cc:dd:ee:ff', 'AA:BB:CC:DD:EE:FF'],
    ['AA:BB:CC:DD:EE:FF', 'AA:BB:CC:DD:EE:FF'],
    [undefined, null],
    ['', null],
    ['not-a-mac', null],
    ['aa:bbccddeeff', null],
  ];
  for (const [macAddress] of cases) fixture.emitDiscovery({ ...discovered, macAddress });
  assert.deepEqual(devices.map(device => device.macAddress), cases.map(([, expected]) => expected));
  assert.ok(devices.every(device => device.id === 'peripheral-1'));
  subscription.remove();
});

test('compatibility discovery cache retains the registration-ready MAC', async () => {
  const { DeviceManager } = require('../lib/commonjs/managers/DeviceManager.js');
  const { setCompatibilityClientForTesting } = require('../lib/commonjs/compatibility/runtime.js');
  const fixture = nativeFixture();
  setCompatibilityClientForTesting(createBotaDeviceSDK(fixture.module));
  const manager = new DeviceManager();
  try {
    await manager.startScan();
    fixture.emitDiscovery(discovered);
    assert.equal(manager.getDiscoveredDevices()[0].macAddress, 'AA:BB:CC:DD:EE:FF');
  } finally {
    manager.stopScan();
    setCompatibilityClientForTesting(null);
  }
});

test('device connection delegates selected identity and strict reconnect separately', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const selected = {
    id: discovered.id,
    name: discovered.name,
    deviceType: discovered.deviceType,
    firmwareVersion: discovered.firmwareVersion,
    macAddress: discovered.macAddress,
    pairingState: discovered.pairingState,
    rssi: discovered.rssi,
    discoveredAt: new Date(discovered.discoveredAtMs),
  };

  assert.equal((await client.devices.connect(selected)).serialNumber, 'EVFXXW67KP');
  assert.equal(
    (await client.devices.reconnect('C8SU2XXWHI', { scanTimeout: 7_000 })).serialNumber,
    'C8SU2XXWHI'
  );
  await client.devices.disconnect();

  assert.deepEqual(fixture.calls, [
    ['connectSelected', discovered],
    [
      'reconnect',
      'C8SU2XXWHI',
      {
        scanTimeoutMs: 7_000,
        connectionTimeoutMs: 10_000,
      },
    ],
    ['disconnect'],
  ]);
});

test('native disconnect events stay private and notify the compatibility owner', () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const errors = [];
  const subscription = subscribeToCompatibilityDisconnections(
    client,
    (error) => errors.push(error?.message)
  );

  fixture.emitDisconnection({ error: 'link lost' });
  subscription.remove();
  fixture.emitDisconnection({ error: 'ignored' });

  assert.deepEqual(errors, ['link lost']);
});

test('device status reads and subscriptions map dates and own native teardown', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const updates = [];

  const current = await client.devices.readStatus();
  const subscription = await client.devices.subscribeToStatus((value) => {
    updates.push(value);
  });
  fixture.emitStatus({ ...status, lastTimeSyncAtMs: undefined });
  await subscription.remove();
  await subscription.remove();

  assert.deepEqual(current.lastTimeSyncAt, new Date(1_788_200_000_000));
  assert.equal(updates[0].lastTimeSyncAt, null);
  assert.deepEqual(fixture.calls, [
    ['readStatus'],
    ['startStatusUpdates'],
    ['stopStatusUpdates'],
  ]);
});

test('provisioning resolves nonce-bound native material and supports remove-only deprovision', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);

  await client.provisioning.provision(connected, async (request) => {
    assert.deepEqual(request, {
      serialNumber: 'EVFXXW67KP',
      nonce: '00112233',
      devicePublicKey: 'aabbccdd',
    });
    return {
      apiEndpoint: 'https://api.bota.dev',
      deviceToken: '',
      credentialEnvelope: Buffer.concat([Buffer.from('BOTATOK1'), Buffer.alloc(222)]).toString('base64url'),
      mtu: 247,
    };
  });
  const deprovision = await client.provisioning.deprovision(connected, 'AQID');
  assert.deepEqual(deprovision, { success: false, error: 'invalid_token' });

  assert.deepEqual(fixture.calls, [
    ['provision', connected],
    [
      'resolveProvisioningMaterial',
      'material-request',
      {
        apiEndpoint: 'https://api.bota.dev',
        deviceToken: '',
      credentialEnvelope: Buffer.concat([Buffer.from('BOTATOK1'), Buffer.alloc(222)]).toString('base64url'),
        mtu: 247,
      },
    ],
    ['deprovision', connected, 'AQID'],
  ]);
});

for (const deviceToken of ['x', 'x'.repeat(255)]) {
  test(`provisioning rejects a ${deviceToken.length}-byte plaintext credential through the public client`, async () => {
    const fixture = nativeFixture();
    const client = createBotaDeviceSDK(fixture.module);
    const material = { apiEndpoint: '\x00', deviceToken, mtu: 247 };
    await assert.rejects(client.provisioning.provision(connected, async () => material));
    assert.equal(fixture.calls.some(call => call[0] === 'resolveProvisioningMaterial'), false);
  });
}

for (const [label, credential] of [
  ['missing', { deviceToken: '' }],
  ['mixed', { deviceToken: 'dtok_synthetic', credentialEnvelope: 'opaque-envelope' }],
  ['empty envelope', { deviceToken: '', credentialEnvelope: '' }],
  ['control character', { deviceToken: 'dtok_\ninvalid' }],
  ['oversized', { deviceToken: 'x'.repeat(256) }],
]) {
  test(`provisioning rejects ${label} material before the adapter resolves credentials`, async () => {
    const fixture = nativeFixture();
    const client = createBotaDeviceSDK(fixture.module);
    await assert.rejects(client.provisioning.provision(connected, async () => ({
      apiEndpoint: '\x00', mtu: 247, ...credential,
    })), /An encrypted provisioning credential is required/);
    assert.equal(fixture.calls.some(call => call[0] === 'resolveProvisioningMaterial'), false);
    assert.equal(fixture.calls.filter(call => call[0] === 'rejectApplicationMaterial').length, 1);
  });
}

test('provisioning rejects native material requests when the application provider fails', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);

  await assert.rejects(
    client.provisioning.provision(connected, async () => {
      throw new Error('backend material unavailable');
    }),
    /backend material unavailable/
  );

  assert.deepEqual(fixture.calls, [
    ['provision', connected],
    [
      'rejectApplicationMaterial',
      'material-request',
      'backend material unavailable',
    ],
  ]);
});

test('connection settings expand frozen defaults before native normalization', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);

  await client.provisioning.writeConnectionSettings(connected, {
    enabled_connections: { wifi: true, cellular: false },
    upload_network_preference: ['wifi', 'ble', 'cellular'],
  });

  assert.deepEqual(fixture.calls, [
    [
      'writeConnectionSettings',
      connected,
      {
        enabledConnections: { wifi: true, cellular: false },
        heartbeatEnabledConnections: { wifi: true, cellular: true },
        uploadNetworkPreference: ['wifi', 'ble', 'cellular'],
        powerManagement: {
          wifiIdleTimeoutSeconds: 180,
          cellularIdleTimeoutSeconds: 180,
        },
        streamingEnabled: true,
        streamingFlushIntervalSeconds: 60,
      },
    ],
  ]);
});

test('connection settings reads map the complete native value to the frozen shape', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);

  const settings = await client.provisioning.readConnectionSettings(connected);

  assert.deepEqual(settings, {
    enabled_connections: { wifi: true, cellular: false },
    heartbeat_enabled_connections: { wifi: true, cellular: true },
    upload_network_preference: ['wifi', 'ble'],
    power_management: {
      wifi_idle_timeout_seconds: 0,
      cellular_idle_timeout_seconds: -1,
    },
    streaming_enabled: false,
    streaming_flush_interval_seconds: 30,
  });
  assert.deepEqual(fixture.calls, [['readConnectionSettings', connected]]);
});

test('device controls preserve typed values and keep packet bytes native', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const publicKey = Uint8Array.from({ length: 32 }, (_, index) => index);

  assert.equal(await client.controls.isProvisioned(connected), true);
  assert.equal(await client.controls.readPublicKey(connected), 'ab'.repeat(64));
  assert.equal(await client.controls.readAuthNonce(connected), 'cd'.repeat(16));
  await client.controls.setApiEndpoint(connected, 'gamma');
  await client.controls.deliverCertificate(connected, 'cert', 'key');
  await client.controls.deliverBackendPublicKey(connected, publicKey);
  await client.controls.writeGrant(connected, 'AQID');
  await client.controls.syncTime(connected);

  assert.deepEqual(fixture.calls, [
    ['isProvisioned', connected],
    ['readPublicKey', connected],
    ['readAuthNonce', connected],
    ['setApiEndpoint', connected, 'gamma'],
    ['deliverCertificate', connected, 'cert', 'key'],
    [
      'deliverBackendPublicKey',
      connected,
      '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
    ],
    ['writeGrant', connected, 'AQID'],
    ['syncTime', connected],
  ]);
});

test('recording controls preserve typed results and own state subscriptions natively', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const updates = [];

  assert.deepEqual(
    await client.controls.requestStartRecording(connected, 'c3RhcnQ='),
    { success: true }
  );
  assert.deepEqual(
    await client.controls.requestStopRecording(connected, 'c3RvcA=='),
    { success: false, error: 'not_recording' }
  );
  assert.deepEqual(await client.controls.readRecordingState(connected), {
    active: true,
    recordingId: 'recording-1',
    initiatedBy: 'remote',
  });

  const subscription = await client.controls.subscribeToRecordingState(
    connected,
    (state) => updates.push(state)
  );
  fixture.emitRecordingState({ active: false, initiatedBy: 'local' });
  await subscription.remove();
  await subscription.remove();

  assert.deepEqual(updates, [{ active: false, initiatedBy: 'local' }]);
  assert.deepEqual(fixture.calls, [
    ['requestStartRecording', connected, 'c3RhcnQ='],
    ['requestStopRecording', connected, 'c3RvcA=='],
    ['readRecordingState', connected],
    ['startRecordingStateUpdates', connected],
    ['stopRecordingStateUpdates'],
  ]);
});

const resetGrant = (generation = 9, length = 179) => {
  const grant = Buffer.alloc(length, 0x44);
  grant.writeUInt32BE(generation, 0);
  return grant.toString('base64');
};

test('factory reset refuses remove-only and stale-generation grants before native delivery', async () => {
  for (const grant of [resetGrant(9, 171), resetGrant(8)]) {
    const fixture = nativeFixture();
    const client = createBotaDeviceSDK(fixture.module);
    await assert.rejects(client.factoryReset.factoryReset(
      connected, { commandId: 'reset-command-1', bindingGeneration: 9 }, async () => grant
    ), /exact-device, exact-generation reset grant/);
    assert.equal(fixture.calls.some(call => call[0] === 'resolveFactoryResetGrant'), false);
    assert.equal(fixture.calls.some(call => call[0] === 'deprovision'), false);
  }
});

test('public factory reset preserves typed native refusals and leaves other failures intact', async () => {
  for (const [code, protocolStatus] of [['device_busy', 5], ['protocol_rejected', 1], ['timeout', 5]]) {
    const f = nativeFixture();
    const error = Object.assign(new Error('native failure'), { code: 'native_error',
      userInfo: { botaErrorCode: code, botaOperation: 'factory_reset', retryable: false, protocolStatus } });
    f.module.factoryReset = f.module.resumePendingFactoryReset = async () => { throw error; };
    const client = createBotaDeviceSDK(f.module);
    for (const invoke of [() => client.factoryReset.factoryReset(connected, { commandId: 'reset', bindingGeneration: 9 }, async () => resetGrant()),
      () => client.factoryReset.resumePendingFactoryReset(connected, 9)]) {
      await assert.rejects(invoke(), code === 'timeout'
        ? { code: 'native_error' }
        : { code, operation: 'factory_reset', protocolStatus, retryable: false });
    }
  }
});

test('factory reset resolves a nonce-bound grant and resumes only the exact generation', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);

  const completion = await client.factoryReset.factoryReset(
    connected,
    { commandId: 'reset-command-1', bindingGeneration: 9 },
    async (request) => {
      assert.deepEqual(request, {
        serialNumber: 'EVFXXW67KP',
        nonce: '44556677',
        commandId: 'reset-command-1',
        bindingGeneration: 9,
      });
      return resetGrant();
    }
  );
  const resumed = await client.factoryReset.resumePendingFactoryReset(
    connected,
    9
  );

  assert.deepEqual(completion, {
    commandId: 'reset-command-1',
    bindingGeneration: 9,
  });
  assert.deepEqual(resumed, completion);
  assert.deepEqual(fixture.calls, [
    ['factoryReset', connected, 'reset-command-1', 9, false],
    ['resolveFactoryResetGrant', 'factory-reset-request', resetGrant()],
    ['resumePendingFactoryReset', connected, 9, false],
  ]);
});

test('factory reset awaits application result persistence before native completion', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const persisted = [];

  const completion = await client.factoryReset.factoryReset(
    connected,
    { commandId: 'reset-command-1', bindingGeneration: 9 },
    async () => resetGrant(),
    async (result) => {
      persisted.push(result);
    }
  );

  assert.deepEqual(persisted, [{ success: true, localRecordingsDeleted: 7 }]);
  assert.deepEqual(completion, {
    commandId: 'reset-command-1',
    bindingGeneration: 9,
  });
  assert.deepEqual(fixture.calls, [
    ['factoryReset', connected, 'reset-command-1', 9, true],
    ['resolveFactoryResetGrant', 'factory-reset-request', resetGrant()],
    ['resolveFactoryResetResultPersistence', 'factory-reset-persistence'],
  ]);
});

test('factory reset rejects its native request when the application grant provider fails', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);

  await assert.rejects(
    client.factoryReset.factoryReset(
      connected,
      { commandId: 'reset-command-1', bindingGeneration: 9 },
      async () => {
        throw new Error('factory reset grant unavailable');
      }
    ),
    /factory reset grant unavailable/
  );

  assert.deepEqual(fixture.calls, [
    ['factoryReset', connected, 'reset-command-1', 9, false],
    [
      'rejectApplicationMaterial',
      'factory-reset-request',
      'factory reset grant unavailable',
    ],
  ]);
});

test('recording list and sync preserve metadata, progress, and native file ownership', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const progress = [];

  const recordings = await client.recordings.listRecordings(connected);
  const path = await client.recordings.syncRecording(
    connected,
    recordings[0],
    (value) => progress.push(value)
  );

  assert.deepEqual(recordings, [
    {
      uuid: 'recording-1',
      startedAt: new Date(1_788_200_000_000),
      durationMs: 12_000,
      fileSizeBytes: 48_000,
      codec: 'opus_16k',
      isEncrypted: true,
    },
  ]);
  assert.equal(path, '/tmp/bota-recordings/recording-1.ogg');
  assert.deepEqual(progress, [{ completedBytes: 24_000, totalBytes: 48_000 }]);
  assert.deepEqual(fixture.calls, [
    ['listRecordings', connected],
    [
      'syncRecording',
      connected,
      {
        uuid: 'recording-1',
        startedAtMs: 1_788_200_000_000,
        durationMs: 12_000,
        fileSize: 48_000,
        codec: 'opus_16k',
        isEncrypted: true,
      },
    ],
  ]);
});

test('encrypted upload v2 selects only an opaque native registration and maps progress', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const contexts = [];
  const progress = [];
  const decision = {
    profile: 'encrypted_upload_v2',
    uploadSessionId: '10213243-5465-7687-98a9-bacbdcedfe0f',
    ownerRevision: 2,
    securityPolicy: 'v2_required',
    materialRegistrationId: 'native-material-1',
  };

  await client.recordings.syncEncryptedRecordingV2(
    connected,
    encryptedUploadV2Recording,
    async (context) => {
      contexts.push(context);
      return decision;
    },
    (value) => progress.push(value)
  );

  const operationId = fixture.calls[0][3];
  assert.deepEqual(contexts, [{ operationId, ...encryptedUploadV2ProviderContext }]);
  assert.deepEqual(progress, [
    {
      recordingUuid: encryptedUploadV2Recording.uuid,
      phase: 'profile_requested',
      completedBytes: '2048',
      totalBytes: '4096',
      checkpointRevision: 3,
    },
    {
      recordingUuid: encryptedUploadV2Recording.uuid,
      phase: 'transferring',
      completedBytes: '2048',
      totalBytes: '4096',
      checkpointRevision: 3,
    },
    {
      recordingUuid: encryptedUploadV2Recording.uuid,
      phase: 'completed',
      completedBytes: '4096',
      totalBytes: '4096',
    },
  ]);
  assert.match(operationId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(fixture.calls, [
    [
      'syncEncryptedRecordingV2',
      connected,
      encryptedUploadV2Recording,
      operationId,
    ],
    ['resolveEncryptedUploadV2Profile', 'v2-profile-request', decision],
  ]);
});

test('encrypted upload v2 rejects the native request when its provider fails', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);

  await assert.rejects(
    client.recordings.syncEncryptedRecordingV2(
      connected,
      encryptedUploadV2Recording,
      async () => {
        throw new Error('private provider diagnostics');
      }
    ),
    /encrypted upload v2 material was rejected/
  );

  assert.equal(fixture.calls[0][0], 'syncEncryptedRecordingV2');
  assert.deepEqual(fixture.calls[1], [
    'rejectEncryptedUploadV2Profile',
    'v2-profile-request',
    'application_material_rejected',
  ]);
  assert.equal(
    fixture.calls.some(([name]) => name === 'syncRecording'),
    false,
    'a v2 provider failure must not invoke the legacy transfer'
  );
});

test('upload ownership exposes only the native decision and low-volume progress', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const progress = [];
  const request = {
    recordingUuid: 'recording-1',
    uploadId: 'upload-1',
    destinationId: 'destination-1',
  };

  const result = await client.recordings.observeUploadOwnership(
    connected,
    request,
    (value) => progress.push(value)
  );

  assert.deepEqual(result, {
    kind: 'bluetooth_fallback',
    recordingUuid: 'recording-1',
    uploadId: 'upload-1',
    destinationId: 'destination-1',
  });
  assert.deepEqual(progress, [{ completedBytes: 32_000, totalBytes: 48_000 }]);
  assert.deepEqual(fixture.calls, [
    ['observeUploadOwnership', connected, request],
  ]);
});

test('firmware update keeps download bytes native and emits typed progress', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const progress = [];

  await client.ota.updateFirmware(
    connected,
    {
      version: '1.0.12',
      sizeBytes: 1_024_000,
      crc32: 0x12345678,
      url: 'https://firmware.bota.dev/update.ufw',
    },
    (value) => progress.push(value)
  );

  assert.deepEqual(progress, [
    {
      phase: 'downloading',
      completedBytes: 512_000,
      totalBytes: 1_024_000,
    },
    {
      phase: 'complete',
      completedBytes: 1_024_000,
      totalBytes: 1_024_000,
    },
  ]);
  assert.deepEqual(fixture.calls, [
    [
      'updateFirmware',
      connected,
      {
        version: '1.0.12',
        sizeUnits: 1_024_000,
        crc32: 0x12345678,
        url: 'https://firmware.bota.dev/update.ufw',
      },
    ],
  ]);
});

test('device log subscription receives only complete native lines and owns teardown', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const lines = [];

  const subscription = await client.logs.subscribe(connected, (line) => {
    lines.push(line);
  });
  await subscription.remove();
  await subscription.remove();

  assert.deepEqual(lines, [
    { level: 'debug', message: 'boot pass', isBacklog: true },
  ]);
  assert.deepEqual(fixture.calls, [
    ['startDeviceLogs', connected],
    ['stopDeviceLogs'],
  ]);
});

test('legacy native WiFi adapters refuse before disclosing credentials', async () => {
  const fixture = nativeFixture(); const client = createBotaDeviceSDK(fixture.module);
  const grant = { grantBlob: 'legacy', expiresAt: new Date(1_788_200_000_000) };
  await assert.rejects(client.wifi.configure(connected, {ssid:'Bota',password:'secret'}, grant),
    {code:'native_operation_unavailable'});
  await assert.rejects(client.wifi.disconnect(connected), {code:'native_contract_unsupported'});
  assert.deepEqual(fixture.calls, []);
});

test('secure-only adapter receives complete authority and supports authorized disconnect', async () => {
  const fixture = nativeFixture();
  fixture.module.configureSecureWiFi = async (device,ssid,password,grantJSON) => {
    fixture.calls.push([device,ssid,password,JSON.parse(grantJSON)]);return {success:true};
  };
  const client=createBotaDeviceSDK(fixture.module);
  const grant={format:'bota-wifi-config-v2',grantBlob:'sealed',keyBase64:'ephemeral',expiresAt:new Date('2099-01-01T00:00:00Z')};
  await client.wifi.configure(connected,{ssid:'Bota',password:'secret'},grant);
  await client.wifi.disconnect(connected,{...grant,action:'disconnect'});
  assert.equal(fixture.calls[0][3].keyBase64,'ephemeral');
  assert.deepEqual(fixture.calls[1].slice(1,3),['','']);
});

test('WiFi joins and saved reconnects distinguish password rejection from grant failures', async () => {
  const fixture = nativeFixture();
  const grant = { grantBlob: 'sealed', expiresAt: new Date('2099-01-01T00:00:00Z') };
  const client = createBotaDeviceSDK(fixture.module);
  for (const error of ['auth_failed', 'invalid_grant', 'grant_expired', 'decryption_error', 'storage_error', 'future']) {
    const result = { success: false, error: error === 'future' ? 'unknown' : error };
    fixture.module.configureSecureWiFi = fixture.module.connectSavedWiFi = async () => ({ success: false, error });
    assert.deepEqual(await client.wifi.configure(connected, { ssid: 'Bota', password: 'test-only' }, grant), result);
    assert.deepEqual(await client.wifi.connectSaved(connected, 'Bota', grant), result);
  }
});

test('WiFi status and scan preserve unknown fallback and own status teardown', async () => {
  const fixture = nativeFixture();
  const client = createBotaDeviceSDK(fixture.module);
  const updates = [];

  const status = await client.wifi.readStatus(connected);
  const subscription = await client.wifi.subscribeToStatus(
    connected,
    (value) => updates.push(value)
  );
  fixture.emitWiFiStatus({ status: 'connected', signalStrength: 75, ssid: 'Bota' });
  const scan = await client.wifi.scanNetworks(connected);
  await subscription.remove();
  await subscription.remove();

  assert.deepEqual(status, { status: 'idle', signalStrength: 87, ssid: 'Bota' });
  assert.deepEqual(updates, [{ status: 'connected', signalStrength: 75, ssid: 'Bota' }]);
  assert.deepEqual(scan, {
    networks: [
      { ssid: 'Bota', quality: 100, isCurrent: true, isOpen: false },
      { ssid: 'Guest', quality: 50, isCurrent: false, isOpen: true },
    ],
    currentSsid: 'Bota',
  });
  assert.deepEqual(fixture.calls, [
    ['readWiFiStatus', connected],
    ['startWiFiStatusUpdates', connected],
    ['scanWiFiNetworks', connected],
    ['stopWiFiStatusUpdates'],
  ]);
});

test('explicit local WiFi refuses unsupported adapters before callbacks or BLE sync', async () => {
  const f = nativeFixture(), client = createBotaDeviceSDK(f.module);
  await assert.rejects(client.recordings.syncEncryptedRecordingV2(connected, encryptedUploadV2Recording,
    async () => { throw new Error('Provider must not run'); }, undefined, { transport: 'local_wifi' }),
    { code: 'native_operation_unavailable' });
  assert.equal(f.calls.length, 0);
});
test('explicit local WiFi routes through the existing lifecycle without BLE fallback', async () => {
  const f = nativeFixture();
  f.module.syncEncryptedRecordingV2LocalWifi = async (...args) => { f.calls.push(['local', ...args]); };
  const client = createBotaDeviceSDK(f.module);
  await client.recordings.syncEncryptedRecordingV2(connected, encryptedUploadV2Recording, async () => {}, undefined,
    { transport: 'local_wifi' });
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0][0], 'local');
});
