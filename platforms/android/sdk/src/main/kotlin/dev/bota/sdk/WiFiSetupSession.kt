package dev.bota.sdk

import dev.bota.sdk.internal.DeviceRuntime
import dev.bota.sdk.internal.SecureWiFiSession
import dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs as Gatt
import dev.bota.sdk.internal.host.EncryptedUploadV2HostException
import dev.bota.sdk.internal.facadePublicError
import dev.bota.sdk.model.ConnectedDevice
import dev.bota.sdk.model.CountryConfigurationDelivery
import dev.bota.sdk.model.CountryConfigurationDocument
import dev.bota.sdk.model.CountryConfigurationResult
import dev.bota.sdk.model.DeviceState
import dev.bota.sdk.model.DeviceWiFiScanResult
import dev.bota.sdk.model.PairingState
import dev.bota.sdk.model.SavedWiFiCapabilities
import dev.bota.sdk.model.SavedWiFiList
import dev.bota.sdk.model.SavedWiFiTarget
import dev.bota.sdk.model.WiFiConfigGrant
import dev.bota.sdk.model.WiFiConfigResult
import dev.bota.sdk.model.WiFiStatusInfo
import dev.bota.sdk.model.WireValue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/**
 * One signed-in binding on one verified BLE connection. Create with [WiFiManager.setupSession].
 * Each operation owns the device through its callbacks. Callbacks must be cancellable and must
 * not call the device SDK recursively. A successful configuration acknowledges the request.
 * Call [status] separately to check the resulting network association.
 */
