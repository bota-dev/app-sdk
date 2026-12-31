import 'dart:async';

import 'package:bota_app_sdk/bota_app_sdk.dart';
import 'package:bota_app_sdk/src/generated/bota_api.g.dart';

final class HostCall {
  const HostCall(this.method, this.id, [this.value]);

  final String method;
  final String id;
  final Object? value;
}

final class InMemoryBotaHostApi extends BotaHostApi {
  Completer<void>? wifiRefresh;
  Completer<BotaCountryConfigurationResultMessage>? countryResult;
  Future<void> Function(String, String, String)? savedGrant;
  Future<void> Function(String operationId, String action, String? uuid)?
  command;
  @override
  Future<BotaPairingStateMessage> readPairingState(
    String op,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('readPairingState', op, device.id);
    return BotaPairingStateMessage(name: 'paired');
  }

  @override
  Future<BotaRecordingActivityMessage?> readRecordingActivity(
    String op,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('readRecordingActivity', op, device.id);
    return BotaRecordingActivityMessage(
      state: 'paused',
      recordingUuid: 'recording',
      pauseSupported: true,
    );
  }

  @override
  Future<BotaRecordingControlResultMessage> requestRecordingControl(
    String op,
    BotaDeviceReferenceMessage device,
    String action,
    String? uuid,
  ) async {
    _record('requestRecordingControl', op, action);
    await command!(op, action, uuid);
    return BotaRecordingControlResultMessage(success: true);
  }

  @override
  Future<BotaDeprovisionResultMessage> deprovisionAuthorized(
    String op,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('deprovisionAuthorized', op, device.id);
    await command!(op, 'deprovision', null);
    return BotaDeprovisionResultMessage(success: true);
  }

  @override
  Future<BotaDeviceDiagnosticsBatchMessage> readDiagnosticEvents(
    String op,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('readDiagnosticEvents', op, device.id);
    return BotaDeviceDiagnosticsBatchMessage(
      schemaVersion: 1,
      events: [
        BotaDeviceDiagnosticEventMessage(
          eventId: 'event',
          eventType: 'type',
          reasonCode: 'reason',
          uptimeMs: 42,
          signature: 'signature',
          firmwareBuildId: 'build',
          subsystem: 'system',
          stateBeforeEvent: 'idle',
        ),
      ],
    );
  }

  @override
  Future<void> acknowledgeDiagnosticEvents(
    String op,
    BotaDeviceReferenceMessage device,
    List<String> ids,
  ) async {
    _record('acknowledgeDiagnosticEvents', op, ids);
  }

  @override
  Future<BotaSavedWifiCapabilitiesMessage> wifiSetupSavedCapabilities(
    String op,
    String session,
  ) async {
    _record('wifiSetupSavedCapabilities', op, session);
    return BotaSavedWifiCapabilitiesMessage(
      list: true,
      forget: true,
      maxForgetSsidBytes: 32,
    );
  }

  @override
  Future<BotaSavedWifiListMessage> wifiSetupListSaved(
    String op,
    String session,
  ) async {
    _record('wifiSetupListSaved', op, session);
    await savedGrant?.call(op, session, 'list_saved');
    return BotaSavedWifiListMessage(
      snapshotId: 'snapshot',
      networks: [
        BotaSavedWifiNetworkMessage(
          reference: 1,
          source: 'personal',
          isCurrent: false,
          canForget: true,
          ssid: 'network',
        ),
      ],
    );
  }

  @override
  Future<BotaWifiConfigResultMessage> wifiSetupForget(
    String op,
    String session,
    String snapshotId,
    int reference,
    String ssid,
  ) async {
    _record('wifiSetupForget', op, [snapshotId, reference, ssid]);
    await savedGrant?.call(op, session, 'forget');
    return BotaWifiConfigResultMessage(name: 'success');
  }

