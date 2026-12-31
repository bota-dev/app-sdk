import 'dart:async';
import 'dart:io';

import 'package:bota_app_sdk/bota_app_sdk.dart';
import 'package:bota_app_sdk/src/platform.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('the public barrel uses only explicit documented exports', () {
    final barrel = File('lib/bota_app_sdk.dart').readAsStringSync();
    final exportDirectives = RegExp(
      r"export\s+'[^']+'[\s\S]*?;",
    ).allMatches(barrel).toList();
    final shownExports = RegExp(
      r"export\s+'[^']+'\s+show\s+([\s\S]*?);",
    ).allMatches(barrel).toList();
    final parsedSymbols = shownExports
        .expand(
          (directive) =>
              directive.group(1)!.split(',').map((symbol) => symbol.trim()),
        )
        .where((symbol) => symbol.isNotEmpty)
        .toList();

    expect(shownExports, hasLength(exportDirectives.length));
    expect(parsedSymbols.toSet(), _documentedBarrelExports);
    expect(parsedSymbols, hasLength(_documentedBarrelExports.length));
  });

  test('first beta capabilities contain supported operations only', () {
    expect(
      BotaCapabilities.firstBeta,
      containsAll(<BotaCapability>{
        BotaCapability.discovery,
        BotaCapability.connection,
        BotaCapability.deviceStatus,
        BotaCapability.recordingControl,
        BotaCapability.provisioning,
        BotaCapability.connectionSettings,
        BotaCapability.factoryReset,
        BotaCapability.recordingTransfer,
        BotaCapability.uploadOwnership,
        BotaCapability.firmwareUpdate,
        BotaCapability.deviceLogs,
        BotaCapability.wifi,
      }),
    );
    expect(BotaCapabilities.firstBeta.length, 12);
    expect(
      BotaCapabilities.firstBeta.map((capability) => capability.name),
      isNot(containsAll(<String>['liveStreaming', 'web', 'macos', 'windows'])),
    );
  });

  test('testing client exposes each native ownership manager', () {
    final client = BotaDeviceClient.forTesting(_FakePlatform());

    expect(client.devices, isA<BotaDeviceManager>());
    expect(client.controls, isA<BotaControlManager>());
    expect(client.provisioning, isA<BotaProvisioningManager>());
    expect(client.factoryReset, isA<BotaFactoryResetManager>());
    expect(client.recordings, isA<BotaRecordingManager>());
    expect(client.ota, isA<BotaOtaManager>());
    expect(client.logs, isA<BotaLogManager>());
    expect(client.wifi, isA<BotaWifiManager>());
  });

  test('managers are typed delegates over BotaPlatform', () async {
    final platform = _FakePlatform();
    final client = BotaDeviceClient.forTesting(platform);

    await client.recordings.confirm(_connectedDevice, 'recording');

    expect(platform.calls, ['confirm:recording']);
  });

  test('recording controls route start and stop independently', () async {
    final platform = _FakePlatform();
    final controls = BotaDeviceClient.forTesting(platform).controls;

    await controls.startRecording(_connectedDevice, grantBlob: 'start-grant');
    await controls.stopRecording(_connectedDevice, grantBlob: 'stop-grant');

    expect(platform.calls, [
      'startRecording:start-grant',
      'stopRecording:stop-grant',
    ]);
  });

  test('durable reset resume forwards device and binding generation', () async {
    final platform = _FakePlatform();
    final factoryReset = BotaDeviceClient.forTesting(platform).factoryReset;

    await factoryReset.resumePending(
      _connectedDevice,
      currentBindingGeneration: 17,
    );

    expect(platform.calls, ['resumePending:device:17']);
  });

  test(
    'factory reset routes reset and unjournaled resume independently',
    () async {
      final platform = _FakePlatform();
      final factoryReset = BotaDeviceClient.forTesting(platform).factoryReset;
      const reset = BotaFactoryResetCommand(
        commandId: 'reset-command',
        bindingGeneration: 1,
      );
      const resume = BotaFactoryResetCommand(
        commandId: 'resume-command',
        bindingGeneration: 2,
      );

      expect(
        await factoryReset.reset(_connectedDevice, reset),
        const BotaFactoryResetCompletion(
          commandId: 'reset-command',
          bindingGeneration: 1,
        ),
      );
      expect(
        await factoryReset.resumeUnjournaled(_connectedDevice, resume),
        const BotaFactoryResetCompletion(
          commandId: 'resume-command',
          bindingGeneration: 2,
        ),
      );

      expect(platform.calls, [
        'reset:reset-command',
        'resumeUnjournaled:resume-command',
      ]);
    },
  );

  test('manager cancellation methods route to their native owners', () async {
    final platform = _FakePlatform();
    final client = BotaDeviceClient.forTesting(platform);

    await client.devices.cancelCurrentOperation();
    await client.provisioning.cancelCurrentOperation();
    await client.factoryReset.cancelCurrentOperation();
    await client.recordings.cancelCurrentOperation();
    await client.ota.cancelCurrentOperation();
    await client.wifi.cancelCurrentOperation();

    expect(platform.calls, [
      'cancelDevice',
      'cancelProvisioning',
      'cancelFactoryReset',
      'cancelRecording',
      'cancelOta',
      'cancelWifi',
    ]);
  });
}

