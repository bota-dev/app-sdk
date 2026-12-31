package dev.bota.sdk

import dev.bota.sdk.internal.DeviceRuntime
import dev.bota.sdk.internal.bluetooth.BluetoothCharacteristicNotFoundException
import dev.bota.sdk.internal.StreamingOperationState
import dev.bota.sdk.internal.AuthorizedLink
import dev.bota.sdk.internal.host.LocalWiFiRoute
import dev.bota.sdk.internal.host.LocalWiFiDelivery
import dev.bota.sdk.internal.host.EncryptedUploadV2TransferHost
import dev.bota.sdk.internal.core.toNetworkBytes
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import dev.bota.sdk.internal.bluetooth.ProtocolIdentifiers
import dev.bota.sdk.internal.cancelled
import dev.bota.sdk.internal.core.CoreCommand
import dev.bota.sdk.internal.core.CoreNotificationKind
import dev.bota.sdk.internal.core.EncryptedUploadV2CommandRequest
import dev.bota.sdk.internal.core.EncryptedUploadV2CapabilitiesValue
import dev.bota.sdk.internal.host.EncryptedUploadV2TerminalOutcome
import dev.bota.sdk.internal.facadePublicError
import dev.bota.sdk.internal.requiredText
import dev.bota.sdk.internal.requiredUnsigned
import dev.bota.sdk.internal.runCleanupAfter
import dev.bota.sdk.internal.workflowError
import dev.bota.sdk.model.ConnectedDevice
import dev.bota.sdk.model.DeviceRecording
import dev.bota.sdk.model.RecordingTransferProgress
import dev.bota.sdk.model.TransferCommand
import dev.bota.sdk.model.StreamingChunkDestinationProvider
import dev.bota.sdk.model.StreamingFinalizeHandler
import dev.bota.sdk.model.StreamingRecordingEvent
import java.nio.file.Path
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.security.SecureRandom
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

public sealed interface RecordingSyncEvent {
    public data class Progress(public val progress: RecordingTransferProgress) : RecordingSyncEvent
    public data class Completed(public val path: Path) : RecordingSyncEvent
}

public data class RecordingTransferMetadata(
    public val isE2EEncrypted: Boolean,
    public val contentSha256Hex: String?,
)

public sealed interface UploadOwnershipResult {
    public data object DeviceUploadCompleted : UploadOwnershipResult
    public data class DeviceUploadPreserved(public val uploadId: String) : UploadOwnershipResult
    public data class BluetoothFallback(
        public val recordingUuid: String,
        public val uploadId: String,
        public val destinationId: String,
    ) : UploadOwnershipResult
}

public sealed interface UploadOwnershipEvent {
    public data class Progress(public val progress: RecordingTransferProgress) : UploadOwnershipEvent
    public data class Result(public val result: UploadOwnershipResult) : UploadOwnershipEvent
}

public fun interface RecordingAccessProvider {
    public suspend fun request(serialNumber: String, nonce: ByteArray): RecordingAccessGrant
}

public class RecordingAccessGrant(
    public val envelope: ByteArray,
    public val isCurrent: () -> Boolean,
    public val acknowledge: suspend (signature: ByteArray) -> Boolean,
)

public enum class RecordingRecoveryResult { Upload, Waiting, Confirmed }

public sealed interface RecordingRecovery {
    public object Upload : RecordingRecovery
    public object Waiting : RecordingRecovery
    public class Decision(
        public val envelope: ByteArray,
        public val markersOnly: Boolean,
        public val acknowledge: suspend (signature: ByteArray, chunks: List<ByteArray>) -> Boolean,
    ) : RecordingRecovery
}

public class RecordingManager internal constructor() {
    private class AccessScope(val provider: RecordingAccessProvider?)
    @Volatile private var accessScope = AccessScope(null)
    private val protectedSerials = mutableSetOf<String>()

    public fun setRecordingAccessProvider(provider: RecordingAccessProvider?) {
        accessScope = AccessScope(provider)
    }

    public suspend fun recoverRecording(
        device: ConnectedDevice,
        resolve: suspend (RecordingAccessGrant) -> RecordingRecovery,
    ): RecordingRecoveryResult {
        val runtime = state.configuredRuntime()
        val id = UUID.randomUUID()
        state.begin(runtime, id, BotaOperation.TransferRecording, task = currentCoroutineContext()[kotlinx.coroutines.Job])
        try {
            runtime.authorize(BotaOperation.TransferRecording)
            runtime.connection.require(device)
            return authorizeAccess(runtime, device, resolve)
        } catch (error: Throwable) {
            throw error.facadePublicError(BotaOperation.TransferRecording)
        } finally {
            withContext(NonCancellable) { state.finish(id) }
        }
    }

