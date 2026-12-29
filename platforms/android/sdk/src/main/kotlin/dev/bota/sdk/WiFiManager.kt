package dev.bota.sdk

import dev.bota.sdk.internal.DeviceRuntime
import dev.bota.sdk.internal.SecureWiFiSession
import dev.bota.sdk.internal.facadePublicError
import dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs
import dev.bota.sdk.model.ConnectedDevice
import dev.bota.sdk.model.CountryConfigurationDelivery
import dev.bota.sdk.model.CountryConfigurationResult
import dev.bota.sdk.model.WiFiConfigGrant
import dev.bota.sdk.model.DeviceWiFiScanResult
import dev.bota.sdk.model.WiFiConfigResult
import dev.bota.sdk.model.WiFiScanUpdate
import dev.bota.sdk.model.WiFiStatusInfo
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.SendChannel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

public class WiFiManager internal constructor() {
    private data class ActiveOperation(
        val id: UUID,
        val task: Deferred<*>,
        val runtime: DeviceRuntime,
    )

    private data class StatusObserver(
        val runtime: DeviceRuntime,
        val deviceId: String,
        val generation: UUID,
        val channel: SendChannel<WiFiStatusInfo>,
        val task: Job,
    )

    private val lock = Any()
    private var runtime: DeviceRuntime? = null
    private var callbackScope: CoroutineScope? = null
    private var activeOperation: ActiveOperation? = null
    private val statusObservers = mutableMapOf<UUID, StatusObserver>()
    private val statusReaders = mutableSetOf<UUID>()
    private var writingCredentials = false
    private var blockedStatus: UUID? = null
    private var setup: WiFiSetupSession? = null

    internal fun attach(runtime: DeviceRuntime) {
        synchronized(lock) {
            this.runtime = runtime
            callbackScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        }
    }

    internal suspend fun detach() {
        val operation = synchronized(lock) {
            runtime = null
            setup?.close()
            setup = null
            activeOperation
        }
        operation?.task?.cancelAndJoin()
        operation?.runtime?.operations?.end(operation.id)
        synchronized(lock) { if (activeOperation?.id == operation?.id) activeOperation = null }
        stopAllStatusObservers()
        synchronized(lock) {
            callbackScope?.cancel()
            callbackScope = null
            blockedStatus = null
        }
    }

    /**
     * Capture the verified BLE connection and the binding returned by your authenticated backend.
     * [post] receives a relative path and JSON body and returns the response JSON. Disable logging,
     * response caching, redirects and retries. Return JSON error bodies for revoked or stale bindings.
     * [isCurrent] must stay true only for the same signed-in user and binding. Opening a new session
     * invalidates the old one. Close it on logout or disconnect.
     */
    public fun setupSession(
        device: ConnectedDevice,
        deviceId: String,
        bindingGeneration: Long,
        post: suspend (path: String, json: String) -> String,
        isCurrent: () -> Boolean,
    ): WiFiSetupSession = synchronized(lock) {
        val configured = runtime ?: unavailable()
        val next = WiFiSetupSession(this, configured, device, deviceId, bindingGeneration, post, isCurrent)
        setup?.close()
        setup = next
        next
    }

    internal fun release(session: WiFiSetupSession) {
        synchronized(lock) { if (setup === session) setup = null }
    }

    /** Apply the signed project country on a protected link. A rejected write keeps the pairing intact. */
    public suspend fun applyCountryConfiguration(
        device: ConnectedDevice,
        delivery: CountryConfigurationDelivery,
    ): CountryConfigurationResult = performOperation(device, BotaOperation.Provision) {
        SecureWiFiSession(it, device).apply(delivery)
    }

    /** Read the device's secure Wi-Fi capability before asking your backend for a fresh grant. */
    public suspend fun readProvisioningVersion(device: ConnectedDevice): Int =
        performOperation(device, BotaOperation.Provision) { SecureWiFiSession(it, device).version() }

