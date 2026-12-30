import type { FactoryProofRequest } from './factoryProof';
import type { CloudCommandEnvelope } from './cloudCommandEnvelope';
import type { RegulatoryCapabilities, RegulatoryDelivery, RegulatoryReceipt } from './regulatory';
import type { CountryConfigurationDelivery, CountryConfigurationResult } from './countryConfiguration';
export type { CountryConfigurationDelivery, CountryConfigurationResult } from './countryConfiguration';
export type { RegulatoryCapabilities, RegulatoryDelivery, RegulatoryReceipt } from './regulatory';
import type { FindDeviceCapabilities, FindDeviceStatus, FindDeviceRequest } from './findDevice';
import type { RecordingActivity, RecordingActivityListener } from './recordingActivity';
import type { BotaRuntimeSpec } from './runtimeAdapter';
import { Buffer } from 'buffer';
import { formatAdvertisedMac } from './deviceModel';
import type {
  NativeClientContext,
  NativeCapabilities,
  NativeConnectedDevice,
  NativeConfiguration,
  NativeDeviceStatus,
  NativeDeviceConnectionSettings,
  NativeDeviceRecording,
  NativeDiscoveredDevice,
  NativeEncryptedUploadV2Capability,
  NativeEncryptedUploadV2Checkpoint,
  NativeEncryptedUploadV2Progress,
  NativeEncryptedUploadV2Recording,
  NativePendingRecording,
  NativeFactoryResetCompletion,
  NativeFactoryResetGrantRequest,
  NativeFirmwareUpdateProgress,
  NativeRecordingControlResult,
  NativeRecordingState,
  NativeRecordingTransferProgress,
  NativeRecordingUploadRequest,
  NativeStreamingChunkDestinationRequest,
  NativeStreamingFinalizeRequest,
  NativeStreamingStartRequest,
  NativeStreamingUploadDestination,
  NativeProvisioningMaterialRequest,
  NativeUploadOwnershipResult,
  NativeWiFiConfigResult,
  NativeWiFiStatusInfo,
  NativeDeviceWiFiScanResult,
  Spec,
} from './specs/NativeBotaDeviceSDK';
import { SDK_PACKAGE, SDK_VERSION } from './sdkIdentity';
import { guardDeviceAdapter, requireNativeOperation, BotaRuntimeCompatibilityError } from './runtimeAdapter';
import type { BotaDeviceAdapter, BotaNativeOperation } from './runtimeAdapter';
import { automaticReconnect, normalizeReconnectPolicy, reconnectWithPolicy } from './reconnectPolicy';
import type { BotaReconnectPolicy } from './reconnectPolicy';
import { normalizeFirmwareRecoveryPolicy, updateFirmwareWithRecovery } from './firmwareRecovery';
import type { BotaFirmwareRecoveryPolicy, FirmwareRecoveryOwner } from './firmwareRecovery';

export type BotaClientPresenceContext = NativeClientContext;
export type BotaClientPresence = {
  nextReport(deviceId: string): Promise<BotaClientPresenceContext | null>;
};
import type {
  ConnectedDevice,
  ConnectionType,
  ConnectionState,
  DeviceConnectionSettings,
  DeviceState,
  DeviceStatus,
  DeviceType,
  DeviceLogEvent,
  DeviceDiagnosticEventType,
  DeviceDiagnosticReasonCode,
  DeviceDiagnosticsBatch,
  DiscoveredDevice,
  PairingState,
  ReconnectOptions,
  ScanOptions,
  LteStatus,
  SavedWiFiCapabilities, SavedWiFiTarget, SavedWiFiResult, SavedWiFiGrant,
  WiFiConfigGrant,
  WiFiConfigResult,
  WiFiCredentials,
  WiFiStatus,
  WiFiStatusInfo,
  BleFactoryResetResultPersister,
  DeviceWiFiScanResult,
  Environment,
  RecordingState,
  WifiStatus,
} from './models/Device';
import { reportCompatibilityDisconnection } from './compatibility/runtime';
import type {
  AudioCodec,
  DeviceRecording,
  UploadTask,
} from './models/Recording';

export type BotaLogLevel = 'debug' | 'info' | 'warn' | 'error' | 'none';

export type BotaDeviceSDKConfiguration = {
  applicationSupportDirectory?: string;
  logLevel?: BotaLogLevel;
};

export type BotaDeviceSDKState =
  | 'uninitialized'
  | 'initializing'
  | 'ready'
  | 'error';

export type BotaDeviceSDKCapabilities = NativeCapabilities;

export type BotaEventSubscription = {
  remove(): void;
};

export type BotaAsyncEventSubscription = {
  remove(): Promise<void>;
};

export type BotaProvisioningMaterialRequest = Omit<
  NativeProvisioningMaterialRequest,
  'requestId'
>;

export type BotaProvisioningMaterial = {
  apiEndpoint: string;
  deviceToken: string;
  /** Canonical unpadded base64url. Use an empty deviceToken when set. */
  credentialEnvelope?: string;
  mtu: number;
};

export type BotaProvisioningMaterialProvider = (
  request: BotaProvisioningMaterialRequest
) => Promise<BotaProvisioningMaterial>;

export type BotaDeviceSDKProvisioningClient = {
  provision(
    device: ConnectedDevice,
    provider: BotaProvisioningMaterialProvider
  ): Promise<void>;
  deprovision(
    device: ConnectedDevice,
    grantBlob: string
  ): Promise<BotaDeprovisionResult>;
  readConnectionSettings(device: ConnectedDevice): Promise<DeviceConnectionSettings>;
  writeConnectionSettings(
    device: ConnectedDevice,
    settings: DeviceConnectionSettings
  ): Promise<void>;
};

export type BotaDeprovisionResult = {
  success: boolean;
  error?: string;
};

export type BotaDeviceSDKControlClient = {
  signFactoryChallenge(device: ConnectedDevice, request: FactoryProofRequest): Promise<string>;
  writeDeviceCertificateWithReceipt(device: ConnectedDevice, certPem: string, privkeyPem: string): Promise<void>;
  readResetHttpsState(device: ConnectedDevice): Promise<number | null>;
  relayResetHttps(device: ConnectedDevice, claim: import('./jsHost/resetHttps').ResetClaim | null): Promise<void>;
  deliverCloudCommandEnvelope(device: ConnectedDevice, delivery: CloudCommandEnvelope): Promise<void>;
  applyCountryConfiguration(device: ConnectedDevice, delivery: CountryConfigurationDelivery): Promise<CountryConfigurationResult>;
  readRegulatoryCapabilities(device: ConnectedDevice): Promise<RegulatoryCapabilities>;
  readRegulatoryStatus(device: ConnectedDevice): Promise<{ ready: boolean }>;
  readRegulatoryChallenge(device: ConnectedDevice): Promise<string>;
  applyRegulatoryConfiguration(device: ConnectedDevice, document: RegulatoryDelivery): Promise<RegulatoryReceipt>;
  readFindChallenge(device: ConnectedDevice): Promise<string>;
  readFindBindingChallenge(device: ConnectedDevice): Promise<string>;
  confirmFindBinding(device: ConnectedDevice, confirmation: string): Promise<string>;
  readFindCapabilities(device: ConnectedDevice): Promise<FindDeviceCapabilities>;
  readFindStatus(device: ConnectedDevice): Promise<FindDeviceStatus>;
  requestFindDevice(device: ConnectedDevice, request: FindDeviceRequest): Promise<FindDeviceStatus>;
  isProvisioned(device: ConnectedDevice): Promise<boolean>;
  readPublicKey(device: ConnectedDevice): Promise<string | null>;
  readAuthNonce(device: ConnectedDevice): Promise<string | null>;
  setApiEndpoint(
    device: ConnectedDevice,
    environment: Environment
  ): Promise<void>;
  deliverCertificate(
    device: ConnectedDevice,
    certificatePem: string,
    privateKeyPem: string
  ): Promise<void>;
  deliverBackendPublicKey(
    device: ConnectedDevice,
    publicKey: Uint8Array
  ): Promise<void>;
  writeGrant(device: ConnectedDevice, grantBlob: string): Promise<void>;
  syncTime(device: ConnectedDevice): Promise<void>;
  requestStartRecording(
    device: ConnectedDevice,
    grantBlob: string
  ): Promise<BotaRecordingControlResult>;
  requestStopRecording(
    device: ConnectedDevice,
    grantBlob: string
  ): Promise<BotaRecordingControlResult>;
  readRecordingActivity?(device: ConnectedDevice): Promise<RecordingActivity | null>;
  subscribeToRecordingActivity?(device: ConnectedDevice, listener: RecordingActivityListener, shouldRefresh?: () => boolean):
    Promise<BotaAsyncEventSubscription | null>;
  readRecordingState(device: ConnectedDevice): Promise<RecordingState>;
  subscribeToRecordingState(
    device: ConnectedDevice,
    onState: (state: RecordingState) => void
  ): Promise<BotaAsyncEventSubscription>;
};