    private suspend fun authorizeAccess(
        runtime: DeviceRuntime,
        device: ConnectedDevice,
        resolve: (suspend (RecordingAccessGrant) -> RecordingRecovery)? = null,
    ): RecordingRecoveryResult {
        val service = UUID.fromString(ProtocolIdentifiers.SERVICE_BOTA_UPLOAD_EXTENSIONS)
        val characteristic = UUID.fromString(ProtocolIdentifiers.CHAR_RECORDING_ACCESS_CHALLENGE)
        val generation = runtime.connection.generation(device)
        val transport = runtime.connectionIdentity(device.id)
        val scope = accessScope
        val started = System.nanoTime()
        fun sameLink() = runtime.connection.ownsGeneration(generation) && transport == runtime.connectionIdentity(device.id)
        fun deny(): Nothing = throw BotaSDKError.Core(BotaErrorCode.IdentityMismatch,
            BotaOperation.TransferRecording, false, null, "Recording access unavailable")
        val challenge = try {
            runtime.directRead(device.id, service, characteristic)
        } catch (_: BluetoothCharacteristicNotFoundException) {
            if (device.serialNumber in protectedSerials || !sameLink() || scope !== accessScope) deny()
            return RecordingRecoveryResult.Upload
        }
        protectedSerials.add(device.serialNumber)
        val provider = scope.provider ?: deny()
        if (!sameLink() || scope !== accessScope || transport == null) deny()
        val link = AuthorizedLink(runtime, device, BotaOperation.TransferRecording)
        val nonce = link.codec.recordingAccessField(0u, challenge)
        link.requireSecurity(false)
        if (!sameLink() || scope !== accessScope || link.capacity < 64) deny()
        val grant = provider.request(device.serialNumber, nonce)
        fun current() = sameLink() && scope === accessScope && System.nanoTime() - started in 0 until 45_000_000_000L && grant.isCurrent()
        if (!current()) deny()
        suspend fun deliver(envelope: ByteArray): ByteArray {
            val document = link.codec.recordingAccessField(1u, envelope)
            runtime.sendBoundDocument(device.id, 10u, document, ::current, ::sameLink)
            if (!current()) deny()
            val signature = link.codec.recordingAccessField(2u, link.read(service, characteristic))
            if (!current()) deny()
            return signature
        }
        if (!grant.acknowledge(deliver(grant.envelope)) || !current()) deny()
        link.check()
        val decision = resolve?.invoke(grant) ?: return RecordingRecoveryResult.Upload
        if (!current()) deny()
        return when (decision) {
            RecordingRecovery.Upload -> RecordingRecoveryResult.Upload
            RecordingRecovery.Waiting -> RecordingRecoveryResult.Waiting
            is RecordingRecovery.Decision -> {
                val signature = deliver(decision.envelope)
                val chunks = mutableListOf<ByteArray>()
                if (decision.markersOnly) {
                    for (i in 0..4096) {
                        val chunk = link.codec.recordingAccessField((3 + i).toULong(), link.read(service, characteristic))
                        if (!current()) deny()
                        if (chunk.isEmpty()) break
                        if (i == 4096) deny()
                        chunks.add(chunk)
                    }
                    if (chunks.isEmpty()) deny()
                }
                if (!decision.acknowledge(signature, chunks) || !current()) deny()
                link.check()
                if (decision.markersOnly) RecordingRecoveryResult.Waiting else RecordingRecoveryResult.Confirmed
            }
        }
    }

    private val state = StreamingOperationState("recording")
    private val transferMetadataBySinkId = ConcurrentHashMap<String, RecordingTransferMetadata>()

    internal fun attach(runtime: dev.bota.sdk.internal.DeviceRuntime) = state.attach(runtime)
    internal suspend fun detach() {
        setRecordingAccessProvider(null)
        transferMetadataBySinkId.clear()
        state.detach()
    }

    public suspend fun listEncryptedUploadV2Recordings(device: ConnectedDevice): List<EncryptedUploadV2Recording> =
        catalogOperation(device) { runtime ->
            val capability = runtime.readEncryptedUploadV2Capabilities(device.id)
            runtime.validateEncryptedUploadV2Admission(capability.rawValue, false)
            runtime.listEncryptedUploadV2Catalog(device.id, randomTransportSessionId())
        }

    public suspend fun listPendingRecordings(device: ConnectedDevice): List<PendingRecording> =
        catalogOperation(device) { runtime ->
            val capability = runtime.findEncryptedUploadV2Capabilities(device.id)
            if (capability != null) runtime.validateEncryptedUploadV2Admission(capability.rawValue, false)
            val legacy = readLegacyCatalog(runtime, device)
            if (capability == null) return@catalogOperation legacy.map(PendingRecording::Legacy)
            val encrypted = runtime.listEncryptedUploadV2Catalog(device.id, randomTransportSessionId())
            val aliases = mutableSetOf<String>()
            for (recording in encrypted) {
                val alias = normalizedRecordingUuid(recording.uuid).substring(0, 8) + "-0000-0000-0000-000000000000"
                if (!aliases.add(alias)) throw BotaSDKError.Core(
                    BotaErrorCode.IntegrityFailed, BotaOperation.TransferRecording, false, null,
                    "encrypted catalog contains colliding legacy aliases",
                )
            }
            encrypted.map(PendingRecording::EncryptedV2) + legacy.filter {
                normalizedRecordingUuid(it.uuid) !in aliases
            }.map(PendingRecording::Legacy)
        }

