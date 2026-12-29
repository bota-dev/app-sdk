import 'errors.dart';
import 'models/device.dart';
import 'models/device_operations.dart';
import 'models/ota.dart';
import 'models/recording.dart';
import 'models/security.dart';
import 'models/settings.dart';
import 'models/wifi.dart';
import 'platform.dart';

abstract interface class BotaDeviceManager {
  Stream<BotaDiscoveredDevice> scan({
    Duration timeout = const Duration(seconds: 10),
    bool allowDuplicates = false,
  });
  Future<BotaConnectedDevice> connect(
    BotaDiscoveredDevice device, {
    String? serialNumber,
  });
  Future<BotaConnectedDevice> reconnect(
    String serialNumber, {
    BotaReconnectHint hint = const BotaReconnectHint(),
  });
  Future<void> disconnect();
  Stream<BotaConnectedDevice?> get connections;
  Future<BotaDeviceStatus> readStatus();
  Stream<BotaDeviceStatus> get status;
  Future<void> cancelCurrentOperation();
}

abstract interface class BotaControlManager {
  Future<BotaPairingState> readPairingState(BotaConnectedDevice device);
  Future<BotaRecordingActivity?> readRecordingActivity(
    BotaConnectedDevice device,
  );
  Future<BotaRecordingControlResult> requestStartRecording(
    BotaConnectedDevice device, {
    required BotaCommandGrant grant,
  });
  Future<BotaRecordingControlResult> requestStopRecording(
    BotaConnectedDevice device, {
    required String recordingUuid,
    required BotaCommandGrant grant,
  });
  Future<BotaRecordingControlResult> requestPauseRecording(
    BotaConnectedDevice device, {
    required String recordingUuid,
    required BotaCommandGrant grant,
  });
  Future<BotaRecordingControlResult> requestResumeRecording(
    BotaConnectedDevice device, {
    required String recordingUuid,
    required BotaCommandGrant grant,
  });

  /// Query the live device. Connection metadata alone may omit provisioning.
  Future<bool> isProvisioned(BotaConnectedDevice device);

  /// Read immediately before asking your backend for a one-use grant.
  Future<String?> readAuthNonce(BotaConnectedDevice device);

  Future<void> startRecording(
    BotaConnectedDevice device, {
    required String grantBlob,
  });
  Future<void> stopRecording(
    BotaConnectedDevice device, {
    required String grantBlob,
  });
  Future<BotaRecordingState> readRecordingState(BotaConnectedDevice device);
  Stream<BotaRecordingState> recordingState(BotaConnectedDevice device);
}

abstract interface class BotaProvisioningManager {
  Future<BotaDeprovisionResult> deprovisionAuthorized(
    BotaConnectedDevice device, {
    required BotaCommandGrant grant,
  });
  Future<void> provision(BotaConnectedDevice device);
  Future<BotaConnectionSettings> readConnectionSettings(
    BotaConnectedDevice device,
  );
  Future<void> writeConnectionSettings(
    BotaConnectedDevice device,
    BotaConnectionSettings settings,
  );
  Future<BotaDeprovisionResult> deprovision(
    BotaConnectedDevice device, {
    required String grantBlob,
  });
  Future<void> cancelCurrentOperation();
}

abstract interface class BotaFactoryResetManager {
  Future<BotaFactoryResetCompletion> reset(
    BotaConnectedDevice device,
    BotaFactoryResetCommand command,
  );
  Future<BotaFactoryResetCompletion?> resumePending(
    BotaConnectedDevice device, {
    required int currentBindingGeneration,
  });
  Future<BotaFactoryResetCompletion> resumeUnjournaled(
    BotaConnectedDevice device,
    BotaFactoryResetCommand command,
  );
  Future<void> cancelCurrentOperation();
}

abstract interface class BotaRecordingManager {
  Future<List<BotaEncryptedUploadV2Recording>> listEncryptedUploadV2Recordings(
    BotaConnectedDevice device,
  );

  /// Ordinary managed recordings only. Stop auto reconnect and persist the
  /// operation key first. Native code releases BLE on verified takeover.
  Future<BotaDeliveryStatus> startLocalWifiHandover(
    BotaConnectedDevice device,
    BotaEncryptedUploadV2Recording recording,
    BotaLocalWifiDelivery delivery, {
    void Function(BotaHandoverState)? onState,
  });