public class WiFiSetupSession internal constructor(
    private val manager: WiFiManager,
    private val runtime: DeviceRuntime,
    private val device: ConnectedDevice,
    private val deviceId: String,
    private val generation: Long,
    private val post: suspend (String, String) -> String,
    private val isCurrent: () -> Boolean,
) : AutoCloseable {
    private val closed = AtomicBoolean()
    private val running = AtomicReference<Job?>()
    private val link = SecureWiFiSession(runtime, device, {
        if (!closed.get() && !runCatching(isCurrent).getOrDefault(false)) closed.set(true)
        !closed.get()
    }, manager::blockStatus)
    private var pendingReport: JSONObject? = null
    private var savedSupport: SavedWiFiCapabilities? = null
    @Volatile private var snapshot: Pair<String, Map<Int, String>>? = null

    internal fun invalidateSnapshot() { snapshot = null }

    init {
        if (!deviceId.matches(Regex("dev_[A-Za-z0-9]+")) || generation !in 1..9_007_199_254_740_991L) invalid()
        if (runtime.connection.current() !== device) stale()
    }

    /** Submit the entire successful confirmation response. A lost document is recovered through heartbeat. */
    public suspend fun onBound(responseJson: String): CountryConfigurationResult = operation {
        val response = parse(responseJson)
        if (response.opt("state") != "paired" || response.opt("device_id") != deviceId) stale()
        requireBinding(response)
        applyCountry(response.country())
    }

    /** Call once on the new session after reconnecting. Never repeat bind to obtain a document. */
    public suspend fun onReconnect(): CountryConfigurationResult = operation { applyCountry() }

    /** Process the trusted response to a country_sync heartbeat for this binding. */
    public suspend fun handleHeartbeat(responseJson: String): CountryConfigurationResult? = operation {
        val response = parse(responseJson)
        accepted(response)
        val config = response.country()
        if (config == null) {
            flushReport()
            null
        } else applyCountry(config)
    }

    /** Try country delivery before a scan. Firmware enforces offline scan eligibility. */
    public suspend fun scan(): DeviceWiFiScanResult = operation {
        try {
            applyCountry()
        } catch (error: BotaSDKError.Core) {
            if (error.code !in setOf(BotaErrorCode.FeatureUnavailable, BotaErrorCode.Timeout,
                    BotaErrorCode.ProtocolRejected, BotaErrorCode.UnsupportedCapability)) throw error
        }
        ready()
        manager.scan(runtime, device, link)
    }

    /** An empty password selects an open network. */
    public suspend fun connect(ssid: String, password: String): WiFiConfigResult =
        change("set", ssid, password, false)

    /** Reuse credentials already stored on the device. */
    public suspend fun connectSaved(ssid: String): WiFiConfigResult = change("set", ssid, "", true)

    /** Disconnect Wi-Fi without changing the country or breaking the BLE connection. */
    public suspend fun disconnect(): WiFiConfigResult = change("disconnect", "", "", false)

    /** Probe on this connection. An older device may have neither capability. */
    public suspend fun savedCapabilities(): SavedWiFiCapabilities = operation {
        manager.withCredentialChannel(runtime, device) { capabilities() }
    }

    private suspend fun capabilities(): SavedWiFiCapabilities =
        savedSupport ?: link.savedCapabilities().also { if (it.list) savedSupport = it }

    /** Query saved SSIDs without posting them to the app backend. */
    public suspend fun listSaved(): SavedWiFiList = operation {
        manager.withCredentialChannel(runtime, device) {
            invalidateSnapshot()
            val support = capabilities()
            if (!support.list) fail(BotaErrorCode.UnsupportedCapability)
            val reply = link.configure("", "", requestGrant("list_saved"), false)
            if (reply.result != WiFiConfigResult.Success) fail(BotaErrorCode.ProtocolRejected)
            val list = reply.list ?: invalid()
            snapshot = list.snapshotId to list.networks.filter {
                it.canForget && it.source == "personal" && it.ssid.encodeToByteArray().size <= support.maxForgetSsidBytes
            }.associate { it.reference to it.ssid }
            list
        }
    }

    /** Require the exact personal-network reference and SSID from the latest list. Never retry a mutation. */
    public suspend fun forget(snapshotId: String, reference: Int, ssid: String): WiFiConfigResult = operation {
        manager.withCredentialChannel(runtime, device) {
            val current = snapshot ?: invalid()
            if (savedSupport?.forget != true || current.first != snapshotId || current.second[reference] != ssid) invalid()
            invalidateSnapshot()
            val target = SavedWiFiTarget(snapshotId, reference, ssid)
            link.configure(ssid, "", requestGrant("forget"), false, target).result
        }
    }

    public suspend fun status(): WiFiStatusInfo = operation(checkReady = false) {
        runtime.parseWiFiStatusInfo(link.read(Gatt.WifiService, Gatt.WifiStatus))
    }

    public override fun close() {
        closed.set(true)
        invalidateSnapshot()
        running.get()?.cancel()
        manager.release(this)
    }

    private suspend fun <T> operation(checkReady: Boolean = true, body: suspend () -> T): T =
        manager.performOperation(device, BotaOperation.Provision) { configured ->
            if (configured !== runtime) stale()
            running.set(currentCoroutineContext().job)
            try {
                link.checkConnection()
                if (checkReady) ready() else requirePaired()
                body().also { link.checkConnection() }
            } finally {
                running.set(null)
            }
        }

    private suspend fun requirePaired() {
        val pairing = link.read(Gatt.ProvisioningService, Gatt.PairingState).singleOrNull()?.toUByte()
        if (pairing == null || pairingState(pairing) != PairingState.Paired) stale()
    }

    private suspend fun ready() {
        requirePaired()
        val status = runtime.decodeStatus(runtime.readStatus(device.id))
        link.checkConnection()
        val state = (status.state as? WireValue.Known)?.value
        if (state == null || status.flags.syncActive || state == DeviceState.Syncing ||
            state == DeviceState.Ota || state == DeviceState.Uploading
        ) fail(BotaErrorCode.DeviceBusy)
    }

    private suspend fun change(action: String, ssid: String, password: String, saved: Boolean): WiFiConfigResult =
        operation {
            manager.withCredentialChannel(runtime, device) {
                invalidateSnapshot()
                if (action == "set") {
                    if (ssid.isEmpty()) invalid()
                    applyCountry()
                    ready()
                }
                link.configure(ssid, password, requestGrant(action), saved).result
            }
        }

    private suspend fun requestGrant(action: String): WiFiConfigGrant {
        val version = link.version()
        val nonce = link.read(Gatt.AuthService, Gatt.AuthNonce)
        if (nonce.size != 16 || nonce.all { it == 0.toByte() }) invalid()
        val hex = try { nonce.hexString() } finally { nonce.fill(0) }
        val grant = request("wifi-config/grant", JSONObject().put("binding_generation", generation)
            .put("protocol_version", version).put("auth_nonce", hex).put("action", action)) ?: unavailable()
        requireBinding(grant)
        if (grant.opt("format") != "bota-wifi-config-v$version" || grant.opt("auth_nonce") != hex ||
            grant.opt("action") != action || grant.opt("serial_number") != device.serialNumber
        ) invalid()
        ready()
        return WiFiConfigGrant(
            grant.text("format"), grant.text("envelope_base64"), grant.text("key_base64"),
            grant.text("request_id"), hex, action, device.serialNumber, generation, grant.text("expires_at"),
        )
    }

    private suspend fun applyCountry(confirmed: JSONObject? = null): CountryConfigurationResult {
        val config = confirmed ?: sync(force = true)?.country() ?: unavailable()
        requireBinding(config)
        if (config.opt("protocol_version") != 1 || config.opt("expected_firmware_version") != device.firmwareVersion) invalid()
        val document = config.optJSONObject("document") ?: invalid()
        val delivery = CountryConfigurationDelivery(
            1, generation, config.text("country_alpha2"), config.text("country_revision"), device.firmwareVersion,
            CountryConfigurationDocument(document.text("format"), document.text("encoding"), document.text("data")),
        )
        if (confirmed == null) ready()
        val applied = try {
            link.apply(delivery, deviceId)
        } catch (error: EncryptedUploadV2HostException) {
            val status = error.protocolStatus?.toInt()
            if (error.errorCode == 17u && status != null && status > 0) {
                pendingReport = JSONObject().put("status", "failed")
                    .put("attempted_revision", delivery.countryRevision).put("result", status)
                flushReport()
            }
            throw error.facadePublicError(BotaOperation.Provision)
        }
        pendingReport = JSONObject().put("status", "applied")
            .put("country_alpha2", applied.countryAlpha2).put("country_revision", applied.countryRevision)
        flushReport()
        return applied
    }

    // A transport timeout cannot reverse a device acknowledgement. Keep only the result for a later sync.
    private suspend fun flushReport() {
        val state = pendingReport ?: return
        val reply = try {
            sync(force = false)
        } catch (error: BotaSDKError.Core) {
            if (error.code != BotaErrorCode.FeatureUnavailable) throw error
            return
        }
        val pending = reply?.country() ?: return
        requireBinding(pending)
        if (pending.opt("expected_firmware_version") != device.firmwareVersion ||
            state.opt("status") == "applied" && (pending.opt("country_revision") != state.opt("country_revision") ||
                pending.opt("country_alpha2") != state.opt("country_alpha2"))
        ) invalid()
    }

    private suspend fun sync(force: Boolean): JSONObject? {
        val body = JSONObject().put("binding_generation", generation)
            .put("firmware_version", device.firmwareVersion).put("force", force)
        pendingReport?.let { body.put("state", it) }
        val reply = request("country-sync", body) ?: return null
        accepted(reply)
        pendingReport = null
        return reply
    }

    private fun accepted(response: JSONObject) {
        when (response.opt("country_sync_result")) {
            "accepted" -> Unit
            "stale_binding" -> stale()
            else -> unavailable()
        }
    }

    private suspend fun request(route: String, body: JSONObject): JSONObject? {
        link.checkConnection()
        // A suspended host callback may ignore cancellation. Only the operation waiting here may
        // resume BLE work. An expired request can never deliver a response to another operation.
        val scope = CoroutineScope(currentCoroutineContext() + SupervisorJob())
        val json = try {
            val result = scope.async {
                link.checkConnection()
                post("/api/devices/$deviceId/$route", body.toString())
            }
            withTimeoutOrNull(20_000) { result.await() }
        } catch (_: CancellationException) {
            currentCoroutineContext().ensureActive()
            null
        } catch (_: Exception) {
            null
        } finally {
            scope.cancel()
        }
        link.checkConnection()
        if (json == null) return null
        return parse(json)
    }

    private fun requireBinding(value: JSONObject) {
        val supplied = value.opt("binding_generation")
        val observed = when (supplied) {
            is Long -> supplied
            is Int -> supplied.toLong()
            else -> stale()
        }
        if (observed != generation) stale()
    }

    private fun parse(raw: String): JSONObject {
        if (raw.length > 65_536) invalid()
        val response = try { JSONObject(raw) } catch (_: Exception) { invalid() }
        if (response.has("device_id") && response.opt("device_id") != deviceId) stale()
        if (response.has("binding_generation")) requireBinding(response)
        if (response.opt("country_sync_result") == "stale_binding") stale()
        if (!response.isNull("error")) {
            when (response.optJSONObject("error")?.opt("code")) {
                "stale_binding", "not_found", "unauthorized", "forbidden", "expired", "session_expired" -> stale()
                else -> unavailable()
            }
        }
        return response
    }

    private fun JSONObject.country(): JSONObject? =
        if (isNull("country_config")) null else optJSONObject("country_config") ?: invalid()

    private fun JSONObject.text(name: String): String = opt(name) as? String ?: invalid()

    private fun stale(): Nothing {
        closed.set(true)
        fail(BotaErrorCode.IdentityMismatch)
    }

    private fun invalid(): Nothing = fail(BotaErrorCode.InvalidInput)
    private fun unavailable(): Nothing = fail(BotaErrorCode.FeatureUnavailable)

    private fun fail(code: BotaErrorCode): Nothing =
        throw BotaSDKError.Core(code, BotaOperation.Provision, code == BotaErrorCode.FeatureUnavailable,
            null, "Wi-Fi setup could not complete")
}