    private suspend fun <T> catalogOperation(
        device: ConnectedDevice,
        read: suspend (dev.bota.sdk.internal.DeviceRuntime) -> T,
    ): T {
        val runtime = state.configuredRuntime()
        val id = UUID.randomUUID()
        state.begin(runtime, id, BotaOperation.TransferRecording, task = currentCoroutineContext()[kotlinx.coroutines.Job])
        var failure: Throwable? = null
        try {
            runtime.authorize(BotaOperation.TransferRecording)
            runtime.connection.require(device)
            authorizeAccess(runtime, device)
            return read(runtime)
        } catch (error: Throwable) {
            val mapped = error.facadePublicError(BotaOperation.TransferRecording)
            failure = mapped
            throw mapped
        } finally {
            withContext(NonCancellable) { runCleanupAfter(failure, { state.finish(id) }) }
        }
    }

    private suspend fun readLegacyCatalog(
        runtime: dev.bota.sdk.internal.DeviceRuntime,
        device: ConnectedDevice,
    ): List<DeviceRecording> = coroutineScope {
        var failure: Throwable? = null
        try {
            val notifications = runtime.directSubscribe(device.id, RecordingUUIDs.StorageService, RecordingUUIDs.RecordingList)
            val pending = async(start = CoroutineStart.UNDISPATCHED) { notifications.firstOrNull() }
            runtime.directWrite(device.id, RecordingUUIDs.StorageService, RecordingUUIDs.TransferControl,
                runtime.createTransferCommand(TransferCommand.List))
            runtime.parseRecordingList(pending.await() ?: byteArrayOf())
        } catch (error: Throwable) {
            failure = error
            throw error
        } finally {
            withContext(NonCancellable) {
                runCleanupAfter(failure, {
                    runtime.directUnsubscribe(device.id, RecordingUUIDs.StorageService, RecordingUUIDs.RecordingList)
                })
            }
        }
    }

    public suspend fun listRecordings(device: ConnectedDevice): List<DeviceRecording> {
        val runtime = state.configuredRuntime()
        runtime.connection.require(device)
        val operationId = UUID.randomUUID()
        state.begin(
            runtime,
            operationId,
            BotaOperation.TransferRecording,
            cleanup = {
                runCatching {
                    runtime.directUnsubscribe(
                        device.id,
                        RecordingUUIDs.StorageService,
                        RecordingUUIDs.RecordingList,
                    )
                }
            },
        )
        var failure: Throwable? = null
        try {
            authorizeAccess(runtime, device)
            return coroutineScope {
                val task = async(start = CoroutineStart.LAZY) {
                    val notifications = runtime.directSubscribe(
                        device.id,
                        RecordingUUIDs.StorageService,
                        RecordingUUIDs.RecordingList,
                    )
                    val pending = async(start = CoroutineStart.UNDISPATCHED) { notifications.firstOrNull() }
                    val command = runtime.createTransferCommand(TransferCommand.List)
                    runtime.directWrite(
                        device.id,
                        RecordingUUIDs.StorageService,
                        RecordingUUIDs.TransferControl,
                        command,
                    )
                    runtime.parseRecordingList(pending.await() ?: byteArrayOf())
                }
                if (!state.setTask(operationId, task)) {
                    task.cancel()
                    throw cancelled(BotaOperation.TransferRecording)
                }
                task.start()
                task.await()
            }
        } catch (error: Throwable) {
            val publicError = error.facadePublicError(BotaOperation.TransferRecording)
            failure = publicError
            throw publicError
        } finally {
            runCleanupAfter(failure, { state.finish(operationId) })
        }
    }

    public fun syncRecording(
        device: ConnectedDevice,
        recording: DeviceRecording,
        sinkId: String = UUID.randomUUID().toString(),
        confirmOnCompletion: Boolean = true,
    ): Flow<RecordingSyncEvent> = callbackFlow {
        transferMetadataBySinkId.remove(sinkId)
        val runtime = state.configuredRuntime()
        runtime.connection.require(device)
        val command = CoreCommand.transferRecording(
            serialNumber = device.serialNumber,
            recordingUuid = recording.uuid,
            sinkId = sinkId,
            totalUnits = recording.fileSizeBytes,
            confirmOnCompletion = confirmOnCompletion,
        )
        state.begin(
            runtime,
            command.cancellationId,
            BotaOperation.TransferRecording,
            cleanup = { runtime.unregisterRecordingSink(sinkId) },
        )
        val path = try {
            authorizeAccess(runtime, device)
            runtime.registerRecordingSink(sinkId)
        } catch (error: Throwable) {
            val publicError = error.facadePublicError(BotaOperation.TransferRecording)
            runCleanupAfter(publicError, { state.finish(command.cancellationId) })
            throw publicError
        }
        val managerScope = state.callbackScope()
        val task = launch(start = CoroutineStart.LAZY) {
            var failure: Throwable? = null
            var wasCancelled = false
            try {
                runtime.engine.run(command, runtime.capabilities).collect { notification ->
                    when (notification.kind) {
                        CoreNotificationKind.Progress -> send(
                            RecordingSyncEvent.Progress(notification.transferProgress(BotaOperation.TransferRecording)),
                        )
                        CoreNotificationKind.Completed -> {
                            transferMetadataBySinkId[sinkId] = notification.transferMetadata()
                            send(RecordingSyncEvent.Completed(path))
                        }
                        CoreNotificationKind.Failed -> throw notification.workflowError()
                        CoreNotificationKind.Cancelled -> throw cancelled(BotaOperation.TransferRecording)
                        else -> Unit
                    }
                }
            } catch (error: CancellationException) {
                wasCancelled = true
                throw error
            } catch (error: Throwable) {
                failure = error.facadePublicError(BotaOperation.TransferRecording)
            } finally {
                withContext(NonCancellable) {
                    val cleanupFailure = runCatching {
                        if (wasCancelled) state.cancel(command.cancellationId, cancelTask = false)
                        else state.finish(command.cancellationId)
                    }.exceptionOrNull()?.facadePublicError(BotaOperation.TransferRecording)
                    val primary = failure
                    if (primary == null) failure = cleanupFailure else cleanupFailure?.let(primary::addSuppressed)
                    failure?.let(::close) ?: close()
                }
            }
        }
        if (!state.setTask(command.cancellationId, task)) {
            task.cancel()
            runtime.unregisterRecordingSink(sinkId)
            close(cancelled(BotaOperation.TransferRecording))
        } else {
            task.start()
        }
        awaitClose {
            task.cancel()
            managerScope.launch { state.cancel(command.cancellationId, cancelTask = false) }
        }
    }