const _connectedDevice = BotaConnectedDevice(
  id: 'device',
  serialNumber: 'serial',
  deviceType: BotaDeviceType.botaPin,
  firmwareVersion: '1.0.0',
  isProvisioned: true,
  connectionState: BotaConnectionState.connected,
  mtu: 256,
);

const _documentedBarrelExports = <String>{
  'BotaCommandGrant',
  'BotaUploadTransport',
  'BotaLocalWifiDelivery',
  'BotaDeliveryStatus',
  'BotaHandoverState',
  'BotaRecordingActivity',
  'BotaRecordingControlResult',
  'BotaSavedWifiCapabilities',
  'BotaSavedWifiNetwork',
  'BotaSavedWifiList',
  'BotaEncryptedUploadV2Recording',
  'BotaDeviceDiagnosticFault',
  'BotaDeviceDiagnosticExecution',
  'BotaDeviceDiagnosticRuntime',
  'BotaDeviceDiagnosticBreadcrumb',
  'BotaDeviceDiagnosticReport',
  'BotaDeviceDiagnosticEvent',
  'BotaDeviceDiagnosticsBatch',
  'BotaRecordingSpeechClient',
  'BotaRecordingSpeechSession',
  'BotaRecordingSpeechCaption',
  'BotaRecordingSpeechException',
  'BotaRecordingSpeechObserver',
  'BotaSpeechClient',
  'BotaSpeechSession',
  'BotaSpeechCaption',
  'BotaSpeechException',
  'BotaSpeechFinishedSource',
  'BotaSpeechListeningMode',
  'BotaSpeechObserver',
  'BotaSpeechOriginalView',
  'BotaSpeechRecovery',
  'BotaSpeechSelection',
  'BotaSpeechSourceFinish',
  'BotaSpeechState',
  'BotaSpeechTrack',
  'SdkClientContext',
  'BotaClientPresence',
  'BotaApplicationCallbacks',
  'BotaAudioCodec',
  'BotaBluetoothFallback',
  'BotaCapabilities',
  'BotaCapability',
  'BotaConfiguration',
  'BotaConnectedDevice',
  'BotaConnectionSettings',
  'BotaConnectionState',
  'BotaConnectionType',
  'BotaControlManager',
  'BotaDeprovisionResult',
  'BotaDeviceClient',
  'BotaDeviceFlags',
  'BotaDeviceLogLine',
  'BotaDeviceManager',
  'BotaDeviceRecording',
  'BotaDeviceState',
  'BotaDeviceStatus',
  'BotaDeviceType',
  'BotaDeviceUploadCompleted',
  'BotaDeviceUploadPreserved',
  'BotaDiscoveredDevice',
  'BotaEnabledConnections',
  'BotaErrorCode',
  'BotaFactoryResetCommand',
  'BotaFactoryResetCompletion',
  'BotaFactoryResetGrant',
  'BotaFactoryResetGrantCallback',
  'BotaFactoryResetGrantRequest',
  'BotaFactoryResetManager',
  'BotaFactoryResetResultAcknowledgement',
  'BotaFactoryResetResultCallback',
  'BotaFactoryResetResultRequest',
  'BotaFirmwareCallback',
  'BotaFirmwareImage',
  'BotaFirmwarePhase',
  'BotaFirmwareProgress',
  'BotaFirmwareRequest',
  'BotaFirmwareSource',
  'BotaLogManager',
  'BotaLteState',
  'BotaModemInfo',
  'BotaOperation',
  'BotaOtaManager',
  'BotaPairingState',
  'BotaPowerManagement',
  'BotaProvisioningFailure',
  'BotaProvisioningManager',
  'BotaProvisioningMaterial',
  'BotaProvisioningMaterialCallback',
  'BotaProvisioningMaterialRequest',
  'BotaReconnectHint',
  'BotaRecordingInitiator',
  'BotaRecordingManager',
  'BotaRecordingState',
  'BotaRecordingSyncCompleted',
  'BotaRecordingSyncEvent',
  'BotaRecordingSyncProgress',
  'BotaRecordingTransferMetadata',
  'BotaRecordingTransferProgress',
  'BotaSdkException',
  'BotaUploadOwnershipEvent',
  'BotaUploadOwnershipProgress',
  'BotaUploadOwnershipResolved',
  'BotaUploadOwnershipResult',
  'BotaWifiConfigResult',
  'BotaCountryConfigurationDelivery',
  'BotaCountryConfigurationDocument',
  'BotaCountryConfigurationResult',
  'BotaWifiConfigGrant',
  'BotaWifiPost',
  'BotaWifiSetupSession',
  'BotaWifiCredentials',
  'BotaWifiManager',
  'BotaWifiNetwork',
  'BotaWifiRadioState',
  'BotaWifiScanResult',
  'BotaWifiState',
  'BotaWifiStatus',
};

