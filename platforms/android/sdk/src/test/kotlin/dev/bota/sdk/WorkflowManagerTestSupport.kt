package dev.bota.sdk

import dev.bota.sdk.internal.DeviceRuntime
import dev.bota.sdk.internal.core.CoreCapabilities
import dev.bota.sdk.internal.core.CoreCommand
import dev.bota.sdk.internal.core.CoreField
import dev.bota.sdk.internal.core.CoreNotification
import dev.bota.sdk.internal.core.CoreNotificationKind
import dev.bota.sdk.internal.core.CoreWorkflowRunner
import dev.bota.sdk.internal.core.toNativePacket
import dev.bota.sdk.model.ConnectedDevice
import dev.bota.sdk.model.ConnectionState
import dev.bota.sdk.model.DeviceRecording
import dev.bota.sdk.model.DeviceType
import dev.bota.sdk.model.TransferCommand
import java.nio.file.Path
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import okhttp3.Request
import dev.bota.sdk.internal.host.EncryptedUploadV2TerminalOutcome
import dev.bota.sdk.internal.workflowError

internal class ManagerWorkflowRunner(
    private val responses: (CoreCommand) -> List<CoreNotification> = { emptyList() },
    private val keepOpen: (CoreCommand) -> Boolean = { false },
    private val failure: (CoreCommand) -> Throwable? = { null },
) : CoreWorkflowRunner {
    val commands = mutableListOf<CoreCommand>()
    val cancelledIds = mutableListOf<UUID>()
    var cancellationSettlement: CoreNotification? = null
    private val settlements = Channel<CoreNotification>(Channel.UNLIMITED)

    override fun run(command: CoreCommand, capabilities: CoreCapabilities): Flow<CoreNotification> = flow {
        commands += command
        responses(command).forEach { emit(it) }
        failure(command)?.let { throw it }
        if (keepOpen(command)) emit(settlements.receive())
    }

    override suspend fun cancel(cancellationId: UUID) {
        cancelledIds += cancellationId
        cancellationSettlement?.let { settlements.send(it) }
    }

    override suspend fun cancelAndReportExactSettlement(cancellationId: UUID): Boolean {
        cancel(cancellationId)
        val settlement = cancellationSettlement
        if (settlement?.kind == CoreNotificationKind.Failed) throw settlement.workflowError()
        return settlement != null
    }

    override fun close() = Unit
}