  /// One authenticated cloud attempt without a device. Use wake only on
  /// explicit retry. Reuse the same key across restarts.
  Future<BotaDeliveryStatus> resumeLocalWifiDelivery(
    BotaLocalWifiDelivery delivery, {
    bool wake = false,
  });

  /// Requires pendingConfirmation and a new verified link to the original device.
  Future<BotaDeliveryStatus> confirmLocalWifiDelivery(
    BotaConnectedDevice device,
    BotaLocalWifiDelivery delivery,
  );

  Future<void> syncEncryptedRecordingV2(
    BotaConnectedDevice device,
    BotaEncryptedUploadV2Recording recording, {
    required String deviceId,
    required int bindingGeneration,
    required String operationId,
    BotaUploadTransport transport = BotaUploadTransport.ble,
  });
  Future<List<BotaDeviceRecording>> list(BotaConnectedDevice device);
  Stream<BotaRecordingSyncEvent> sync(
    BotaConnectedDevice device,
    BotaDeviceRecording recording, {
    required String sinkId,
    bool confirmOnCompletion = false,
  });
  Future<BotaRecordingTransferMetadata?> takeTransferMetadata(String sinkId);
  Future<void> confirm(BotaConnectedDevice device, String recordingId);
  Stream<BotaUploadOwnershipEvent> observeUploadOwnership(
    BotaConnectedDevice device, {
    required String recordingId,
    required String uploadId,
    required String destinationId,
  });
  Future<void> cancelCurrentOperation();
}

abstract interface class BotaOtaManager {
  Stream<BotaFirmwareProgress> updateAuthorized(
    BotaConnectedDevice device,
    BotaFirmwareImage image, {
    required String sha256,
    required Future<String> Function() grant,
  });
  Stream<BotaFirmwareProgress> update(
    BotaConnectedDevice device,
    BotaFirmwareImage image,
  );
  Future<void> cancelCurrentOperation();
}

abstract interface class BotaLogManager {
  Future<BotaDeviceDiagnosticsBatch> readDiagnosticEvents(
    BotaConnectedDevice device,
  );
  Future<void> acknowledgeDiagnosticEvents(
    BotaConnectedDevice device, {
    required List<String> acceptedEventIds,
  });
  Stream<BotaDeviceLogLine> stream(BotaConnectedDevice device);
  Future<void> stop();
}

abstract interface class BotaWifiManager {
  /// Bind a verified device to the app's current account and backend.
  /// Only one setup session may be active per engine.
  Future<BotaWifiSetupSession> setupSession(
    BotaConnectedDevice device, {
    required String deviceId,
    required int bindingGeneration,
    required BotaWifiPost post,
  });

  /// Apply the signed project country before scanning or joining a network.
  Future<BotaCountryConfigurationResult> applyCountryConfiguration(
    BotaConnectedDevice device,
    BotaCountryConfigurationDelivery delivery,
  );

  /// Select this exact version when requesting a grant from your backend.
  Future<int> readProvisioningVersion(BotaConnectedDevice device);

  /// Pass a fresh set grant with the new credentials or an empty password
  /// and [useSaved]. A disconnect grant requires two empty fields.
  Future<BotaWifiConfigResult> configureSecure(
    BotaConnectedDevice device,
    BotaWifiCredentials credentials, {
    required BotaWifiConfigGrant grant,
    bool useSaved = false,
  });

  /// Legacy string grants cannot authorize secure Wi-Fi. Use [configureSecure].
  Future<BotaWifiConfigResult> configure(
    BotaConnectedDevice device,
    BotaWifiCredentials credentials, {
    required String grantBlob,
  });
  Future<BotaWifiConfigResult> disconnect(BotaConnectedDevice device);
  Future<BotaWifiStatus> readStatus(BotaConnectedDevice device);
  Stream<BotaWifiStatus> status(BotaConnectedDevice device);
  Future<BotaWifiScanResult> scan(BotaConnectedDevice device);
  Future<void> cancelCurrentOperation();
}

/// Internal manager graph owned by one client.
final class BotaManagerBundle {
  BotaManagerBundle(BotaPlatform platform)
    : devices = _DeviceManager(platform),
      controls = _ControlManager(platform),
      provisioning = _ProvisioningManager(platform),
      factoryReset = _FactoryResetManager(platform),
      recordings = _RecordingManager(platform),
      ota = _OtaManager(platform),
      logs = _LogManager(platform),
      wifi = _WifiManager(platform);