final class _FakePlatform implements BotaPlatform {
  @override
  Future<BotaPairingState> readPairingState(BotaConnectedDevice device) =>
      throw UnimplementedError();
  @override
  Future<BotaRecordingActivity?> readRecordingActivity(
    BotaConnectedDevice device,
  ) => throw UnimplementedError();
  @override
  Future<BotaDeprovisionResult> deprovisionAuthorized(
    BotaConnectedDevice device, {
    required BotaCommandGrant grant,
  }) => throw UnimplementedError();
  @override
  Future<BotaDeviceDiagnosticsBatch> readDiagnosticEvents(
    BotaConnectedDevice device,
  ) => throw UnimplementedError();
  @override
  Future<void> acknowledgeDiagnosticEvents(
    BotaConnectedDevice device, {
    required List<String> acceptedEventIds,
  }) => throw UnimplementedError();
  @override
  Future<List<BotaEncryptedUploadV2Recording>> listEncryptedUploadV2Recordings(
    BotaConnectedDevice device,
  ) => throw UnimplementedError();
  @override
  Future<BotaDeliveryStatus> startLocalWifiHandover(
    BotaConnectedDevice device,
    BotaEncryptedUploadV2Recording recording,
    BotaLocalWifiDelivery delivery, {
    void Function(BotaHandoverState)? onState,
  }) => throw UnimplementedError();
  @override
  Future<BotaDeliveryStatus> resumeLocalWifiDelivery(
    BotaLocalWifiDelivery delivery, {
    bool wake = false,
  }) => throw UnimplementedError();
  @override
  Future<BotaDeliveryStatus> confirmLocalWifiDelivery(
    BotaConnectedDevice device,
    BotaLocalWifiDelivery delivery,
  ) => throw UnimplementedError();

