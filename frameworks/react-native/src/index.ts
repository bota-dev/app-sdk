export { MANAGED_CAPTURE_RECOVERY_VERSION } from './encryptedUploadV2Backend';
export type { EncryptedUploadV2RecoveryState, EncryptedUploadV2PendingCreate } from './encryptedUploadV2Backend';
export type { CloudCommandEnvelope } from './cloudCommandEnvelope';
export type { CountryConfigurationDelivery, CountryConfigurationResult } from './countryConfiguration';
import NativeBotaDeviceSDK from './specs/NativeBotaDeviceSDK';
export { createRecordingEditClient } from './recordingEdits';
export type { RecordingEditFile, RecordingEditSource, RecordingEditRequest, RecordingEditStatus, RecordingEditJournal, RecordingEditHost } from './recordingEdits';
import NativeBotaUploadV2Backend from './specs/NativeBotaUploadV2Backend';
import { createBotaReactNativeRuntime } from './runtime';
import { setDefaultCompatibilityClient } from './compatibility/runtime';

export {
  BotaNativeModuleError,
  createBotaDeviceSDK,
} from './client';
export type {
  BotaClientPresenceContext,
  BotaClientPresence,
  BotaAsyncEventSubscription,
  BotaDeviceSDKCapabilities,
  BotaDeviceSDKClient,
  BotaDeviceSDKConfiguration,
  BotaEncryptedUploadV2Capability,
  BotaEncryptedUploadV2Checkpoint,
  BotaEncryptedUploadV2ProfileDecision,
  BotaEncryptedUploadV2ProfileProvider,
  BotaEncryptedUploadV2Progress,
  BotaEncryptedUploadV2ProgressPhase,
  BotaEncryptedUploadV2ProviderContext,
  BotaEncryptedUploadV2Recording,
  BotaEncryptedUploadV2PendingRecording,
  BotaEncryptedUploadV2SyncOptions,
  BotaEncryptedUploadV2SecurityPolicy,
  BotaDeprovisionResult,
  BotaDeviceSDKDeviceClient,
  BotaDeviceSDKFactoryResetClient,
  BotaDeviceSDKLogClient,
  BotaDeviceSDKWiFiClient,
  BotaDeviceSDKProvisioningClient,
  BotaDeviceSDKRecordingClient,
  BotaDeviceSDKStreamingClient,
  BotaDeviceSDKState,
  BotaEventSubscription,
  BotaFactoryResetCompletion,
  BotaFactoryResetGrantProvider,
  BotaFactoryResetGrantRequest,
  BotaFactoryResetOptions,
  BotaFirmwareImage,
  BotaFirmwareUpdatePhase,
  BotaFirmwareUpdateProgress,
  BotaLogLevel,
  BotaDeviceSDKOTAClient,
  BotaProvisioningMaterial,
  BotaProvisioningMaterialProvider,
  BotaProvisioningMaterialRequest,
  BotaRecordingTransferProgress,
  BotaUploadOwnershipProgress,
  BotaUploadOwnershipRequest,
  BotaUploadOwnershipResult,
} from './client';

export { createBotaReactNativeRuntime, BOTA_RUNTIME_API_VERSION, BotaRuntimeCompatibilityError } from './runtime';
export type { BotaReactNativeAdapter, BotaReactNativeRuntime, BotaDeviceAdapter, BotaNativeOperation, BotaUploadBackendAdapter, BotaReconnectPolicy, BotaFirmwareRecoveryPolicy } from './runtime';
const defaultRuntime = createBotaReactNativeRuntime({
  apiVersion: 1, device: NativeBotaDeviceSDK, encryptedUploadBackend: NativeBotaUploadV2Backend,
});
export const BotaDeviceSDK = defaultRuntime.sdk;
export const createEncryptedUploadV2Backend = defaultRuntime.createEncryptedUploadV2Backend;
export type { EncryptedUploadV2BackendOptions, EncryptedUploadV2Backend, EncryptedUploadV2SyncTarget } from './encryptedUploadV2Backend';
export const createProtectedStreamingStatusBackend = defaultRuntime.createProtectedStreamingStatusBackend;
export type { ProtectedStreamingIdentity, ProtectedStreamingStatus, ProtectedStreamingStatusBackend,
  ProtectedStreamingStatusBackendOptions } from './protectedStreamingStatus';