    public fun transferMetadata(sinkId: String): RecordingTransferMetadata? =
        transferMetadataBySinkId.remove(sinkId)

    /** Runs only the explicitly selected encrypted-upload-v2 profile; it never falls back to v1. */
    public suspend fun syncEncryptedRecordingV2(
        device: ConnectedDevice,
        recording: EncryptedUploadV2Recording,
        provider: EncryptedUploadV2ProfileProvider,
    ): Unit = syncEncryptedRecordingV2(device, recording, UUID.randomUUID(), provider)

    public suspend fun syncEncryptedRecordingV2(
        device: ConnectedDevice,
        recording: EncryptedUploadV2Recording,
        operationId: UUID,
        provider: EncryptedUploadV2ProfileProvider,
    ): Unit = syncV2(device, recording, operationId, provider, null, null)

    /**
     * Transfer one encrypted-v2 source over the device hotspot. Marked recordings need the marker
     * capability, upload bundle and marker callback. Keep BLE and the foreground
     * activity alive. The provider must select local_wifi and the current binding on the authorized
     * proxy. Pass controlGrant the JSON response for the exact session, without logging its contents.
     */
    public suspend fun syncLocalWiFiRecordingV2(
        device: ConnectedDevice, recording: EncryptedUploadV2Recording, operationId: UUID,
        bindingGeneration: Long, controlGrant: suspend (String) -> String, provider: EncryptedUploadV2ProfileProvider,
    ): Unit = syncV2(device, recording, operationId, provider, bindingGeneration, controlGrant)

    /** Preaccept an ordinary recording online and download it after a verified HTTPS takeover.
     * Returns pending_upload only after durable local evidence. This never confirms deletion. */
    public suspend fun syncLocalWiFiHandoverV2(
        device: ConnectedDevice, recording: EncryptedUploadV2Recording, operationId: UUID,
        bindingGeneration: Long, handover: LocalWiFiHandover, provider: EncryptedUploadV2ProfileProvider,
    ): String {
        syncV2(device, recording, operationId, provider, bindingGeneration, handover.grant, handover)
        return "pending_upload"
    }

    /** One authenticated cloud reconciliation attempt. No device or hotspot is required.
     * Pass wake only for an explicit resume. pending_confirmation requires a separate trusted link. */
    public suspend fun resumeLocalWiFiDelivery(handover: LocalWiFiHandover, wake: Boolean): String {
        val runtime = state.configuredRuntime()
        val id = UUID.randomUUID()
        state.begin(runtime, id, BotaOperation.TransferRecording, task = currentCoroutineContext()[kotlinx.coroutines.Job],
            nativeTask = true)
        try {
            return withContext(Dispatchers.IO) {
                val port = runtime.localWiFi ?: throw BotaSDKError.Core(BotaErrorCode.UnsupportedCapability,
                    BotaOperation.TransferRecording, false, null, "Offline delivery unavailable")
                LocalWiFiDelivery(handover, checkNotNull(runtime.wifiCodec), port.secrets, port.root).resume(wake)
            }
        } catch (failure: Throwable) { throw failure.facadePublicError(BotaOperation.TransferRecording) }
        finally { withContext(NonCancellable) { state.finish(id) } }
    }

    /** Reconcile the original capture after publication, validate BLE history and deliver its receipt.
     * Supply the original accepted material and fresh context and receipt callbacks. */
    public suspend fun confirmLocalWiFiDelivery(
        device: ConnectedDevice, recording: EncryptedUploadV2Recording, operationId: UUID,
        bindingGeneration: Long, handover: LocalWiFiHandover, provider: EncryptedUploadV2ProfileProvider,
    ): String {
        syncV2(device, recording, operationId, provider, bindingGeneration, handover.grant, handover, true)
        return "confirmed"
    }