  @override
  Future<List<BotaEncryptedUploadV2RecordingMessage>>
  listEncryptedUploadV2Recordings(
    String op,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('listEncryptedUploadV2Recordings', op, device.id);
    return [
      BotaEncryptedUploadV2RecordingMessage(
        uuid: 'recording',
        generation: 4,
        ciphertextLength: 123,
        ciphertextSha256: 'a' * 64,
        startedAtMs: 10,
        durationMs: 40,
        plaintextLength: 50,
        storageFormat: 3,
        markersRequired: marked,
      ),
    ];
  }

  @override
  Future<void> syncEncryptedRecordingV2(
    String op,
    BotaDeviceReferenceMessage device,
    BotaEncryptedUploadV2RecordingMessage selection,
    String deviceId,
    int generation,
    String operationId,
    String transport,
  ) async {
    syncedMarkers = selection.markersRequired;
    _record('syncEncryptedRecordingV2', op, [
      selection.uuid,
      selection.generation,
      deviceId,
      generation,
      operationId,
      transport,
    ]);
  }

  bool marked = false;
  bool? syncedMarkers;
  void Function(String id)? handover;
  final deliveryKeys = <BotaDeliveryKeyMessage>[];

  @override
  Future<BotaDeliveryStatusMessage> startLocalWifiHandover(
    String op,
    BotaDeviceReferenceMessage device,
    BotaEncryptedUploadV2RecordingMessage selection,
    BotaDeliveryKeyMessage key,
  ) async {
    _record('startLocalWifiHandover', op, device.id);
    deliveryKeys.add(key);
    handover?.call(op);
    return BotaDeliveryStatusMessage(name: 'pending_upload');
  }

  @override
  Future<BotaDeliveryStatusMessage> resumeLocalWifiDelivery(
    String op,
    BotaDeliveryKeyMessage key,
    bool wake,
  ) async {
    _record('resumeLocalWifiDelivery', op, wake);
    deliveryKeys.add(key);
    return wake
        ? BotaDeliveryStatusMessage(name: 'pending_confirmation')
        : BotaDeliveryStatusMessage(name: 'dormant');
  }

  @override
  Future<BotaDeliveryStatusMessage> confirmLocalWifiDelivery(
    String op,
    BotaDeviceReferenceMessage device,
    BotaDeliveryKeyMessage key,
  ) async {
    _record('confirmLocalWifiDelivery', op, device.id);
    deliveryKeys.add(key);
    return BotaDeliveryStatusMessage(name: 'confirmed');
  }

  @override
  Future<void> openWifiSetup(
    String operationId,
    BotaDeviceReferenceMessage device,
    String serialNumber,
    String deviceId,
    int bindingGeneration,
  ) async {
    _record('openWifiSetup', operationId, [
      device.id,
      serialNumber,
      deviceId,
      bindingGeneration,
    ]);
  }

  @override
  Future<void> wifiSetupOnReconnect(
    String operationId,
    String sessionId,
  ) async {
    _record('wifiSetupOnReconnect', operationId, sessionId);
    await wifiRefresh?.future;
  }

  @override
  Future<void> wifiSetupOnBound(
    String operationId,
    String sessionId,
    String confirmationJson,
  ) async {
    _record('wifiSetupOnBound', operationId, [sessionId, confirmationJson]);
  }

  @override
  Future<void> wifiSetupHandleHeartbeat(
    String operationId,
    String sessionId,
    String responseJson,
  ) async {
    _record('wifiSetupHandleHeartbeat', operationId, [sessionId, responseJson]);
  }

  @override
  Future<BotaWifiScanResultMessage> wifiSetupScan(
    String operationId,
    String sessionId,
  ) async {
    _record('wifiSetupScan', operationId, sessionId);
    return BotaWifiScanResultMessage(networks: []);
  }