setDefaultCompatibilityClient(BotaDeviceSDK);

export const BotaClient: typeof import('./BotaClient').BotaClient = defaultRuntime.client;
export type { ClientPresence, SdkClientContext } from './clientPresence';
export { readClientPresenceObservation } from './clientPresence';
export { createUploadRecoveryProvider } from './uploadRecovery';
export type { UploadRecoveryBackend } from './uploadRecovery';

export type {
  BleFactoryResetResult,
  BleFactoryResetResultPersister,
  ConnectedDevice,
  ConnectionState,
  ConnectionType,
  DeviceCapabilities,
  DeviceConnectionSettings,
  DeviceFlags,
  DeviceLogEvent,
  DeviceDiagnosticEvent,
  DeviceDiagnosticEventType,
  DeviceDiagnosticReasonCode,
  DeviceDiagnosticsBatch,
  DeviceState,
  DeviceStatus,
  DeviceType,
  DeviceWiFiScanResult,
  DiscoveredDevice,
  Environment,
  LteStatus,
  ModemInfo,
  PairingState,
  ProvisioningResult,
  ReconnectOptions,
  ScanOptions,
  StorageInfo,
  WiFiConfigGrant,
  WiFiConfigResult,
  WiFiCredentials,
  WiFiScanNetwork,
  WiFiSecurityType,
  WiFiStatus,
  WiFiStatusInfo,
  WifiStatus,
} from './models/Device';
export type {
  AudioCodec,
  DeviceRecording,
  RecordingDataStore,
  UploadRecoveryContext,
  UploadRecoveryProvider,
  StreamingSessionEvents,
  StreamingState,
  StreamingSyncOptions,
  StreamingSyncProgress,
  SyncProgress,
  SyncStage,
  TransferPacket,
  UploadInfo,
  UploadTask,
  UploadTaskStatus,
} from './models/Recording';
export type {
  BluetoothState,
  BotaClientEvents,
  BotaConfig,
  DeviceManagerEvents,
  LogLevel,
  RecordingManagerEvents,
  SdkState,
  SdkStatus,
} from './models/Status';
export type {
  CachedDeviceState,
  DeviceStateCacheEvents,
  DeviceStatePatch,
} from './cache/DeviceStateCache';
export type { DeviceUploadHandoffOutcome, DeviceUploadHandoffProgress } from './managers/RecordingManager';
export type {
  FirmwareDownloadProgressCallback,
  FirmwareInfo,
  OtaProgress,
  OtaStage,
  RecordingManagerOptions,
  UploadInfoProvider,
} from './managers/types';

export { DeviceLogDecoder } from './ble/deviceLogs';
export { DeviceDiagnosticsDecoder, diagnosticEventIdCommand } from './ble/deviceDiagnostics';
export { DeviceManager } from './managers/DeviceManager';
export { OTAManager } from './managers/OTAManager';
export { RecordingManager } from './managers/RecordingManager';
export { UPLOAD_RECOVERY_VERSION, RECORDING_TRANSFER_RETRY_VERSION } from './uploadRecovery';
export { StreamingSession } from './managers/StreamingSession';
export {
  BotaError,
  BluetoothError,
  DeviceError,
  ProvisioningError,
  SdkError,
  TransferError,
  UploadError,
  isBotaError,
} from './utils/errors';
export type { LogHandler, SdkLogEntry, SdkLogLevel } from './utils/logger';
export { deriveSyncStatus } from './sync/syncStatus';
export type {
  SyncChannel,
  SyncKind,
  SyncStatus,
  SyncStatusInputs,
} from './sync/syncStatus';


export type { FindDeviceCapabilities, FindDeviceStatus, FindDeviceRequest, FindBindingProvider } from './findDevice';

export { default as nativeLocalWifiTransport } from './specs/NativeBotaLocalWifiTransport';

export type { RecordingActivity, RecordingActivityListener, RecordingActivitySubscription, RecordingTransitionResult } from './recordingActivity';
