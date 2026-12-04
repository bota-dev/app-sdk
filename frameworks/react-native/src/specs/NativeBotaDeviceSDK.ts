import type { TurboModule } from 'react-native';
import type { EventEmitter } from 'react-native/Libraries/Types/CodegenTypes';
import { TurboModuleRegistry } from 'react-native';

export type NativeConfiguration = {
  applicationSupportDirectory?: string;
  logLevel: string;
};

export type NativeCapabilities = {
  backgroundReconnect: boolean;
  backgroundScan: boolean;
  bluetooth: boolean;
  nativeFileTransfer: boolean;
  platform: string;
};

export type NativeDiscoveredDevice = {
  id: string;
  name?: string;
  deviceType?: string;
  firmwareVersion?: string;
  macAddress?: string;
  pairingState?: string;
  rssi: number;
  discoveredAtMs: number;
};

export type NativeConnectedDevice = {
  id: string;
  serialNumber: string;
  deviceType: string;
  firmwareVersion: string;
  hardwareRevision?: string;
  isProvisioned: boolean;
  connectionState: string;
  mtu: number;
};

export type NativeDeviceDisconnection = {
  error?: string;
};

export type NativeReconnectOptions = {
  scanTimeoutMs: number;
  connectionTimeoutMs: number;
};

export type NativeDeviceFlags = {
  charging: boolean;
  lowBattery: boolean;
  storageFull: boolean;
  wifiConnected: boolean;
  lteConnected: boolean;
  syncActive: boolean;
  wifiNoInternet?: boolean;
  supportsDirectUpload?: boolean;
};

export type NativeModemInfo = {
  imei?: string;
  iccid?: string;
  operator?: string;
  rat?: string;
  band?: string;
  apn?: string;
  simStatus?: string;
  csq?: number;
  ipAddress?: string;
  modemVoltage?: number;
  modemFirmware?: string;
  roaming?: boolean;
};

export type NativeDeviceStatus = {
  batteryLevel: number;
  batteryMv?: number;
  storageTotalMb: number;
  storageUsedMb: number;
  state: string;
  pendingRecordings: number;
  lastTimeSyncAtMs?: number;
  signalStrength: number;
  flags: NativeDeviceFlags;
  timestamp: number;
  lteStatus: string;
  lteSignalQuality?: number;
  wifiStatus?: string;
  modemInfo?: NativeModemInfo;
};

export type NativeProvisioningMaterialRequest = {
  requestId: string;
  serialNumber: string;
  nonce: string;
  devicePublicKey: string;
};

export type NativeProvisioningMaterial = {
  apiEndpoint: string;
  deviceToken: string;
  /** Opaque credential envelope (at most 1024 characters); deviceToken must be empty. */
  credentialEnvelope?: string;
  mtu: number;
};

export type NativeDeprovisionResult = {
  success: boolean;
  error?: string;
};

export type NativeEnabledConnections = {
  wifi: boolean;
  cellular: boolean;
};

export type NativePowerManagement = {
  wifiIdleTimeoutSeconds: number;
  cellularIdleTimeoutSeconds: number;
};

export type NativeDeviceConnectionSettings = {
  enabledConnections: NativeEnabledConnections;
  heartbeatEnabledConnections: NativeEnabledConnections;
  uploadNetworkPreference: ReadonlyArray<string>;
  powerManagement: NativePowerManagement;
  streamingEnabled: boolean;
  streamingFlushIntervalSeconds: number;
};

export type NativeFactoryResetGrantRequest = {
  requestId: string;
  serialNumber: string;
  nonce: string;
  commandId: string;
  bindingGeneration: number;
};

export type NativeFactoryResetCompletion = {
  commandId: string;
  bindingGeneration: number;
};

export type NativeFactoryResetPersistenceRequest = {
  requestId: string;
  localRecordingsDeleted: number;
};

export type NativeDeviceRecording = {
  uuid: string;
  startedAtMs: number;
  durationMs: number;
  fileSize: number;
  codec: string;
  isEncrypted: boolean;
};