  @override
  Future<BotaWifiConfigResultMessage> wifiSetupConnect(
    String operationId,
    String sessionId,
    BotaWifiCredentialsMessage credentials,
  ) async {
    _record('wifiSetupConnect', operationId, [
      sessionId,
      credentials.ssid,
      credentials.password,
    ]);
    return BotaWifiConfigResultMessage(name: 'success');
  }

  @override
  Future<BotaWifiConfigResultMessage> wifiSetupConnectSaved(
    String operationId,
    String sessionId,
    String ssid,
  ) async {
    _record('wifiSetupConnectSaved', operationId, [sessionId, ssid]);
    return BotaWifiConfigResultMessage(name: 'success');
  }

  @override
  Future<BotaWifiConfigResultMessage> wifiSetupDisconnect(
    String operationId,
    String sessionId,
  ) async {
    _record('wifiSetupDisconnect', operationId, sessionId);
    return BotaWifiConfigResultMessage(name: 'success');
  }

  @override
  Future<BotaWifiStatusMessage> wifiSetupStatus(
    String operationId,
    String sessionId,
  ) async {
    _record('wifiSetupStatus', operationId, sessionId);
    return wifiStatusMessage();
  }

  @override
  Future<void> closeWifiSetup(String operationId, String sessionId) async {
    _record('closeWifiSetup', operationId, sessionId);
  }

  BotaClientContextMessage? clientContext;
  @override
  Future<BotaClientContextMessage?> nextClientPresence(
    String operationId,
    String deviceId,
  ) async {
    _record('nextClientPresence', operationId, deviceId);
    return clientContext;
  }

  final List<HostCall> calls = <HostCall>[];
  final Map<String, BotaSubscriptionRequestMessage> subscriptions =
      <String, BotaSubscriptionRequestMessage>{};
  final List<String> cancelledSubscriptions = <String>[];

  Completer<void>? configureCompleter;
  Object? configureError;
  Completer<BotaConnectedDeviceMessage>? connectCompleter;
  Object? connectError;
  StackTrace? connectErrorStack;

  List<String> get methodNames =>
      calls.map((HostCall call) => call.method).toList(growable: false);

  void _record(String method, String id, [Object? value]) {
    calls.add(HostCall(method, id, value));
  }

  @override
  Future<void> configure(
    String operationId,
    BotaConfigurationMessage configuration,
  ) {
    _record('configure', operationId, configuration);
    final Object? error = configureError;
    if (error != null) {
      return Future<void>.error(error, StackTrace.current);
    }
    return configureCompleter?.future ?? Future<void>.value();
  }

  @override
  Future<void> destroy(String operationId) async {
    _record('destroy', operationId);
  }

  @override
  Future<BotaConnectedDeviceMessage> connect(
    String operationId,
    BotaDiscoveredDeviceMessage device,
    String? serialNumber,
  ) {
    _record('connect', operationId, <Object?>[device, serialNumber]);
    final Object? error = connectError;
    if (error != null) {
      return Future<BotaConnectedDeviceMessage>.error(
        error,
        connectErrorStack ?? StackTrace.current,
      );
    }
    return connectCompleter?.future ?? Future.value(connectedDeviceMessage());
  }

  @override
  Future<BotaConnectedDeviceMessage> reconnect(
    String operationId,
    String serialNumber,
    BotaReconnectHintMessage hint,
  ) {
    _record('reconnect', operationId, <Object>[serialNumber, hint]);
    return connectCompleter?.future ?? Future.value(connectedDeviceMessage());
  }

  @override
  Future<void> disconnect(String operationId) async {
    _record('disconnect', operationId);
  }

  @override
  Future<BotaDeviceStatusMessage> readDeviceStatus(String operationId) async {
    _record('readDeviceStatus', operationId);
    return deviceStatusMessage();
  }

  @override
  Future<void> cancelDeviceOperation(String operationId) async {
    _record('cancelDeviceOperation', operationId);
  }

  @override
  Future<void> startRecording(
    String operationId,
    BotaDeviceReferenceMessage device,
    String grantBlob,
  ) async {
    _record('startRecording', operationId, <Object>[device, grantBlob]);
  }

