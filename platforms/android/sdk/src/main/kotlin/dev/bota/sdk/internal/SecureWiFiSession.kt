package dev.bota.sdk.internal

import dev.bota.sdk.BotaErrorCode
import dev.bota.sdk.BotaOperation
import dev.bota.sdk.BotaSDKError
import dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs as Gatt
import dev.bota.sdk.internal.core.SecureWiFiPackets
import dev.bota.sdk.model.ConnectedDevice
import dev.bota.sdk.model.CountryConfigurationDelivery
import dev.bota.sdk.model.CountryConfigurationResult
import dev.bota.sdk.model.WiFiConfigGrant
import dev.bota.sdk.model.SavedWiFiCapabilities
import dev.bota.sdk.model.SavedWiFiTarget
import dev.bota.sdk.model.SecureWiFiReply
import java.time.Instant
import java.time.format.DateTimeParseException
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** One operation on the same verified GATT connection. Rust owns the wire protocol and result authentication. */
internal class SecureWiFiSession(
    private val runtime: DeviceRuntime,
    private val device: ConnectedDevice,
    private val hasAuthority: () -> Boolean = { true },
    private val blockStatus: (UUID) -> Unit = {},
) {
    private val codec = runtime.wifiCodec ?: fail(BotaErrorCode.UnsupportedCapability)
    private val generation = runtime.connection.generation(device)
    private val transport = runtime.connectionIdentity(device.id) ?: fail(BotaErrorCode.NotConnected)

    fun sameConnection(): Boolean =
        runtime.connection.ownsGeneration(generation) && runtime.connectionIdentity(device.id) == transport

    private fun current(): Boolean = sameConnection() && hasAuthority()

    suspend fun checkConnection() {
        currentCoroutineContext().ensureActive()
        if (!current()) fail(BotaErrorCode.NotConnected)
    }

    suspend fun read(service: UUID, characteristic: UUID): ByteArray {
        checkConnection()
        val value = runtime.directRead(device.id, service, characteristic)
        checkConnection()
        return value
    }

    private fun capacity(): Int = minOf(runtime.connectionMtu(device.id) - 3, 512)

    suspend fun apply(delivery: CountryConfigurationDelivery, deviceId: String? = null): CountryConfigurationResult {
        if (delivery.protocolVersion != 1 || delivery.bindingGeneration <= 0 ||
            delivery.document.format != "bota-country-config-v1" || delivery.document.encoding != "base64url"
        ) fail()
        val bytes = decode(delivery.document.data, url = true)
        codec.validateLinkSecurity(read(Gatt.AuthService, Gatt.LinkSecurity))
        val firmware = read(Gatt.DeviceInformationService, Gatt.FirmwareRevision).decodeToString().trimEnd('\u0000')
        val (kind, document) = codec.countryDocument(delivery, bytes, firmware, capacity(), deviceId)
        checkConnection()
        try {
            runtime.sendBoundDocument(device.id, kind, document, ::current, ::sameConnection)
        } finally {
            checkConnection()
        }
        return CountryConfigurationResult(
            delivery.bindingGeneration, delivery.countryAlpha2, delivery.countryRevision, 0,
        )
    }

    suspend fun version(): Int {
        codec.validateLinkSecurity(read(Gatt.AuthService, Gatt.LinkSecurity))
        return codec.wifiProvisioningVersion(read(Gatt.WifiService, Gatt.WifiGrant))
    }

    suspend fun savedCapabilities(): SavedWiFiCapabilities {
        codec.validateLinkSecurity(read(Gatt.AuthService, Gatt.LinkSecurity))
        val command = codec.savedProbe()
        val replies = runtime.directSubscribe(device.id, Gatt.WifiService, Gatt.WifiScan)
        var primary: Throwable? = null
        try {
            checkConnection()
            runtime.directWrite(device.id, Gatt.WifiService, Gatt.WifiScan, command)
            checkConnection()
            return withTimeoutOrNull(1_500) {
                replies.mapNotNull {
                    checkConnection()
                    codec.savedCapabilities(it, capacity())
                }.firstOrNull()
            } ?: SavedWiFiCapabilities(false, false, 0)
        } catch (error: Throwable) {
            primary = error
            throw error
        } finally {
            unsubscribe(Gatt.WifiScan, primary)
        }
    }

    suspend fun configure(
        ssid: String,
        password: String,
        grant: WiFiConfigGrant,
        useSaved: Boolean,
        target: SavedWiFiTarget? = null,
    ): SecureWiFiReply {
        if (!grant.consume() || grant.bindingGeneration <= 0) fail()
        val expiry = try { Instant.parse(grant.expiresAt) } catch (_: DateTimeParseException) { fail() }
        if (!expiry.isAfter(Instant.now())) fail()
        val version = version()
        if (grant.format != "bota-wifi-config-v$version") fail(BotaErrorCode.UnsupportedCapability)
        val envelope = decode(grant.grantBlob)
        val nonce = read(Gatt.AuthService, Gatt.AuthNonce)
        val key = decode(grant.keyBase64)
        val packets = try {
            codec.beginSecureWiFi(grant, version, envelope, key, nonce, device.serialNumber, ssid, password, useSaved, capacity(), target)
        } finally {
            key.fill(0)
            nonce.fill(0)
            envelope.fill(0)
        }
        return try {
            exchange(packets, expiry).also { checkConnection() }
        } finally {
            packets.chunks.forEach { it.fill(0) }
            packets.credentials.fill(0)
            codec.cancelSecureWiFi(packets.handle)
        }
    }

    private suspend fun exchange(packets: SecureWiFiPackets, expiry: Instant): SecureWiFiReply {
        checkConnection()
        var primary: Throwable? = null
        try {
            val replies = runtime.directSubscribe(device.id, Gatt.WifiService, Gatt.WifiStatus)
            suspend fun write(characteristic: UUID, value: ByteArray) {
                checkConnection()
                if (!expiry.isAfter(Instant.now())) fail()
                runtime.directWrite(device.id, Gatt.WifiService, characteristic, value)
                checkConnection()
            }
            packets.chunks.forEach { write(Gatt.WifiGrant, it) }
            write(Gatt.WifiCredential, packets.credentials)
            // The Android transport buffers notifications received during the write callback.
            return withTimeoutOrNull(30_000) {
                replies.mapNotNull {
                    checkConnection()
                    codec.finishSecureWiFi(packets.handle, it)
                }.firstOrNull() ?: fail(BotaErrorCode.UnexpectedEvent)
            } ?: fail(BotaErrorCode.Timeout)
        } catch (error: Throwable) {
            primary = error
            throw error
        } finally {
            unsubscribe(Gatt.WifiStatus, primary)
        }
    }

    private suspend fun unsubscribe(characteristic: UUID, primary: Throwable?) = withContext(NonCancellable) {
        if (sameConnection()) runCleanupAfter(primary, {
            try {
                runtime.directUnsubscribe(device.id, Gatt.WifiService, characteristic)
            } catch (_: Exception) {
                blockStatus(generation)
                fail(BotaErrorCode.ConnectionFailed)
            }
        })
    }

    private fun decode(value: String, url: Boolean = false): ByteArray {
        if (value.isEmpty() || value.length > 1024) fail()
        val decoder = if (url) Base64.getUrlDecoder() else Base64.getDecoder()
        val bytes = try { decoder.decode(value) } catch (_: IllegalArgumentException) { fail() }
        val encoder = if (url) Base64.getUrlEncoder().withoutPadding() else Base64.getEncoder()
        if (encoder.encodeToString(bytes) != value) {
            bytes.fill(0)
            fail()
        }
        return bytes
    }

    private fun fail(code: BotaErrorCode = BotaErrorCode.InvalidInput): Nothing =
        throw BotaSDKError.Core(code, BotaOperation.Provision, false, null, "Secure Wi-Fi operation failed")
}