  @override
  Future<void> syncEncryptedRecordingV2(
    BotaConnectedDevice device,
    BotaEncryptedUploadV2Recording recording, {
    required String deviceId,
    required int bindingGeneration,
    required String operationId,
    BotaUploadTransport transport = BotaUploadTransport.ble,
  }) => throw UnimplementedError();
  @override
  Stream<BotaFirmwareProgress> updateAuthorized(
    BotaConnectedDevice device,
    BotaFirmwareImage image, {
    required String sha256,
    required Future<String> Function() grant,
  }) => throw UnimplementedError();
  @override
  Future<BotaRecordingControlResult> requestRecordingControl(
    BotaConnectedDevice device,
    String action,
    String? recordingUuid,
    BotaCommandGrant grant,
  ) => throw UnimplementedError();
  @override
  Future<BotaWifiSetupSession> openWifiSetup(
    BotaConnectedDevice device,
    String deviceId,
    int bindingGeneration,
    BotaWifiPost post,
  ) => throw UnimplementedError();
  @override
  Future<SdkClientContext?> nextClientPresence(String deviceId) async => null;
  final List<String> calls = [];

  @override
  Set<BotaCapability> get capabilities => BotaCapabilities.firstBeta;

  @override
  Future<void> configure(BotaConfiguration configuration) async {}

  @override
  Future<void> destroy() async {}

  @override
  Stream<BotaDiscoveredDevice> scan({
    Duration timeout = const Duration(seconds: 10),
    bool allowDuplicates = false,
  }) => const Stream.empty();

  @override
  Future<BotaConnectedDevice> connect(
    BotaDiscoveredDevice device, {
    String? serialNumber,
  }) => throw UnimplementedError();

  @override
  Future<BotaConnectedDevice> reconnect(
    String serialNumber, {
    BotaReconnectHint hint = const BotaReconnectHint(),
  }) => throw UnimplementedError();

  @override
  Future<void> disconnect() async {}

  @override
  Stream<BotaConnectedDevice?> get connections => const Stream.empty();

  @override
  Future<BotaDeviceStatus> readStatus() => throw UnimplementedError();

  @override
  Stream<BotaDeviceStatus> get status => const Stream.empty();

  @override
  Future<void> cancelDeviceOperation() async {
    calls.add('cancelDevice');
  }

  @override
  Future<void> startRecording(
    BotaConnectedDevice device, {
    required String grantBlob,
  }) async {
    calls.add('startRecording:$grantBlob');
  }

  @override
  Future<void> stopRecording(
    BotaConnectedDevice device, {
    required String grantBlob,
  }) async {
    calls.add('stopRecording:$grantBlob');
  }

  @override
  Future<BotaRecordingState> readRecordingState(BotaConnectedDevice device) =>
      throw UnimplementedError();

  @override
  Stream<BotaRecordingState> recordingState(BotaConnectedDevice device) =>
      const Stream.empty();

  @override
  Future<void> provision(BotaConnectedDevice device) async {}

  @override
  Future<BotaConnectionSettings> readConnectionSettings(
    BotaConnectedDevice device,
  ) => throw UnimplementedError();

  @override
  Future<void> writeConnectionSettings(
    BotaConnectedDevice device,
    BotaConnectionSettings settings,
  ) async {}

  @override
  Future<BotaDeprovisionResult> deprovision(
    BotaConnectedDevice device, {
    required String grantBlob,
  }) => throw UnimplementedError();

  @override
  Future<void> cancelProvisioningOperation() async {
    calls.add('cancelProvisioning');
  }

  @override
  Future<BotaFactoryResetCompletion> reset(
    BotaConnectedDevice device,
    BotaFactoryResetCommand command,
  ) async {
    calls.add('reset:${command.commandId}');
    return BotaFactoryResetCompletion(
      commandId: command.commandId,
      bindingGeneration: command.bindingGeneration,
    );
  }

