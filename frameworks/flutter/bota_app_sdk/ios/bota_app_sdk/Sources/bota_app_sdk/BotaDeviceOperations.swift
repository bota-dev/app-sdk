import BotaAppSDK
import Foundation

/// The native host authorizes one operation and keeps its upload secrets native.
public struct BotaFlutterUploadScope: Sendable {
  public let deviceID: String
  public let serialNumber: String
  public let bindingGeneration: Int64
  public let recording: EncryptedUploadV2Recording
  public let operationID: UUID
  public let localWifi: Bool
}

public struct BotaFlutterUploadAuthorization: Sendable {
  public let provider: EncryptedUploadV2ProfileProvider
  public let controlGrant: (@Sendable (Data) async throws -> Data)?

  public init(
    provider: @escaping EncryptedUploadV2ProfileProvider,
    controlGrant: (@Sendable (Data) async throws -> Data)? = nil
  ) {
    self.provider = provider
    self.controlGrant = controlGrant
  }
}

public typealias BotaFlutterUploadAuthorizer = @Sendable (
  BotaFlutterUploadScope
) async throws -> BotaFlutterUploadAuthorization

public enum BotaFlutterDeliveryAction: Sendable {
  case start, resume, confirm

  func result(_ value: String) throws -> BotaDeliveryStatusMessage {
    switch (self, value) {
    case (.start, "pending_upload"), (.confirm, "confirmed"),
         (.resume, "needs_reconciliation"), (.resume, "needs_device"),
         (.resume, "await_publication"), (.resume, "pending_confirmation"),
         (.resume, "pending_upload"), (.resume, "stopped"), (.resume, "dormant"):
      return .init(name: value)
    default: throw BotaBridgeError(code: "invalid_request", detail: "Invalid native delivery outcome")
    }
  }
}

/// Resolve one durable, server-verified operation. Only start has a live selection.
public struct BotaFlutterDeliveryScope: Sendable {
  public let deviceID: String
  public let serialNumber: String
  public let bindingGeneration: Int64
  public let operationID: UUID
  public let action: BotaFlutterDeliveryAction
  public let selection: EncryptedUploadV2Recording?
}

/// Recover the original entry even if the device now hides a pending confirmation.
public struct BotaFlutterDeliveryAuthorization: Sendable {
  public let handover: LocalWiFiHandover
  public let recording: EncryptedUploadV2Recording
  public let provider: EncryptedUploadV2ProfileProvider

  public init(handover: LocalWiFiHandover, recording: EncryptedUploadV2Recording,
              provider: @escaping EncryptedUploadV2ProfileProvider) {
    self.handover = handover
    self.recording = recording
    self.provider = provider
  }
}

public typealias BotaFlutterDeliveryAuthorizer = @Sendable (
  BotaFlutterDeliveryScope
) async throws -> BotaFlutterDeliveryAuthorization

extension EncryptedUploadV2Recording {
  func flutterMessage() throws -> BotaEncryptedUploadV2RecordingMessage {
    .init(
      uuid: uuid, generation: Int64(generation),
      ciphertextLength: try BotaAppleMapper.int64(ciphertextLength),
      ciphertextSha256: ciphertextSHA256.map { String(format: "%02x", $0) }.joined(),
      startedAtMs: try BotaAppleMapper.int64(startedAtMs),
      durationMs: try BotaAppleMapper.int64(durationMs),
      plaintextLength: try BotaAppleMapper.int64(plaintextLength),
      storageFormat: Int64(storageFormat), markersRequired: markersRequired)
  }
}

extension DeviceDiagnosticsBatch {
  func flutterMessage() -> BotaDeviceDiagnosticsBatchMessage {
    .init(schemaVersion: Int64(schemaVersion), events: events.map { event in
      .init(
        eventId: event.eventId, eventType: event.eventType, reasonCode: event.reasonCode,
        uptimeMs: Int64(event.uptimeMs), signature: event.signature, firmwareBuildId: event.firmwareBuildId,
        subsystem: event.subsystem, stateBeforeEvent: event.stateBeforeEvent,
        report: event.report.map { report in
          let fault = report.fault
          let execution = report.execution
          return .init(
            fault: .init(cpuId: Int64(fault.cpuId), cpuEmu: fault.cpuEmu, coreEmu: fault.coreEmu,
                         hsbEmu: fault.hsbEmu, audioEmu: fault.audioEmu, wirelessEmu: fault.wirelessEmu),
            execution: .init(task: execution.task, reti: execution.reti, rets: execution.rets, pcTrace: execution.pcTrace),
            runtime: report.runtime.map {
              .init(heapFreeBytes: $0.heapFreeBytes.map(Int64.init),
                    taskStackRemainingBytes: $0.taskStackRemainingBytes.map(Int64.init))
            },
            breadcrumbs: report.breadcrumbs?.map {
              .init(deltaMs: Int64($0.deltaMs), code: $0.code, arg0: Int64($0.arg0))
            })
        })
    })
  }
}
