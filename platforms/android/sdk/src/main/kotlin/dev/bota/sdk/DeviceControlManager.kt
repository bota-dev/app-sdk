package dev.bota.sdk

import dev.bota.sdk.internal.DeviceRuntime
import dev.bota.sdk.internal.AuthorizedLink
import dev.bota.sdk.internal.RecordingActivitySession
import dev.bota.sdk.model.RecordingActivity
import dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs
import dev.bota.sdk.model.ConnectedDevice
import dev.bota.sdk.model.PairingState
import dev.bota.sdk.model.RecordingControlResult
import dev.bota.sdk.model.RecordingState
import java.util.Base64
import java.util.TimeZone
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.SendChannel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull

public enum class DeviceApiEnvironment { Development, Gamma, Production }


public class DeviceControlManager internal constructor() {
    private data class RecordingStateObserver(
        val runtime: DeviceRuntime,
        val deviceId: String,
        val channel: SendChannel<RecordingState>,
        val task: Job,
    )

    private val lock = Any()
    private var runtime: DeviceRuntime? = null
    private var callbackScope: CoroutineScope? = null
    private val recordingStateObservers = mutableMapOf<UUID, RecordingStateObserver>()
    private val activity = RecordingActivitySession()

    internal fun attach(runtime: DeviceRuntime) {
        synchronized(lock) {
            this.runtime = runtime
            callbackScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        }
    }

    internal suspend fun detach() {
        stopAllRecordingStateObservers()
        synchronized(lock) {
            callbackScope?.cancel()
            callbackScope = null
            runtime = null
        }
    }

    public suspend fun isProvisioned(device: ConnectedDevice): Boolean =
        readPairingState(device) == PairingState.Paired

    public suspend fun readPairingState(device: ConnectedDevice): PairingState =
        performOperation(device, BotaOperation.Decode) { configured ->
            val value = configured.directRead(
                device.id,
                BotaBluetoothUUIDs.ProvisioningService,
                BotaBluetoothUUIDs.PairingState,
            ).singleOrNull()?.toUByte() ?: throw invalidControl("Pairing state must be a single byte")
            pairingState(value)
        }

    public suspend fun readPublicKey(device: ConnectedDevice): String? =
        performOperation(device, BotaOperation.Decode) { configured ->
            runCatching {
                configured.directRead(
                    device.id,
                    BotaBluetoothUUIDs.AuthService,
                    BotaBluetoothUUIDs.DevicePublicKey,
                )
            }.getOrNull()?.takeIf { it.size == 64 }?.hexString()
        }

    public suspend fun readAuthNonce(device: ConnectedDevice): String? =
        performOperation(device, BotaOperation.Decode) { configured ->
            runCatching {
                configured.directRead(
                    device.id,
                    BotaBluetoothUUIDs.AuthService,
                    BotaBluetoothUUIDs.AuthNonce,
                )
            }.getOrNull()?.takeIf { it.size == 16 }?.hexString()
        }

    public suspend fun setApiEndpoint(environment: DeviceApiEnvironment, device: ConnectedDevice) {
        write(
            byteArrayOf(endpointCode(environment)),
            BotaBluetoothUUIDs.ProvisioningService,
            BotaBluetoothUUIDs.ApiEndpoint,
            device,
        )
    }

    public suspend fun deliverCertificate(
        certificatePem: String,
        privateKeyPem: String,
        device: ConnectedDevice,
    ) {
        performOperation(device, BotaOperation.Encode) { configured ->
            val payload = "${certificatePem.trim()}\n${privateKeyPem.trim()}\n".encodeToByteArray()
            configured.createProvisioningChunks(payload, device.mtu).forEach { chunk ->
                configured.directWrite(
                    device.id,
                    BotaBluetoothUUIDs.AuthService,
                    BotaBluetoothUUIDs.DeviceCertificate,
                    chunk,
                )
            }
        }
    }

    public suspend fun deliverBackendPublicKey(publicKey: ByteArray, device: ConnectedDevice) {
        if (publicKey.size != 32) throw invalidControl("backend public key must be 32 bytes")
        write(
            publicKey,
            BotaBluetoothUUIDs.AuthService,
            BotaBluetoothUUIDs.BackendPublicKey,
            device,
        )
    }

    public suspend fun writeGrant(grantBlob: String, device: ConnectedDevice) {
        val grant = grantData(grantBlob)
        write(grant, BotaBluetoothUUIDs.ControlService, BotaBluetoothUUIDs.DeviceCommand, device)
    }

    public suspend fun requestStartRecording(
        device: ConnectedDevice,
        grantBlob: String,
    ): RecordingControlResult = requestRecordingControl(RecordingControlCommand.Start, device, grantBlob)

