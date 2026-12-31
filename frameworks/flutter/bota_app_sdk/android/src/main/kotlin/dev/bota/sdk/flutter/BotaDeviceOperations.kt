package dev.bota.sdk.flutter

import dev.bota.sdk.EncryptedUploadV2ProfileProvider
import dev.bota.sdk.EncryptedUploadV2Recording
import dev.bota.sdk.LocalWiFiHandover
import dev.bota.sdk.model.DeviceDiagnosticsBatch
import java.util.UUID

/** The app must authorize this exact owner, generation, device, catalog selection and operation. */
public class BotaFlutterUploadScope internal constructor(
    public val deviceId: String,
    public val serialNumber: String,
    public val bindingGeneration: Long,
    public val recording: EncryptedUploadV2Recording,
    public val operationId: UUID,
    public val localWifi: Boolean,
)

/** Native staging, grant, manifest and receipt callbacks. Never route those values through Dart. */
public class BotaFlutterUploadAuthorization(
    public val provider: EncryptedUploadV2ProfileProvider,
    public val controlGrant: (suspend (String) -> String)? = null,
)

public fun interface BotaFlutterUploadAuthorizer {
    public suspend fun authorize(scope: BotaFlutterUploadScope): BotaFlutterUploadAuthorization
}

public enum class BotaFlutterDeliveryAction { START, RESUME, CONFIRM }

/** Resolve one durable, server-verified operation. Only START has a live selection. */
public class BotaFlutterDeliveryScope internal constructor(
    public val deviceId: String,
    public val serialNumber: String,
    public val bindingGeneration: Long,
    public val operationId: UUID,
    public val action: BotaFlutterDeliveryAction,
    public val selection: EncryptedUploadV2Recording?,
)

/** Recover the original entry even if the device now hides a pending confirmation. */
public class BotaFlutterDeliveryAuthorization(
    public val handover: LocalWiFiHandover,
    public val recording: EncryptedUploadV2Recording,
    public val provider: EncryptedUploadV2ProfileProvider,
)

public fun interface BotaFlutterDeliveryAuthorizer {
    public suspend fun authorize(scope: BotaFlutterDeliveryScope): BotaFlutterDeliveryAuthorization
}

internal fun BotaFlutterDeliveryAction.result(value: String): BotaDeliveryStatusMessage {
    val allowed = when (this) {
        BotaFlutterDeliveryAction.START -> value == "pending_upload"
        BotaFlutterDeliveryAction.RESUME -> value in setOf(
            "needs_reconciliation", "needs_device", "await_publication", "pending_confirmation",
            "pending_upload", "stopped", "dormant",
        )
        BotaFlutterDeliveryAction.CONFIRM -> value == "confirmed"
    }
    check(allowed) { "Invalid native delivery outcome" }
    return BotaDeliveryStatusMessage(value)
}

internal fun EncryptedUploadV2Recording.message() = BotaEncryptedUploadV2RecordingMessage(
    uuid, generation.toLong(), BotaAndroidMapper.signedLong(ciphertextLength),
    ciphertextSha256.joinToString("") { "%02x".format(it) },
    BotaAndroidMapper.signedLong(startedAtMs), BotaAndroidMapper.signedLong(durationMs),
    BotaAndroidMapper.signedLong(plaintextLength), storageFormat.toLong(), markersRequired,
)

internal fun DeviceDiagnosticsBatch.message() = BotaDeviceDiagnosticsBatchMessage(
    schemaVersion.toLong(),
    events.map { event ->
        BotaDeviceDiagnosticEventMessage(
            event.eventId, event.eventType, event.reasonCode, event.uptimeMs.toLong(),
            event.signature, event.firmwareBuildId, event.subsystem, event.stateBeforeEvent,
            event.report?.let { report ->
                BotaDeviceDiagnosticReportMessage(
                    report.fault.run {
                        BotaDeviceDiagnosticFaultMessage(cpuId.toLong(), cpuEmu, coreEmu, hsbEmu, audioEmu, wirelessEmu)
                    },
                    report.execution.run { BotaDeviceDiagnosticExecutionMessage(task, reti, rets, pcTrace) },
                    report.runtime?.run {
                        BotaDeviceDiagnosticRuntimeMessage(heapFreeBytes?.toLong(), taskStackRemainingBytes?.toLong())
                    },
                    report.breadcrumbs?.map {
                        BotaDeviceDiagnosticBreadcrumbMessage(it.deltaMs.toLong(), it.code, it.arg0.toLong())
                    },
                )
            },
        )
    },
)