  @override
  Future<void> stopRecording(
    String operationId,
    BotaDeviceReferenceMessage device,
    String grantBlob,
  ) async {
    _record('stopRecording', operationId, <Object>[device, grantBlob]);
  }

  @override
  Future<BotaRecordingStateMessage> readRecordingState(
    String operationId,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('readRecordingState', operationId, device);
    return recordingStateMessage();
  }

  @override
  Future<void> provision(
    String operationId,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('provision', operationId, device);
  }

  @override
  Future<BotaConnectionSettingsMessage> readConnectionSettings(
    String operationId,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('readConnectionSettings', operationId, device);
    return connectionSettingsMessage();
  }

  @override
  Future<void> writeConnectionSettings(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaConnectionSettingsMessage settings,
  ) async {
    _record('writeConnectionSettings', operationId, <Object>[device, settings]);
  }

  @override
  Future<BotaDeprovisionResultMessage> deprovision(
    String operationId,
    BotaDeviceReferenceMessage device,
    String grantBlob,
  ) async {
    _record('deprovision', operationId, <Object>[device, grantBlob]);
    return BotaDeprovisionResultMessage(success: true);
  }

  @override
  Future<void> cancelProvisioningOperation(String operationId) async {
    _record('cancelProvisioningOperation', operationId);
  }

  @override
  Future<BotaFactoryResetCompletionMessage> factoryReset(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaFactoryResetCommandMessage command,
  ) async {
    _record('factoryReset', operationId, <Object>[device, command]);
    return BotaFactoryResetCompletionMessage(
      commandId: command.commandId,
      bindingGeneration: command.bindingGeneration,
    );
  }

  @override
  Future<BotaFactoryResetCompletionMessage?> resumePendingFactoryReset(
    String operationId,
    BotaDeviceReferenceMessage device,
    int currentBindingGeneration,
  ) async {
    _record('resumePendingFactoryReset', operationId, <Object>[
      device,
      currentBindingGeneration,
    ]);
    return BotaFactoryResetCompletionMessage(
      commandId: 'pending-command',
      bindingGeneration: currentBindingGeneration,
    );
  }

  @override
  Future<BotaFactoryResetCompletionMessage> resumeUnjournaledFactoryReset(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaFactoryResetCommandMessage command,
  ) async {
    _record('resumeUnjournaledFactoryReset', operationId, <Object>[
      device,
      command,
    ]);
    return BotaFactoryResetCompletionMessage(
      commandId: command.commandId,
      bindingGeneration: command.bindingGeneration,
    );
  }

  @override
  Future<void> cancelFactoryResetOperation(String operationId) async {
    _record('cancelFactoryResetOperation', operationId);
  }

  @override
  Future<List<BotaDeviceRecordingMessage>> listRecordings(
    String operationId,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('listRecordings', operationId, device);
    return <BotaDeviceRecordingMessage>[deviceRecordingMessage()];
  }

  @override
  Future<BotaRecordingTransferMetadataMessage?> takeTransferMetadata(
    String operationId,
    String sinkId,
  ) async {
    _record('takeTransferMetadata', operationId, sinkId);
    return BotaRecordingTransferMetadataMessage(
      isE2EEncrypted: true,
      contentSha256Hex: 'ab',
    );
  }

  @override
  Future<void> confirmRecording(
    String operationId,
    BotaDeviceReferenceMessage device,
    String recordingId,
  ) async {
    _record('confirmRecording', operationId, <Object>[device, recordingId]);
  }

  @override
  Future<void> cancelRecordingOperation(String operationId) async {
    _record('cancelRecordingOperation', operationId);
  }

  @override
  Future<void> cancelOtaOperation(String operationId) async {
    _record('cancelOtaOperation', operationId);
  }

  @override
  Future<void> stopLogs(String operationId) async {
    _record('stopLogs', operationId);
  }