    /**
     * Reads a fresh nonce, asks [fetchGrant] for the matching grant and starts the recording. The device stays
     * reserved throughout, so no other operation can use up the nonce. [fetchGrant] receives the nonce as 32 hex
     * characters and has 15 seconds. It must not call the SDK for this device. Its answer is discarded after a
     * timeout, a cancellation or a disconnect. Retry with a new call.
     */
    public suspend fun requestStartRecording(
        device: ConnectedDevice,
        fetchGrant: suspend (nonce: String) -> String,
    ): RecordingControlResult = requestRecordingControl(RecordingControlCommand.Start, device, fetchGrant)

    public suspend fun requestStopRecording(
        device: ConnectedDevice,
        grantBlob: String,
    ): RecordingControlResult = requestRecordingControl(RecordingControlCommand.Stop, device, grantBlob)

    /** Stops the recording. See [requestStartRecording] for the rules of [fetchGrant]. */
    public suspend fun requestStopRecording(
        device: ConnectedDevice,
        fetchGrant: suspend (nonce: String) -> String,
    ): RecordingControlResult = requestRecordingControl(RecordingControlCommand.Stop, device, fetchGrant)

    /** Returns null when the device cannot establish a consistent phase and recording identity. */
    public suspend fun readRecordingActivity(device: ConnectedDevice): RecordingActivity? =
        performOperation(device, BotaOperation.ReadStatus) {
            activity.read(AuthorizedLink(it, device, BotaOperation.ReadStatus))
        }

    /** Start only after verifying idle activity and link security before and after the grant. */
    public suspend fun requestStartRecordingWhenIdle(
        device: ConnectedDevice, grant: suspend (String) -> String,
    ): RecordingControlResult = authorizedControl(device, RecordingControlCommand.Start, null, grant)

    public suspend fun requestStopRecording(
        device: ConnectedDevice, recordingUuid: String, grant: suspend (String) -> String,
    ): RecordingControlResult = authorizedControl(device, RecordingControlCommand.Stop, recordingUuid, grant)

    public suspend fun requestPauseRecording(
        device: ConnectedDevice, recordingUuid: String, grant: suspend (String) -> String,
    ): RecordingControlResult = authorizedControl(device, RecordingControlCommand.Pause, recordingUuid, grant)

    public suspend fun requestResumeRecording(
        device: ConnectedDevice, recordingUuid: String, grant: suspend (String) -> String,
    ): RecordingControlResult = authorizedControl(device, RecordingControlCommand.Resume, recordingUuid, grant)

    private suspend fun authorizedControl(
        device: ConnectedDevice, command: RecordingControlCommand, recordingUuid: String?, grant: suspend (String) -> String,
    ): RecordingControlResult = performOperation(device, BotaOperation.Encode, command != RecordingControlCommand.Start) { configured ->
        val link = AuthorizedLink(configured, device, BotaOperation.Encode)
        activity.control(link, command, recordingUuid) { nonce ->
            awaitGrant(configured, link.generation) { grant(nonce) }
        }
    }

    public suspend fun readRecordingState(device: ConnectedDevice): RecordingState =
        performOperation(device, BotaOperation.ReadStatus) { configured ->
            configured.parseRecordingState(
                configured.directRead(
                    device.id,
                    BotaBluetoothUUIDs.ControlService,
                    BotaBluetoothUUIDs.RecordingStatus,
                ),
            )
        }

    public fun recordingStateUpdates(device: ConnectedDevice): Flow<RecordingState> {
        val configured = configuredRuntime()
        configured.connection.require(device)
        configured.authorize(BotaOperation.ReadStatus)
        val cleanupScope = synchronized(lock) { callbackScope } ?: unavailable()
        return callbackFlow {
            val source = configured.directSubscribe(
                device.id,
                BotaBluetoothUUIDs.ControlService,
                BotaBluetoothUUIDs.RecordingStatus,
            )
            val id = UUID.randomUUID()
            val collector = launch(start = CoroutineStart.LAZY) {
                try {
                    source.collect { bytes ->
                        if (bytes.size == 18 || bytes.size == 22 || bytes.size == 23) {
                            send(configured.parseRecordingState(bytes))
                        }
                    }
                    close()
                } catch (error: CancellationException) {
                    close()
                    throw error
                } catch (error: Throwable) {
                    close(error)
                } finally {
                    withContext(NonCancellable) {
                        stopRecordingStateObserver(id, cancelTask = false, closeChannel = false)
                    }
                }
            }
            synchronized(lock) {
                recordingStateObservers[id] = RecordingStateObserver(
                    configured,
                    device.id,
                    channel,
                    collector,
                )
            }
            collector.start()
            awaitClose {
                collector.cancel()
                cleanupScope.launch {
                    stopRecordingStateObserver(id, cancelTask = true, closeChannel = true)
                }
            }
        }
    }