  final BotaDeviceManager devices;
  final BotaControlManager controls;
  final BotaProvisioningManager provisioning;
  final BotaFactoryResetManager factoryReset;
  final BotaRecordingManager recordings;
  final BotaOtaManager ota;
  final BotaLogManager logs;
  final BotaWifiManager wifi;
}

final class _DeviceManager implements BotaDeviceManager {
  const _DeviceManager(this._platform);
  final BotaPlatform _platform;

  @override
  Stream<BotaDiscoveredDevice> scan({
    Duration timeout = const Duration(seconds: 10),
    bool allowDuplicates = false,
  }) => _platform.scan(timeout: timeout, allowDuplicates: allowDuplicates);
  @override
  Future<BotaConnectedDevice> connect(
    BotaDiscoveredDevice device, {
    String? serialNumber,
  }) => _platform.connect(device, serialNumber: serialNumber);
  @override
  Future<BotaConnectedDevice> reconnect(
    String serialNumber, {
    BotaReconnectHint hint = const BotaReconnectHint(),
  }) => _platform.reconnect(serialNumber, hint: hint);
  @override
  Future<void> disconnect() => _platform.disconnect();
  @override
  Stream<BotaConnectedDevice?> get connections => _platform.connections;
  @override
  Future<BotaDeviceStatus> readStatus() => _platform.readStatus();
  @override
  Stream<BotaDeviceStatus> get status => _platform.status;
  @override
  Future<void> cancelCurrentOperation() => _platform.cancelDeviceOperation();
}

final class _ControlManager implements BotaControlManager {
  const _ControlManager(this._platform);
  final BotaPlatform _platform;

  @override
  Future<BotaPairingState> readPairingState(BotaConnectedDevice device) =>
      _platform.readPairingState(device);
  @override
  Future<BotaRecordingActivity?> readRecordingActivity(
    BotaConnectedDevice device,
  ) => _platform.readRecordingActivity(device);
  @override
  Future<BotaRecordingControlResult> requestStartRecording(
    BotaConnectedDevice device, {
    required BotaCommandGrant grant,
  }) => _platform.requestRecordingControl(device, 'start', null, grant);
  @override
  Future<BotaRecordingControlResult> requestStopRecording(
    BotaConnectedDevice device, {
    required String recordingUuid,
    required BotaCommandGrant grant,
  }) => _platform.requestRecordingControl(device, 'stop', recordingUuid, grant);
  @override
  Future<BotaRecordingControlResult> requestPauseRecording(
    BotaConnectedDevice device, {
    required String recordingUuid,
    required BotaCommandGrant grant,
  }) =>
      _platform.requestRecordingControl(device, 'pause', recordingUuid, grant);
  @override
  Future<BotaRecordingControlResult> requestResumeRecording(
    BotaConnectedDevice device, {
    required String recordingUuid,
    required BotaCommandGrant grant,
  }) =>
      _platform.requestRecordingControl(device, 'resume', recordingUuid, grant);
  @override
  Future<bool> isProvisioned(BotaConnectedDevice device) =>
      _platform.isProvisioned(device);

  @override
  Future<String?> readAuthNonce(BotaConnectedDevice device) =>
      _platform.readAuthNonce(device);

  @override
  Future<void> startRecording(
    BotaConnectedDevice device, {
    required String grantBlob,
  }) => _platform.startRecording(device, grantBlob: grantBlob);
  @override
  Future<void> stopRecording(
    BotaConnectedDevice device, {
    required String grantBlob,
  }) => _platform.stopRecording(device, grantBlob: grantBlob);
  @override
  Future<BotaRecordingState> readRecordingState(BotaConnectedDevice device) =>
      _platform.readRecordingState(device);
  @override
  Stream<BotaRecordingState> recordingState(BotaConnectedDevice device) =>
      _platform.recordingState(device);
}

final class _ProvisioningManager implements BotaProvisioningManager {
  const _ProvisioningManager(this._platform);
  final BotaPlatform _platform;