export type NativeEncryptedUploadV2Recording = {
  uuid: string;
  generation: number;
  ciphertextLength: string;
  ciphertextSha256: string;
  startedAtMs?: string;
  durationMs?: string;
  plaintextLength?: string;
  storageFormat?: number;
  markersRequired?: boolean;
};

export type NativePendingRecording = {
  profile: string;
  legacy?: NativeDeviceRecording;
  encrypted?: NativeEncryptedUploadV2Recording;
};

export type NativeEncryptedUploadV2Capability = {
  encodingVersion: number;
  transferProfileVersion: number;
  rawValueHex: string;
  sha256Hex: string;
  flags: number;
  maximumSignedBlobBytes: number;
  maximumManifestBytes: number;
  maximumDataPayloadBytes: number;
  maximumWindowPackets: number;
  durableCheckpointIntervalBlocks: number;
  maximumMissingSequences: number;
};

export type NativeEncryptedUploadV2Checkpoint = {
  version: number;
  uploadSessionId: string;
  ownerRevision: number;
  revision: number;
  nextCiphertextOffset: string;
  prefixSha256: string;
  highestContiguousSequence?: number;
  transportSessionId: string;
  sinkRegistrationId: string;
  windowPackets: number;
  dataPayloadBytes: number;
};

export type NativeEncryptedUploadV2ProfileRequest = {
  requestId: string;
  operationId: string;
  recording: NativeEncryptedUploadV2Recording;
  capability: NativeEncryptedUploadV2Capability;
  checkpoint?: NativeEncryptedUploadV2Checkpoint;
};

export type NativeEncryptedUploadV2ProfileDecision = {
  profile: string;
  uploadSessionId: string;
  ownerRevision: number;
  securityPolicy: string;
  materialRegistrationId: string;
};

export type NativeEncryptedUploadV2Progress = {
  operationId: string;
  recordingUuid: string;
  phase: string;
  completedBytes: string;
  totalBytes: string;
  checkpointRevision?: number;
  errorCode?: string;
  retryable?: boolean;
  protocolStatus?: number;
};

export type NativeRecordingTransferProgress = {
  completedUnits: number;
  totalUnits: number;
};

export type NativeRecordingTransferResult = {
  localPath: string;
  e2eEncrypted: boolean;
  contentSha256?: string;
  fileSizeBytes: number;
};

export type NativeRecordingUploadProgress = {
  taskId: string;
  completedBytes: number;
  totalBytes: number;
};

export type NativeRecordingUploadRequest = {
  taskId: string;
  recordingId: string;
  deviceId: string;
  localPath: string;
  fileSizeBytes?: number;
  uploadUrl: string;
  uploadToken?: string;
  completeUrl?: string;
  contentType?: string;
  contentSha256?: string;
  relayUrl?: string;
  relayBearerToken?: string;
};

export type NativeStreamingStartRequest = {
  sessionId: string;
  recordingUuid: string;
  recordingId: string;
  chunkSizeBytes: number;
  flushIntervalMs: number;
};

export type NativeStreamingProgress = {
  sessionId: string;
  state: string;
  bytesReceived: number;
  chunksUploaded: number;
};

export type NativeStreamingChunkDestinationRequest = {
  requestId: string;
  sessionId: string;
  sequence: number;
  encrypted: boolean;
};

export type NativeStreamingFinalizeRequest = {
  requestId: string;
  sessionId: string;
  totalChunks: number;
  durationMs: number;
  fileSizeBytes: number;
  encrypted: boolean;
};

export type NativeStreamingUploadDestination = {
  url: string;
  method: string;
  contentType: string;
  bearerToken?: string;
};

export type NativeStreamingResult = {
  totalBytes: number;
};

export type NativeRecordingControlResult = {
  success: boolean;
  error?: string;
};

export type NativeRecordingState = {
  active: boolean;
  recordingId?: string;
  initiatedBy: string;
};

