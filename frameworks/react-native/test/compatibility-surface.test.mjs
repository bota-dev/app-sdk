import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  extractReactNativeApi,
  validateCompatibleReactNativeSurface,
} from '../../../tools/baseline/react-native-api-contract.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = resolve(packageRoot, '../..');
const baseline = JSON.parse(
  readFileSync(
    resolve(
      workspaceRoot,
      'protocol/baseline/react-native-public-api-0.0.65.json'
    ),
    'utf8'
  )
);
const maintenance = JSON.parse(readFileSync(resolve(workspaceRoot,
  'protocol/baseline/react-native-maintenance-additions-0.0.67.json'), 'utf8'));

test('preserves all 80 frozen exports plus exact maintenance and completion-recovery additions', () => {
  assert.equal(maintenance.frozenSurfaceDigest, baseline.surfaceDigest);
  // Keep the historical source inventory immutable; enumerate the current
  // facade's supported additions separately.
  const additions = structuredClone(maintenance.additions);
  additions.exports.push(...JSON.parse(readFileSync(resolve(packageRoot, 'test/fixtures/saved-wifi-api.json'), 'utf8')));
  const faultReasons = additions.exports.find(entry => entry.name === 'DeviceDiagnosticReasonCode');
  for (const reason of [
    'storage_read_failed', 'storage_write_failed', 'radio_init_failed',
    'security_check_failed', 'abnormal_reset', 'unknown_storage_fault',
    'unknown_power_fault', 'unknown_radio_fault', 'unknown_security_fault',
  ]) faultReasons.declaredType += ` | "${reason}"`;
  additions.members.DeviceManager.push({ name: 'pauseAutoReconnect', optional: false,
    readonly: false, declarationKinds: ['MethodDeclaration'], type: '() => Promise<void>' });
  for (const [name, type] of [
    ['getAutoReconnectState', '(serialNumber: string) => AutoReconnectState'],
    ['retryAutoReconnect', '(serialNumber: string) => void'],
    ['onAutoReconnectStateChanged', '(listener: (serialNumber: string, state: AutoReconnectState) => void) => { remove: () => void; }'],
    ['readResetHttpsState', '(device: ConnectedDevice) => Promise<number | null>'],
    ['relayResetHttps', '(device: ConnectedDevice, claim: import("../jsHost/resetHttps").ResetClaim | null) => Promise<void>'],
    ['readWiFiProvisioningVersion', '(deviceId: string) => Promise<2 | 3>'],
    ['configureSecureWiFi', '(deviceId: string, credentials: WiFiCredentials, grant: WiFiConfigGrant) => Promise<WiFiConfigResult>'],
    ['readSavedWiFiCapabilities', '(deviceId: string) => Promise<SavedWiFiCapabilities>'],
    ['listSavedWiFi', '(deviceId: string, grant: SavedWiFiGrant) => Promise<SavedWiFiResult>'],
    ['forgetWiFi', '(deviceId: string, target: SavedWiFiTarget, grant: SavedWiFiGrant) => Promise<SavedWiFiResult>'],
    ['connectSavedWiFi', '(deviceId: string, ssid: string, grant: WiFiConfigGrant) => Promise<WiFiConfigResult>'],
    ['provisionEnvelope', '(device: ConnectedDevice, credentialEnvelope: string, environment?: Environment, options?: ProvisionOptions) => Promise<void>'],
    ['relayCloudCommand', '(device: ConnectedDevice, fetchEnvelope: (nonce: string, signal: AbortSignal) => Promise<CloudCommandEnvelope>, signal?: AbortSignal) => Promise<void>'],
    ['deliverCloudCommandEnvelope', '(device: ConnectedDevice, delivery: CloudCommandEnvelope) => Promise<void>'],
    ['signFactoryChallenge', '(device: ConnectedDevice, request: FactoryProofRequest) => Promise<string>'],
    ['writeDeviceCertificateWithReceipt', '(device: ConnectedDevice, certPem: string, privkeyPem: string) => Promise<void>'],
    ['applyCountryConfiguration', '(device: ConnectedDevice, delivery: CountryConfigurationDelivery) => Promise<CountryConfigurationResult>'],
    ['readRegulatoryCapabilities', '(device: ConnectedDevice) => Promise<RegulatoryCapabilities>'],
    ['readRegulatoryStatus', '(device: ConnectedDevice) => Promise<{ ready: boolean; }>'],
    ['readRegulatoryChallenge', '(device: ConnectedDevice) => Promise<string>'],
    ['applyRegulatoryConfiguration', '(device: ConnectedDevice, document: RegulatoryDelivery) => Promise<RegulatoryReceipt>'],
    ['getFindCapabilities', '(device: ConnectedDevice) => Promise<FindDeviceCapabilities>'],
    ['getFindStatus', '(device: ConnectedDevice) => Promise<FindDeviceStatus>'],
    ['requestPauseRecording', '(device: ConnectedDevice, recordingUuid: string, fetchGrant: RecordingGrantFetcher, assertCurrent?: () => void) => Promise<RecordingTransitionResult>'],
    ['requestResumeRecording', '(device: ConnectedDevice, recordingUuid: string, fetchGrant: RecordingGrantFetcher, assertCurrent?: () => void) => Promise<RecordingTransitionResult>'],
    ['getRecordingActivity', '(device: ConnectedDevice) => Promise<RecordingActivity | null>'],
    ['subscribeToRecordingActivity', '(device: ConnectedDevice, listener: RecordingActivityListener, shouldRefresh?: () => boolean) => Promise<BotaAsyncEventSubscription | null>'],
    ['requestFindDevice', '(device: ConnectedDevice, requestId: string, fetchGrant: (nonce: string) => Promise<string>, durationSeconds?: number, binding?: FindBindingProvider) => Promise<FindDeviceStatus>'],
    ['requestStopFindDevice', '(device: ConnectedDevice, requestId: string, fetchGrant: (nonce: string) => Promise<string>, binding?: FindBindingProvider) => Promise<FindDeviceStatus>'],
  ]) additions.members.DeviceManager.push({name, type, optional: false, readonly: false, declarationKinds: ['MethodDeclaration']});
  additions.members.OTAManager = [...(additions.members.OTAManager ?? []), {
    name: 'performUpdateWithRecovery', optional: false, readonly: false, declarationKinds: ['MethodDeclaration'],
    type: '(device: ConnectedDevice, firmware: FirmwareInfo, grantBlob?: string | (() => Promise<string>), restartRequested?: boolean) => Promise<void>',
  }];
  const optionalBoolean = name => ({ name, optional: true, readonly: false,
    declarationKinds: ['PropertySignature'], type: 'boolean | undefined' });
  additions.members.DeviceFlags = [
    ...(additions.members.DeviceFlags ?? []),
    optionalBoolean('wifiNoInternet'),
  ];
  additions.members.UploadInfo.push(optionalBoolean('reuploadRequired'));
  additions.members.UploadTask.push(optionalBoolean('completionPending'), optionalBoolean('transferPending'));
  additions.exports.find(value => value.name === 'UploadRecoveryContext').members.push(optionalBoolean('completionPending'));
  additions.exports.find(value => value.name === 'RecordingManagerOptions').members.push(optionalBoolean('backgroundSyncEnabled'));
  additions.members.WiFiScanNetwork = [optionalBoolean('isSaved')];
  additions.members.WiFiConfigGrant = [
    ['format', '"bota-wifi-config-v2" | "bota-wifi-config-v3" | undefined'],
    ['action', '"disconnect" | "set" | undefined'],
    ['bindingGeneration', 'number | undefined'],
    ...['keyBase64', 'requestId', 'authNonce', 'serialNumber'].map(name => [name, 'string | undefined']),
  ].map(([name, type]) => ({ name, type, optional: true, readonly: false, declarationKinds: ['PropertySignature'] }));
  // Enumerate the new firmware states and the allocated provisioning refusal.
  const expected = structuredClone(baseline.surface);
  expected.exports.find(entry => entry.name === 'DeviceState').declaredType += ' | "paused" | "ota"';
  const provisioningError = expected.exports.find(entry => entry.name === 'ProvisioningResult')
    .members.find(member => member.name === 'error');
  provisioningError.type = provisioningError.type.replace('"unknown"', '"device_busy" | "unknown"');
  const wifiError = expected.exports.find(entry => entry.name === 'WiFiConfigResult')
    .members.find(member => member.name === 'error');
  wifiError.type = wifiError.type.replace(' | undefined', ' | "auth_failed" | undefined');
  assert.deepEqual(validateCompatibleReactNativeSurface({
    frozen: expected,
    surface: extractReactNativeApi(packageRoot),
    additions,
  }), []);
});
