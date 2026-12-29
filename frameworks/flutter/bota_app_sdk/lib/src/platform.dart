import 'client.dart';
import 'client_presence.dart';
import 'models/device.dart';
import 'models/device_operations.dart';
import 'models/ota.dart';
import 'models/recording.dart';
import 'models/security.dart';
import 'models/settings.dart';
import 'models/wifi.dart';

/// Internal typed boundary implemented by the generated bridge runtime.
abstract interface class BotaPlatform {
  Future<BotaPairingState> readPairingState(BotaConnectedDevice device);
  Future<BotaRecordingActivity?> readRecordingActivity(
    BotaConnectedDevice device,
  );
  Future<BotaDeprovisionResult> deprovisionAuthorized(
    BotaConnectedDevice device, {
    required BotaCommandGrant grant,
  });
  Future<BotaDeviceDiagnosticsBatch> readDiagnosticEvents(
    BotaConnectedDevice device,
  );
  Future<void> acknowledgeDiagnosticEvents(
    BotaConnectedDevice device, {
    required List<String> acceptedEventIds,
  });
  Future<List<BotaEncryptedUploadV2Recording>> listEncryptedUploadV2Recordings(
    BotaConnectedDevice device,
  );
  Future<BotaDeliveryStatus> startLocalWifiHandover(
    BotaConnectedDevice device,
    BotaEncryptedUploadV2Recording recording,
    BotaLocalWifiDelivery delivery, {
    void Function(BotaHandoverState)? onState,
  });
  Future<BotaDeliveryStatus> resumeLocalWifiDelivery(
    BotaLocalWifiDelivery delivery, {
    bool wake = false,
  });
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
  Stream<BotaFirmwareProgress> updateAuthorized(
    BotaConnectedDevice device,
    BotaFirmwareImage image, {
    required String sha256,
    required Future<String> Function() grant,
  });
  Future<BotaRecordingControlResult> requestRecordingControl(
    BotaConnectedDevice device,
    String action,
    String? recordingUuid,
    BotaCommandGrant grant,
  );

  Set<BotaCapability> get capabilities;

  Future<void> configure(BotaConfiguration configuration);
  Future<void> destroy();
  Future<SdkClientContext?> nextClientPresence(String deviceId);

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
  Future<void> cancelDeviceOperation();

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
  Future<void> cancelProvisioningOperation();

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
  Future<void> cancelFactoryResetOperation();

  Future<List<BotaDeviceRecording>> listRecordings(BotaConnectedDevice device);
  Stream<BotaRecordingSyncEvent> syncRecording(
    BotaConnectedDevice device,
    BotaDeviceRecording recording, {
    required String sinkId,
    bool confirmOnCompletion = false,
  });
  Future<BotaRecordingTransferMetadata?> takeTransferMetadata(String sinkId);
  Future<void> confirmRecording(BotaConnectedDevice device, String recordingId);
  Stream<BotaUploadOwnershipEvent> observeUploadOwnership(
    BotaConnectedDevice device, {
    required String recordingId,
    required String uploadId,
    required String destinationId,
  });
  Future<void> cancelRecordingOperation();

  Stream<BotaFirmwareProgress> updateFirmware(
    BotaConnectedDevice device,
    BotaFirmwareImage image,
  );
  Future<void> cancelOtaOperation();

  Stream<BotaDeviceLogLine> streamLogs(BotaConnectedDevice device);
  Future<void> stopLogs();
  Future<BotaWifiSetupSession> openWifiSetup(
    BotaConnectedDevice device,
    String deviceId,
    int bindingGeneration,
    BotaWifiPost post,
  );

  Future<String?> readAuthNonce(BotaConnectedDevice device);
  Future<bool> isProvisioned(BotaConnectedDevice device);
  Future<BotaCountryConfigurationResult> applyCountryConfiguration(
    BotaConnectedDevice device,
    BotaCountryConfigurationDelivery delivery,
  );
  Future<int> readWifiProvisioningVersion(BotaConnectedDevice device);
  Future<BotaWifiConfigResult> configureSecureWifi(
    BotaConnectedDevice device,
    BotaWifiCredentials credentials, {
    required BotaWifiConfigGrant grant,
    required bool useSaved,
  });
  Future<BotaWifiConfigResult> configureWifi(
    BotaConnectedDevice device,
    BotaWifiCredentials credentials, {
    required String grantBlob,
  });
  Future<BotaWifiConfigResult> disconnectWifi(BotaConnectedDevice device);
  Future<BotaWifiStatus> readWifiStatus(BotaConnectedDevice device);
  Stream<BotaWifiStatus> wifiStatus(BotaConnectedDevice device);
  Future<BotaWifiScanResult> scanWifi(BotaConnectedDevice device);
  Future<void> cancelWifiOperation();
}