    private suspend fun syncV2(
        device: ConnectedDevice, recording: EncryptedUploadV2Recording, operationId: UUID,
        provider: EncryptedUploadV2ProfileProvider, binding: Long?, controlGrant: (suspend (String) -> String)?,
        handover: LocalWiFiHandover? = null, confirm: Boolean = false,
    ) {
        val runtime = state.configuredRuntime()
        val cancellationId = operationId
        state.begin(
            runtime, cancellationId, BotaOperation.TransferRecording,
            task = currentCoroutineContext()[kotlinx.coroutines.Job]!!,
            settleBeforeTaskCancellation = handover == null,
            nativeTask = handover != null,
        )
        var material: EncryptedUploadV2Material? = null
        var registered = false
        var completed = false
        try {
            currentCoroutineContext().ensureActive()
            runtime.authorize(BotaOperation.TransferRecording)
            runtime.connection.require(device)
            authorizeAccess(runtime, device)
            val local = if (binding == null || controlGrant == null) null else {
                val port = runtime.localWiFi
                if ((recording.markersRequired && handover != null) || port == null || binding !in 1..9_007_199_254_740_991L) {
                    throw BotaSDKError.Core(BotaErrorCode.UnsupportedCapability, BotaOperation.TransferRecording,
                        false, null, "Local Wi-Fi requires a compatible transfer profile")
                }
                val link = AuthorizedLink(runtime, device, BotaOperation.TransferRecording)
                LocalWiFiRoute.admit(link, binding, controlGrant, port, recording.markersRequired, handover, confirm)
            }
            val capability = runtime.readEncryptedUploadV2Capabilities(device.id)
            runtime.validateEncryptedUploadV2Admission(capability.rawValue, false)
            currentCoroutineContext().ensureActive()
            val checkpoint = runtime.encryptedUploadV2Checkpoint(
                device.serialNumber, normalizedRecordingUuid(recording.uuid), recording.generation,
            )
            if (local != null && checkpoint != null) throw BotaSDKError.Core(
                BotaErrorCode.OperationInProgress, BotaOperation.TransferRecording, false, null,
                "Resolve the Bluetooth checkpoint before changing transports",
            )
            val maximumFrameBytes = minOf(runtime.encryptedUploadV2MaximumWriteLength(device.id), 512)
            val maximumMissing = minOf(
                capability.capabilities.maximumMissingSequences.toInt(),
                (maximumFrameBytes - 68) / 4,
            )
            val maximumWindow = minOf(capability.capabilities.maximumWindowPackets.toInt(), maximumMissing)
            val maximumData = minOf(capability.capabilities.maximumDataPayloadBytes.toInt(), maximumFrameBytes - 28)
            if (maximumFrameBytes < 140 || maximumWindow <= 0 || maximumData <= 0) {
                throw BotaSDKError.Core(
                    BotaErrorCode.UnsupportedCapability, BotaOperation.TransferRecording, false, null,
                    "encrypted upload v2 negotiated bounds are unusable",
                )
            }
            val providerJob = currentCoroutineContext()[kotlinx.coroutines.Job]!!
            val generation = runtime.connectionGeneration(device.id)
            val nonceMutex = Mutex()
            var providerActive = true
            val providerContext = EncryptedUploadV2ProviderContext(recording, capability, checkpoint) {
                nonceMutex.withLock {
                    fun requireOwner() {
                        providerJob.ensureActive()
                        if (!providerActive || !state.isActive(cancellationId, runtime) ||
                            runtime.connectionGeneration(device.id) != generation) throw cancelled(BotaOperation.TransferRecording)
                        runtime.connection.require(device)
                    }
                    requireOwner()
                    val nonce = runtime.directRead(device.id,
                        dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs.AuthService,
                        dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs.AuthNonce)
                    requireOwner()
                    if (nonce.size != 16) throw BotaSDKError.Core(
                        BotaErrorCode.InvalidInput, BotaOperation.TransferRecording, false, null, "invalid auth nonce length",
                    )
                    nonce.copyOf()
                }
            }
            try {
                material = provider.select(providerContext)
            } finally {
                withContext(NonCancellable) { nonceMutex.withLock { providerActive = false } }
            }
            currentCoroutineContext().ensureActive()
            if (material.uploadContext == null) {
                throw BotaSDKError.Core(
                    BotaErrorCode.InvalidInput, BotaOperation.TransferRecording, false, null,
                    "encrypted upload v2 requires an upload context provider",
                )
            }
            if (runtime.connectionGeneration(device.id) != generation) throw cancelled(BotaOperation.TransferRecording)
            runtime.connection.require(device)
            val authorization = runtime.decodeEncryptedUploadV2Authorization(
                material.authorization.let { if (it.size == 864) it.copyOf(408) else it }, capability.capabilities,
            )
            val replacement = dev.bota.sdk.internal.host.validateEncryptedUploadV2Material(
                material, recording, checkpoint, authorization, capability.capabilities.flags, local != null,
            )
            runtime.validateEncryptedUploadV2Admission(capability.rawValue, authorization.flags and 8u != 0u)
            if (local != null) local.validateMaterial(material)
            val resumableCheckpoint = checkpoint.takeUnless { replacement }
            val transportSessionId: ULong
            val sinkId: String
            val windowPackets: UShort
            val dataPayloadBytes: UShort
            if (resumableCheckpoint != null) {
                if (resumableCheckpoint.transportSessionId == 0uL ||
                    runCatching { UUID.fromString(resumableCheckpoint.sinkId) }.isFailure ||
                    resumableCheckpoint.windowPackets == 0.toUShort() || resumableCheckpoint.dataPayloadBytes == 0.toUShort() ||
                    resumableCheckpoint.windowPackets.toInt() > maximumWindow || resumableCheckpoint.dataPayloadBytes.toInt() > maximumData ||
                    (resumableCheckpoint.checkpointIntervalBlocks != null && resumableCheckpoint.checkpointIntervalBlocks != capability.capabilities.durableCheckpointIntervalBlocks)
                ) {
                    throw BotaSDKError.Core(
                        BotaErrorCode.IntegrityFailed, BotaOperation.TransferRecording, false, null,
                        "encrypted upload v2 checkpoint does not match selected material",
                    )
                }
                transportSessionId = resumableCheckpoint.transportSessionId
                sinkId = resumableCheckpoint.sinkId
                windowPackets = resumableCheckpoint.windowPackets
                dataPayloadBytes = resumableCheckpoint.dataPayloadBytes
            } else {
                transportSessionId = randomTransportSessionId()
                sinkId = UUID.randomUUID().toString()
                windowPackets = maximumWindow.toUShort()
                dataPayloadBytes = maximumData.toUShort()
            }
            val securityPolicy = when (material.policy) {
                EncryptedUploadV2SecurityPolicy.LegacyAllowed -> 1uL
                EncryptedUploadV2SecurityPolicy.V2Preferred -> 2uL
                EncryptedUploadV2SecurityPolicy.V2Required -> 3uL
            }
            val values = capability.capabilities
            val command = CoreCommand.transferEncryptedRecording(
                EncryptedUploadV2CommandRequest(
                    device.serialNumber, recording.uuid, recording.generation, recording.storageFormat,
                    material.uploadSessionId, material.ownerRevision, transportSessionId,
                    material.materialId, sinkId, securityPolicy,
                    EncryptedUploadV2CapabilitiesValue(
                        values.flags, values.maximumSignedBlobBytes, values.maximumManifestBytes,
                        values.maximumDataPayloadBytes, values.maximumWindowPackets,
                        values.durableCheckpointIntervalBlocks, values.maximumMissingSequences,
                    ),
                    windowPackets, dataPayloadBytes, recording.ciphertextLength, recording.ciphertextSha256,
                    localWiFi = local != null,
                ),
                cancellationId,
            )
            if (handover != null) {
                val context = EncryptedUploadV2TransferHost.Context(
                    device.serialNumber, normalizedRecordingUuid(recording.uuid), recording.generation,
                    material.uploadSessionId, material.uploadSessionId.toNetworkBytes(), material.ownerRevision,
                    transportSessionId, material.materialId, sinkId, windowPackets, dataPayloadBytes,
                    values.durableCheckpointIntervalBlocks, maximumMissing.toUShort(), recording.ciphertextLength,
                    recording.ciphertextSha256, MessageDigest.getInstance("SHA-256").digest(material.authorization),
                )
                withContext(Dispatchers.IO) { checkNotNull(local).offline(context, material, operationId, confirm) }
                state.finish(operationId)
                return
            }
            if (local == null) runtime.registerEncryptedUploadV2Material(material.materialId, material)
            else {
                local.link.requireSecurity()
                runtime.registerLocalWiFi(material.materialId, material, local)
            }
            registered = true
            currentCoroutineContext().ensureActive()
            runtime.engine.run(command, runtime.capabilities).collect { notification ->
                when (notification.kind) {
                    CoreNotificationKind.Completed -> completed = true
                    CoreNotificationKind.Failed -> throw notification.workflowError()
                    CoreNotificationKind.Cancelled -> throw cancelled(BotaOperation.TransferRecording)
                    CoreNotificationKind.Started, CoreNotificationKind.EncryptedUploadV2Staged -> Unit
                    else -> throw BotaSDKError.Core(
                        BotaErrorCode.UnexpectedEvent, BotaOperation.TransferRecording, false, null,
                        "unexpected notification in encrypted upload v2 workflow",
                    )
                }
            }
            if (!completed) throw BotaSDKError.Core(
                BotaErrorCode.UnexpectedEvent, BotaOperation.TransferRecording, false, null,
                "encrypted upload v2 workflow ended without completion",
            )
        } catch (error: Throwable) {
            val primary = error.facadePublicError(BotaOperation.TransferRecording)
            var exactSettlement = false
            var settlementFailure: Throwable? = null
            withContext(NonCancellable) {
                val selected = material
                if (error is CancellationException) {
                    settlementFailure = runCatching {
                        exactSettlement = state.cancel(
                            cancellationId,
                            cancelTask = false,
                            ignoreEngineFailure = false,
                        )
                    }.exceptionOrNull()?.facadePublicError(BotaOperation.TransferRecording)
                } else {
                    runCleanupAfter(primary, { state.finish(cancellationId) })
                }
                val preserveOwnership = exactSettlement || primary.isUploadOwnershipUnknown() ||
                    settlementFailure?.isUploadOwnershipUnknown() == true
                if (!preserveOwnership) {
                    runCleanupAfter(primary, {
                        if (registered && selected != null) {
                            runtime.terminateEncryptedUploadV2Material(
                                selected.materialId,
                                if (error is CancellationException) EncryptedUploadV2TerminalOutcome.Cancelled
                                else EncryptedUploadV2TerminalOutcome.Failed,
                            )
                        } else if (handover == null) {
                            selected?.cancelOnce()
                        }
                    })
                }
            }
            settlementFailure?.let { failure ->
                if (failure.isUploadOwnershipUnknown()) throw failure
                if (failure !== primary) primary.addSuppressed(failure)
            }
            if (error is CancellationException && exactSettlement && handover == null) return
            throw primary
        }
        withContext(NonCancellable) {
            runCleanupAfter(
                null,
                {
                    material?.let {
                        runtime.terminateEncryptedUploadV2Material(
                            it.materialId, EncryptedUploadV2TerminalOutcome.Completed,
                        )
                    }
                },
                { state.finish(cancellationId) },
            )
        }
    }