    /**
     * Configure a network with a fresh set grant. For a saved SSID pass an empty password and useSaved.
     * A disconnect grant requires empty strings and useSaved=false. Stop statusUpdates before calling.
     * Success acknowledges the request. Read status separately to check connectivity.
     */
    public suspend fun configureSecure(
        device: ConnectedDevice,
        ssid: String,
        password: String,
        grant: WiFiConfigGrant,
        useSaved: Boolean = false,
    ): WiFiConfigResult = performOperation(device, BotaOperation.Provision) { configured ->
        withCredentialChannel(configured, device) {
            if (grant.action != "set" && grant.action != "disconnect") throw BotaSDKError.Core(
                BotaErrorCode.InvalidInput, BotaOperation.Provision, false, null, "Unexpected Wi-Fi action",
            )
            synchronized(lock) { setup?.invalidateSnapshot() }
            SecureWiFiSession(configured, device, blockStatus = ::blockStatus).configure(ssid, password, grant, useSaved).result
        }
    }

    internal fun blockStatus(generation: UUID) {
        synchronized(lock) { blockedStatus = generation }
    }

    internal suspend fun <T> withCredentialChannel(
        configured: DeviceRuntime, device: ConnectedDevice, action: suspend () -> T,
    ): T {
        synchronized(lock) {
            if (statusReaders.isNotEmpty() || blockedStatus == configured.connection.generation(device)) statusBusy()
            writingCredentials = true
        }
        try {
            return action()
        } finally {
            synchronized(lock) { writingCredentials = false }
        }
    }

    public suspend fun configure(
        device: ConnectedDevice,
        ssid: String,
        password: String,
        grantBlob: String,
    ): WiFiConfigResult = performOperation(device, BotaOperation.Provision) { configured ->
        val grant = configured.createWiFiGrantPacket(grantBlob)
        val credentials = configured.createWiFiCredentialPacket(ssid, password)
        configured.directWrite(
            device.id,
            BotaBluetoothUUIDs.WifiService,
            BotaBluetoothUUIDs.WifiGrant,
            grant,
        )
        withSubscription(configured, device.id, BotaBluetoothUUIDs.WifiStatus) { notifications ->
            configured.directWrite(
                device.id,
                BotaBluetoothUUIDs.WifiService,
                BotaBluetoothUUIDs.WifiCredential,
                credentials,
            )
            awaitConfigResult(notifications, configured)
        }
    }

    public suspend fun disconnect(device: ConnectedDevice): WiFiConfigResult =
        performOperation(device, BotaOperation.Provision) { configured ->
            val command = configured.createWiFiCredentialPacket("", "")
            withSubscription(configured, device.id, BotaBluetoothUUIDs.WifiStatus) { notifications ->
                configured.directWrite(
                    device.id,
                    BotaBluetoothUUIDs.WifiService,
                    BotaBluetoothUUIDs.WifiCredential,
                    command,
                )
                awaitConfigResult(notifications, configured)
            }
        }

    public suspend fun readStatus(device: ConnectedDevice): WiFiStatusInfo =
        performOperation(device, BotaOperation.ReadStatus) { configured ->
            configured.parseWiFiStatusInfo(
                configured.directRead(
                    device.id,
                    BotaBluetoothUUIDs.WifiService,
                    BotaBluetoothUUIDs.WifiStatus,
                ),
            )
        }