  @override
  Future<bool> isProvisioned(
    String operationId,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('isProvisioned', operationId, device);
    return true;
  }

  @override
  Future<String?> readAuthNonce(
    String operationId,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('readAuthNonce', operationId, device);
    return '01' * 16;
  }

  @override
  Future<int> readWifiProvisioningVersion(
    String operationId,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('readWifiProvisioningVersion', operationId, device);
    return 3;
  }

  @override
  Future<BotaCountryConfigurationResultMessage> applyCountryConfiguration(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaCountryConfigurationDeliveryMessage delivery,
  ) async {
    _record('applyCountryConfiguration', operationId, delivery);
    if (countryResult case final pending?) return pending.future;
    return BotaCountryConfigurationResultMessage(
      result: 0,
      bindingGeneration: delivery.bindingGeneration,
      countryAlpha2: delivery.countryAlpha2,
      countryRevision: delivery.countryRevision,
    );
  }

  @override
  Future<BotaWifiConfigResultMessage> configureSecureWifi(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaWifiCredentialsMessage credentials,
    BotaWifiConfigGrantMessage grant,
    bool useSaved,
  ) async {
    _record('configureSecureWifi', operationId, <Object>[
      credentials,
      grant,
      useSaved,
    ]);
    return BotaWifiConfigResultMessage(name: 'authFailed');
  }

  @override
  Future<BotaWifiConfigResultMessage> configureWifi(
    String operationId,
    BotaDeviceReferenceMessage device,
    BotaWifiCredentialsMessage credentials,
    String grantBlob,
  ) async {
    _record('configureWifi', operationId, <Object>[
      device,
      credentials,
      grantBlob,
    ]);
    return BotaWifiConfigResultMessage(name: 'success');
  }

  @override
  Future<BotaWifiConfigResultMessage> disconnectWifi(
    String operationId,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('disconnectWifi', operationId, device);
    return BotaWifiConfigResultMessage(name: 'success');
  }

  @override
  Future<BotaWifiStatusMessage> readWifiStatus(
    String operationId,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('readWifiStatus', operationId, device);
    return wifiStatusMessage();
  }

  @override
  Future<BotaWifiScanResultMessage> scanWifi(
    String operationId,
    BotaDeviceReferenceMessage device,
  ) async {
    _record('scanWifi', operationId, device);
    return BotaWifiScanResultMessage(
      networks: <BotaWifiNetworkMessage>[
        BotaWifiNetworkMessage(
          ssid: 'Bota Lab',
          quality: 80,
          isCurrent: true,
          isOpen: false,
        ),
      ],
      currentSsid: 'Bota Lab',
    );
  }

  @override
  Future<void> cancelWifiOperation(String operationId) async {
    _record('cancelWifiOperation', operationId);
  }

  @override
  Future<void> startSubscription(
    String subscriptionId,
    BotaSubscriptionRequestMessage request,
  ) async {
    _record('startSubscription', subscriptionId, request);
    subscriptions[subscriptionId] = request;
  }

  @override
  Future<void> cancelSubscription(String subscriptionId) async {
    _record('cancelSubscription', subscriptionId);
    cancelledSubscriptions.add(subscriptionId);
    subscriptions.remove(subscriptionId);
  }
}

BotaDiscoveredDeviceMessage discoveredDeviceMessage({
  String id = 'peripheral',
}) => BotaDiscoveredDeviceMessage(
  id: id,
  name: 'Bota Pin',
  deviceType: BotaDeviceTypeMessage(name: 'botaPin'),
  firmwareVersion: '1.2.0',
  pairingState: BotaPairingStateMessage(name: 'paired'),
  rssi: -42,
  discoveredAtMillis: 1700000000000,
);

