import BotaAppSDK
import Foundation

@main
enum AppleConsumer {
    static func main() {
        precondition(BotaAppleSDKVersion.current == "2.0.0-beta.28")
        _ = BotaConfiguration()
        _ = BotaDeviceClient()
        print("BotaAppSDK \(BotaAppleSDKVersion.current) consumer import passed")
    }
}

private func typeCheckPublicFacade(
    client: BotaDeviceClient,
    device: ConnectedDevice,
    recording: DeviceRecording,
    firmware: FirmwareImage,
    sha256: String,
    firmwareGrant: @escaping @Sendable () async throws -> String,
    recordingGrant: @escaping DeviceGrantProvider,
    removeGrant: @escaping DeviceGrantProvider,
    resetGrant: @escaping FactoryResetGrantProvider
) async throws {
    let _: AsyncThrowingStream<DiscoveredDevice, Error> = try await client.devices.startScan()
    let _: ConnectedDevice = try await client.devices.reconnect(serialNumber: device.serialNumber)
    let _: AsyncThrowingStream<RecordingSyncEvent, Error> = try await client.recordings.syncRecording(
        device,
        recording: recording
    )
    let _: AsyncThrowingStream<UploadOwnershipEvent, Error> = try await client.recordings.observeUploadOwnership(
        device,
        recordingUUID: recording.uuid,
        uploadID: "upload-id",
        destinationID: "destination-id"
    )
    let _: AsyncThrowingStream<FirmwareUpdateProgress, Error> = try await client.ota.updateFirmware(
        device,
        image: firmware, sha256: sha256, grant: firmwareGrant
    )
    let _: AsyncThrowingStream<DeviceLogLine, Error> = try await client.logs.streamLogs(device)
    let _: RecordingControlResult = try await client.controls.requestStartRecordingWhenIdle(device, grant: recordingGrant)
    if let activity = try await client.controls.readRecordingActivity(from: device), let id = activity.recordingUUID {
        if activity.pauseSupported, activity.state == "recording" {
            let _: RecordingControlResult = try await client.controls.requestPauseRecording(
                device, recordingUUID: id, grant: recordingGrant
            )
        } else if activity.pauseSupported, activity.state == "paused" {
            let _: RecordingControlResult = try await client.controls.requestResumeRecording(
                device, recordingUUID: id, grant: recordingGrant
            )
        }
        let _: RecordingControlResult = try await client.controls.requestStopRecording(
            device, recordingUUID: id, grant: recordingGrant
        )
    }
    let _: RecordingState = try await client.controls.readRecordingState(from: device)
    let _: AsyncThrowingStream<RecordingState, Error> = try await client.controls.recordingStateUpdates(
        for: device
    )
    let _: DeprovisionResult = try await client.provisioning.deprovision(
        device,
        grant: removeGrant
    )
    let _: FactoryResetCompletion = try await client.factoryReset.factoryReset(
        device,
        commandID: "command-id",
        grantID: "grant-id",
        bindingGeneration: 1
    ) { request in try await resetGrant(request) }
}

/// Call only the phase chosen by the host. The cloud phase needs no Bluetooth connection.
private func localRecording(
    client: BotaDeviceClient, device: ConnectedDevice, recording: EncryptedUploadV2Recording,
    operationID: UUID, generation: Int64, phase: String, owner: LocalWiFiHandover,
    provider: @escaping EncryptedUploadV2ProfileProvider
) async throws -> String {
    switch phase {
    case "retain_ble":
        try await client.recordings.syncLocalWiFiRecordingV2(device, recording: recording, operationID: operationID,
            bindingGeneration: generation, controlGrant: owner.grant, provider: provider)
        return "confirmed"
    case "takeover":
        return try await client.recordings.syncLocalWiFiHandoverV2(device, recording: recording, operationID: operationID,
            bindingGeneration: generation, handover: owner, provider: provider)
    case "resume":
        return try await client.recordings.resumeLocalWiFiDelivery(handover: owner, wake: true)
    case "confirm":
        return try await client.recordings.confirmLocalWiFiDelivery(device, recording: recording, operationID: operationID,
            bindingGeneration: generation, handover: owner, provider: provider)
    default: throw URLError(.unsupportedURL)
    }
}