export type BotaRecordingControlResult = {
  success: boolean;
  error?: string;
};

export type BotaFactoryResetGrantRequest = Omit<
  NativeFactoryResetGrantRequest,
  'requestId'
>;

export type BotaFactoryResetGrantProvider = (
  request: BotaFactoryResetGrantRequest
) => Promise<string>;

export type BotaFactoryResetOptions = {
  commandId: string;
  bindingGeneration: number;
};

export type BotaFactoryResetCompletion = NativeFactoryResetCompletion;

export type BotaDeviceSDKFactoryResetClient = {
  factoryReset(
    device: ConnectedDevice,
    options: BotaFactoryResetOptions,
    provider: BotaFactoryResetGrantProvider,
    persistResult?: BleFactoryResetResultPersister
  ): Promise<BotaFactoryResetCompletion>;
  resumePendingFactoryReset(
    device: ConnectedDevice,
    currentBindingGeneration: number,
    persistResult?: BleFactoryResetResultPersister
  ): Promise<BotaFactoryResetCompletion | null>;
};

export type BotaRecordingTransferProgress = {
  completedBytes: number;
  totalBytes: number;
};

export type BotaEncryptedUploadV2Recording = NativeEncryptedUploadV2Recording;

export type BotaEncryptedUploadV2PendingRecording = Omit<BotaEncryptedUploadV2Recording, 'durationMs'> & {
  storageFormat: 3;
  startedAt: Date;
  durationMs: number;
  plaintextLength: string;
};

export type BotaEncryptedUploadV2SyncOptions = {
  /** Explicit carrier selection. Unsupported ports reject; there is no automatic fallback. */
  transport?: 'ble' | 'local_wifi';
  signal?: AbortSignal;
  operationId?: string;
};

export type BotaEncryptedUploadV2Capability = NativeEncryptedUploadV2Capability & {
  /** Independent 16-byte capability read over the current authorized BLE connection. */
  localWifiRawValueHex?: string;
};

export type BotaEncryptedUploadV2Checkpoint = NativeEncryptedUploadV2Checkpoint;

export type BotaEncryptedUploadV2ProviderContext = {
  operationId: string;
  recording: BotaEncryptedUploadV2Recording;
  capability: BotaEncryptedUploadV2Capability;
  checkpoint?: BotaEncryptedUploadV2Checkpoint;
};

export type BotaEncryptedUploadV2SecurityPolicy =
  | 'legacy_allowed'
  | 'v2_preferred'
  | 'v2_required';

export type BotaEncryptedUploadV2ProfileDecision = {
  profile: 'encrypted_upload_v2';
  uploadSessionId: string;
  ownerRevision: number;
  securityPolicy: BotaEncryptedUploadV2SecurityPolicy;
  materialRegistrationId: string;
};

export type BotaEncryptedUploadV2ProfileProvider = (
  context: BotaEncryptedUploadV2ProviderContext
) => Promise<BotaEncryptedUploadV2ProfileDecision>;

export type BotaEncryptedUploadV2ProgressPhase =
  | 'profile_requested'
  | 'transferring'
  | 'completed'
  | 'failed';

export type BotaEncryptedUploadV2Progress = {
  recordingUuid: string;
  phase: BotaEncryptedUploadV2ProgressPhase;
  completedBytes: string;
  totalBytes: string;
  checkpointRevision?: number;
  errorCode?: string;
  retryable?: boolean;
  protocolStatus?: number;
};

export type BotaUploadOwnershipRequest = {
  recordingUuid: string;
  uploadId: string;
  destinationId: string;
};

export type BotaUploadOwnershipResult =
  | { kind: 'device_upload_completed' }
  | { kind: 'device_upload_preserved'; uploadId: string }
  | {
      kind: 'bluetooth_fallback';
      recordingUuid: string;
      uploadId: string;
      destinationId: string;
    };

export type BotaFirmwareImage = {
  /** User explicitly requested a new transfer after an expired confirmation. */
  restartRequested?: boolean;
  /** Signed device grant, submitted only when the generated host starts a transfer. */
  grantBlob?: string | (() => Promise<string>);
  /** Published digest for the generated JS-host firmware download. */
  sha256?: string;
  version: string;
  sizeBytes: number;
  crc32: number;
  url: string;
};

export type BotaFirmwareUpdatePhase =
  | 'downloading'
  | 'awaiting_device'
  | 'transferring'
  | 'verifying'
  | 'rebooting'
  | 'reconnecting'
  | 'complete';

export type BotaFirmwareUpdateProgress = {
  phase: BotaFirmwareUpdatePhase;
  completedBytes: number;
  totalBytes: number;
};

export type BotaDeviceSDKOTAClient = {
  readonly grantsOnTransfer?: boolean;
  updateFirmware(
    device: ConnectedDevice,
    image: BotaFirmwareImage,
    onProgress?: (progress: BotaFirmwareUpdateProgress) => void
  ): Promise<void>;
  cancelFirmwareUpdate(): Promise<void>;
};

export type BotaDeviceSDKLogClient = {
  readDiagnosticEvents(device: ConnectedDevice): Promise<DeviceDiagnosticsBatch>;
  acknowledgeDiagnosticEvents(device: ConnectedDevice, acceptedEventIds: string[]): Promise<void>;
  subscribe(
    device: ConnectedDevice,
    onLine: (line: DeviceLogEvent) => void
  ): Promise<BotaAsyncEventSubscription>;
};

export type BotaDeviceSDKWiFiClient = {
  readProvisioningVersion(device: ConnectedDevice): Promise<2 | 3>;
  readSavedWiFiCapabilities(device: ConnectedDevice): Promise<SavedWiFiCapabilities>;
  listSavedWiFi(device: ConnectedDevice, grant: SavedWiFiGrant): Promise<SavedWiFiResult>;
  forgetWiFi(device: ConnectedDevice, target: SavedWiFiTarget, grant: SavedWiFiGrant): Promise<SavedWiFiResult>;
  connectSaved(device: ConnectedDevice, ssid: string, grant: WiFiConfigGrant): Promise<WiFiConfigResult>;
  configure(
    device: ConnectedDevice,
    credentials: WiFiCredentials,
    grant: WiFiConfigGrant
  ): Promise<WiFiConfigResult>;
  disconnect(device: ConnectedDevice, grant?: WiFiConfigGrant): Promise<WiFiConfigResult>;
  readStatus(device: ConnectedDevice): Promise<WiFiStatusInfo>;
  subscribeToStatus(
    device: ConnectedDevice,
    onStatus: (status: WiFiStatusInfo) => void
  ): Promise<BotaAsyncEventSubscription>;
  scanNetworks(device: ConnectedDevice): Promise<DeviceWiFiScanResult>;
};

export type BotaDeviceSDKRecordingClient = {
  listRecordings(device: ConnectedDevice): Promise<DeviceRecording[]>;
  listPendingRecordings(device: ConnectedDevice): Promise<Array<DeviceRecording | BotaEncryptedUploadV2PendingRecording>>;
  syncRecording(
    device: ConnectedDevice,
    recording: DeviceRecording,
    onProgress?: (progress: BotaRecordingTransferProgress) => void,
    sinkId?: string
  ): Promise<{
    localPath: string;
    e2eEncrypted: boolean;
    contentSha256?: string;
    fileSizeBytes: number;
  }>;
  syncEncryptedRecordingV2(
    device: ConnectedDevice,
    recording: BotaEncryptedUploadV2Recording,
    provider: BotaEncryptedUploadV2ProfileProvider,
    onProgress?: (progress: BotaEncryptedUploadV2Progress) => void,
    options?: BotaEncryptedUploadV2SyncOptions
  ): Promise<void>;
  confirmRecording(
    device: ConnectedDevice,
    recordingUuid: string
  ): Promise<void>;
  uploadRecordingFile(
    task: UploadTask,
    onProgress?: (progress: BotaRecordingTransferProgress) => void
  ): Promise<void>;
  cancelRecordingUpload(taskId: string): Promise<void>;
  releaseRecordingFile(taskId: string, localPath: string): Promise<void>;
  loadUploadQueue(): Promise<UploadTask[]>;
  saveUploadQueue(tasks: UploadTask[]): Promise<void>;
  destroyCompatibilityOperations(): Promise<void>;
  observeUploadOwnership(
    device: ConnectedDevice,
    request: BotaUploadOwnershipRequest,
    onProgress?: (progress: BotaRecordingTransferProgress) => void
  ): Promise<BotaUploadOwnershipResult>;
};