    public suspend fun cancelEncryptedRecordingV2(operationId: UUID) {
        state.cancel(operationId, cancelTask = true)
    }

    public fun streamRecording(
        device: ConnectedDevice,
        recordingUuid: String,
        sinkId: String = UUID.randomUUID().toString(),
        chunkSizeBytes: Int,
        flushIntervalMilliseconds: ULong,
        destinationProvider: StreamingChunkDestinationProvider,
        finalize: StreamingFinalizeHandler,
    ): Flow<StreamingRecordingEvent> = callbackFlow {
        val runtime = state.configuredRuntime()
        runtime.connection.require(device)
        val command = CoreCommand.streamRecording(device.serialNumber, recordingUuid, sinkId)
        state.begin(
            runtime,
            command.cancellationId,
            BotaOperation.TransferRecording,
            cleanup = { runtime.unregisterStreamingSink(sinkId) },
        )
        try {
            authorizeAccess(runtime, device)
            runtime.registerStreamingSink(
                sinkId,
                chunkSizeBytes,
                flushIntervalMilliseconds,
                destinationProvider,
                finalize,
            )
        } catch (error: Throwable) {
            val publicError = error.facadePublicError(BotaOperation.TransferRecording)
            runCleanupAfter(publicError, { state.finish(command.cancellationId) })
            throw publicError
        }
        val managerScope = state.callbackScope()
        val task = launch(start = CoroutineStart.LAZY) {
            var failure: Throwable? = null
            var wasCancelled = false
            try {
                runtime.engine.run(command, runtime.capabilities).collect { notification ->
                    when (notification.kind) {
                        CoreNotificationKind.StreamingPaused -> send(
                            StreamingRecordingEvent.Paused(
                                notification.requiredUnsigned(36, BotaOperation.TransferRecording),
                            ),
                        )
                        CoreNotificationKind.StreamingResumed -> send(StreamingRecordingEvent.Resumed)
                        CoreNotificationKind.StreamingCompleted -> send(
                            StreamingRecordingEvent.Completed(
                                notification.requiredUnsigned(15, BotaOperation.TransferRecording),
                                notification.requiredUnsigned(126, BotaOperation.TransferRecording).toUInt(),
                                notification.packet.booleans(90).firstOrNull() ?: false,
                            ),
                        )
                        CoreNotificationKind.Failed -> throw notification.workflowError()
                        CoreNotificationKind.Cancelled -> throw cancelled(BotaOperation.TransferRecording)
                        else -> Unit
                    }
                }
            } catch (error: CancellationException) {
                wasCancelled = true
                throw error
            } catch (error: Throwable) {
                failure = error.facadePublicError(BotaOperation.TransferRecording)
            } finally {
                withContext(NonCancellable) {
                    val cleanupFailure = runCatching {
                        if (wasCancelled) state.cancel(command.cancellationId, cancelTask = false)
                        else state.finish(command.cancellationId)
                    }.exceptionOrNull()?.facadePublicError(BotaOperation.TransferRecording)
                    val primary = failure
                    if (primary == null) failure = cleanupFailure else cleanupFailure?.let(primary::addSuppressed)
                    failure?.let(::close) ?: close()
                }
            }
        }
        if (!state.setTask(command.cancellationId, task)) {
            task.cancel()
            close(cancelled(BotaOperation.TransferRecording))
        } else {
            task.start()
        }
        awaitClose {
            task.cancel()
            managerScope.launch { state.cancel(command.cancellationId, cancelTask = false) }
        }
    }

