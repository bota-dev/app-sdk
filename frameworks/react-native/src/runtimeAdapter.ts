import type { JsEncryptedUploadV2Backend } from './jsHost/uploadBackendV2';
import type { EncryptedUploadV2SyncTarget, EncryptedUploadV2PendingCreate } from './encryptedUploadV2Backend';
import type { FactoryProofRequest } from './factoryProof';
import type { CloudCommandEnvelope } from './cloudCommandEnvelope';
import type { RegulatoryAdapter } from './regulatory';
import type { CountryConfigurationAdapter } from './countryConfiguration';
import type { RecordingActivityAdapter } from './recordingActivity';
import type { FindDeviceAdapter } from './findDevice';
import type { NativeConnectedDevice, NativeFirmwareImage, Spec } from './specs/NativeBotaDeviceSDK';
import type { Spec as BackendSpec } from './specs/NativeBotaUploadV2Backend';

/** The bridge contract is independent of npm, SwiftPM and Maven package versions. */
export const BOTA_RUNTIME_API_VERSION = 1 as const;
/** Optional JS-host extension; native ABI remains unchanged and fails preflight. */
export type BotaRuntimeSpec = Omit<Spec, 'updateFirmware'> & RecordingActivityAdapter & FindDeviceAdapter & RegulatoryAdapter & CountryConfigurationAdapter & {
  updateFirmware(device: NativeConnectedDevice, image: NativeFirmwareImage & { sha256?: string; restartRequested?: boolean; grantBlob?: string | (() => Promise<string>) }): Promise<void>;
  signFactoryChallenge(device: NativeConnectedDevice, request: FactoryProofRequest): Promise<string>;
  writeDeviceCertificateWithReceipt(device: NativeConnectedDevice, certPem: string, privkeyPem: string): Promise<void>;
  deliverCloudCommandEnvelope: (device: Parameters<Spec['readAuthNonce']>[0], delivery: CloudCommandEnvelope) => Promise<void>;
  configureSecureWiFi: Spec['configureWiFi'];
  readSavedWiFiCapabilities(device: NativeConnectedDevice): Promise<import('./models/Device').SavedWiFiCapabilities>;
  listSavedWiFi(device: NativeConnectedDevice, grant: string): Promise<import('./models/Device').SavedWiFiResult>;
  forgetWiFi(device: NativeConnectedDevice, target: import('./models/Device').SavedWiFiTarget, grant: string): Promise<import('./models/Device').SavedWiFiResult>;
  connectSavedWiFi: (device: NativeConnectedDevice, ssid: string, grant: string) => ReturnType<Spec['configureWiFi']>;
  readWiFiProvisioningVersion: (device: Parameters<Spec['readWiFiStatus']>[0]) => Promise<number>;
  syncEncryptedRecordingV2LocalWifi: Spec['syncEncryptedRecordingV2'];
};
export type BotaDeviceAdapter = Partial<Omit<BotaRuntimeSpec, 'getConstants'>>;
export type BotaNativeOperation = keyof BotaDeviceAdapter;
export type BotaUploadBackendAdapter = Partial<Omit<BackendSpec, 'getConstants'>> & {
  supportsConfirmationOnly?: true;
  downloadAcceptedBatch?: JsEncryptedUploadV2Backend['downloadAcceptedBatch'];
  listOfflineDeliveries?(scopeJSON: string, signal: AbortSignal): Promise<string[]>;
  abandonOfflineDelivery?(inputJSON: string): Promise<'stopped'>;
  resumeOfflineDelivery?(inputJSON: string, wake: boolean, retire?: () => Promise<boolean>): Promise<import('./jsHost/localWifiDelivery').LocalWifiRecoveryResult>;
  remainingRelayMs?(operationId: string): number | undefined;
  prepareWithRecovery?(inputJSON: string, pendingPhase?: EncryptedUploadV2PendingCreate['phase'],
    onState?: EncryptedUploadV2SyncTarget['onRecoveryState'],
    recovery?: Pick<EncryptedUploadV2SyncTarget, 'allowCreate' | 'confirmationOnly' | 'priorAuthorizationNonceSha256' | 'priorRecoveryNonceBase64' | 'onHandoverState' | 'onDirectTransfer' | 'batch' | 'directReturnKey' | 'onDirectReturned'>): Promise<string>;
  inspectManagedRecovery?(captureJSON: string, signal: AbortSignal): Promise<{ transport: 'ble' | 'local_wifi' } | undefined>;
};