  @override
  Future<BotaFactoryResetCompletion?> resumePending(
    BotaConnectedDevice device, {
    required int currentBindingGeneration,
  }) async {
    calls.add('resumePending:${device.id}:$currentBindingGeneration');
    return null;
  }

  @override
  Future<BotaFactoryResetCompletion> resumeUnjournaled(
    BotaConnectedDevice device,
    BotaFactoryResetCommand command,
  ) async {
    calls.add('resumeUnjournaled:${command.commandId}');
    return BotaFactoryResetCompletion(
      commandId: command.commandId,
      bindingGeneration: command.bindingGeneration,
    );
  }

  @override
  Future<void> cancelFactoryResetOperation() async {
    calls.add('cancelFactoryReset');
  }

  @override
  Future<List<BotaDeviceRecording>> listRecordings(
    BotaConnectedDevice device,
  ) async => const [];

  @override
  Stream<BotaRecordingSyncEvent> syncRecording(
    BotaConnectedDevice device,
    BotaDeviceRecording recording, {
    required String sinkId,
    bool confirmOnCompletion = false,
  }) => const Stream.empty();

  @override
  Future<BotaRecordingTransferMetadata?> takeTransferMetadata(
    String sinkId,
  ) async => null;

  @override
  Future<void> confirmRecording(
    BotaConnectedDevice device,
    String recordingId,
  ) async {
    calls.add('confirm:$recordingId');
  }

  @override
  Stream<BotaUploadOwnershipEvent> observeUploadOwnership(
    BotaConnectedDevice device, {
    required String recordingId,
    required String uploadId,
    required String destinationId,
  }) => const Stream.empty();

  @override
  Future<void> cancelRecordingOperation() async {
    calls.add('cancelRecording');
  }

  @override
  Stream<BotaFirmwareProgress> updateFirmware(
    BotaConnectedDevice device,
    BotaFirmwareImage image,
  ) => const Stream.empty();

  @override
  Future<void> cancelOtaOperation() async {
    calls.add('cancelOta');
  }

  @override
  Stream<BotaDeviceLogLine> streamLogs(BotaConnectedDevice device) =>
      const Stream.empty();

  @override
  Future<void> stopLogs() async {}

  @override
  Future<bool> isProvisioned(BotaConnectedDevice device) =>
      throw UnimplementedError();

  @override
  Future<String?> readAuthNonce(BotaConnectedDevice device) =>
      throw UnimplementedError();

  @override
  Future<BotaCountryConfigurationResult> applyCountryConfiguration(
    BotaConnectedDevice device,
    BotaCountryConfigurationDelivery delivery,
  ) => throw UnimplementedError();

  @override
  Future<int> readWifiProvisioningVersion(BotaConnectedDevice device) =>
      throw UnimplementedError();

  @override
  Future<BotaWifiConfigResult> configureSecureWifi(
    BotaConnectedDevice device,
    BotaWifiCredentials credentials, {
    required BotaWifiConfigGrant grant,
    required bool useSaved,
  }) => throw UnimplementedError();

  @override
  Future<BotaWifiConfigResult> configureWifi(
    BotaConnectedDevice device,
    BotaWifiCredentials credentials, {
    required String grantBlob,
  }) => throw UnimplementedError();

  @override
  Future<BotaWifiConfigResult> disconnectWifi(BotaConnectedDevice device) =>
      throw UnimplementedError();

  @override
  Future<BotaWifiStatus> readWifiStatus(BotaConnectedDevice device) =>
      throw UnimplementedError();

  @override
  Stream<BotaWifiStatus> wifiStatus(BotaConnectedDevice device) =>
      const Stream.empty();

  @override
  Future<BotaWifiScanResult> scanWifi(BotaConnectedDevice device) =>
      throw UnimplementedError();

  @override
  Future<void> cancelWifiOperation() async {
    calls.add('cancelWifi');
  }
}