    public fun observeUploadOwnership(
        device: ConnectedDevice,
        recordingUuid: String,
        uploadId: String,
        destinationId: String,
    ): Flow<UploadOwnershipEvent> = callbackFlow {
        val runtime = state.configuredRuntime()
        runtime.connection.require(device)
        val command = CoreCommand.uploadRecording(device.serialNumber, recordingUuid, uploadId, destinationId)
        state.begin(runtime, command.cancellationId, BotaOperation.Upload)
        val managerScope = state.callbackScope()
        val task = launch(start = CoroutineStart.LAZY) {
            var result: UploadOwnershipResult = UploadOwnershipResult.DeviceUploadCompleted
            var failure: Throwable? = null
            var wasCancelled = false
            try {
                authorizeAccess(runtime, device)
                runtime.engine.run(command, runtime.capabilities).collect { notification ->
                    when (notification.kind) {
                        CoreNotificationKind.Progress -> send(
                            UploadOwnershipEvent.Progress(notification.transferProgress(BotaOperation.Upload)),
                        )
                        CoreNotificationKind.DeviceUploadPreserved -> {
                            result = UploadOwnershipResult.DeviceUploadPreserved(
                                notification.requiredText(16, BotaOperation.Upload),
                            )
                        }
                        CoreNotificationKind.BleFallbackReady -> {
                            result = UploadOwnershipResult.BluetoothFallback(
                                notification.requiredText(13, BotaOperation.Upload),
                                notification.requiredText(16, BotaOperation.Upload),
                                notification.requiredText(17, BotaOperation.Upload),
                            )
                        }
                        CoreNotificationKind.Completed -> send(UploadOwnershipEvent.Result(result))
                        CoreNotificationKind.Failed -> throw notification.workflowError()
                        CoreNotificationKind.Cancelled -> throw cancelled(BotaOperation.Upload)
                        else -> Unit
                    }
                }
            } catch (error: CancellationException) {
                wasCancelled = true
                throw error
            } catch (error: Throwable) {
                failure = error.facadePublicError(BotaOperation.Upload)
            } finally {
                withContext(NonCancellable) {
                    val cleanupFailure = runCatching {
                        if (wasCancelled) state.cancel(command.cancellationId, cancelTask = false)
                        else state.finish(command.cancellationId)
                    }.exceptionOrNull()?.facadePublicError(BotaOperation.Upload)
                    val primary = failure
                    if (primary == null) failure = cleanupFailure else cleanupFailure?.let(primary::addSuppressed)
                    failure?.let(::close) ?: close()
                }
            }
        }
        if (!state.setTask(command.cancellationId, task)) {
            task.cancel()
            close(cancelled(BotaOperation.Upload))
        } else {
            task.start()
        }
        awaitClose {
            task.cancel()
            managerScope.launch { state.cancel(command.cancellationId, cancelTask = false) }
        }
    }