    public suspend fun syncTime(
        epochMilliseconds: Long = System.currentTimeMillis(),
        timezoneOffsetMinutes: Int? = null,
        device: ConnectedDevice,
    ) {
        if (epochMilliseconds < 0) throw invalidControl("time sync timestamp is before 1970")
        val offset = timezoneOffsetMinutes ?: TimeZone.getDefault().getOffset(epochMilliseconds) / 60_000
        if (offset !in Short.MIN_VALUE..Short.MAX_VALUE) {
            throw invalidControl("time sync timezone offset is out of range")
        }
        performOperation(device, BotaOperation.Encode) { configured ->
            configured.directWrite(
                device.id,
                BotaBluetoothUUIDs.ControlService,
                BotaBluetoothUUIDs.TimeSync,
                configured.createTimeSyncData(epochMilliseconds.toULong(), offset.toShort()),
            )
        }
    }

    private suspend fun requestRecordingControl(
        command: RecordingControlCommand,
        device: ConnectedDevice,
        grantBlob: String,
    ): RecordingControlResult {
        val grant = grantData(grantBlob)
        return authorizedRecordingControl(command, device) { grant }
    }

    private suspend fun requestRecordingControl(
        command: RecordingControlCommand,
        device: ConnectedDevice,
        fetchGrant: suspend (nonce: String) -> String,
    ): RecordingControlResult = authorizedRecordingControl(command, device) { configured ->
        val generation = configured.connection.generation(device)
        val nonce = configured.directRead(
            device.id,
            BotaBluetoothUUIDs.AuthService,
            BotaBluetoothUUIDs.AuthNonce,
        )
        if (nonce.size != 16 || nonce.all { it == 0.toByte() }) {
            throw recordingControlFailure(BotaErrorCode.UnexpectedEvent, "the device returned no usable auth nonce")
        }
        val grantBlob = awaitGrant(configured, generation) { fetchGrant(nonce.hexString()) }
        currentCoroutineContext().ensureActive()
        if (!configured.connection.ownsGeneration(generation)) throw replacedConnection()
        grantData(grantBlob)
    }

    /** Stops waiting on time even when [fetch] ignores its cancellation. */
    private suspend fun awaitGrant(
        configured: DeviceRuntime,
        generation: UUID,
        fetch: suspend () -> String,
    ): String {
        val detached = CoroutineScope(currentCoroutineContext().minusKey(Job) + SupervisorJob())
        val replaced = detached.launch { configured.connection.awaitReplacement(generation) }
        val request = detached.async { fetch() }
        return try {
            withTimeoutOrNull(grantRequestTimeoutMilliseconds) {
                select {
                    replaced.onJoin { throw replacedConnection() }
                    request.onAwait { it }
                }
            } ?: throw recordingControlFailure(BotaErrorCode.Timeout, "the recording grant request timed out")
        } finally {
            detached.cancel()
        }
    }

    private suspend fun authorizedRecordingControl(
        command: RecordingControlCommand,
        device: ConnectedDevice,
        authorize: suspend (DeviceRuntime) -> ByteArray,
    ): RecordingControlResult =
        performOperation(device, BotaOperation.Encode, recordingControl = command == RecordingControlCommand.Stop) { configured ->
            val grant = authorize(configured)
            configured.directWrite(
                device.id,
                BotaBluetoothUUIDs.ControlService,
                BotaBluetoothUUIDs.DeviceCommand,
                grant,
            )
            if (command == RecordingControlCommand.Stop) configured.delay(50)
            withRecordingSubscription(configured, device.id) { notifications ->
                if (command == RecordingControlCommand.Stop) configured.delay(50)
                configured.directWrite(
                    device.id,
                    BotaBluetoothUUIDs.ControlService,
                    BotaBluetoothUUIDs.RecordingControl,
                    configured.createRecordingControlCommand(command),
                )
                awaitRecordingControlResult(notifications, configured, command)
            }
        }

    private suspend fun write(
        data: ByteArray,
        service: UUID,
        characteristic: UUID,
        device: ConnectedDevice,
    ) {
        performOperation(device, BotaOperation.Encode) { configured ->
            configured.directWrite(device.id, service, characteristic, data)
        }
    }

    private suspend fun <T> performOperation(
        device: ConnectedDevice,
        operation: BotaOperation,
        recordingControl: Boolean = false,
        body: suspend (DeviceRuntime) -> T,
    ): T {
        val configured = configuredRuntime()
        configured.connection.require(device)
        configured.authorize(operation)
        val id = UUID.randomUUID()
        configured.operations.begin(id, operation, recordingControl = recordingControl)
        return try {
            body(configured)
        } finally {
            configured.operations.end(id)
        }
    }

