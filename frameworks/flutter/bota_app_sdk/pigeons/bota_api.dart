import 'package:pigeon/pigeon.dart';

const String botaBridgeIdPattern = r'^[0-9a-f]{32}$';

enum BotaConnectionStateMessage {
  disconnected,
  connecting,
  bonding,
  discovering,
  connected,
  disconnecting,
}

enum BotaUploadOwnershipResultKindMessage {
  deviceUploadCompleted,
  deviceUploadPreserved,
  bluetoothFallback,
}

class BotaDeviceTypeMessage {
  BotaDeviceTypeMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaPairingStateMessage {
  BotaPairingStateMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaDeviceStateValueMessage {
  BotaDeviceStateValueMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaLteStateMessage {
  BotaLteStateMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaWifiRadioStateMessage {
  BotaWifiRadioStateMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaConnectionTypeMessage {
  BotaConnectionTypeMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaAudioCodecMessage {
  BotaAudioCodecMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaRecordingInitiatorMessage {
  BotaRecordingInitiatorMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaFirmwarePhaseMessage {
  BotaFirmwarePhaseMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaWifiConfigResultMessage {
  BotaWifiConfigResultMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaWifiStateMessage {
  BotaWifiStateMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaProvisioningFailureMessage {
  BotaProvisioningFailureMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaErrorCodeMessage {
  BotaErrorCodeMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaOperationMessage {
  BotaOperationMessage({required this.name, this.rawValue});
  String name;
  int? rawValue;
}

class BotaConfigurationMessage {
  BotaConfigurationMessage({
    required this.applicationSupportNamespace,
    required this.hasProvisioningMaterialCallback,
    required this.hasFactoryResetGrantCallback,
    required this.hasFactoryResetResultCallback,
    required this.hasFirmwareCallback,
  });

  String applicationSupportNamespace;
  bool hasProvisioningMaterialCallback;
  bool hasFactoryResetGrantCallback;
  bool hasFactoryResetResultCallback;
  bool hasFirmwareCallback;
}

class BotaDeviceReferenceMessage {
  BotaDeviceReferenceMessage({required this.id});

  String id;
}

class BotaDiscoveredDeviceMessage {
  BotaDiscoveredDeviceMessage({
    required this.id,
    this.name,
    this.deviceType,
    this.firmwareVersion,
    this.macAddress,
    this.pairingState,
    required this.rssi,
    required this.discoveredAtMillis,
  });

  String id;
  String? name;
  BotaDeviceTypeMessage? deviceType;
  String? firmwareVersion;
  String? macAddress;
  BotaPairingStateMessage? pairingState;
  int rssi;
  int discoveredAtMillis;
}

class BotaConnectedDeviceMessage {
  BotaConnectedDeviceMessage({
    required this.id,
    required this.serialNumber,
    required this.deviceType,
    required this.firmwareVersion,
    this.hardwareRevision,
    required this.isProvisioned,
    required this.connectionState,
    required this.mtu,
  });

  String id;
  String serialNumber;
  BotaDeviceTypeMessage deviceType;
  String firmwareVersion;
  String? hardwareRevision;
  bool isProvisioned;
  BotaConnectionStateMessage connectionState;
  int mtu;
}

class BotaReconnectHintMessage {
  BotaReconnectHintMessage({
    this.storedPeripheralId,
    this.advertisedAddress,
    this.storedName,
    required this.scanTimeoutMillis,
    required this.connectionTimeoutMillis,
  });

  String? storedPeripheralId;
  String? advertisedAddress;
  String? storedName;
  int scanTimeoutMillis;
  int connectionTimeoutMillis;
}

class BotaDeviceFlagsMessage {
  BotaDeviceFlagsMessage({
    required this.charging,
    required this.lowBattery,
    required this.storageFull,
    required this.wifiConnected,
    required this.lteConnected,
    required this.syncActive,
  });

  bool charging;
  bool lowBattery;
  bool storageFull;
  bool wifiConnected;
  bool lteConnected;
  bool syncActive;
}

class BotaModemInfoMessage {
  BotaModemInfoMessage({
    this.imei,
    this.iccid,
    this.operatorName,
    this.rat,
    this.band,
    this.apn,
    this.simStatus,
    this.csq,
    this.ipAddress,
    this.modemVoltage,
    this.modemFirmware,
    this.roaming,
  });

  String? imei;
  String? iccid;
  String? operatorName;
  String? rat;
  String? band;
  String? apn;
  String? simStatus;
  int? csq;
  String? ipAddress;
  int? modemVoltage;
  String? modemFirmware;
  bool? roaming;
}

class BotaDeviceStatusMessage {
  BotaDeviceStatusMessage({
    required this.batteryLevel,
    this.batteryMillivolts,
    required this.storageTotalMegabytes,
    required this.storageUsedMegabytes,
    required this.state,
    required this.pendingRecordings,
    this.lastTimeSyncAtMillis,
    required this.signalStrength,
    required this.flags,
    required this.timestamp,
    required this.lteState,
    this.lteSignalQuality,
    this.wifiState,
    this.modemInfo,
  });

  int batteryLevel;
  int? batteryMillivolts;
  int storageTotalMegabytes;
  int storageUsedMegabytes;
  BotaDeviceStateValueMessage state;
  int pendingRecordings;
  int? lastTimeSyncAtMillis;
  int signalStrength;
  BotaDeviceFlagsMessage flags;
  int timestamp;
  BotaLteStateMessage lteState;
  int? lteSignalQuality;
  BotaWifiRadioStateMessage? wifiState;
  BotaModemInfoMessage? modemInfo;
}

class BotaEnabledConnectionsMessage {
  BotaEnabledConnectionsMessage({required this.wifi, required this.cellular});

  bool wifi;
  bool cellular;
}

class BotaPowerManagementMessage {
  BotaPowerManagementMessage({
    required this.wifiIdleTimeoutMillis,
    required this.cellularIdleTimeoutMillis,
  });

  int wifiIdleTimeoutMillis;
  int cellularIdleTimeoutMillis;
}

class BotaConnectionSettingsMessage {
  BotaConnectionSettingsMessage({
    required this.enabledConnections,
    required this.heartbeatEnabledConnections,
    required this.heartbeatUnknownMask,
    required this.uploadNetworkPreference,
    required this.powerManagement,
    required this.streamingEnabled,
    required this.streamingFlushIntervalMillis,
  });

  BotaEnabledConnectionsMessage enabledConnections;
  BotaEnabledConnectionsMessage heartbeatEnabledConnections;
  int heartbeatUnknownMask;
  List<BotaConnectionTypeMessage> uploadNetworkPreference;
  BotaPowerManagementMessage powerManagement;
  bool streamingEnabled;
  int streamingFlushIntervalMillis;
}

class BotaDeviceRecordingMessage {
  BotaDeviceRecordingMessage({
    required this.recordingId,
    required this.startedAtMillis,
    required this.durationMillis,
    required this.fileSizeBytes,
    required this.codec,
    required this.isEncrypted,
  });

  String recordingId;
  int startedAtMillis;
  int durationMillis;
  int fileSizeBytes;
  BotaAudioCodecMessage codec;
  bool isEncrypted;
}

class BotaRecordingStateMessage {
  BotaRecordingStateMessage({
    required this.active,
    this.recordingId,
    required this.initiatedBy,
  });

  bool active;
  String? recordingId;
  BotaRecordingInitiatorMessage initiatedBy;
}

class BotaRecordingTransferProgressMessage {
  BotaRecordingTransferProgressMessage({
    required this.completedBytes,
    required this.totalBytes,
  });

  int completedBytes;
  int totalBytes;
}

class BotaRecordingTransferMetadataMessage {
  BotaRecordingTransferMetadataMessage({
    required this.isE2EEncrypted,
    this.contentSha256Hex,
  });

  bool isE2EEncrypted;
  String? contentSha256Hex;
}

class BotaUploadOwnershipResultMessage {
  BotaUploadOwnershipResultMessage({
    required this.kind,
    this.recordingId,
    this.uploadId,
    this.destinationId,
  });

  BotaUploadOwnershipResultKindMessage kind;
  String? recordingId;
  String? uploadId;
  String? destinationId;
}

class BotaFirmwareImageMessage {
  BotaFirmwareImageMessage({
    required this.sourceId,
    required this.version,
    required this.sizeBytes,
    required this.crc32,
  });

  String sourceId;
  String version;
  int sizeBytes;
  int crc32;
}

class BotaFirmwareProgressMessage {
  BotaFirmwareProgressMessage({
    required this.phase,
    required this.completedBytes,
    required this.totalBytes,
  });

  BotaFirmwarePhaseMessage phase;
  int completedBytes;
  int totalBytes;
}

class BotaDeviceLogLineMessage {
  BotaDeviceLogLineMessage({required this.message, required this.isBacklog});

  String message;
  bool isBacklog;
}

class BotaWifiCredentialsMessage {
  BotaWifiCredentialsMessage({required this.ssid, required this.password});

  String ssid;
  String password;
}

class BotaWifiStatusMessage {
  BotaWifiStatusMessage({
    required this.state,
    this.signalStrength,
    this.ssid,
    this.lastError,
  });

  BotaWifiStateMessage state;
  int? signalStrength;
  String? ssid;
  String? lastError;
}

class BotaWifiNetworkMessage {
  BotaWifiNetworkMessage({
    required this.ssid,
    required this.quality,
    required this.isCurrent,
    required this.isOpen,
  });

  String ssid;
  int quality;
  bool isCurrent;
  bool isOpen;
}

class BotaWifiScanResultMessage {
  BotaWifiScanResultMessage({required this.networks, this.currentSsid});

  List<BotaWifiNetworkMessage> networks;
  String? currentSsid;
}

class BotaDeprovisionResultMessage {
  BotaDeprovisionResultMessage({required this.success, this.error});

  bool success;
  BotaProvisioningFailureMessage? error;
}

class BotaFactoryResetCommandMessage {
  BotaFactoryResetCommandMessage({
    required this.commandId,
    required this.bindingGeneration,
  });

  String commandId;
  int bindingGeneration;
}

class BotaFactoryResetCompletionMessage {
  BotaFactoryResetCompletionMessage({
    required this.commandId,
    required this.bindingGeneration,
  });

  String commandId;
  int bindingGeneration;
}

class BotaErrorMessage {
  BotaErrorMessage({
    required this.code,
    required this.operation,
    required this.retryable,
    this.protocolStatus,
    required this.detail,
  });

  BotaErrorCodeMessage code;
  BotaOperationMessage operation;
  bool retryable;
  int? protocolStatus;
  String detail;
}

sealed class BotaMaterialRequestMessage {}

class BotaProvisioningMaterialRequestMessage
    extends BotaMaterialRequestMessage {
  BotaProvisioningMaterialRequestMessage({
    required this.requestId,
    required this.serialNumber,
    required this.nonce,
    required this.devicePublicKey,
  });

  String requestId;
  String serialNumber;
  Uint8List nonce;
  Uint8List devicePublicKey;
}

class BotaFactoryResetGrantRequestMessage extends BotaMaterialRequestMessage {
  BotaFactoryResetGrantRequestMessage({
    required this.requestId,
    required this.serialNumber,
    required this.nonce,
    required this.commandId,
    required this.bindingGeneration,
  });

  String requestId;
  String serialNumber;
  Uint8List nonce;
  String commandId;
  int bindingGeneration;
}

sealed class BotaMaterialResponseMessage {}

class BotaProvisioningMaterialResponseMessage
    extends BotaMaterialResponseMessage {
  BotaProvisioningMaterialResponseMessage({
    required this.requestId,
    required this.apiEndpoint,
    required this.deviceToken,
    required this.mtu,
    this.credentialEnvelope,
  });

  String requestId;
  Uint8List apiEndpoint;
  Uint8List deviceToken;
  int mtu;
  Uint8List? credentialEnvelope;
}

class BotaFactoryResetGrantResponseMessage extends BotaMaterialResponseMessage {
  BotaFactoryResetGrantResponseMessage({
    required this.requestId,
    required this.encodedGrant,
  });

  String requestId;
  Uint8List encodedGrant;
}

class BotaFirmwareRequestMessage {
  BotaFirmwareRequestMessage({
    required this.requestId,
    required this.sourceId,
    required this.version,
    required this.sizeBytes,
    required this.crc32,
  });

  String requestId;
  String sourceId;
  String version;
  int sizeBytes;
  int crc32;
}

class BotaFirmwareSourceMessage {
  BotaFirmwareSourceMessage({
    required this.requestId,
    required this.url,
    required this.headers,
  });

  String requestId;
  String url;
  Map<String, String> headers;
}

class BotaFactoryResetResultRequestMessage {
  BotaFactoryResetResultRequestMessage({
    required this.requestId,
    required this.commandId,
    required this.bindingGeneration,
    required this.localRecordingsDeleted,
  });

  String requestId;
  String commandId;
  int bindingGeneration;
  int localRecordingsDeleted;
}

class BotaFactoryResetResultAcknowledgementMessage {
  BotaFactoryResetResultAcknowledgementMessage({required this.requestId});

  String requestId;
}

sealed class BotaSubscriptionRequestMessage {}

class BotaScanSubscriptionMessage extends BotaSubscriptionRequestMessage {
  BotaScanSubscriptionMessage({
    required this.timeoutMillis,
    required this.allowDuplicates,
  });

  int timeoutMillis;
  bool allowDuplicates;
}

class BotaConnectionSubscriptionMessage extends BotaSubscriptionRequestMessage {
  BotaConnectionSubscriptionMessage();
}

class BotaDeviceStatusSubscriptionMessage
    extends BotaSubscriptionRequestMessage {
  BotaDeviceStatusSubscriptionMessage();
}

class BotaRecordingStateSubscriptionMessage
    extends BotaSubscriptionRequestMessage {
  BotaRecordingStateSubscriptionMessage({required this.device});

  BotaDeviceReferenceMessage device;
}

class BotaRecordingSyncSubscriptionMessage
    extends BotaSubscriptionRequestMessage {
  BotaRecordingSyncSubscriptionMessage({
    required this.device,
    required this.recording,
    required this.sinkId,
    required this.confirmOnCompletion,
  });

  BotaDeviceReferenceMessage device;
  BotaDeviceRecordingMessage recording;
  String sinkId;
  bool confirmOnCompletion;
}

class BotaUploadOwnershipSubscriptionMessage
    extends BotaSubscriptionRequestMessage {
  BotaUploadOwnershipSubscriptionMessage({
    required this.device,
    required this.recordingId,
    required this.uploadId,
    required this.destinationId,
  });

  BotaDeviceReferenceMessage device;
  String recordingId;
  String uploadId;
  String destinationId;
}

class BotaFirmwareUpdateSubscriptionMessage
    extends BotaSubscriptionRequestMessage {
  BotaFirmwareUpdateSubscriptionMessage({
    required this.device,
    required this.image,
    this.sha256,
  });

  BotaDeviceReferenceMessage device;
  BotaFirmwareImageMessage image;
  String? sha256;
}

class BotaLogSubscriptionMessage extends BotaSubscriptionRequestMessage {
  BotaLogSubscriptionMessage({required this.device});

  BotaDeviceReferenceMessage device;
}

class BotaWifiStatusSubscriptionMessage extends BotaSubscriptionRequestMessage {
  BotaWifiStatusSubscriptionMessage({required this.device});

  BotaDeviceReferenceMessage device;
}

sealed class BotaEventPayloadMessage {}

class BotaDiscoveredDeviceEventMessage extends BotaEventPayloadMessage {
  BotaDiscoveredDeviceEventMessage({required this.device});

  BotaDiscoveredDeviceMessage device;
}

class BotaConnectionEventMessage extends BotaEventPayloadMessage {
  BotaConnectionEventMessage({this.device});

  BotaConnectedDeviceMessage? device;
}

class BotaDeviceStatusEventMessage extends BotaEventPayloadMessage {
  BotaDeviceStatusEventMessage({required this.status});

  BotaDeviceStatusMessage status;
}

class BotaRecordingStateEventMessage extends BotaEventPayloadMessage {
  BotaRecordingStateEventMessage({required this.state});

  BotaRecordingStateMessage state;
}

class BotaRecordingSyncProgressEventMessage extends BotaEventPayloadMessage {
  BotaRecordingSyncProgressEventMessage({required this.progress});

  BotaRecordingTransferProgressMessage progress;
}

class BotaRecordingSyncCompletedEventMessage extends BotaEventPayloadMessage {
  BotaRecordingSyncCompletedEventMessage({required this.localPath});

  String localPath;
}

class BotaUploadOwnershipProgressEventMessage extends BotaEventPayloadMessage {
  BotaUploadOwnershipProgressEventMessage({required this.progress});

  BotaRecordingTransferProgressMessage progress;
}

class BotaUploadOwnershipResolvedEventMessage extends BotaEventPayloadMessage {
  BotaUploadOwnershipResolvedEventMessage({required this.result});

  BotaUploadOwnershipResultMessage result;
}

class BotaFirmwareProgressEventMessage extends BotaEventPayloadMessage {
  BotaFirmwareProgressEventMessage({required this.progress});

  BotaFirmwareProgressMessage progress;
}

class BotaDeviceLogEventMessage extends BotaEventPayloadMessage {
  BotaDeviceLogEventMessage({required this.line});

  BotaDeviceLogLineMessage line;
}

class BotaWifiStatusEventMessage extends BotaEventPayloadMessage {
  BotaWifiStatusEventMessage({required this.status});

  BotaWifiStatusMessage status;
}

class BotaSubscriptionErrorEventMessage extends BotaEventPayloadMessage {
  BotaSubscriptionErrorEventMessage({required this.error});

  BotaErrorMessage error;
}

class BotaSubscriptionCompleteEventMessage extends BotaEventPayloadMessage {
  BotaSubscriptionCompleteEventMessage();
}

class BotaEventMessage {
  BotaEventMessage({required this.subscriptionId, required this.payload});

  String subscriptionId;
  BotaEventPayloadMessage payload;
}

class BotaClientContextMessage {
  BotaClientContextMessage({
    required this.schemaVersion,
    required this.sessionId,
    required this.sequence,
    required this.platform,
    required this.sdkPackage,
    required this.sdkVersion,
  });
  int schemaVersion;
  String sessionId;
  int sequence;
  String platform;
  String sdkPackage;
  String sdkVersion;
}

class BotaCountryConfigurationDocumentMessage {
  BotaCountryConfigurationDocumentMessage({
    required this.format,
    required this.encoding,
    required this.data,
  });

  String format;
  String encoding;
  String data;
}

class BotaCountryConfigurationDeliveryMessage {
  BotaCountryConfigurationDeliveryMessage({
    required this.protocolVersion,
    required this.bindingGeneration,
    required this.countryAlpha2,
    required this.countryRevision,
    required this.expectedFirmwareVersion,
    required this.document,
  });

  int protocolVersion;
  int bindingGeneration;
  String countryAlpha2;
  String countryRevision;
  String expectedFirmwareVersion;
  BotaCountryConfigurationDocumentMessage document;
}

class BotaCountryConfigurationResultMessage {
  BotaCountryConfigurationResultMessage({
    required this.result,
    required this.bindingGeneration,
    required this.countryAlpha2,
    required this.countryRevision,
  });

  int result;
  int bindingGeneration;
  String countryAlpha2;
  String countryRevision;
}

class BotaWifiConfigGrantMessage {
  BotaWifiConfigGrantMessage({
    required this.format,
    required this.grantBlob,
    required this.keyBase64,
    required this.requestId,
    required this.authNonce,
    required this.action,
    required this.serialNumber,
    required this.bindingGeneration,
    required this.expiresAt,
  });

  String format;
  String grantBlob;
  String keyBase64;
  String requestId;
  String authNonce;
  String action;
  String serialNumber;
  int bindingGeneration;
  String expiresAt;
}

class BotaRecordingActivityMessage {
  BotaRecordingActivityMessage({
    required this.state,
    this.recordingUuid,
    this.mediaDurationMs,
    required this.pauseSupported,
  });
  String state;
  String? recordingUuid;
  int? mediaDurationMs;
  bool pauseSupported;
}

class BotaRecordingControlResultMessage {
  BotaRecordingControlResultMessage({required this.success, this.error});
  bool success;
  String? error;
}

class BotaSavedWifiCapabilitiesMessage {
  BotaSavedWifiCapabilitiesMessage({
    required this.list,
    required this.forget,
    required this.maxForgetSsidBytes,
  });
  bool list;
  bool forget;
  int maxForgetSsidBytes;
}

class BotaSavedWifiNetworkMessage {
  BotaSavedWifiNetworkMessage({
    required this.reference,
    required this.source,
    required this.isCurrent,
    required this.canForget,
    required this.ssid,
  });
  int reference;
  String source;
  bool isCurrent;
  bool canForget;
  String ssid;
}

class BotaSavedWifiListMessage {
  BotaSavedWifiListMessage({required this.snapshotId, required this.networks});
  String snapshotId;
  List<BotaSavedWifiNetworkMessage> networks;
}

class BotaEncryptedUploadV2RecordingMessage {
  BotaEncryptedUploadV2RecordingMessage({
    required this.uuid,
    required this.generation,
    required this.ciphertextLength,
    required this.ciphertextSha256,
    required this.startedAtMs,
    required this.durationMs,
    required this.plaintextLength,
    required this.storageFormat,
    required this.markersRequired,
  });
  String uuid;
  int generation;
  int ciphertextLength;
  String ciphertextSha256;
  int startedAtMs;
  int durationMs;
  int plaintextLength;
  int storageFormat;
  bool markersRequired;
}

class BotaDeviceDiagnosticFaultMessage {
  BotaDeviceDiagnosticFaultMessage({
    required this.cpuId,
    required this.cpuEmu,
    required this.coreEmu,
    required this.hsbEmu,
    required this.audioEmu,
    required this.wirelessEmu,
  });
  int cpuId;
  String cpuEmu;
  String coreEmu;
  String hsbEmu;
  String audioEmu;
  String wirelessEmu;
}

class BotaDeviceDiagnosticExecutionMessage {
  BotaDeviceDiagnosticExecutionMessage({
    this.task,
    this.reti,
    this.rets,
    required this.pcTrace,
  });
  String? task;
  String? reti;
  String? rets;
  List<String> pcTrace;
}

class BotaDeviceDiagnosticRuntimeMessage {
  BotaDeviceDiagnosticRuntimeMessage({
    this.heapFreeBytes,
    this.taskStackRemainingBytes,
  });
  int? heapFreeBytes;
  int? taskStackRemainingBytes;
}

class BotaDeviceDiagnosticBreadcrumbMessage {
  BotaDeviceDiagnosticBreadcrumbMessage({
    required this.deltaMs,
    required this.code,
    required this.arg0,
  });
  int deltaMs;
  String code;
  int arg0;
}

class BotaDeviceDiagnosticReportMessage {
  BotaDeviceDiagnosticReportMessage({
    required this.fault,
    required this.execution,
    this.runtime,
    this.breadcrumbs,
  });
  BotaDeviceDiagnosticFaultMessage fault;
  BotaDeviceDiagnosticExecutionMessage execution;
  BotaDeviceDiagnosticRuntimeMessage? runtime;
  List<BotaDeviceDiagnosticBreadcrumbMessage>? breadcrumbs;
}

class BotaDeviceDiagnosticEventMessage {
  BotaDeviceDiagnosticEventMessage({
    required this.eventId,
    required this.eventType,
    required this.reasonCode,
    required this.uptimeMs,
    required this.signature,
    required this.firmwareBuildId,
    required this.subsystem,
    required this.stateBeforeEvent,
    this.report,
  });
  String eventId;
  String eventType;
  String reasonCode;
  int uptimeMs;
  String signature;
  String firmwareBuildId;
  String subsystem;
  String stateBeforeEvent;
  BotaDeviceDiagnosticReportMessage? report;
}

class BotaDeviceDiagnosticsBatchMessage {
  BotaDeviceDiagnosticsBatchMessage({
    required this.schemaVersion,
    required this.events,
  });
  int schemaVersion;
  List<BotaDeviceDiagnosticEventMessage> events;
}

class BotaCommandGrantRequestMessage {
  BotaCommandGrantRequestMessage({
    required this.operationId,
    required this.requestId,
    required this.serialNumber,
    required this.action,
    this.recordingUuid,
    this.nonce,
    this.sha256,
  });
  String operationId;
  String requestId;
  String serialNumber;
  String action;
  String? recordingUuid;
  String? nonce;
  String? sha256;
}

class BotaCommandGrantReplyMessage {
  BotaCommandGrantReplyMessage({
    required this.requestId,
    required this.grantBlob,
  });
  String requestId;
  String grantBlob;
}

@HostApi()
abstract class BotaHostApi {
  @async
  BotaPairingStateMessage readPairingState(
    String operationId,
    BotaDeviceReferenceMessage device,
  );
  @async
  BotaRecordingActivityMessage? readRecordingActivity(
    String operationId,
    BotaDeviceReferenceMessage device,
  );
  @async
  BotaRecordingControlResultMessage requestRecordingControl(
    String operationId,
    BotaDeviceReferenceMessage device,
    String action,
    String? recordingUuid,
  );
  @async
  BotaDeprovisionResultMessage deprovisionAuthorized(
    String operationId,
    BotaDeviceReferenceMessage device,
  );
  @async
  BotaDeviceDiagnosticsBatchMessage readDiagnosticEvents(
    String operationId,
    BotaDeviceReferenceMessage device,
  );
  @async
  void acknowledgeDiagnosticEvents(
    String operationId,
    BotaDeviceReferenceMessage device,
    List<String> acceptedEventIds,
  );
  @async
  BotaSavedWifiCapabilitiesMessage wifiSetupSavedCapabilities(
    String operationId,
    String sessionId,
  );
  @async
  BotaSavedWifiListMessage wifiSetupListSaved(
    String operationId,
    String sessionId,
  );
  @async
  BotaWifiConfigResultMessage wifiSetupForget(
    String operationId,
    String sessionId,
    String snapshotId,
    int reference,
    String ssid,
  );
  @async
  List<BotaEncryptedUploadV2RecordingMessage> listEncryptedUploadV2Recordings(
    String operationId,
    BotaDeviceReferenceMessage device,
  );
  @async
  BotaDeliveryStatusMessage startLocalWifiHandover(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaEncryptedUploadV2RecordingMessage recording,
    BotaDeliveryKeyMessage delivery,
  );
  @async
  BotaDeliveryStatusMessage resumeLocalWifiDelivery(
    String operationId,
    BotaDeliveryKeyMessage delivery,
    bool wake,
  );
  @async
  BotaDeliveryStatusMessage confirmLocalWifiDelivery(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaDeliveryKeyMessage delivery,
  );
  @async
  void syncEncryptedRecordingV2(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaEncryptedUploadV2RecordingMessage recording,
    String deviceId,
    int bindingGeneration,
    String uploadOperationId,
    String transport,
  );

  @async
  void configure(String operationId, BotaConfigurationMessage configuration);

  @async
  void destroy(String operationId);

  @async
  BotaConnectedDeviceMessage connect(
    String operationId,
    BotaDiscoveredDeviceMessage device,
    String? serialNumber,
  );

  @async
  BotaConnectedDeviceMessage reconnect(
    String operationId,
    String serialNumber,
    BotaReconnectHintMessage hint,
  );

  @async
  void disconnect(String operationId);

  @async
  BotaDeviceStatusMessage readDeviceStatus(String operationId);

  @async
  BotaClientContextMessage? nextClientPresence(
    String operationId,
    String deviceId,
  );

  @async
  void cancelDeviceOperation(String operationId);

  @async
  void startRecording(
    String operationId,
    BotaDeviceReferenceMessage device,
    String grantBlob,
  );

  @async
  void stopRecording(
    String operationId,
    BotaDeviceReferenceMessage device,
    String grantBlob,
  );

  @async
  BotaRecordingStateMessage readRecordingState(
    String operationId,
    BotaDeviceReferenceMessage device,
  );

  @async
  void provision(String operationId, BotaDeviceReferenceMessage device);

  @async
  BotaConnectionSettingsMessage readConnectionSettings(
    String operationId,
    BotaDeviceReferenceMessage device,
  );

  @async
  void writeConnectionSettings(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaConnectionSettingsMessage settings,
  );

  @async
  BotaDeprovisionResultMessage deprovision(
    String operationId,
    BotaDeviceReferenceMessage device,
    String grantBlob,
  );

  @async
  void cancelProvisioningOperation(String operationId);

  @async
  BotaFactoryResetCompletionMessage factoryReset(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaFactoryResetCommandMessage command,
  );

  @async
  BotaFactoryResetCompletionMessage? resumePendingFactoryReset(
    String operationId,
    BotaDeviceReferenceMessage device,
    int currentBindingGeneration,
  );

  @async
  BotaFactoryResetCompletionMessage resumeUnjournaledFactoryReset(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaFactoryResetCommandMessage command,
  );

  @async
  void cancelFactoryResetOperation(String operationId);

  @async
  List<BotaDeviceRecordingMessage> listRecordings(
    String operationId,
    BotaDeviceReferenceMessage device,
  );

  @async
  BotaRecordingTransferMetadataMessage? takeTransferMetadata(
    String operationId,
    String sinkId,
  );

  @async
  void confirmRecording(
    String operationId,
    BotaDeviceReferenceMessage device,
    String recordingId,
  );

  @async
  void cancelRecordingOperation(String operationId);

  @async
  void cancelOtaOperation(String operationId);

  @async
  void stopLogs(String operationId);

  // The opening operation ID becomes this engine's session ID.
  @async
  void openWifiSetup(
    String operationId,
    BotaDeviceReferenceMessage device,
    String serialNumber,
    String deviceId,
    int bindingGeneration,
  );
  @async
  void wifiSetupOnBound(
    String operationId,
    String sessionId,
    String confirmationJson,
  );
  @async
  void wifiSetupOnReconnect(String operationId, String sessionId);
  @async
  void wifiSetupHandleHeartbeat(
    String operationId,
    String sessionId,
    String responseJson,
  );
  @async
  BotaWifiScanResultMessage wifiSetupScan(String operationId, String sessionId);
  @async
  BotaWifiConfigResultMessage wifiSetupConnect(
    String operationId,
    String sessionId,
    BotaWifiCredentialsMessage credentials,
  );
  @async
  BotaWifiConfigResultMessage wifiSetupConnectSaved(
    String operationId,
    String sessionId,
    String ssid,
  );
  @async
  BotaWifiConfigResultMessage wifiSetupDisconnect(
    String operationId,
    String sessionId,
  );
  @async
  BotaWifiStatusMessage wifiSetupStatus(String operationId, String sessionId);
  @async
  void closeWifiSetup(String operationId, String sessionId);

  @async
  String? readAuthNonce(String operationId, BotaDeviceReferenceMessage device);

  @async
  bool isProvisioned(String operationId, BotaDeviceReferenceMessage device);

  @async
  BotaCountryConfigurationResultMessage applyCountryConfiguration(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaCountryConfigurationDeliveryMessage delivery,
  );

  @async
  int readWifiProvisioningVersion(
    String operationId,
    BotaDeviceReferenceMessage device,
  );

  @async
  BotaWifiConfigResultMessage configureSecureWifi(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaWifiCredentialsMessage credentials,
    BotaWifiConfigGrantMessage grant,
    bool useSaved,
  );

  @async
  BotaWifiConfigResultMessage configureWifi(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaWifiCredentialsMessage credentials,
    String grantBlob,
  );

  @async
  BotaWifiConfigResultMessage disconnectWifi(
    String operationId,
    BotaDeviceReferenceMessage device,
  );

  @async
  BotaWifiStatusMessage readWifiStatus(
    String operationId,
    BotaDeviceReferenceMessage device,
  );

  @async
  BotaWifiScanResultMessage scanWifi(
    String operationId,
    BotaDeviceReferenceMessage device,
  );

  @async
  void cancelWifiOperation(String operationId);

  @async
  void startSubscription(
    String subscriptionId,
    BotaSubscriptionRequestMessage request,
  );

  @async
  void cancelSubscription(String subscriptionId);
}

@FlutterApi()
abstract class BotaFlutterApi {
  void onHandoverState(String operationId, bool active);

  @asyncCallback
  BotaCommandGrantReplyMessage requestCommandGrant(
    BotaCommandGrantRequestMessage request,
  );

  void onEvent(BotaEventMessage event);

  @asyncCallback
  BotaWifiPostResponseMessage postWifiRequest(
    BotaWifiPostRequestMessage request,
  );

  @asyncCallback
  BotaMaterialResponseMessage requestMaterial(
    BotaMaterialRequestMessage request,
  );

  @asyncCallback
  BotaFirmwareSourceMessage requestFirmware(BotaFirmwareRequestMessage request);

  @asyncCallback
  BotaFactoryResetResultAcknowledgementMessage persistFactoryResetResult(
    BotaFactoryResetResultRequestMessage request,
  );
}

class BotaWifiPostRequestMessage {
  BotaWifiPostRequestMessage({
    required this.requestId,
    required this.sessionId,
    required this.operationId,
    required this.path,
    required this.bodyJson,
  });
  String requestId;
  String sessionId;
  String operationId;
  String path;
  String bodyJson;
}

class BotaWifiPostResponseMessage {
  BotaWifiPostResponseMessage({
    required this.requestId,
    required this.responseJson,
  });
  String requestId;
  String responseJson;
}

// Native speech sessions own media, credentials and Rust policy. These channels
// carry only control values and validated presentation metadata.
class BotaSpeechSelectionMessage {
  BotaSpeechSelectionMessage({
    required this.targetLanguage,
    required this.mode,
    required this.sourceParticipantIds,
  });
  String targetLanguage;
  // Keep mode on this new DTO so adding speech does not renumber legacy codec
  // enums/types. Native adapters decode this into the existing speech enum.
  String mode;
  List<String> sourceParticipantIds;
}

class BotaSpeechTrackMessage {
  BotaSpeechTrackMessage({
    required this.mediaTrackSid,
    required this.sourceId,
    required this.sourceEpoch,
    required this.sourceParticipantId,
    required this.origin,
    this.outputId,
  });
  String mediaTrackSid;
  String sourceId;
  String sourceEpoch;
  String sourceParticipantId;
  String origin;
  String? outputId;
}

class BotaSpeechRecoveryMessage {
  BotaSpeechRecoveryMessage({required this.status, required this.hasMore});
  String status;
  bool hasMore;
}

class BotaSpeechFinishedSourceMessage {
  BotaSpeechFinishedSourceMessage({
    required this.id,
    required this.epoch,
    required this.participantId,
    required this.memberGeneration,
    required this.trackSid,
    required this.state,
    required this.finishState,
    required this.workerGeneration,
    this.sequence,
    this.samples,
  });
  String id;
  String epoch;
  String participantId;
  int memberGeneration;
  String trackSid;
  String state;
  String finishState;
  int workerGeneration;
  String? sequence;
  String? samples;
}

class BotaSpeechFinishMessage {
  BotaSpeechFinishMessage({
    required this.status,
    required this.holdPublication,
    this.trackSid,
    this.source,
  });
  String status;
  bool holdPublication;
  String? trackSid;
  BotaSpeechFinishedSourceMessage? source;
}

class BotaSpeechStateMessage {
  BotaSpeechStateMessage({
    required this.connected,
    required this.disconnect,
    required this.canCapture,
    required this.canPlay,
    required this.subscriptionRevision,
    required this.changeId,
    required this.clearGeneration,
    required this.clearPlayback,
    required this.expiresAtMs,
    required this.gap,
    required this.tracks,
    required this.recovery,
    required this.sourceFinish,
  });
  bool connected;
  bool disconnect;
  bool canCapture;
  bool canPlay;
  int subscriptionRevision;
  int changeId;
  int clearGeneration;
  bool clearPlayback;
  int expiresAtMs;
  bool gap;
  List<BotaSpeechTrackMessage> tracks;
  BotaSpeechRecoveryMessage recovery;
  BotaSpeechFinishMessage sourceFinish;
}

class BotaSpeechCaptionMessage {
  BotaSpeechCaptionMessage({
    required this.key,
    required this.origin,
    required this.isFinal,
    required this.subscriptionRevision,
    this.sequence,
    required this.sourceId,
    required this.sourceEpoch,
    required this.sourceParticipantId,
    required this.sourceMemberGeneration,
    required this.unitId,
    required this.sourceFirstSeq,
    required this.sourceLastSeq,
    required this.startMs,
    required this.endMs,
    required this.sourceLanguage,
    this.targetLanguage,
    required this.text,
  });
  String key;
  String origin;
  bool isFinal;
  int subscriptionRevision;
  String? sequence;
  String sourceId;
  String sourceEpoch;
  String sourceParticipantId;
  int sourceMemberGeneration;
  String unitId;
  String sourceFirstSeq;
  String sourceLastSeq;
  double startMs;
  double endMs;
  String sourceLanguage;
  String? targetLanguage;
  String text;
}

class BotaSpeechOriginalMessage {
  BotaSpeechOriginalMessage({
    required this.enabled,
    required this.capturing,
    required this.finished,
    required this.rtcAvailable,
    required this.status,
    required this.passages,
  });
  bool enabled;
  bool capturing;
  bool finished;
  bool rtcAvailable;
  String status;
  List<String> passages;
}

class BotaSpeechEventMessage {
  BotaSpeechEventMessage({
    required this.connectionId,
    this.state,
    this.caption,
    this.errorCode,
  });
  String connectionId;
  BotaSpeechStateMessage? state;
  BotaSpeechCaptionMessage? caption;
  String? errorCode;
}

@HostApi()
abstract class BotaSpeechHostApi {
  @async
  BotaSpeechStateMessage start(String connectionId, String sessionId);
  @async
  void setInput(String connectionId, bool enabled);
  @async
  void setListening(String connectionId, bool enabled);
  @async
  void changeSubscription(
    String connectionId,
    BotaSpeechSelectionMessage selection,
  );
  @async
  void resumeAudio(String connectionId);
  @async
  BotaSpeechRecoveryMessage recoverCaptions(String connectionId);
  @async
  BotaSpeechFinishMessage finishInput(String connectionId);
  @async
  BotaSpeechOriginalMessage originalView(String connectionId);
  @async
  void finishOriginal(String connectionId);
  @async
  void close(String connectionId);
  @async
  void destroy();
}

@FlutterApi()
abstract class BotaSpeechFlutterApi {
  @asyncCallback
  void onEvent(BotaSpeechEventMessage event);
}

/// Display metadata only. Native owners retain capture, audio, grants and sockets.
class BotaRecordingSpeechCaptionMessage {
  BotaRecordingSpeechCaptionMessage({
    required this.unitId,
    required this.sourceId,
    required this.sourceEpoch,
    required this.revision,
    required this.startSample,
    required this.endSample,
    required this.sourceLanguage,
    this.targetLanguage,
    required this.text,
    required this.isFinal,
  });
  String unitId;
  String sourceId;
  int sourceEpoch;
  int revision;
  int startSample;
  int endSample;
  String sourceLanguage;
  String? targetLanguage;
  String text;
  bool isFinal;
}

class BotaRecordingSpeechEventMessage {
  BotaRecordingSpeechEventMessage({
    required this.connectionId,
    this.caption,
    this.status,
  });
  String connectionId;
  BotaRecordingSpeechCaptionMessage? caption;
  String? status;
}

@HostApi()
abstract class BotaRecordingSpeechHostApi {
  @async
  void start(String connectionId, String activityId);
  @async
  void changeTarget(String connectionId, String language, String requestId);
  @async
  bool qualifyHeadphones(String connectionId);
  @async
  void finish(String connectionId);
  @async
  void close(String connectionId);
  @async
  void destroy();
}

@FlutterApi()
abstract class BotaRecordingSpeechFlutterApi {
  @asyncCallback
  void onEvent(BotaRecordingSpeechEventMessage event);
}

// Append wire types after existing classes to preserve legacy codec tags.
class BotaDeliveryKeyMessage {
  BotaDeliveryKeyMessage({
    required this.deviceId,
    required this.serialNumber,
    required this.bindingGeneration,
    required this.operationId,
  });
  String deviceId;
  String serialNumber;
  int bindingGeneration;
  String operationId;
}

class BotaDeliveryStatusMessage {
  BotaDeliveryStatusMessage({required this.name});
  String name;
}