internal class ManagerRuntimeFixture(
    val runner: ManagerWorkflowRunner,
    private val holdRecordingList: Boolean = false,
) {
    val device = ConnectedDevice(
        id = "peripheral-1",
        serialNumber = "EVFXXW67KP",
        deviceType = DeviceType.BotaNote,
        firmwareVersion = "1.0.17",
        isProvisioned = true,
        connectionState = ConnectionState.Connected,
        mtu = 185,
    )
    val recording = DeviceRecording(
        uuid = "00112233445566778899aabbccddeeff",
        startedAt = Instant.ofEpochSecond(1_700_000_000),
        durationMs = 2_000u,
        fileSizeBytes = 4_096u,
        codec = dev.bota.sdk.model.WireValue.Known(dev.bota.sdk.model.AudioCodec.Opus16k),
        isEncrypted = true,
    )
    val actions = mutableListOf<String>()
    val subscribedCharacteristics = mutableListOf<Pair<UUID, UUID>>()
    val writtenCharacteristics = mutableListOf<Pair<UUID, UUID>>()
    val unsubscribedCharacteristics = mutableListOf<Pair<UUID, UUID>>()
    val sinkPaths = mutableMapOf<String, Path>()
    val removedSinks = mutableListOf<String>()
    val streamingSinks = mutableListOf<String>()
    val removedStreamingSinks = mutableListOf<String>()
    val firmwarePaths = mutableMapOf<ULong, Path>()
    val removedFirmware = mutableListOf<ULong>()
    var recordingList = listOf(recording)
    var encryptedV2Calls: MutableList<String>? = null
    var encryptedV2CapabilityGate: (suspend () -> Unit)? = null
    var encryptedV2TerminateFailure: Throwable? = null
    var encryptedV2Catalog = emptyList<EncryptedUploadV2Recording>()
    var encryptedV2CatalogFailure: Throwable? = null
    var encryptedV2CapabilityPresent = true
    var encryptedV2AdmissionFailure: Throwable? = null
    var encryptedV2Generation = 1L
    var recordingChallenge: ByteArray? = null
    var encryptedV2NonceRead: suspend () -> ByteArray = { ByteArray(16) { 9 } }

    val runtime = DeviceRuntime(
        engine = runner,
        capabilities = CoreCapabilities.Bluetooth + CoreCapabilities.Timer +
            CoreCapabilities.RecordingSink + CoreCapabilities.NetworkTransfer +
            CoreCapabilities.FirmwareBlob,
        authorize = {},
        disconnect = {},
        readStatus = { error("unused") },
        statusUpdates = { error("unused") },
        stopStatusUpdates = {},
        decodeStatus = { error("unused") },
        closeResources = {},
        directRead = { _, _, characteristic ->
            if (characteristic.toString().equals(dev.bota.sdk.internal.bluetooth.ProtocolIdentifiers.CHAR_RECORDING_ACCESS_CHALLENGE, true)) {
                recordingChallenge ?: throw dev.bota.sdk.internal.bluetooth.BluetoothCharacteristicNotFoundException()
            } else encryptedV2NonceRead()
        },
        directWrite = { _, service, characteristic, _ ->
            writtenCharacteristics += service to characteristic
            actions += "write"
        },
        directSubscribe = { _, service, characteristic ->
            subscribedCharacteristics += service to characteristic
            actions += "subscribe"
            flow {
                actions += "collect"
                if (holdRecordingList) awaitCancellation()
                emit(byteArrayOf(1))
            }
        },
        directUnsubscribe = { _, service, characteristic ->
            unsubscribedCharacteristics += service to characteristic
            actions += "unsubscribe"
        },
        parseRecordingList = { recordingList },
        createTransferCommand = { command ->
            actions += "encode-${command::class.simpleName}"
            byteArrayOf(2)
        },
        registerRecordingSink = { sinkId ->
            Path.of("/tmp/bota-test-$sinkId.recording").also { sinkPaths[sinkId] = it }
        },
        unregisterRecordingSink = { sinkId -> removedSinks += sinkId },
        registerStreamingSink = { sinkId, _, _, _, _ -> streamingSinks += sinkId },
        unregisterStreamingSink = { sinkId -> removedStreamingSinks += sinkId },
        registerFirmwareDownload = { id, _: Request, _ ->
            Path.of("/tmp/bota-test-$id.firmware").also { firmwarePaths[id] = it }
        },
        unregisterFirmwareDownload = { id -> removedFirmware += id },
        readEncryptedUploadV2Capabilities = {
            encryptedV2Calls?.add("capability")
            encryptedV2CapabilityGate?.invoke()
            EncryptedUploadV2CapabilitySnapshot(
                byteArrayOf(3), ByteArray(32),
                EncryptedUploadV2Capabilities(0x17fu, 408u, 580u, 157u, 18u, 4u, 18u),
            )
        },
        encryptedUploadV2Checkpoint = { _, _, _ ->
            encryptedV2Calls?.add("checkpoint")
            null
        },
        findEncryptedUploadV2Capabilities = {
            encryptedV2CapabilityGate?.invoke()
            if (encryptedV2CapabilityPresent) EncryptedUploadV2CapabilitySnapshot(
                byteArrayOf(3), ByteArray(32), EncryptedUploadV2Capabilities(0x17fu, 408u, 580u, 157u, 18u, 4u, 18u),
            ) else null
        },
        validateEncryptedUploadV2Admission = { _, _ -> encryptedV2AdmissionFailure?.let { throw it } },
        decodeEncryptedUploadV2Authorization = { _, _ ->
            dev.bota.sdk.internal.core.EncryptedUploadV2AuthorizationIdentity(
                3u, 3u, 2u, 1u, 1u, 2u, 4u, 4_096u, 4_096u,
                UUID.fromString("00112233-4455-6677-8899-aabbccddeeff"), recording.uuid, ByteArray(32),
            )
        },
        listEncryptedUploadV2Catalog = { _, _ ->
            actions += "v2-list"
            encryptedV2CatalogFailure?.let { throw it }
            encryptedV2Catalog
        },
        connectionGeneration = { encryptedV2Generation },
        encryptedUploadV2MaximumWriteLength = {
            encryptedV2Calls?.add("maximum-write")
            185
        },
        registerEncryptedUploadV2Material = { _, _ -> encryptedV2Calls?.add("register") },
        terminateEncryptedUploadV2Material = { _, outcome ->
            encryptedV2Calls?.add("terminate-${outcome.name}")
            encryptedV2TerminateFailure?.let { throw it }
        },
    )

    init {
        runtime.connection.set(device)
    }
}

internal fun managerNotification(
    kind: CoreNotificationKind,
    operation: Int,
    fields: List<CoreField> = emptyList(),
): CoreNotification = CoreNotification(kind, fields.toNativePacket(kind.wireValue, operation = operation))

internal fun progressNotification(completed: ULong, total: ULong): CoreNotification = managerNotification(
    CoreNotificationKind.Progress,
    operation = 8,
    fields = listOf(CoreField.Unsigned(36, completed), CoreField.Unsigned(15, total)),
)

internal fun firmwareProgressNotification(phase: ULong, completed: ULong, total: ULong): CoreNotification =
    managerNotification(
        CoreNotificationKind.FirmwareProgress,
        operation = 10,
        fields = listOf(
            CoreField.Unsigned(45, phase),
            CoreField.Unsigned(36, completed),
            CoreField.Unsigned(15, total),
        ),
    )

internal fun completedNotification(operation: Int): CoreNotification =
    managerNotification(CoreNotificationKind.Completed, operation)
