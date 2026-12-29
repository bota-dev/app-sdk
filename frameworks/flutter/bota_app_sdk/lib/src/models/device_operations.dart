/// One fresh nonce from the selected device. Supply a grant for this action only.
typedef BotaCommandGrant = Future<String> Function(String nonce);

enum BotaUploadTransport { ble, localWifi }

/// Durable lookup key for one capture. The native host verifies ownership
/// and restores the exact recording from its private journal after restart.
final class BotaLocalWifiDelivery {
  const BotaLocalWifiDelivery({
    required this.deviceId,
    required this.serialNumber,
    required this.bindingGeneration,
    required this.operationId,
  });
  final String deviceId;
  final String serialNumber;
  final int bindingGeneration;
  final String operationId;
}

/// Only active proves takeover. The native SDK owns Bluetooth release.
enum BotaHandoverState { pending, active }

/// Keep the recovery key until authenticated confirmation succeeds.
enum BotaDeliveryStatus {
  pendingUpload,
  needsReconciliation,
  needsDevice,
  awaitPublication,
  pendingConfirmation,
  stopped,
  dormant,
  confirmed,
}

final class BotaRecordingActivity {
  const BotaRecordingActivity({
    required this.state,
    this.recordingUuid,
    this.mediaDurationMs,
    required this.pauseSupported,
  });
  final String state;
  final String? recordingUuid;
  final int? mediaDurationMs;
  final bool pauseSupported;
}

final class BotaRecordingControlResult {
  const BotaRecordingControlResult({required this.success, this.error});
  final bool success;
  final String? error;
}

final class BotaSavedWifiCapabilities {
  const BotaSavedWifiCapabilities({
    required this.list,
    required this.forget,
    required this.maxForgetSsidBytes,
  });
  final bool list;
  final bool forget;
  final int maxForgetSsidBytes;
}

final class BotaSavedWifiNetwork {
  const BotaSavedWifiNetwork({
    required this.reference,
    required this.source,
    required this.isCurrent,
    required this.canForget,
    required this.ssid,
  });
  final int reference;
  final String source;
  final bool isCurrent;
  final bool canForget;
  final String ssid;
}

final class BotaSavedWifiList {
  BotaSavedWifiList({
    required this.snapshotId,
    required List<BotaSavedWifiNetwork> networks,
  }) : networks = List.unmodifiable(networks);
  final String snapshotId;
  final List<BotaSavedWifiNetwork> networks;
}

final class BotaEncryptedUploadV2Recording {
  const BotaEncryptedUploadV2Recording({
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
  final String uuid;
  final int generation;
  final int ciphertextLength;
  final String ciphertextSha256;
  final int startedAtMs;
  final int durationMs;
  final int plaintextLength;
  final int storageFormat;
  final bool markersRequired;
}

final class BotaDeviceDiagnosticFault {
  const BotaDeviceDiagnosticFault({
    required this.cpuId,
    required this.cpuEmu,
    required this.coreEmu,
    required this.hsbEmu,
    required this.audioEmu,
    required this.wirelessEmu,
  });
  final int cpuId;
  final String cpuEmu;
  final String coreEmu;
  final String hsbEmu;
  final String audioEmu;
  final String wirelessEmu;
}

final class BotaDeviceDiagnosticExecution {
  BotaDeviceDiagnosticExecution({
    this.task,
    this.reti,
    this.rets,
    required List<String> pcTrace,
  }) : pcTrace = List.unmodifiable(pcTrace);
  final String? task;
  final String? reti;
  final String? rets;
  final List<String> pcTrace;
}

final class BotaDeviceDiagnosticRuntime {
  const BotaDeviceDiagnosticRuntime({
    this.heapFreeBytes,
    this.taskStackRemainingBytes,
  });
  final int? heapFreeBytes;
  final int? taskStackRemainingBytes;
}

final class BotaDeviceDiagnosticBreadcrumb {
  const BotaDeviceDiagnosticBreadcrumb({
    required this.deltaMs,
    required this.code,
    required this.arg0,
  });
  final int deltaMs;
  final String code;
  final int arg0;
}

final class BotaDeviceDiagnosticReport {
  BotaDeviceDiagnosticReport({
    required this.fault,
    required this.execution,
    this.runtime,
    List<BotaDeviceDiagnosticBreadcrumb>? breadcrumbs,
  }) : breadcrumbs = breadcrumbs == null
           ? null
           : List.unmodifiable(breadcrumbs);
  final BotaDeviceDiagnosticFault fault;
  final BotaDeviceDiagnosticExecution execution;
  final BotaDeviceDiagnosticRuntime? runtime;
  final List<BotaDeviceDiagnosticBreadcrumb>? breadcrumbs;
}

final class BotaDeviceDiagnosticEvent {
  const BotaDeviceDiagnosticEvent({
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
  final String eventId;
  final String eventType;
  final String reasonCode;
  final int uptimeMs;
  final String signature;
  final String firmwareBuildId;
  final String subsystem;
  final String stateBeforeEvent;
  final BotaDeviceDiagnosticReport? report;
}

final class BotaDeviceDiagnosticsBatch {
  BotaDeviceDiagnosticsBatch({
    required this.schemaVersion,
    required List<BotaDeviceDiagnosticEvent> events,
  }) : events = List.unmodifiable(events);
  final int schemaVersion;
  final List<BotaDeviceDiagnosticEvent> events;
}