  @override
  Future<BotaDeprovisionResult> deprovisionAuthorized(
    BotaConnectedDevice device, {
    required BotaCommandGrant grant,
  }) => _platform.deprovisionAuthorized(device, grant: grant);
  @override
  Future<void> provision(BotaConnectedDevice device) =>
      _platform.provision(device);
  @override
  Future<BotaConnectionSettings> readConnectionSettings(
    BotaConnectedDevice device,
  ) => _platform.readConnectionSettings(device);
  @override
  Future<void> writeConnectionSettings(
    BotaConnectedDevice device,
    BotaConnectionSettings settings,
  ) => _platform.writeConnectionSettings(device, settings);
  @override
  Future<BotaDeprovisionResult> deprovision(
    BotaConnectedDevice device, {
    required String grantBlob,
  }) => _platform.deprovision(device, grantBlob: grantBlob);
  @override
  Future<void> cancelCurrentOperation() =>
      _platform.cancelProvisioningOperation();
}

final class _FactoryResetManager implements BotaFactoryResetManager {
  const _FactoryResetManager(this._platform);
  final BotaPlatform _platform;

  @override
  Future<BotaFactoryResetCompletion> reset(
    BotaConnectedDevice device,
    BotaFactoryResetCommand command,
  ) => _platform.reset(device, command);
  @override
  Future<BotaFactoryResetCompletion?> resumePending(
    BotaConnectedDevice device, {
    required int currentBindingGeneration,
  }) => _platform.resumePending(
    device,
    currentBindingGeneration: currentBindingGeneration,
  );
  @override
  Future<BotaFactoryResetCompletion> resumeUnjournaled(
    BotaConnectedDevice device,
    BotaFactoryResetCommand command,
  ) => _platform.resumeUnjournaled(device, command);
  @override
  Future<void> cancelCurrentOperation() =>
      _platform.cancelFactoryResetOperation();
}

final class _RecordingManager implements BotaRecordingManager {
  const _RecordingManager(this._platform);
  final BotaPlatform _platform;

  @override
  Future<List<BotaEncryptedUploadV2Recording>> listEncryptedUploadV2Recordings(
    BotaConnectedDevice device,
  ) => _platform.listEncryptedUploadV2Recordings(device);
  @override
  Future<BotaDeliveryStatus> startLocalWifiHandover(
    BotaConnectedDevice device,
    BotaEncryptedUploadV2Recording recording,
    BotaLocalWifiDelivery delivery, {
    void Function(BotaHandoverState)? onState,
  }) => _platform.startLocalWifiHandover(
    device,
    recording,
    delivery,
    onState: onState,
  );
  @override
  Future<BotaDeliveryStatus> resumeLocalWifiDelivery(
    BotaLocalWifiDelivery delivery, {
    bool wake = false,
  }) => _platform.resumeLocalWifiDelivery(delivery, wake: wake);
  @override
  Future<BotaDeliveryStatus> confirmLocalWifiDelivery(
    BotaConnectedDevice device,
    BotaLocalWifiDelivery delivery,
  ) => _platform.confirmLocalWifiDelivery(device, delivery);

  @override
  Future<void> syncEncryptedRecordingV2(
    BotaConnectedDevice device,
    BotaEncryptedUploadV2Recording recording, {
    required String deviceId,
    required int bindingGeneration,
    required String operationId,
    BotaUploadTransport transport = BotaUploadTransport.ble,
  }) => _platform.syncEncryptedRecordingV2(
    device,
    recording,
    deviceId: deviceId,
    bindingGeneration: bindingGeneration,
    operationId: operationId,
    transport: transport,
  );
  @override
  Future<List<BotaDeviceRecording>> list(BotaConnectedDevice device) =>
      _platform.listRecordings(device);
  @override
  Stream<BotaRecordingSyncEvent> sync(
    BotaConnectedDevice device,
    BotaDeviceRecording recording, {
    required String sinkId,
    bool confirmOnCompletion = false,
  }) => _platform.syncRecording(
    device,
    recording,
    sinkId: sinkId,
    confirmOnCompletion: confirmOnCompletion,
  );
  @override
  Future<BotaRecordingTransferMetadata?> takeTransferMetadata(String sinkId) =>
      _platform.takeTransferMetadata(sinkId);
  @override
  Future<void> confirm(BotaConnectedDevice device, String recordingId) =>
      _platform.confirmRecording(device, recordingId);
  @override
  Stream<BotaUploadOwnershipEvent> observeUploadOwnership(
    BotaConnectedDevice device, {
    required String recordingId,
    required String uploadId,
    required String destinationId,
  }) => _platform.observeUploadOwnership(
    device,
    recordingId: recordingId,
    uploadId: uploadId,
    destinationId: destinationId,
  );
  @override
  Future<void> cancelCurrentOperation() => _platform.cancelRecordingOperation();
}