    public suspend fun confirmRecording(device: ConnectedDevice, recordingUuid: String) {
        val runtime = state.configuredRuntime()
        runtime.connection.require(device)
        val operationId = UUID.randomUUID()
        state.begin(runtime, operationId, BotaOperation.TransferRecording)
        var failure: Throwable? = null
        try {
            authorizeAccess(runtime, device)
            runtime.directWrite(
                device.id,
                RecordingUUIDs.StorageService,
                RecordingUUIDs.TransferControl,
                runtime.createTransferCommand(TransferCommand.Confirm(recordingUuid)),
            )
        } catch (error: Throwable) {
            val publicError = error.facadePublicError(BotaOperation.TransferRecording)
            failure = publicError
            throw publicError
        } finally {
            runCleanupAfter(failure, { state.finish(operationId) })
        }
    }

    public suspend fun cancelCurrentOperation(): Unit = state.cancelCurrentOperation()
}

internal fun randomTransportSessionId(): ULong {
    var value = 0uL
    val random = SecureRandom()
    while (value == 0uL) value = random.nextLong().toULong()
    return value
}

private fun normalizedRecordingUuid(value: String): String {
    val compact = value.replace("-", "")
    if (compact.length != 32) return value
    return UUID.fromString(
        "${compact.substring(0, 8)}-${compact.substring(8, 12)}-${compact.substring(12, 16)}-" +
            "${compact.substring(16, 20)}-${compact.substring(20)}",
    ).toString()
}

private fun Throwable.isUploadOwnershipUnknown(): Boolean =
    this is BotaSDKError.Core && code == BotaErrorCode.UploadOwnershipUnknown

private fun dev.bota.sdk.internal.core.CoreNotification.transferMetadata(): RecordingTransferMetadata =
    RecordingTransferMetadata(
        isE2EEncrypted = packet.booleans(90).firstOrNull() ?: false,
        contentSha256Hex = packet.bytes(123)?.joinToString("") {
            "%02x".format(it.toInt() and 0xff)
        },
    )

private fun dev.bota.sdk.internal.core.CoreNotification.transferProgress(
    operation: BotaOperation,
): RecordingTransferProgress = RecordingTransferProgress(
    completedBytes = requiredUnsigned(36, operation),
    totalBytes = requiredUnsigned(15, operation),
)

private object RecordingUUIDs {
    val StorageService: UUID = UUID.fromString(ProtocolIdentifiers.SERVICE_BOTA_STORAGE)
    val RecordingList: UUID = UUID.fromString(ProtocolIdentifiers.CHAR_RECORDING_LIST)
    val TransferControl: UUID = UUID.fromString(ProtocolIdentifiers.CHAR_TRANSFER_CONTROL)
}