export type BotaStreamingProgress = {
  state: string;
  bytesReceived: number;
  chunksUploaded: number;
};

export type BotaStreamingChunkRequest = {
  sequence: number;
  encrypted: boolean;
};

export type BotaStreamingFinalizeRequest = {
  totalChunks: number;
  durationMs: number;
  fileSizeBytes: number;
  encrypted: boolean;
};

export type BotaStreamingUploadDestination = NativeStreamingUploadDestination;

export type BotaDeviceSDKStreamingClient = {
  startStreaming(
    device: ConnectedDevice,
    request: NativeStreamingStartRequest,
    handlers: {
      onProgress(progress: BotaStreamingProgress): void;
      resolveChunkDestination(
        request: BotaStreamingChunkRequest
      ): Promise<BotaStreamingUploadDestination>;
      finalize(request: BotaStreamingFinalizeRequest): Promise<void>;
    }
  ): Promise<{ totalBytes: number }>;
  abortStreaming(sessionId: string): Promise<void>;
};

export type BotaDeviceSDKDeviceClient = {
  startScan(
    options: ScanOptions | undefined,
    onDevice: (device: DiscoveredDevice) => void
  ): Promise<BotaEventSubscription>;
  stopScan(): Promise<void>;
  connect(device: DiscoveredDevice): Promise<ConnectedDevice>;
  reconnect(
    serialNumber: string,
    options?: ReconnectOptions
  ): Promise<ConnectedDevice>;
  disconnect(): Promise<void>;
  readStatus(): Promise<DeviceStatus>;
  subscribeToStatus(
    onStatus: (status: DeviceStatus) => void
  ): Promise<BotaAsyncEventSubscription>;
};

export class BotaNativeModuleError extends Error {
  readonly code = 'native_module_unavailable';

  constructor() {
    super(
      'BotaDeviceSDK native module is unavailable. Rebuild the native application after installing the SDK.'
    );
    this.name = 'BotaNativeModuleError';
  }
}

export type BotaDeviceSDKClient = {
  readonly clientPresence: BotaClientPresence;
  readonly controls: BotaDeviceSDKControlClient;
  readonly devices: BotaDeviceSDKDeviceClient;
  readonly factoryReset: BotaDeviceSDKFactoryResetClient;
  readonly logs: BotaDeviceSDKLogClient;
  readonly ota: BotaDeviceSDKOTAClient;
  readonly provisioning: BotaDeviceSDKProvisioningClient;
  readonly recordings: BotaDeviceSDKRecordingClient;
  readonly streaming: BotaDeviceSDKStreamingClient;
  readonly wifi: BotaDeviceSDKWiFiClient;
  configure(configuration?: BotaDeviceSDKConfiguration): Promise<void>;
  destroy(): Promise<void>;
  getCapabilities(): Promise<BotaDeviceSDKCapabilities>;
  getState(): Promise<BotaDeviceSDKState>;
};

const mapDiscoveredDevice = (
  device: NativeDiscoveredDevice
): DiscoveredDevice => ({
  id: device.id,
  name: device.name ?? '',
  // Legacy advertisements have no structured model and retain the historical Pin fallback.
  deviceType: (device.deviceType ?? 'bota_pin') as DeviceType,
  firmwareVersion: device.firmwareVersion ?? '',
  macAddress: formatAdvertisedMac(device.macAddress),
  pairingState: (device.pairingState ?? 'unpaired') as PairingState,
  rssi: device.rssi,
  discoveredAt: new Date(device.discoveredAtMs),
});

const toNativeDiscoveredDevice = (
  device: DiscoveredDevice
): NativeDiscoveredDevice => ({
  id: device.id,
  name: device.name,
  deviceType: device.deviceType,
  firmwareVersion: device.firmwareVersion,
  ...(device.macAddress ? { macAddress: device.macAddress } : {}),
  pairingState: device.pairingState,
  rssi: device.rssi,
  discoveredAtMs: device.discoveredAt.getTime(),
});

export const mapConnectedDevice = (
  device: NativeConnectedDevice
): ConnectedDevice => ({
  ...device,
  deviceType: device.deviceType as DeviceType,
  connectionState: device.connectionState as ConnectionState,
});

const toNativeConnectedDevice = (
  device: ConnectedDevice
): NativeConnectedDevice => ({
  id: device.id,
  serialNumber: device.serialNumber,
  deviceType: device.deviceType,
  firmwareVersion: device.firmwareVersion,
  ...(device.hardwareRevision === undefined
    ? {}
    : { hardwareRevision: device.hardwareRevision }),
  isProvisioned: device.isProvisioned,
  connectionState: device.connectionState,
  mtu: device.mtu,
});

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// NativeModule places the SDK refusal in userInfo. Mirror the generated runtime's public fields.
function factoryResetError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const info = Reflect.get(error, 'userInfo');
  if (info?.botaOperation !== 'factory_reset' || info.retryable !== false) return error;
  const status = info.protocolStatus;
  if (!Number.isInteger(status) || status < 1 || status > 255) return error;
  const code = status === 5 ? 'device_busy' : 'protocol_rejected';
  if (info.botaErrorCode !== code) return error;
  return Object.assign(error, {
    code,
    operation: 'factory_reset',
    protocolStatus: status,
    retryable: false,
  });
}

const createOpaqueId = (): string =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (value) => {
    const random = Math.floor(Math.random() * 16);
    const nibble = value === 'x' ? random : (random & 0x3) | 0x8;
    return nibble.toString(16);
  });

const catalogInteger = (value: string | undefined, maximum = BigInt(Number.MAX_SAFE_INTEGER)): number => {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > maximum) {
    throw new Error('invalid native recording catalog metadata');
  }
  return Number(value);
};

const mapPendingRecording = (value: NativePendingRecording): DeviceRecording | BotaEncryptedUploadV2PendingRecording => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  if (value.profile === 'legacy' && value.legacy && !value.encrypted) {
    const recording = value.legacy;
    if (typeof recording.uuid !== 'string' || !uuidPattern.test(recording.uuid) ||
        !Number.isSafeInteger(recording.startedAtMs) || recording.startedAtMs < 0 || recording.startedAtMs > 8640000000000000 ||
        !Number.isSafeInteger(recording.durationMs) || recording.durationMs < 0 ||
        !Number.isSafeInteger(recording.fileSize) || recording.fileSize < 0 ||
        typeof recording.codec !== 'string' || typeof recording.isEncrypted !== 'boolean') {
      throw new Error('invalid native recording catalog metadata');
    }
    return mapRecording(recording);
  }
  if (value.profile !== 'encrypted_upload_v2' || !value.encrypted || value.legacy) {
    throw new Error('invalid native recording catalog profile');
  }
  const recording = value.encrypted;
  const plaintextLength = recording.plaintextLength;
  if (typeof recording.uuid !== 'string' || !uuidPattern.test(recording.uuid) ||
      recording.storageFormat !== 3 || typeof plaintextLength !== 'string' ||
      (recording.markersRequired !== undefined && typeof recording.markersRequired !== 'boolean') ||
      !/^(0|[1-9][0-9]{0,19})$/.test(plaintextLength) || BigInt(plaintextLength) > 0xffffffffffffffffn ||
      typeof recording.ciphertextLength !== 'string' || !/^[1-9][0-9]{0,19}$/.test(recording.ciphertextLength) || BigInt(recording.ciphertextLength) > 0xffffffffffffffffn ||
      typeof recording.ciphertextSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(recording.ciphertextSha256) ||
      !Number.isInteger(recording.generation) || recording.generation < 0 || recording.generation > 0xffffffff) {
    throw new Error('invalid native recording catalog identity');
  }
  return {
    uuid: recording.uuid, generation: recording.generation,
    ciphertextLength: recording.ciphertextLength, ciphertextSha256: recording.ciphertextSha256,
    storageFormat: 3, plaintextLength, startedAtMs: recording.startedAtMs,
    markersRequired: recording.markersRequired ?? false,
    startedAt: new Date(catalogInteger(recording.startedAtMs, 8640000000000000n)),
    durationMs: catalogInteger(recording.durationMs),
  };
};