final class _OtaManager implements BotaOtaManager {
  const _OtaManager(this._platform);
  final BotaPlatform _platform;

  @override
  Stream<BotaFirmwareProgress> updateAuthorized(
    BotaConnectedDevice device,
    BotaFirmwareImage image, {
    required String sha256,
    required Future<String> Function() grant,
  }) => _platform.updateAuthorized(device, image, sha256: sha256, grant: grant);
  @override
  Stream<BotaFirmwareProgress> update(
    BotaConnectedDevice device,
    BotaFirmwareImage image,
  ) => _platform.updateFirmware(device, image);
  @override
  Future<void> cancelCurrentOperation() => _platform.cancelOtaOperation();
}

final class _LogManager implements BotaLogManager {
  const _LogManager(this._platform);
  final BotaPlatform _platform;

  @override
  Future<BotaDeviceDiagnosticsBatch> readDiagnosticEvents(
    BotaConnectedDevice device,
  ) => _platform.readDiagnosticEvents(device);
  @override
  Future<void> acknowledgeDiagnosticEvents(
    BotaConnectedDevice device, {
    required List<String> acceptedEventIds,
  }) => _platform.acknowledgeDiagnosticEvents(
    device,
    acceptedEventIds: acceptedEventIds,
  );
  @override
  Stream<BotaDeviceLogLine> stream(BotaConnectedDevice device) =>
      _platform.streamLogs(device);
  @override
  Future<void> stop() => _platform.stopLogs();
}

final class _WifiManager implements BotaWifiManager {
  const _WifiManager(this._platform);
  final BotaPlatform _platform;

  // Pigeon creates a new native object on every call. Consume the Dart
  // instance before the first await without retaining its key or envelope.
  static final _consumed = Expando<bool>();

  @override
  Future<BotaWifiSetupSession> setupSession(
    BotaConnectedDevice device, {
    required String deviceId,
    required int bindingGeneration,
    required BotaWifiPost post,
  }) => _platform.openWifiSetup(device, deviceId, bindingGeneration, post);

  @override
  Future<BotaCountryConfigurationResult> applyCountryConfiguration(
    BotaConnectedDevice device,
    BotaCountryConfigurationDelivery delivery,
  ) => _platform.applyCountryConfiguration(device, delivery);
  @override
  Future<int> readProvisioningVersion(BotaConnectedDevice device) =>
      _platform.readWifiProvisioningVersion(device);
  @override
  Future<BotaWifiConfigResult> configureSecure(
    BotaConnectedDevice device,
    BotaWifiCredentials credentials, {
    required BotaWifiConfigGrant grant,
    bool useSaved = false,
  }) async {
    if (_consumed[grant] == true) {
      throw const BotaSdkException(
        code: BotaErrorCode.invalidInput,
        operation: BotaOperation.provision,
        retryable: false,
        detail: 'A fresh Wi-Fi grant is required',
      );
    }
    _consumed[grant] = true;
    return _platform.configureSecureWifi(
      device,
      credentials,
      grant: grant,
      useSaved: useSaved,
    );
  }

  @override
  Future<BotaWifiConfigResult> configure(
    BotaConnectedDevice device,
    BotaWifiCredentials credentials, {
    required String grantBlob,
  }) => _platform.configureWifi(device, credentials, grantBlob: grantBlob);
  @override
  Future<BotaWifiConfigResult> disconnect(BotaConnectedDevice device) =>
      _platform.disconnectWifi(device);
  @override
  Future<BotaWifiStatus> readStatus(BotaConnectedDevice device) =>
      _platform.readWifiStatus(device);
  @override
  Stream<BotaWifiStatus> status(BotaConnectedDevice device) =>
      _platform.wifiStatus(device);
  @override
  Future<BotaWifiScanResult> scan(BotaConnectedDevice device) =>
      _platform.scanWifi(device);
  @override
  Future<void> cancelCurrentOperation() => _platform.cancelWifiOperation();
}