    public fun statusUpdates(device: ConnectedDevice): Flow<WiFiStatusInfo> {
        val configured = configuredRuntime()
        val generation = configured.connection.generation(device)
        configured.authorize(BotaOperation.ReadStatus)
        val cleanupScope = synchronized(lock) { callbackScope } ?: unavailable()
        return callbackFlow {
            val id = UUID.randomUUID()
            val collector = launch(start = CoroutineStart.LAZY) {
                try {
                    configured.connection.require(device, generation)
                    val source = configured.directSubscribe(
                        device.id,
                        BotaBluetoothUUIDs.WifiService,
                        BotaBluetoothUUIDs.WifiStatus,
                    )
                    source.collect {
                        configured.connection.require(device, generation)
                        send(configured.parseWiFiStatusInfo(it))
                    }
                    close()
                } catch (error: CancellationException) {
                    close()
                    throw error
                } catch (error: Throwable) {
                    close(error)
                } finally {
                    withContext(NonCancellable) {
                        stopStatusObserver(id, cancelTask = false, closeChannel = false)
                    }
                }
            }
            synchronized(lock) {
                if (runtime !== configured) unavailable()
                if (writingCredentials || blockedStatus == generation) statusBusy()
                statusReaders.add(id)
                statusObservers[id] = StatusObserver(configured, device.id, generation, channel, collector)
            }
            collector.start()
            awaitClose {
                collector.cancel()
                cleanupScope.launch { stopStatusObserver(id, cancelTask = true, closeChannel = true) }
            }
        }
    }

    public suspend fun scanNetworks(device: ConnectedDevice): DeviceWiFiScanResult =
        performOperation(device, BotaOperation.ReadStatus) { configured ->
            scan(configured, device)
        }

    internal suspend fun scan(
        configured: DeviceRuntime, device: ConnectedDevice, link: SecureWiFiSession? = null,
    ): DeviceWiFiScanResult {
        val command = configured.createWiFiScanCommand()
        return withSubscription(configured, device.id, BotaBluetoothUUIDs.WifiScan, link) { notifications ->
            link?.checkConnection()
            configured.directWrite(
                device.id,
                BotaBluetoothUUIDs.WifiService,
                BotaBluetoothUUIDs.WifiScan,
                command,
            )
            awaitScanResult(notifications, configured)
        }
    }

    public suspend fun cancelCurrentOperation() {
        val operation = synchronized(lock) { activeOperation } ?: return
        operation.task.cancelAndJoin()
        operation.runtime.operations.end(operation.id)
        synchronized(lock) { if (activeOperation?.id == operation.id) activeOperation = null }
    }

    internal suspend fun <T> performOperation(
        device: ConnectedDevice,
        operation: BotaOperation,
        body: suspend (DeviceRuntime) -> T,
    ): T {
        val configured = configuredRuntime()
        val generation = configured.connection.generation(device)
        configured.authorize(operation)
        val id = UUID.randomUUID()
        return kotlinx.coroutines.supervisorScope {
            val task = synchronized(lock) {
                if (runtime !== configured) unavailable()
                configured.operations.begin(id, operation)
                async(start = CoroutineStart.LAZY) {
                    if (!configured.connection.ownsGeneration(generation)) throw BotaSDKError.Core(
                        BotaErrorCode.NotConnected, operation, false, null, "Wi-Fi connection was replaced",
                    )
                    body(configured)
                }.also {
                    activeOperation = ActiveOperation(id, it, configured)
                }
            }
            task.start()
            try {
                task.await()
            } catch (error: CancellationException) {
                throw cancelled(operation)
            } catch (error: dev.bota.sdk.internal.host.EncryptedUploadV2HostException) {
                throw error.facadePublicError(operation)
            } finally {
                withContext(NonCancellable) { task.cancelAndJoin() }
                synchronized(lock) { if (activeOperation?.id == id) activeOperation = null }
                configured.operations.end(id)
            }
        }
    }

    private suspend fun <T> withSubscription(
        configured: DeviceRuntime,
        deviceId: String,
        characteristic: UUID,
        link: SecureWiFiSession? = null,
        body: suspend (Flow<ByteArray>) -> T,
    ): T {
        val source = configured.directSubscribe(deviceId, BotaBluetoothUUIDs.WifiService, characteristic)
        return try {
            body(source)
        } finally {
            withContext(NonCancellable) {
                if (link == null || link.sameConnection()) runCatching {
                    configured.directUnsubscribe(deviceId, BotaBluetoothUUIDs.WifiService, characteristic)
                }
            }
        }
    }