export type NativeUploadOwnershipRequest = {
  recordingUuid: string;
  uploadId: string;
  destinationId: string;
};

export type NativeUploadOwnershipResult = {
  kind: string;
  recordingUuid?: string;
  uploadId?: string;
  destinationId?: string;
};

export type NativeFirmwareImage = {
  version: string;
  sizeUnits: number;
  crc32: number;
  url: string;
};

export type NativeFirmwareUpdateProgress = {
  phase: string;
  completedUnits: number;
  totalUnits: number;
};

export type NativeDeviceLogLine = {
  message: string;
  isBacklog: boolean;
};

export type NativeDiagnosticFault = {
  cpu_id: number;
  cpu_emu: string;
  core_emu: string;
  hsb_emu: string;
  audio_emu: string;
  wireless_emu: string;
};
export type NativeDiagnosticExecution = {
  task?: string;
  reti?: string;
  rets?: string;
  pc_trace: ReadonlyArray<string>;
};
export type NativeDiagnosticRuntime = {
  heap_free_bytes?: number;
  task_stack_remaining_bytes?: number;
};
export type NativeDiagnosticBreadcrumb = { delta_ms: number; code: string; arg0: number };
export type NativeDiagnosticReport = {
  fault: NativeDiagnosticFault;
  execution: NativeDiagnosticExecution;
  runtime?: NativeDiagnosticRuntime;
  breadcrumbs?: ReadonlyArray<NativeDiagnosticBreadcrumb>;
};
export type NativeDiagnosticEvent = {
  event_id: string;
  event_type: string;
  reason_code: string;
  uptime_ms: number;
  signature: string;
  firmware_build_id: string;
  subsystem: string;
  state_before_event: string;
  report?: NativeDiagnosticReport;
};
export type NativeDiagnosticsBatch = { schema_version: number; events: ReadonlyArray<NativeDiagnosticEvent> };

export type NativeWiFiConfigResult = {
  success: boolean;
  error?: string;
};

export type NativeWiFiStatusInfo = {
  status: string;
  signalStrength?: number;
  ssid?: string;
  lastError?: string;
};

export type NativeWiFiScanNetwork = {
  ssid: string;
  quality: number;
  isCurrent: boolean;
  isOpen: boolean;
};

export type NativeDeviceWiFiScanResult = {
  networks: ReadonlyArray<NativeWiFiScanNetwork>;
  currentSsid?: string;
};

export type NativeClientContext = {
  schemaVersion: number;
  sessionId: string;
  sequence: number;
  platform: string;
  sdkPackage: string;
  sdkVersion: string;
};