BotaConnectedDeviceMessage connectedDeviceMessage({String id = 'peripheral'}) =>
    BotaConnectedDeviceMessage(
      id: id,
      serialNumber: 'BP0001',
      deviceType: BotaDeviceTypeMessage(name: 'botaPin'),
      firmwareVersion: '1.2.0',
      isProvisioned: true,
      connectionState: BotaConnectionStateMessage.connected,
      mtu: 256,
    );

BotaDeviceStatusMessage deviceStatusMessage() => BotaDeviceStatusMessage(
  batteryLevel: 80,
  storageTotalMegabytes: 1024,
  storageUsedMegabytes: 128,
  state: BotaDeviceStateValueMessage(name: 'idle'),
  pendingRecordings: 1,
  signalStrength: -42,
  flags: BotaDeviceFlagsMessage(
    charging: false,
    lowBattery: false,
    storageFull: false,
    wifiConnected: true,
    lteConnected: false,
    syncActive: false,
  ),
  timestamp: 123,
  lteState: BotaLteStateMessage(name: 'off'),
  wifiState: BotaWifiRadioStateMessage(name: 'connected'),
);

BotaConnectionSettingsMessage connectionSettingsMessage() =>
    BotaConnectionSettingsMessage(
      enabledConnections: BotaEnabledConnectionsMessage(
        wifi: true,
        cellular: false,
      ),
      heartbeatEnabledConnections: BotaEnabledConnectionsMessage(
        wifi: true,
        cellular: true,
      ),
      heartbeatUnknownMask: 0,
      uploadNetworkPreference: <BotaConnectionTypeMessage>[
        BotaConnectionTypeMessage(name: 'wifi'),
      ],
      powerManagement: BotaPowerManagementMessage(
        wifiIdleTimeoutMillis: 180000,
        cellularIdleTimeoutMillis: 180000,
      ),
      streamingEnabled: true,
      streamingFlushIntervalMillis: 60000,
    );

BotaDeviceRecordingMessage deviceRecordingMessage() =>
    BotaDeviceRecordingMessage(
      recordingId: 'recording',
      startedAtMillis: 1700000000000,
      durationMillis: 3000,
      fileSizeBytes: 4096,
      codec: BotaAudioCodecMessage(name: 'opus16k'),
      isEncrypted: true,
    );

BotaRecordingStateMessage recordingStateMessage() => BotaRecordingStateMessage(
  active: true,
  recordingId: 'recording',
  initiatedBy: BotaRecordingInitiatorMessage(name: 'remote'),
);

BotaWifiStatusMessage wifiStatusMessage() => BotaWifiStatusMessage(
  state: BotaWifiStateMessage(name: 'connected'),
  signalStrength: -35,
  ssid: 'Bota Lab',
);

final BotaDiscoveredDevice testDiscoveredDevice = BotaDiscoveredDevice(
  id: 'peripheral',
  name: 'Bota Pin',
  deviceType: BotaDeviceType.botaPin,
  firmwareVersion: '1.2.0',
  pairingState: BotaPairingState.paired,
  rssi: -42,
  discoveredAt: DateTime.fromMillisecondsSinceEpoch(1700000000000, isUtc: true),
);

const BotaConnectedDevice testConnectedDevice = BotaConnectedDevice(
  id: 'peripheral',
  serialNumber: 'BP0001',
  deviceType: BotaDeviceType.botaPin,
  firmwareVersion: '1.2.0',
  isProvisioned: true,
  connectionState: BotaConnectionState.connected,
  mtu: 256,
);

final BotaDeviceRecording testDeviceRecording = BotaDeviceRecording(
  recordingId: 'recording',
  startedAt: DateTime.fromMillisecondsSinceEpoch(1700000000000, isUtc: true),
  duration: const Duration(seconds: 3),
  fileSizeBytes: 4096,
  codec: BotaAudioCodec.opus16k,
  isEncrypted: true,
);

const BotaFirmwareImage testFirmwareImage = BotaFirmwareImage(
  sourceId: 'firmware-source',
  version: '1.2.0',
  sizeBytes: 8192,
  crc32: 1234,
);