const bytesToHex = (value: Uint8Array): string =>
  Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');

const toNativeConnectionSettings = (settings: DeviceConnectionSettings) => ({
  enabledConnections: settings.enabled_connections,
  heartbeatEnabledConnections:
    settings.heartbeat_enabled_connections ?? { wifi: true, cellular: true },
  uploadNetworkPreference: settings.upload_network_preference,
  powerManagement: {
    wifiIdleTimeoutSeconds:
      settings.power_management?.wifi_idle_timeout_seconds ?? 180,
    cellularIdleTimeoutSeconds:
      settings.power_management?.cellular_idle_timeout_seconds ?? 180,
  },
  streamingEnabled: settings.streaming_enabled ?? true,
  streamingFlushIntervalSeconds:
    settings.streaming_flush_interval_seconds ?? 60,
});

const isConnectionType = (value: string): value is ConnectionType =>
  value === 'wifi' || value === 'ble' || value === 'cellular';

const mapNativeConnectionSettings = (
  settings: NativeDeviceConnectionSettings
): DeviceConnectionSettings => ({
  enabled_connections: settings.enabledConnections,
  heartbeat_enabled_connections: settings.heartbeatEnabledConnections,
  upload_network_preference: settings.uploadNetworkPreference.filter(isConnectionType),
  power_management: {
    wifi_idle_timeout_seconds: settings.powerManagement.wifiIdleTimeoutSeconds,
    cellular_idle_timeout_seconds:
      settings.powerManagement.cellularIdleTimeoutSeconds,
  },
  streaming_enabled: settings.streamingEnabled,
  streaming_flush_interval_seconds: settings.streamingFlushIntervalSeconds,
});

const matchesScanOptions = (
  device: DiscoveredDevice,
  options: ScanOptions | undefined
): boolean => {
  if (options?.deviceTypes && !options.deviceTypes.includes(device.deviceType)) {
    return false;
  }
  if (options?.pairingState && device.pairingState !== options.pairingState) {
    return false;
  }
  if (options?.minRssi !== undefined && device.rssi < options.minRssi) {
    return false;
  }
  return true;
};

const mapDeviceStatus = (status: NativeDeviceStatus): DeviceStatus => ({
  batteryLevel: status.batteryLevel,
  ...(status.batteryMv === undefined ? {} : { batteryMv: status.batteryMv }),
  storageTotalMb: status.storageTotalMb,
  storageUsedMb: status.storageUsedMb,
  state: status.state as DeviceState,
  pendingRecordings: status.pendingRecordings,
  lastTimeSyncAt:
    status.lastTimeSyncAtMs === undefined
      ? null
      : new Date(status.lastTimeSyncAtMs),
  signalStrength: status.signalStrength,
  flags: status.flags,
  timestamp: status.timestamp,
  lteStatus: status.lteStatus as LteStatus,
  ...(status.lteSignalQuality === undefined
    ? {}
    : { lteSignalQuality: status.lteSignalQuality }),
  ...(status.wifiStatus === undefined
    ? {}
    : { wifiStatus: status.wifiStatus as WifiStatus }),
  ...(status.modemInfo === undefined ? {} : { modemInfo: status.modemInfo }),
});

const mapRecording = (recording: NativeDeviceRecording): DeviceRecording => ({
  uuid: recording.uuid,
  startedAt: new Date(recording.startedAtMs),
  durationMs: recording.durationMs,
  fileSizeBytes: recording.fileSize,
  codec: recording.codec as AudioCodec,
  isEncrypted: recording.isEncrypted,
});

const toNativeRecording = (recording: DeviceRecording): NativeDeviceRecording => ({
  uuid: recording.uuid,
  startedAtMs: recording.startedAt.getTime(),
  durationMs: recording.durationMs,
  fileSize: recording.fileSizeBytes,
  codec: recording.codec,
  isEncrypted: recording.isEncrypted ?? false,
});

const mapRecordingProgress = (
  progress: NativeRecordingTransferProgress
): BotaRecordingTransferProgress => ({
  completedBytes: progress.completedUnits,
  totalBytes: progress.totalUnits,
});

const mapEncryptedUploadV2Progress = (
  progress: NativeEncryptedUploadV2Progress
): BotaEncryptedUploadV2Progress => ({
  recordingUuid: progress.recordingUuid,
  phase: progress.phase as BotaEncryptedUploadV2ProgressPhase,
  completedBytes: progress.completedBytes,
  totalBytes: progress.totalBytes,
  ...(progress.checkpointRevision === undefined
    ? {}
    : { checkpointRevision: progress.checkpointRevision }),
  ...(progress.errorCode === undefined ? {} : { errorCode: progress.errorCode }),
  ...(progress.retryable === undefined ? {} : { retryable: progress.retryable }),
  ...(progress.protocolStatus === undefined
    ? {}
    : { protocolStatus: progress.protocolStatus }),
});

const mapFirmwareProgress = (
  progress: NativeFirmwareUpdateProgress
): BotaFirmwareUpdateProgress => ({
  phase: progress.phase as BotaFirmwareUpdatePhase,
  completedBytes: progress.completedUnits,
  totalBytes: progress.totalUnits,
});

const isWiFiStatus = (value: string): value is WiFiStatus =>
  value === 'idle' ||
  value === 'connecting' ||
  value === 'connected' ||
  value === 'failed' ||
  value === 'disconnected';

const mapWiFiStatus = (status: NativeWiFiStatusInfo): WiFiStatusInfo => ({
  status: isWiFiStatus(status.status) ? status.status : 'idle',
  ...(status.signalStrength === undefined
    ? {}
    : { signalStrength: status.signalStrength }),
  ...(status.ssid === undefined ? {} : { ssid: status.ssid }),
  ...(status.lastError === undefined ? {} : { lastError: status.lastError }),
});

const mapRecordingControlResult = (
  result: NativeRecordingControlResult
): BotaRecordingControlResult => ({
  success: result.success,
  ...(result.error === undefined ? {} : { error: result.error }),
});

const mapRecordingState = (state: NativeRecordingState): RecordingState => ({
  active: state.active,
  ...(state.recordingId === undefined
    ? {}
    : { recordingId: state.recordingId }),
  initiatedBy: state.initiatedBy === 'remote' ? 'remote' : 'local',
});

const mapWiFiConfigResult = (
  result: NativeWiFiConfigResult
): WiFiConfigResult => {
  if (result.success) return { success: true };
  switch (result.error) {
    case 'invalid_grant':
    case 'grant_expired':
    case 'decryption_error':
    case 'storage_error':
    case 'auth_failed':
      return { success: false, error: result.error };
    default:
      return { success: false, error: 'unknown' };
  }
};

const mapWiFiScanResult = (
  result: NativeDeviceWiFiScanResult
): DeviceWiFiScanResult => ({
  networks: result.networks.map((network) => ({ ...network })),
  currentSsid: result.currentSsid ?? null,
});

const requiredUploadOwnershipField = (
  value: string | undefined,
  field: string
): string => {
  if (value === undefined) {
    throw new Error(`native upload ownership result is missing ${field}`);
  }
  return value;
};

const mapUploadOwnershipResult = (
  result: NativeUploadOwnershipResult
): BotaUploadOwnershipResult => {
  switch (result.kind) {
    case 'device_upload_completed':
      return { kind: 'device_upload_completed' };
    case 'device_upload_preserved':
      return {
        kind: 'device_upload_preserved',
        uploadId: requiredUploadOwnershipField(result.uploadId, 'uploadId'),
      };
    case 'bluetooth_fallback':
      return {
        kind: 'bluetooth_fallback',
        recordingUuid: requiredUploadOwnershipField(
          result.recordingUuid,
          'recordingUuid'
        ),
        uploadId: requiredUploadOwnershipField(result.uploadId, 'uploadId'),
        destinationId: requiredUploadOwnershipField(
          result.destinationId,
          'destinationId'
        ),
      };
    default:
      throw new Error(`unsupported native upload ownership result: ${result.kind}`);
  }
};

const toNativeRecordingUploadRequest = (
  task: UploadTask
): NativeRecordingUploadRequest => ({
  taskId: task.id,
  recordingId: task.recordingId,
  deviceId: task.deviceId,
  localPath: task.localPath,
  ...(task.fileSizeBytes === undefined ? {} : { fileSizeBytes: task.fileSizeBytes }),
  uploadUrl: task.uploadUrl,
  ...(task.uploadToken ? { uploadToken: task.uploadToken } : {}),
  ...(task.completeUrl ? { completeUrl: task.completeUrl } : {}),
  ...(task.contentType ? { contentType: task.contentType } : {}),
  ...(task.contentSha256 ? { contentSha256: task.contentSha256 } : {}),
  ...(task.relay
    ? {
        relayUrl: task.relay.url,
        relayBearerToken: task.relay.bearerToken,
      }
    : {}),
});