    private suspend fun <T> withRecordingSubscription(
        configured: DeviceRuntime,
        deviceId: String,
        body: suspend (Flow<ByteArray>) -> T,
    ): T {
        val source = configured.directSubscribe(
            deviceId,
            BotaBluetoothUUIDs.ControlService,
            BotaBluetoothUUIDs.RecordingStatus,
        )
        return try {
            body(source)
        } finally {
            withContext(NonCancellable) {
                runCatching {
                    configured.directUnsubscribe(
                        deviceId,
                        BotaBluetoothUUIDs.ControlService,
                        BotaBluetoothUUIDs.RecordingStatus,
                    )
                }
            }
        }
    }

    private suspend fun awaitRecordingControlResult(
        notifications: Flow<ByteArray>,
        configured: DeviceRuntime,
        command: RecordingControlCommand,
    ): RecordingControlResult = try {
        withTimeout(recordingControlTimeoutMilliseconds) {
            val expectedActive = command == RecordingControlCommand.Start
            val response = notifications.first { bytes ->
                when (bytes.size) {
                    22, 23 -> false
                    18 -> configured.parseRecordingState(bytes).active == expectedActive
                    else -> true
                }
            }
            configured.parseRecordingControlResult(response)
        }
    } catch (_: TimeoutCancellationException) {
        throw BotaSDKError.Core(
            BotaErrorCode.Timeout,
            BotaOperation.Encode,
            retryable = true,
            protocolStatus = null,
            detail = "Recording control timed out",
        )
    } catch (_: NoSuchElementException) {
        throw BotaSDKError.Core(
            BotaErrorCode.UnexpectedEvent,
            BotaOperation.Encode,
            retryable = true,
            protocolStatus = null,
            detail = "Recording control ended without a result",
        )
    }

    private suspend fun stopRecordingStateObserver(
        id: UUID,
        cancelTask: Boolean,
        closeChannel: Boolean,
    ) {
        val observer = synchronized(lock) { recordingStateObservers.remove(id) } ?: return
        if (cancelTask) observer.task.cancel()
        if (closeChannel) observer.channel.close()
        runCatching {
            observer.runtime.directUnsubscribe(
                observer.deviceId,
                BotaBluetoothUUIDs.ControlService,
                BotaBluetoothUUIDs.RecordingStatus,
            )
        }
    }

    private suspend fun stopAllRecordingStateObservers() {
        val observers = synchronized(lock) {
            recordingStateObservers.values.toList().also { recordingStateObservers.clear() }
        }
        observers.forEach { observer ->
            observer.task.cancel()
            observer.channel.close()
            runCatching {
                observer.runtime.directUnsubscribe(
                    observer.deviceId,
                    BotaBluetoothUUIDs.ControlService,
                    BotaBluetoothUUIDs.RecordingStatus,
                )
            }
        }
    }

    private fun configuredRuntime(): DeviceRuntime = synchronized(lock) { runtime } ?: unavailable()

    private fun endpointCode(environment: DeviceApiEnvironment): Byte = when (environment) {
        DeviceApiEnvironment.Development -> 0
        DeviceApiEnvironment.Production -> 1
        DeviceApiEnvironment.Gamma -> 2
    }

    private fun grantData(value: String): ByteArray {
        val data = runCatching { Base64.getDecoder().decode(value) }
            .getOrElse { throw invalidControl("grant blob is not valid base64 data") }
        if (data.isEmpty()) throw invalidControl("grant blob is not valid base64 data")
        return data
    }
}

internal fun pairingState(value: UByte): PairingState = when (value.toInt()) {
    0 -> PairingState.Unpaired
    1 -> PairingState.Pairing
    2 -> PairingState.Paired
    3 -> PairingState.Error
    else -> PairingState.Unknown(value)
}

internal fun ByteArray.hexString(): String = joinToString("") { "%02x".format(it.toInt() and 0xff) }

private fun invalidControl(detail: String): BotaSDKError.Core = BotaSDKError.Core(
    code = BotaErrorCode.InvalidInput,
    operation = BotaOperation.Validate,
    retryable = false,
    protocolStatus = null,
    detail = detail,
)

private fun recordingControlFailure(code: BotaErrorCode, detail: String): BotaSDKError.Core = BotaSDKError.Core(
    code = code,
    operation = BotaOperation.Encode,
    retryable = true,
    protocolStatus = null,
    detail = detail,
)

private fun replacedConnection(): BotaSDKError.Core = recordingControlFailure(
    BotaErrorCode.NotConnected,
    "the device connection ended during the recording grant request",
)

private const val recordingControlTimeoutMilliseconds: Long = 30_000
private const val grantRequestTimeoutMilliseconds: Long = 15_000