export function requireUploadBackend(
  adapter: BotaUploadBackendAdapter | null, operation: string,
  methods: readonly (keyof BotaUploadBackendAdapter)[],
): asserts adapter is BackendSpec & BotaUploadBackendAdapter {
  if (!adapter || methods.some(name => typeof adapter[name] !== 'function')) {
    throw new BotaRuntimeCompatibilityError('native_operation_unavailable', operation);
  }
}

export class BotaRuntimeCompatibilityError extends Error {
  constructor(
    readonly code: 'native_contract_unsupported' | 'native_operation_unavailable' |
      'device_identity_mismatch' | 'firmware_version_mismatch' | 'operation_in_progress' | 'operation_cancelled',
    readonly operation: string,
  ) {
    super(`${operation}: ${code}`);
    this.name = 'BotaRuntimeCompatibilityError';
  }
}

// A workflow needs its completion/cancellation callbacks before any device effect.
const dependencies: Partial<Record<BotaNativeOperation, readonly BotaNativeOperation[]>> = {
  reconnect: ['disconnect'],
  startScan: ['onDeviceDiscovered', 'stopScan'],
  startStatusUpdates: ['onDeviceStatusUpdated', 'stopStatusUpdates'],
  startRecordingStateUpdates: ['onRecordingStateUpdated', 'stopRecordingStateUpdates'],
  startWiFiStatusUpdates: ['onWiFiStatusUpdated', 'stopWiFiStatusUpdates'],
  startDeviceLogs: ['onDeviceLog', 'stopDeviceLogs'],
  provision: ['onProvisioningMaterialRequested', 'resolveProvisioningMaterial', 'rejectApplicationMaterial'],
  factoryReset: ['onFactoryResetGrantRequested', 'resolveFactoryResetGrant', 'rejectApplicationMaterial'],
  syncRecording: ['onRecordingTransferProgress'],
  syncEncryptedRecordingV2LocalWifi: ['onEncryptedUploadV2ProfileRequested', 'onEncryptedUploadV2Progress',
    'resolveEncryptedUploadV2Profile', 'rejectEncryptedUploadV2Profile',
    'cancelEncryptedRecordingV2', 'releaseEncryptedUploadV2Material'],
  syncEncryptedRecordingV2: ['onEncryptedUploadV2ProfileRequested', 'onEncryptedUploadV2Progress',
    'resolveEncryptedUploadV2Profile', 'rejectEncryptedUploadV2Profile',
    'cancelEncryptedRecordingV2', 'releaseEncryptedUploadV2Material'],
  uploadRecordingFile: ['onRecordingUploadProgress', 'cancelRecordingUpload'],
  observeUploadOwnership: ['onUploadOwnershipProgress'],
  updateFirmware: ['onFirmwareUpdateProgress', 'cancelFirmwareUpdate'],
  startStreaming: ['onStreamingProgress', 'onStreamingChunkDestinationRequested',
    'onStreamingFinalizeRequested', 'resolveStreamingChunkDestination', 'rejectStreamingChunkDestination',
    'resolveStreamingFinalize', 'rejectStreamingFinalize', 'abortStreaming'],
};

export function supportsNativeOperation(adapter: BotaDeviceAdapter | null, operation: BotaNativeOperation): boolean {
  return !!adapter && [operation, ...(dependencies[operation] ?? [])]
    .every(name => typeof adapter[name] === 'function');
}

export function requireNativeOperation(adapter: BotaDeviceAdapter, operation: BotaNativeOperation): void {
  if (!supportsNativeOperation(adapter, operation)) {
    throw new BotaRuntimeCompatibilityError('native_operation_unavailable', operation);
  }
}

/** Normalize method availability and `this` binding without importing React Native. */
export function guardDeviceAdapter(adapter: BotaDeviceAdapter): BotaRuntimeSpec {
  return new Proxy(adapter, {
    get(target, property) {
      const operation = property as BotaNativeOperation;
      requireNativeOperation(target, operation);
      return (target[operation] as (...args: unknown[]) => unknown).bind(target);
    },
  }) as BotaRuntimeSpec;
}