export interface Spec extends TurboModule {
  nextClientPresence: (deviceId: string) => Promise<NativeClientContext | null>;
  readonly onDeviceDiscovered: EventEmitter<NativeDiscoveredDevice>;
  readonly onDeviceDisconnected: EventEmitter<NativeDeviceDisconnection>;
  readonly onDeviceStatusUpdated: EventEmitter<NativeDeviceStatus>;
  readonly onRecordingStateUpdated: EventEmitter<NativeRecordingState>;
  readonly onProvisioningMaterialRequested: EventEmitter<NativeProvisioningMaterialRequest>;
  readonly onFactoryResetGrantRequested: EventEmitter<NativeFactoryResetGrantRequest>;
  readonly onFactoryResetResultPersistenceRequested: EventEmitter<NativeFactoryResetPersistenceRequest>;
  readonly onRecordingTransferProgress: EventEmitter<NativeRecordingTransferProgress>;
  readonly onEncryptedUploadV2ProfileRequested: EventEmitter<NativeEncryptedUploadV2ProfileRequest>;
  readonly onEncryptedUploadV2Progress: EventEmitter<NativeEncryptedUploadV2Progress>;
  readonly onRecordingUploadProgress: EventEmitter<NativeRecordingUploadProgress>;
  readonly onStreamingProgress: EventEmitter<NativeStreamingProgress>;
  readonly onStreamingChunkDestinationRequested: EventEmitter<NativeStreamingChunkDestinationRequest>;
  readonly onStreamingFinalizeRequested: EventEmitter<NativeStreamingFinalizeRequest>;
  readonly onUploadOwnershipProgress: EventEmitter<NativeRecordingTransferProgress>;
  readonly onFirmwareUpdateProgress: EventEmitter<NativeFirmwareUpdateProgress>;
  readonly onDeviceLog: EventEmitter<NativeDeviceLogLine>;
  readonly onWiFiStatusUpdated: EventEmitter<NativeWiFiStatusInfo>;
  configure: (configuration: NativeConfiguration) => Promise<void>;
  connectSelected: (
    device: NativeDiscoveredDevice
  ) => Promise<NativeConnectedDevice>;
  destroy: () => Promise<void>;
  deprovision: (
    device: NativeConnectedDevice,
    grantBlob: string
  ) => Promise<NativeDeprovisionResult>;
  disconnect: () => Promise<void>;
  isProvisioned: (device: NativeConnectedDevice) => Promise<boolean>;
  readPublicKey: (device: NativeConnectedDevice) => Promise<string | null>;
  readAuthNonce: (device: NativeConnectedDevice) => Promise<string | null>;
  setApiEndpoint: (
    device: NativeConnectedDevice,
    environment: string
  ) => Promise<void>;
  deliverCertificate: (
    device: NativeConnectedDevice,
    certificatePem: string,
    privateKeyPem: string
  ) => Promise<void>;
  deliverBackendPublicKey: (
    device: NativeConnectedDevice,
    publicKeyHex: string
  ) => Promise<void>;
  writeGrant: (
    device: NativeConnectedDevice,
    grantBlob: string
  ) => Promise<void>;
  syncTime: (device: NativeConnectedDevice) => Promise<void>;
  requestStartRecording: (
    device: NativeConnectedDevice,
    grantBlob: string
  ) => Promise<NativeRecordingControlResult>;
  requestStopRecording: (
    device: NativeConnectedDevice,
    grantBlob: string
  ) => Promise<NativeRecordingControlResult>;
  readRecordingState: (
    device: NativeConnectedDevice
  ) => Promise<NativeRecordingState>;
  startRecordingStateUpdates: (
    device: NativeConnectedDevice
  ) => Promise<void>;
  stopRecordingStateUpdates: () => Promise<void>;
  configureWiFi: (
    device: NativeConnectedDevice,
    ssid: string,
    password: string,
    grantBlob: string
  ) => Promise<NativeWiFiConfigResult>;
  disconnectWiFi: (
    device: NativeConnectedDevice
  ) => Promise<NativeWiFiConfigResult>;
  factoryReset: (
    device: NativeConnectedDevice,
    commandId: string,
    bindingGeneration: number,
    requiresApplicationPersistence: boolean
  ) => Promise<NativeFactoryResetCompletion>;
  getCapabilities: () => Promise<NativeCapabilities>;
  getState: () => Promise<string>;
  listRecordings: (
    device: NativeConnectedDevice
  ) => Promise<ReadonlyArray<NativeDeviceRecording>>;
  observeUploadOwnership: (
    device: NativeConnectedDevice,
    request: NativeUploadOwnershipRequest
  ) => Promise<NativeUploadOwnershipResult>;
  reconnect: (
    serialNumber: string,
    options: NativeReconnectOptions
  ) => Promise<NativeConnectedDevice>;
  provision: (device: NativeConnectedDevice) => Promise<void>;
  rejectApplicationMaterial: (
    requestId: string,
    message: string
  ) => Promise<void>;
  resolveProvisioningMaterial: (
    requestId: string,
    material: NativeProvisioningMaterial
  ) => Promise<void>;
  resolveFactoryResetGrant: (
    requestId: string,
    grantBlob: string
  ) => Promise<void>;
  resolveFactoryResetResultPersistence: (requestId: string) => Promise<void>;
  resumePendingFactoryReset: (
    device: NativeConnectedDevice,
    currentBindingGeneration: number,
    requiresApplicationPersistence: boolean
  ) => Promise<NativeFactoryResetCompletion | null>;
  readConnectionSettings: (
    device: NativeConnectedDevice
  ) => Promise<NativeDeviceConnectionSettings>;
  startScan: (timeoutMs: number, allowDuplicates: boolean) => Promise<void>;
  readStatus: () => Promise<NativeDeviceStatus>;
  readWiFiStatus: (
    device: NativeConnectedDevice
  ) => Promise<NativeWiFiStatusInfo>;
  scanWiFiNetworks: (
    device: NativeConnectedDevice
  ) => Promise<NativeDeviceWiFiScanResult>;
  startStatusUpdates: () => Promise<void>;
  startWiFiStatusUpdates: (device: NativeConnectedDevice) => Promise<void>;
  startDeviceLogs: (device: NativeConnectedDevice) => Promise<void>;
  stopDeviceLogs: () => Promise<void>;
  readDiagnosticEvents: (device: NativeConnectedDevice) => Promise<NativeDiagnosticsBatch>;
  acknowledgeDiagnosticEvents: (device: NativeConnectedDevice, acceptedEventIds: ReadonlyArray<string>) => Promise<void>;
  stopStatusUpdates: () => Promise<void>;
  stopWiFiStatusUpdates: () => Promise<void>;
  stopScan: () => Promise<void>;
  syncRecording: (
    device: NativeConnectedDevice,
    recording: NativeDeviceRecording,
    sinkId: string
  ) => Promise<NativeRecordingTransferResult>;
  syncEncryptedRecordingV2: (
    device: NativeConnectedDevice,
    recording: NativeEncryptedUploadV2Recording,
    operationId: string
  ) => Promise<void>;
  listPendingRecordings: (device: NativeConnectedDevice) => Promise<ReadonlyArray<NativePendingRecording>>;
  cancelEncryptedRecordingV2: (operationId: string) => Promise<void>;
  releaseEncryptedUploadV2Material: (materialRegistrationId: string) => Promise<void>;
  resolveEncryptedUploadV2Profile: (
    requestId: string,
    decision: NativeEncryptedUploadV2ProfileDecision
  ) => Promise<void>;
  rejectEncryptedUploadV2Profile: (
    requestId: string,
    errorCode: string
  ) => Promise<void>;
  confirmRecording: (
    device: NativeConnectedDevice,
    recordingUuid: string
  ) => Promise<void>;
  uploadRecordingFile: (request: NativeRecordingUploadRequest) => Promise<void>;
  cancelRecordingUpload: (taskId: string) => Promise<void>;
  releaseRecordingFile: (taskId: string, localPath: string) => Promise<void>;
  loadCompatibilityUploadQueue: () => Promise<string>;
  saveCompatibilityUploadQueue: (serializedTasks: string) => Promise<void>;
  stopAllRecordingOperations: () => Promise<void>;
  startStreaming: (
    device: NativeConnectedDevice,
    request: NativeStreamingStartRequest
  ) => Promise<NativeStreamingResult>;
  abortStreaming: (sessionId: string) => Promise<void>;
  resolveStreamingChunkDestination: (
    requestId: string,
    destination: NativeStreamingUploadDestination
  ) => Promise<void>;
  rejectStreamingChunkDestination: (
    requestId: string,
    message: string
  ) => Promise<void>;
  resolveStreamingFinalize: (requestId: string) => Promise<void>;
  rejectStreamingFinalize: (
    requestId: string,
    message: string
  ) => Promise<void>;
  updateFirmware: (
    device: NativeConnectedDevice,
    image: NativeFirmwareImage
  ) => Promise<void>;
  cancelFirmwareUpdate: () => Promise<void>;
  writeConnectionSettings: (
    device: NativeConnectedDevice,
    settings: NativeDeviceConnectionSettings
  ) => Promise<void>;
}

export default TurboModuleRegistry.get<Spec>('BotaDeviceSDK');
