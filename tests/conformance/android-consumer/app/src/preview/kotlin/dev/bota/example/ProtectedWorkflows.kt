package dev.bota.example

import dev.bota.sdk.BotaDeviceClient
import dev.bota.sdk.FirmwareImage
import dev.bota.sdk.model.ConnectedDevice

/** Compile the additive native APIs from the AAR without an internal SDK dependency. */
public suspend fun typeCheckProtectedWorkflows(
    client: BotaDeviceClient,
    device: ConnectedDevice,
    session: dev.bota.sdk.WiFiSetupSession,
    id: String,
    image: FirmwareImage,
    digest: String,
    grant: suspend (String) -> String,
    firmwareGrant: suspend () -> String,
    recording: dev.bota.sdk.EncryptedUploadV2Recording,
    operationId: java.util.UUID,
    generation: Long,
    controlGrant: suspend (String) -> String,
    profile: dev.bota.sdk.EncryptedUploadV2ProfileProvider,
    handover: dev.bota.sdk.LocalWiFiHandover,
) {
    val capabilities = session.savedCapabilities()
    if (capabilities.list) {
        val list = session.listSaved()
        val target = list.networks.firstOrNull { it.source == "personal" && it.canForget }
        if (capabilities.forget && target != null) session.forget(list.snapshotId, target.reference, target.ssid)
    }
    client.controls.readRecordingActivity(device)
    client.controls.requestStartRecording(device, grant)
    client.controls.requestStopRecording(device, grant)
    client.controls.requestStartRecordingWhenIdle(device, grant)
    client.controls.requestPauseRecording(device, id, grant)
    client.controls.requestResumeRecording(device, id, grant)
    client.controls.requestStopRecording(device, id, grant)
    client.ota.updateFirmware(device, image, digest, firmwareGrant)
    client.recordings.syncLocalWiFiRecordingV2(device, recording, operationId, generation, controlGrant, profile)
    client.recordings.syncLocalWiFiHandoverV2(device, recording, operationId, generation, handover, profile)
    client.recordings.resumeLocalWiFiDelivery(handover, wake = true)
    client.recordings.confirmLocalWiFiDelivery(device, recording, operationId, generation, handover, profile)
    client.provisioning.deprovision(device, grant)
}