    private suspend fun awaitConfigResult(
        notifications: Flow<ByteArray>,
        configured: DeviceRuntime,
    ): WiFiConfigResult = try {
        withTimeout(operationTimeoutMilliseconds) {
            notifications.mapNotNull { runCatching { configured.parseWiFiConfigResult(it) }.getOrNull() }.first()
        }
    } catch (_: TimeoutCancellationException) {
        throw timeout("WiFi configuration")
    } catch (_: NoSuchElementException) {
        throw endedWithoutResult("WiFi configuration")
    }

    private suspend fun awaitScanResult(
        notifications: Flow<ByteArray>,
        configured: DeviceRuntime,
    ): DeviceWiFiScanResult = try {
        withTimeout(operationTimeoutMilliseconds) {
            notifications.mapNotNull {
                when (val update = configured.parseWiFiScanResult(it)) {
                    is WiFiScanUpdate.Pending -> null
                    is WiFiScanUpdate.Done -> update.result
                }
            }.first()
        }
    } catch (_: TimeoutCancellationException) {
        throw timeout("WiFi scan")
    } catch (_: NoSuchElementException) {
        throw endedWithoutResult("WiFi scan")
    }

    private suspend fun stopStatusObserver(id: UUID, cancelTask: Boolean, closeChannel: Boolean) {
        val observer = synchronized(lock) { statusObservers.remove(id) } ?: return
        if (cancelTask) observer.task.cancelAndJoin()
        if (closeChannel) observer.channel.close()
        if (observer.runtime.connection.ownsGeneration(observer.generation)) {
            try {
                observer.runtime.directUnsubscribe(
                    observer.deviceId,
                    BotaBluetoothUUIDs.WifiService,
                    BotaBluetoothUUIDs.WifiStatus,
                )
            } catch (_: Exception) {
                synchronized(lock) { blockedStatus = observer.generation }
            }
        }
        synchronized(lock) { statusReaders.remove(id) }
    }

    private suspend fun stopAllStatusObservers() {
        val observers = synchronized(lock) { statusObservers.values.toList().also { statusObservers.clear() } }
        observers.forEach {
            it.task.cancelAndJoin()
            it.channel.close()
            if (!it.runtime.connection.ownsGeneration(it.generation)) return@forEach
            runCatching {
                it.runtime.directUnsubscribe(
                    it.deviceId,
                    BotaBluetoothUUIDs.WifiService,
                    BotaBluetoothUUIDs.WifiStatus,
                )
            }
        }
        synchronized(lock) { statusReaders.clear() }
    }

    private fun configuredRuntime(): DeviceRuntime = synchronized(lock) { runtime } ?: unavailable()

    private companion object {
        fun statusBusy(): Nothing = throw BotaSDKError.Core(
            BotaErrorCode.OperationInProgress, BotaOperation.Provision, false, null, "Wi-Fi status channel in use",
        )

        fun timeout(label: String): BotaSDKError.Core = BotaSDKError.Core(
            BotaErrorCode.Timeout,
            BotaOperation.Provision,
            retryable = true,
            protocolStatus = null,
            detail = "$label timed out",
        )

        fun endedWithoutResult(label: String): BotaSDKError.Core = BotaSDKError.Core(
            BotaErrorCode.UnexpectedEvent,
            BotaOperation.Provision,
            retryable = true,
            protocolStatus = null,
            detail = "$label ended without a result",
        )

        fun cancelled(operation: BotaOperation): BotaSDKError.Core = BotaSDKError.Core(
            BotaErrorCode.Cancelled,
            operation,
            retryable = true,
            protocolStatus = null,
            detail = "WiFi operation was cancelled",
        )
    }
}

private const val operationTimeoutMilliseconds: Long = 30_000