const parseUploadQueue = (serialized: string): UploadTask[] => {
  const value: unknown = JSON.parse(serialized);
  if (!Array.isArray(value)) throw new Error('Invalid upload recovery journal');
  return value.map((task) => {
    if (!task || typeof task !== 'object' || Array.isArray(task) ||
        typeof task.createdAt !== 'string' || typeof task.updatedAt !== 'string') {
      throw new Error('Invalid upload recovery journal');
    }
    const candidate = task as UploadTask & {
      createdAt: string | Date;
      updatedAt: string | Date;
    };
    return {
      ...candidate,
      createdAt: new Date(candidate.createdAt),
      updatedAt: new Date(candidate.updatedAt),
    };
  });
};

export const createBotaDeviceSDK = (
  nativeModule: BotaDeviceAdapter | null,
  options: { reconnect?: BotaReconnectPolicy; firmwareRecovery?: BotaFirmwareRecoveryPolicy;
    /** Internal injection used by the generated JS runtime. */
    generatedPolicy?: {
      reconnect: Required<BotaReconnectPolicy>;
      planReconnect(attempt: number, retryable: boolean): number | null;
    } } = {},
): BotaDeviceSDKClient => {
  let presenceStopped = false;
  let presenceGeneration = 0;
  let reconnectCancellation = new AbortController();
  const reconnectPolicy = options.generatedPolicy?.reconnect ?? normalizeReconnectPolicy(options.reconnect);
  const planReconnect = options.generatedPolicy?.planReconnect;
  const firmwareRecoveryPolicy = normalizeFirmwareRecoveryPolicy(options.firmwareRecovery);
  let firmwareOperation: (FirmwareRecoveryOwner & {
    controller: AbortController; promise: Promise<void>; cancelling: boolean; cancelPromise?: Promise<void>;
  }) | undefined;
  const guarded = nativeModule && guardDeviceAdapter(nativeModule);
  const requireNativeModule = (operation?: BotaNativeOperation): BotaRuntimeSpec => {
    if (!nativeModule) throw new BotaNativeModuleError();
    if (operation) requireNativeOperation(nativeModule, operation);
    return guarded!;
  };

  const devices: BotaDeviceSDKDeviceClient = {
    async startScan(options, onDevice) {
      if (firmwareOperation) throw new BotaRuntimeCompatibilityError('operation_in_progress', 'startScan');
      const module = requireNativeModule('startScan');
      const subscription = module.onDeviceDiscovered((device) => {
        const discovered = mapDiscoveredDevice(device);
        if (matchesScanOptions(discovered, options)) onDevice(discovered);
      });
      try {
        await module.startScan(
          options?.timeout ?? 30_000,
          options?.allowDuplicates ?? false
        );
      } catch (error) {
        subscription.remove();
        throw error;
      }
      return subscription;
    },

    async stopScan() {
      await requireNativeModule().stopScan();
    },

    async connect(device) {
      if (firmwareOperation) throw new BotaRuntimeCompatibilityError('operation_in_progress', 'connect');
      return mapConnectedDevice(
        await requireNativeModule().connectSelected(
          toNativeDiscoveredDevice(device)
        )
      );
    },

    async reconnect(serialNumber, options: ReconnectOptions & { [automaticReconnect]?: { initial: boolean; signal: AbortSignal } } = {}) {
      if (firmwareOperation) throw new BotaRuntimeCompatibilityError('operation_in_progress', 'reconnect');
      const signal = reconnectCancellation.signal;
      // One manager attempt may itself retry. Only the first JS adapter call is eligible.
      const loop = planReconnect ? options[automaticReconnect] : undefined;
      let automatic = loop;
      return reconnectWithPolicy(async () => {
        const module = requireNativeModule('reconnect');
        const request = {
          scanTimeoutMs: options.scanTimeout ?? 10_000,
          connectionTimeoutMs: 10_000,
          ...(automatic?.initial ? { initialAutoReconnect: automatic.signal }
            : automatic ? { retryAutoReconnect: automatic.signal }
            : loop ? { nestedAutoReconnect: loop.signal } : {}),
        };
        automatic = undefined;
        const connected = await module.reconnect(serialNumber, request);
        if (signal.aborted) throw new BotaRuntimeCompatibilityError('operation_cancelled', 'reconnect');
        if (connected.serialNumber !== serialNumber) {
          await module.disconnect();
          throw new BotaRuntimeCompatibilityError('device_identity_mismatch', 'reconnect');
        }
        return mapConnectedDevice(connected);
      }, reconnectPolicy, signal, planReconnect);
    },

    async disconnect() {
      if (firmwareOperation) throw new BotaRuntimeCompatibilityError('operation_in_progress', 'disconnect');
      await requireNativeModule().disconnect();
    },

    async readStatus() {
      return mapDeviceStatus(await requireNativeModule().readStatus());
    },

    async subscribeToStatus(onStatus) {
      const module = requireNativeModule('startStatusUpdates');
      const eventSubscription = module.onDeviceStatusUpdated((status) => {
        onStatus(mapDeviceStatus(status));
      });
      try {
        await module.startStatusUpdates();
      } catch (error) {
        eventSubscription.remove();
        throw error;
      }
      let removed = false;
      return {
        async remove() {
          if (removed) return;
          removed = true;
          eventSubscription.remove();
          await module.stopStatusUpdates();
        },
      };
    },
  };

  const provisioning: BotaDeviceSDKProvisioningClient = {
    async provision(device, provider) {
      const module = requireNativeModule('provision');
      const subscription = module.onProvisioningMaterialRequested((request) => {
        void (async () => {
          try {
            const material = await provider({
              serialNumber: request.serialNumber,
              nonce: request.nonce,
              devicePublicKey: request.devicePublicKey,
            });
            const encrypted = material.deviceToken === ''
              && typeof material.credentialEnvelope === 'string'
              && material.credentialEnvelope.length > 0;
            if (!encrypted) {
              throw new Error('An encrypted provisioning credential is required');
            }
            await module.resolveProvisioningMaterial(request.requestId, material);
          } catch (error) {
            await module.rejectApplicationMaterial(
              request.requestId,
              errorMessage(error)
            );
          }
        })().catch(() => {});
      });
      try {
        await module.provision(toNativeConnectedDevice(device));
      } finally {
        subscription.remove();
      }
    },

    async deprovision(device, grantBlob) {
      const result = await requireNativeModule().deprovision(
        toNativeConnectedDevice(device),
        grantBlob
      );
      return result.error === undefined
        ? { success: result.success }
        : { success: result.success, error: result.error };
    },

    async readConnectionSettings(device) {
      return mapNativeConnectionSettings(
        await requireNativeModule().readConnectionSettings(
          toNativeConnectedDevice(device)
        )
      );
    },

    async writeConnectionSettings(device, settings) {
      await requireNativeModule().writeConnectionSettings(
        toNativeConnectedDevice(device),
        toNativeConnectionSettings(settings)
      );
    },
  };

  const controls: BotaDeviceSDKControlClient = {
    async isProvisioned(device) {
      return requireNativeModule().isProvisioned(toNativeConnectedDevice(device));
    },

    async readPublicKey(device) {
      return requireNativeModule().readPublicKey(toNativeConnectedDevice(device));
    },

    async readAuthNonce(device) {
      return requireNativeModule().readAuthNonce(toNativeConnectedDevice(device));
    },

    async setApiEndpoint(device, environment) {
      await requireNativeModule().setApiEndpoint(
        toNativeConnectedDevice(device),
        environment
      );
    },

    async signFactoryChallenge(device, request) {
      return requireNativeModule('signFactoryChallenge').signFactoryChallenge(
        toNativeConnectedDevice(device), { purpose: request.purpose, challenge: request.challenge }
      );
    },

    async writeDeviceCertificateWithReceipt(device, certPem, privkeyPem) {
      await requireNativeModule('writeDeviceCertificateWithReceipt').writeDeviceCertificateWithReceipt(
        toNativeConnectedDevice(device), certPem, privkeyPem
      );
    },

    async deliverCertificate(device, certificatePem, privateKeyPem) {
      await requireNativeModule().deliverCertificate(
        toNativeConnectedDevice(device),
        certificatePem,
        privateKeyPem
      );
    },

    async deliverBackendPublicKey(device, publicKey) {
      await requireNativeModule().deliverBackendPublicKey(
        toNativeConnectedDevice(device),
        bytesToHex(publicKey)
      );
    },

    async writeGrant(device, grantBlob) {
      await requireNativeModule().writeGrant(
        toNativeConnectedDevice(device),
        grantBlob
      );
    },

    async syncTime(device) {
      await requireNativeModule().syncTime(toNativeConnectedDevice(device));
    },

    async readRegulatoryCapabilities(_device) {
      throw new BotaRuntimeCompatibilityError('native_operation_unavailable', 'readRegulatoryCapabilities');
    },
    async readResetHttpsState(device) {
      return requireNativeModule('readResetHttpsState').readResetHttpsState(toNativeConnectedDevice(device));
    },
    async relayResetHttps(device, claim) {
      await requireNativeModule('relayResetHttps').relayResetHttps(toNativeConnectedDevice(device), claim);
    },
    async deliverCloudCommandEnvelope(device, delivery) {
      await requireNativeModule('deliverCloudCommandEnvelope').deliverCloudCommandEnvelope(toNativeConnectedDevice(device), delivery);
    },
    async applyCountryConfiguration(device, delivery) {
      return requireNativeModule('applyCountryConfiguration').applyCountryConfiguration(toNativeConnectedDevice(device), delivery);
    },
    async readRegulatoryStatus(_device) {
      throw new BotaRuntimeCompatibilityError('native_operation_unavailable', 'readRegulatoryStatus');
    },
    async readRegulatoryChallenge(_device) {
      throw new BotaRuntimeCompatibilityError('native_operation_unavailable', 'readRegulatoryChallenge');
    },
    async applyRegulatoryConfiguration(_device, _document) {
      throw new BotaRuntimeCompatibilityError('native_operation_unavailable', 'applyRegulatoryConfiguration');
    },
    async readFindChallenge(device) {
      return requireNativeModule('readFindChallenge').readFindChallenge(toNativeConnectedDevice(device));
    },
    async readFindBindingChallenge(device) {
      return requireNativeModule('readFindBindingChallenge').readFindBindingChallenge(toNativeConnectedDevice(device));
    },
    async confirmFindBinding(device, confirmation) {
      return requireNativeModule('confirmFindBinding').confirmFindBinding(toNativeConnectedDevice(device), confirmation);
    },
    async readFindCapabilities(device) {
      return requireNativeModule('readFindCapabilities').readFindCapabilities(toNativeConnectedDevice(device));
    },
    async readFindStatus(device) {
      return requireNativeModule('readFindStatus').readFindStatus(toNativeConnectedDevice(device));
    },
    async requestFindDevice(device, request) {
      return requireNativeModule('requestFindDevice').requestFindDevice(toNativeConnectedDevice(device), request);
    },
    async requestStartRecording(device, grantBlob) {
      return mapRecordingControlResult(
        await requireNativeModule().requestStartRecording(
          toNativeConnectedDevice(device),
          grantBlob
        )
      );
    },

    async requestStopRecording(device, grantBlob) {
      return mapRecordingControlResult(
        await requireNativeModule().requestStopRecording(
          toNativeConnectedDevice(device),
          grantBlob
        )
      );
    },

    async readRecordingActivity(device) {
      return nativeModule?.readRecordingActivity?.(toNativeConnectedDevice(device)) ?? null;
    },

    async subscribeToRecordingActivity(device, listener, shouldRefresh) {
      return nativeModule?.subscribeToRecordingActivity?.(toNativeConnectedDevice(device), listener, shouldRefresh) ?? null;
    },

    async readRecordingState(device) {
      return mapRecordingState(
        await requireNativeModule().readRecordingState(
          toNativeConnectedDevice(device)
        )
      );
    },

    async subscribeToRecordingState(device, onState) {
      const module = requireNativeModule('startRecordingStateUpdates');
      const eventSubscription = module.onRecordingStateUpdated((state) => {
        onState(mapRecordingState(state));
      });
      try {
        await module.startRecordingStateUpdates(toNativeConnectedDevice(device));
      } catch (error) {
        eventSubscription.remove();
        throw error;
      }
      let removed = false;
      return {
        async remove() {
          if (removed) return;
          removed = true;
          eventSubscription.remove();
          await module.stopRecordingStateUpdates();
        },
      };
    },
  };

  const factoryReset: BotaDeviceSDKFactoryResetClient = {
    async factoryReset(device, options, provider, persistResult) {
      const module = requireNativeModule('factoryReset');
      if (persistResult) {
        requireNativeOperation(nativeModule!, 'onFactoryResetResultPersistenceRequested');
        requireNativeOperation(nativeModule!, 'resolveFactoryResetResultPersistence');
      }
      const grantSubscription = module.onFactoryResetGrantRequested((request) => {
        void (async () => {
          try {
            const grantBlob = await provider({
              serialNumber: request.serialNumber,
              nonce: request.nonce,
              commandId: request.commandId,
              bindingGeneration: request.bindingGeneration,
            });
            const grant = Buffer.from(grantBlob, 'base64');
            if (request.serialNumber !== device.serialNumber || request.commandId !== options.commandId ||
                request.bindingGeneration !== options.bindingGeneration || grant.length !== 179 ||
                grant.toString('base64') !== grantBlob || grant.readUInt32BE(0) !== options.bindingGeneration) {
              throw new Error('Factory reset requires an exact-device, exact-generation reset grant; deprovision permission is insufficient');
            }
            await module.resolveFactoryResetGrant(request.requestId, grantBlob);
          } catch (error) {
            await module.rejectApplicationMaterial(
              request.requestId,
              errorMessage(error)
            );
          }
        })().catch(() => {});
      });
      const persistenceSubscription = persistResult
        ? module.onFactoryResetResultPersistenceRequested((request) => {
            void (async () => {
              try {
                await persistResult({
                  success: true,
                  localRecordingsDeleted: request.localRecordingsDeleted,
                });
                await module.resolveFactoryResetResultPersistence(request.requestId);
              } catch (error) {
                await module.rejectApplicationMaterial(
                  request.requestId,
                  errorMessage(error)
                );
              }
            })().catch(() => {});
          })
        : null;
      try {
        return await module.factoryReset(
          toNativeConnectedDevice(device),
          options.commandId,
          options.bindingGeneration,
          persistResult !== undefined
        );
      } catch (error) {
        throw factoryResetError(error);
      } finally {
        grantSubscription.remove();
        persistenceSubscription?.remove();
      }
    },

    async resumePendingFactoryReset(device, currentBindingGeneration, persistResult) {
      const module = requireNativeModule('resumePendingFactoryReset');
      if (persistResult) {
        requireNativeOperation(nativeModule!, 'onFactoryResetResultPersistenceRequested');
        requireNativeOperation(nativeModule!, 'resolveFactoryResetResultPersistence');
        requireNativeOperation(nativeModule!, 'rejectApplicationMaterial');
      }
      const subscription = persistResult
        ? module.onFactoryResetResultPersistenceRequested((request) => {
            void (async () => {
              try {
                await persistResult({
                  success: true,
                  localRecordingsDeleted: request.localRecordingsDeleted,
                });
                await module.resolveFactoryResetResultPersistence(request.requestId);
              } catch (error) {
                await module.rejectApplicationMaterial(
                  request.requestId,
                  errorMessage(error)
                );
              }
            })().catch(() => {});
          })
        : null;
      try {
        return await module.resumePendingFactoryReset(
          toNativeConnectedDevice(device),
          currentBindingGeneration,
          persistResult !== undefined
        );
      } catch (error) {
        throw factoryResetError(error);
      } finally {
        subscription?.remove();
      }
    },
  };

  const recordings: BotaDeviceSDKRecordingClient = {
    async listRecordings(device) {
      const values = await requireNativeModule().listRecordings(
        toNativeConnectedDevice(device)
      );
      return values.map(mapRecording);
    },

    async listPendingRecordings(device) {
      const values = await requireNativeModule().listPendingRecordings(toNativeConnectedDevice(device));
      return values.map(mapPendingRecording);
    },

    async syncRecording(device, recording, onProgress, sinkId) {
      const module = requireNativeModule('syncRecording');
      const subscription = module.onRecordingTransferProgress((progress) => {
        onProgress?.(mapRecordingProgress(progress));
      });
      try {
        return await module.syncRecording(
          toNativeConnectedDevice(device),
          toNativeRecording(recording),
          sinkId ?? createOpaqueId()
        );
      } finally {
        subscription.remove();
      }
    },

    async syncEncryptedRecordingV2(device, recording, provider, onProgress, options = {}) {
      if (options.signal?.aborted) throw new Error('encrypted upload v2 cancelled');
      if (options.transport !== undefined && !['ble', 'local_wifi'].includes(options.transport)) {
        throw new Error('invalid encrypted upload v2 transport');
      }
      const operation = options.transport === 'local_wifi' ? 'syncEncryptedRecordingV2LocalWifi' : 'syncEncryptedRecordingV2';
      const module = requireNativeModule(operation);
      const operationId = options.operationId ?? createOpaqueId();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(operationId)) {
        throw new Error('invalid encrypted upload v2 operation ID');
      }
      let active = true;
      let nativeStarted = false;
      let cancellation: Promise<void> | undefined;
      let cancellationFailed = false;
      const cancel = () => {
        if (nativeStarted && !cancellation) {
          try {
            cancellation = module.cancelEncryptedRecordingV2(operationId).catch(() => { cancellationFailed = true; });
          } catch {
            cancellationFailed = true;
          }
        }
      };
      let profileSubscription: BotaEventSubscription | undefined;
      let progressSubscription: BotaEventSubscription | undefined;
      try {
        options.signal?.addEventListener('abort', cancel, { once: true });
        profileSubscription = module.onEncryptedUploadV2ProfileRequested(
        (request) => {
          if (!active || options.signal?.aborted || request.operationId !== operationId) return;
          void (async () => {
            let decision: BotaEncryptedUploadV2ProfileDecision | undefined;
            try {
              decision = await provider({
                operationId,
                recording: request.recording,
                capability: request.capability,
                ...(request.checkpoint === undefined
                  ? {}
                  : { checkpoint: request.checkpoint }),
              });
              if (!active || options.signal?.aborted) {
                await module.releaseEncryptedUploadV2Material(decision.materialRegistrationId);
                return;
              }
              if (decision.profile !== 'encrypted_upload_v2') {
                throw new Error('encrypted upload v2 requires an explicit v2 profile');
              }
              await module.resolveEncryptedUploadV2Profile(
                request.requestId,
                decision
              );
            } catch (error) {
              if (decision) await module.releaseEncryptedUploadV2Material(decision.materialRegistrationId).catch(() => {});
              if (active && !options.signal?.aborted) {
                await module.rejectEncryptedUploadV2Profile(request.requestId, 'application_material_rejected');
              }
            }
          })().catch(() => {});
        }
      );
      progressSubscription = module.onEncryptedUploadV2Progress(
        (progress) => {
          if (!active || options.signal?.aborted || progress.operationId !== operationId) return;
          onProgress?.(mapEncryptedUploadV2Progress(progress));
        }
      );
        if (options.signal?.aborted) throw new Error('encrypted upload v2 cancelled');
        nativeStarted = true;
        await module[operation](
          toNativeConnectedDevice(device),
          recording,
          operationId
        );
      } finally {
        active = false;
        let cleanupFailed = false;
        for (const remove of [
          () => options.signal?.removeEventListener('abort', cancel),
          () => profileSubscription?.remove(),
          () => progressSubscription?.remove(),
        ]) {
          try { remove(); } catch { cleanupFailed = true; }
        }
        await cancellation;
        if (cancellationFailed) throw new Error('encrypted upload v2 cancellation failed');
        if (cleanupFailed) throw new Error('encrypted upload v2 listener cleanup failed');
      }
    },

    async uploadRecordingFile(task, onProgress) {
      const module = requireNativeModule('uploadRecordingFile');
      const subscription = module.onRecordingUploadProgress((progress) => {
        if (progress.taskId !== task.id) return;
        onProgress?.({
          completedBytes: progress.completedBytes,
          totalBytes: progress.totalBytes,
        });
      });
      try {
        await module.uploadRecordingFile(toNativeRecordingUploadRequest(task));
      } finally {
        subscription.remove();
      }
    },

    async confirmRecording(device, recordingUuid) {
      await requireNativeModule().confirmRecording(
        toNativeConnectedDevice(device),
        recordingUuid
      );
    },

    async cancelRecordingUpload(taskId) {
      await requireNativeModule().cancelRecordingUpload(taskId);
    },

    async releaseRecordingFile(taskId, localPath) {
      await requireNativeModule().releaseRecordingFile(taskId, localPath);
    },

    async loadUploadQueue() {
      return parseUploadQueue(
        await requireNativeModule().loadCompatibilityUploadQueue()
      );
    },

    async saveUploadQueue(tasks) {
      await requireNativeModule().saveCompatibilityUploadQueue(
        JSON.stringify(tasks)
      );
    },

    async destroyCompatibilityOperations() {
      await requireNativeModule().stopAllRecordingOperations();
    },

    async observeUploadOwnership(device, request, onProgress) {
      const module = requireNativeModule('observeUploadOwnership');
      const subscription = module.onUploadOwnershipProgress((progress) => {
        onProgress?.(mapRecordingProgress(progress));
      });
      try {
        return mapUploadOwnershipResult(
          await module.observeUploadOwnership(
            toNativeConnectedDevice(device),
            request
          )
        );
      } finally {
        subscription.remove();
      }
    },
  };

  const ota: BotaDeviceSDKOTAClient = {
    grantsOnTransfer: options.generatedPolicy !== undefined,
    async updateFirmware(device, image, onProgress) {
      const module = requireNativeModule('updateFirmware');
      if (firmwareOperation) throw new BotaRuntimeCompatibilityError('operation_in_progress', 'updateFirmware');
      const controller = new AbortController();
      const operation = { controller, signal: controller.signal, recovering: false, cancelling: false,
        promise: Promise.resolve(), cancelPromise: undefined as Promise<void> | undefined };
      firmwareOperation = operation;
      operation.promise = Promise.resolve().then(async () => {
        const nativeImage = { version: image.version, sizeUnits: image.sizeBytes, crc32: image.crc32, url: image.url };
        if (options.generatedPolicy) {
          const subscription = module.onFirmwareUpdateProgress(event => {
            if (!controller.signal.aborted) onProgress?.(mapFirmwareProgress(event));
          });
          try {
            await module.updateFirmware(toNativeConnectedDevice(device), { ...nativeImage, sha256: image.sha256, ...(image.grantBlob ? { grantBlob: image.grantBlob } : {}), ...(image.restartRequested ? { restartRequested: true } : {}) });
            if (controller.signal.aborted) throw new BotaRuntimeCompatibilityError('operation_cancelled', 'updateFirmware');
          } finally { subscription.remove(); }
        } else await updateFirmwareWithRecovery(module, toNativeConnectedDevice(device), nativeImage,
          event => onProgress?.(mapFirmwareProgress(event)), operation, firmwareRecoveryPolicy);
      });
      try {
        await operation.promise;
      } finally {
        if (firmwareOperation === operation && !operation.cancelling) firmwareOperation = undefined;
      }
    },

    async cancelFirmwareUpdate() {
      const operation = firmwareOperation;
      if (operation?.cancelPromise) return operation.cancelPromise;
      const recovering = operation?.recovering;
      if (operation) { operation.cancelling = true; operation.controller.abort(); }
      const module = requireNativeModule();
      const cancellation = Promise.resolve().then(async () => {
        let failed = false, failure: unknown;
        try { await module.cancelFirmwareUpdate(); } catch (error) { failed = true; failure = error; }
        try { if (recovering) await module.disconnect(); } catch (error) { failed = true; failure ??= error; }
        if (operation) await operation.promise.catch(() => undefined);
        if (!failed && firmwareOperation === operation) firmwareOperation = undefined;
        if (failed) throw failure;
      });
      if (operation) operation.cancelPromise = cancellation;
      return cancellation;
    },
  };

  const streaming: BotaDeviceSDKStreamingClient = {
    async startStreaming(device, request, handlers) {
      const module = requireNativeModule('startStreaming');
      const progressSubscription = module.onStreamingProgress((progress) => {
        if (progress.sessionId !== request.sessionId) return;
        handlers.onProgress({
          state: progress.state,
          bytesReceived: progress.bytesReceived,
          chunksUploaded: progress.chunksUploaded,
        });
      });
      const destinationSubscription = module.onStreamingChunkDestinationRequested(
        (nativeRequest: NativeStreamingChunkDestinationRequest) => {
          if (nativeRequest.sessionId !== request.sessionId) return;
          void handlers
            .resolveChunkDestination({
              sequence: nativeRequest.sequence,
              encrypted: nativeRequest.encrypted,
            })
            .then(
              (destination) =>
                module.resolveStreamingChunkDestination(
                  nativeRequest.requestId,
                  destination
                ),
              (error) =>
                module.rejectStreamingChunkDestination(
                  nativeRequest.requestId,
                  errorMessage(error)
                )
            )
            .catch(() => {});
        }
      );
      const finalizeSubscription = module.onStreamingFinalizeRequested(
        (nativeRequest: NativeStreamingFinalizeRequest) => {
          if (nativeRequest.sessionId !== request.sessionId) return;
          void handlers
            .finalize({
              totalChunks: nativeRequest.totalChunks,
              durationMs: nativeRequest.durationMs,
              fileSizeBytes: nativeRequest.fileSizeBytes,
              encrypted: nativeRequest.encrypted,
            })
            .then(
              () => module.resolveStreamingFinalize(nativeRequest.requestId),
              (error) =>
                module.rejectStreamingFinalize(
                  nativeRequest.requestId,
                  errorMessage(error)
                )
            )
            .catch(() => {});
        }
      );
      try {
        return await module.startStreaming(
          toNativeConnectedDevice(device),
          request
        );
      } finally {
        progressSubscription.remove();
        destinationSubscription.remove();
        finalizeSubscription.remove();
      }
    },

    async abortStreaming(sessionId) {
      await requireNativeModule().abortStreaming(sessionId);
    },
  };

  const logs: BotaDeviceSDKLogClient = {
    async readDiagnosticEvents(device) {
      const batch = await requireNativeModule().readDiagnosticEvents(toNativeConnectedDevice(device));
      if (batch.schema_version !== 1) throw new Error('Unsupported diagnostic batch schema');
      return {
        schema_version: 1,
        events: batch.events.map(({ report, ...event }) => ({
          ...event,
          event_type: event.event_type as DeviceDiagnosticEventType,
          reason_code: event.reason_code as DeviceDiagnosticReasonCode,
          ...(report ? { report: {
            fault: report.fault,
            execution: { ...report.execution, pc_trace: [...report.execution.pc_trace] },
            ...(report.runtime ? { runtime: report.runtime } : {}),
            ...(report.breadcrumbs ? { breadcrumbs: [...report.breadcrumbs] } : {}),
          } } : {}),
        })),
      };
    },
    async acknowledgeDiagnosticEvents(device, acceptedEventIds) {
      if (acceptedEventIds.some((id) => !/^[0-9a-f]{16}$/.test(id))) {
        throw new Error('Diagnostic event_id must be 16 lowercase hex characters');
      }
      await requireNativeModule().acknowledgeDiagnosticEvents(toNativeConnectedDevice(device), [...acceptedEventIds]);
    },
    async subscribe(device, onLine) {
      const module = requireNativeModule('startDeviceLogs');
      const eventSubscription = module.onDeviceLog((line) => {
        onLine({
          level: 'debug',
          message: line.message,
          isBacklog: line.isBacklog,
        });
      });
      try {
        await module.startDeviceLogs(toNativeConnectedDevice(device));
      } catch (error) {
        eventSubscription.remove();
        throw error;
      }
      let removed = false;
      return {
        async remove() {
          if (removed) return;
          removed = true;
          eventSubscription.remove();
          await module.stopDeviceLogs();
        },
      };
    },
  };

  const wifi: BotaDeviceSDKWiFiClient = {
    async readProvisioningVersion(device) {
      const version = await requireNativeModule('readWiFiProvisioningVersion').readWiFiProvisioningVersion(toNativeConnectedDevice(device));
      if (version !== 2 && version !== 3) throw new BotaRuntimeCompatibilityError('native_contract_unsupported', 'readWiFiProvisioningVersion');
      return version;
    },
    async configure(device, credentials, grant) {
      return mapWiFiConfigResult(
        await requireNativeModule('configureSecureWiFi').configureSecureWiFi(
          toNativeConnectedDevice(device), credentials.ssid, credentials.password,
          JSON.stringify(grant)
        )
      );
    },

    async readSavedWiFiCapabilities(device) {
      return requireNativeModule('readSavedWiFiCapabilities').readSavedWiFiCapabilities(toNativeConnectedDevice(device));
    },
    async listSavedWiFi(device, grant) {
      return requireNativeModule('listSavedWiFi').listSavedWiFi(toNativeConnectedDevice(device), JSON.stringify(grant));
    },
    async forgetWiFi(device, target, grant) {
      return requireNativeModule('forgetWiFi').forgetWiFi(toNativeConnectedDevice(device), { ...target }, JSON.stringify(grant));
    },
    async connectSaved(device, ssid, grant) {
      return mapWiFiConfigResult(await requireNativeModule('connectSavedWiFi').connectSavedWiFi(
        toNativeConnectedDevice(device), ssid, JSON.stringify(grant)
      ));
    },

    async disconnect(device, grant) {
      if (!grant) throw new BotaRuntimeCompatibilityError('native_contract_unsupported', 'disconnectWiFi');
      return wifi.configure(device, { ssid: '', password: '' }, grant);
    },

    async readStatus(device) {
      return mapWiFiStatus(
        await requireNativeModule().readWiFiStatus(
          toNativeConnectedDevice(device)
        )
      );
    },

    async subscribeToStatus(device, onStatus) {
      const module = requireNativeModule('startWiFiStatusUpdates');
      const eventSubscription = module.onWiFiStatusUpdated((status) => {
        onStatus(mapWiFiStatus(status));
      });
      try {
        await module.startWiFiStatusUpdates(toNativeConnectedDevice(device));
      } catch (error) {
        eventSubscription.remove();
        throw error;
      }
      let removed = false;
      return {
        async remove() {
          if (removed) return;
          removed = true;
          eventSubscription.remove();
          await module.stopWiFiStatusUpdates();
        },
      };
    },

    async scanNetworks(device) {
      return mapWiFiScanResult(
        await requireNativeModule().scanWiFiNetworks(
          toNativeConnectedDevice(device)
        )
      );
    },
  };

  const client: BotaDeviceSDKClient = {
    clientPresence: {
      async nextReport(deviceId) {
        if (presenceStopped) return null;
        if (!nativeModule) throw new BotaNativeModuleError();
        if (!nativeModule.nextClientPresence) return null;
        const generation = presenceGeneration;
        const report = await requireNativeModule().nextClientPresence(deviceId);
        if (presenceStopped || generation !== presenceGeneration) return null;
        return report === null ? null : { ...report, sdkPackage: SDK_PACKAGE, sdkVersion: SDK_VERSION };
      },
    },
    controls,
    devices,
    factoryReset,
    logs,
    ota,
    provisioning,
    recordings,
    streaming,
    wifi,

    async configure(configuration = {}) {
      if (reconnectCancellation.signal.aborted) reconnectCancellation = new AbortController();
      const generation = presenceGeneration;
      const nativeConfiguration: NativeConfiguration = {
        logLevel: configuration.logLevel ?? 'warn',
        ...(configuration.applicationSupportDirectory
          ? {
              applicationSupportDirectory:
                configuration.applicationSupportDirectory,
            }
          : {}),
      };
      await requireNativeModule().configure(nativeConfiguration);
      if (generation === presenceGeneration) {
        presenceStopped = false;
        subscribeToDisconnections();
      }
    },

    async destroy() {
      reconnectCancellation.abort();
      const firmware = firmwareOperation;
      if (firmware) { firmware.cancelling = true; firmware.controller.abort(); }
      presenceStopped = true;
      presenceGeneration++;
      disconnectionSubscription?.remove();
      disconnectionSubscription = undefined;
      await requireNativeModule().destroy();
      if (firmware) await firmware.promise.catch(() => undefined);
      if (firmwareOperation === firmware) firmwareOperation = undefined;
    },

    async getCapabilities() {
      return requireNativeModule().getCapabilities();
    },

    async getState() {
      return (await requireNativeModule().getState()) as BotaDeviceSDKState;
    },
  };
  let disconnectionSubscription: BotaEventSubscription | undefined;
  const subscribeToDisconnections = () => {
    if (disconnectionSubscription || typeof nativeModule?.onDeviceDisconnected !== 'function') return;
    disconnectionSubscription = nativeModule.onDeviceDisconnected((event) => {
      reportCompatibilityDisconnection(client, event.error ? new Error(event.error) : undefined);
    });
  };
  subscribeToDisconnections();
  return client;
};
