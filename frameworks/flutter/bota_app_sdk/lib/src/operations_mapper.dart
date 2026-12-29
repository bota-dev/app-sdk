import 'generated/bota_api.g.dart';
import 'models/device_operations.dart';

abstract final class OperationsMapper {
  static BotaDeliveryKeyMessage deliveryKey(BotaLocalWifiDelivery key) =>
      BotaDeliveryKeyMessage(
        deviceId: key.deviceId,
        serialNumber: key.serialNumber,
        bindingGeneration: key.bindingGeneration,
        operationId: key.operationId,
      );

  static BotaDeliveryStatus deliveryStatus(BotaDeliveryStatusMessage status) =>
      switch (status.name) {
        'pending_upload' => BotaDeliveryStatus.pendingUpload,
        'pending_confirmation' => BotaDeliveryStatus.pendingConfirmation,
        'await_publication' => BotaDeliveryStatus.awaitPublication,
        'needs_reconciliation' => BotaDeliveryStatus.needsReconciliation,
        'needs_device' => BotaDeliveryStatus.needsDevice,
        'stopped' => BotaDeliveryStatus.stopped,
        'dormant' => BotaDeliveryStatus.dormant,
        'confirmed' => BotaDeliveryStatus.confirmed,
        _ => throw const FormatException('Unknown delivery state'),
      };

  static BotaRecordingActivity recordingActivity(
    BotaRecordingActivityMessage value,
  ) => BotaRecordingActivity(
    state: value.state,
    recordingUuid: value.recordingUuid,
    mediaDurationMs: value.mediaDurationMs,
    pauseSupported: value.pauseSupported,
  );

  static BotaRecordingControlResult recordingControlResult(
    BotaRecordingControlResultMessage value,
  ) => BotaRecordingControlResult(success: value.success, error: value.error);

  static BotaSavedWifiCapabilities savedWifiCapabilities(
    BotaSavedWifiCapabilitiesMessage value,
  ) => BotaSavedWifiCapabilities(
    list: value.list,
    forget: value.forget,
    maxForgetSsidBytes: value.maxForgetSsidBytes,
  );

  static BotaSavedWifiNetwork savedWifiNetwork(
    BotaSavedWifiNetworkMessage value,
  ) => BotaSavedWifiNetwork(
    reference: value.reference,
    source: value.source,
    isCurrent: value.isCurrent,
    canForget: value.canForget,
    ssid: value.ssid,
  );

  static BotaSavedWifiList savedWifiList(BotaSavedWifiListMessage value) =>
      BotaSavedWifiList(
        snapshotId: value.snapshotId,
        networks: value.networks.map(savedWifiNetwork).toList(),
      );

  static BotaEncryptedUploadV2Recording encryptedUploadV2Recording(
    BotaEncryptedUploadV2RecordingMessage value,
  ) => BotaEncryptedUploadV2Recording(
    uuid: value.uuid,
    generation: value.generation,
    ciphertextLength: value.ciphertextLength,
    ciphertextSha256: value.ciphertextSha256,
    startedAtMs: value.startedAtMs,
    durationMs: value.durationMs,
    plaintextLength: value.plaintextLength,
    storageFormat: value.storageFormat,
    markersRequired: value.markersRequired,
  );

  static BotaDeviceDiagnosticFault deviceDiagnosticFault(
    BotaDeviceDiagnosticFaultMessage value,
  ) => BotaDeviceDiagnosticFault(
    cpuId: value.cpuId,
    cpuEmu: value.cpuEmu,
    coreEmu: value.coreEmu,
    hsbEmu: value.hsbEmu,
    audioEmu: value.audioEmu,
    wirelessEmu: value.wirelessEmu,
  );

  static BotaDeviceDiagnosticExecution deviceDiagnosticExecution(
    BotaDeviceDiagnosticExecutionMessage value,
  ) => BotaDeviceDiagnosticExecution(
    task: value.task,
    reti: value.reti,
    rets: value.rets,
    pcTrace: value.pcTrace,
  );

  static BotaDeviceDiagnosticRuntime deviceDiagnosticRuntime(
    BotaDeviceDiagnosticRuntimeMessage value,
  ) => BotaDeviceDiagnosticRuntime(
    heapFreeBytes: value.heapFreeBytes,
    taskStackRemainingBytes: value.taskStackRemainingBytes,
  );

  static BotaDeviceDiagnosticBreadcrumb deviceDiagnosticBreadcrumb(
    BotaDeviceDiagnosticBreadcrumbMessage value,
  ) => BotaDeviceDiagnosticBreadcrumb(
    deltaMs: value.deltaMs,
    code: value.code,
    arg0: value.arg0,
  );

  static BotaDeviceDiagnosticReport deviceDiagnosticReport(
    BotaDeviceDiagnosticReportMessage value,
  ) => BotaDeviceDiagnosticReport(
    fault: deviceDiagnosticFault(value.fault),
    execution: deviceDiagnosticExecution(value.execution),
    runtime: value.runtime == null
        ? null
        : deviceDiagnosticRuntime(value.runtime!),
    breadcrumbs: value.breadcrumbs?.map(deviceDiagnosticBreadcrumb).toList(),
  );

  static BotaDeviceDiagnosticEvent deviceDiagnosticEvent(
    BotaDeviceDiagnosticEventMessage value,
  ) => BotaDeviceDiagnosticEvent(
    eventId: value.eventId,
    eventType: value.eventType,
    reasonCode: value.reasonCode,
    uptimeMs: value.uptimeMs,
    signature: value.signature,
    firmwareBuildId: value.firmwareBuildId,
    subsystem: value.subsystem,
    stateBeforeEvent: value.stateBeforeEvent,
    report: value.report == null ? null : deviceDiagnosticReport(value.report!),
  );

  static BotaDeviceDiagnosticsBatch deviceDiagnosticsBatch(
    BotaDeviceDiagnosticsBatchMessage value,
  ) => BotaDeviceDiagnosticsBatch(
    schemaVersion: value.schemaVersion,
    events: value.events.map(deviceDiagnosticEvent).toList(),
  );

  static BotaEncryptedUploadV2RecordingMessage selection(
    BotaEncryptedUploadV2Recording value,
  ) => BotaEncryptedUploadV2RecordingMessage(
    uuid: value.uuid,
    generation: value.generation,
    ciphertextLength: value.ciphertextLength,
    ciphertextSha256: value.ciphertextSha256,
    startedAtMs: value.startedAtMs,
    durationMs: value.durationMs,
    plaintextLength: value.plaintextLength,
    storageFormat: value.storageFormat,
    markersRequired: value.markersRequired,
  );
}
