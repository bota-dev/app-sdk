package dev.bota.sdk.internal

import dev.bota.sdk.BotaErrorCode
import dev.bota.sdk.BotaOperation
import dev.bota.sdk.BotaSDKError
import dev.bota.sdk.hexString
import dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs as Gatt
import dev.bota.sdk.model.ConnectedDevice
import dev.bota.sdk.model.PairingState
import dev.bota.sdk.pairingState
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeoutOrNull

/** One protected operation. Never reopen the link or fetch a second grant on a lost receipt. */
internal class AuthorizedLink(
    val runtime: DeviceRuntime,
    val device: ConnectedDevice,
    private val operation: BotaOperation,
) {
    val generation = runtime.connection.generation(device)
    val codec = runtime.wifiCodec ?: fail(BotaErrorCode.UnsupportedCapability)
    private val identity = runtime.connectionIdentity(device.id) ?: fail(BotaErrorCode.NotConnected)
    val capacity get() = (runtime.connectionMtu(device.id) - 3).coerceIn(0, 512)

    fun ownsConnection(): Boolean = runtime.connection.ownsGeneration(generation) &&
        runtime.connectionIdentity(device.id) == identity

    suspend fun check() {
        currentCoroutineContext().ensureActive()
        if (!ownsConnection()) fail(BotaErrorCode.NotConnected)
    }

    suspend fun read(service: UUID, characteristic: UUID): ByteArray {
        check()
        return runtime.directRead(device.id, service, characteristic).also { check() }
    }

    suspend fun write(service: UUID, characteristic: UUID, bytes: ByteArray) {
        check()
        if (bytes.isEmpty() || bytes.size > capacity) fail(BotaErrorCode.PayloadTooLarge)
        runtime.directWrite(device.id, service, characteristic, bytes)
        check()
    }

    suspend fun requireSecurity(requirePaired: Boolean = true) {
        codec.validateLinkSecurity(read(Gatt.AuthService, Gatt.LinkSecurity))
        if (requirePaired) {
            val raw = read(Gatt.ProvisioningService, Gatt.PairingState).singleOrNull()
            if (raw == null || pairingState(raw.toUByte()) != PairingState.Paired) fail(BotaErrorCode.IdentityMismatch)
        }
    }

    suspend fun nonce(): ByteArray = read(Gatt.AuthService, Gatt.AuthNonce).also {
        if (it.size != 16 || it.all { byte -> byte == 0.toByte() }) fail(BotaErrorCode.InvalidInput)
    }

    suspend fun obtain(provider: suspend () -> String): String {
        check()
        val value = try { withTimeoutOrNull(20_000) { provider() } }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { fail(BotaErrorCode.FeatureUnavailable) }
        check()
        return value ?: fail(BotaErrorCode.Timeout)
    }

    suspend fun grant(provider: suspend (String) -> String): ByteArray {
        val nonce = nonce()
        try {
            val response = obtain { provider(nonce.hexString()) }
            requireSecurity()
            val fresh = nonce()
            try {
                if (!fresh.contentEquals(nonce)) fail(BotaErrorCode.IdentityMismatch)
            } finally { fresh.fill(0) }
            return decodeGrant(response)
        } finally { nonce.fill(0) }
    }

    fun decodeGrant(value: String): ByteArray {
        if (value.length !in 1..684) fail(BotaErrorCode.InvalidInput)
        val bytes = try { Base64.getDecoder().decode(value) }
        catch (_: IllegalArgumentException) { fail(BotaErrorCode.InvalidInput) }
        if (bytes.size !in 1..capacity || Base64.getEncoder().encodeToString(bytes) != value) {
            bytes.fill(0)
            fail(BotaErrorCode.InvalidInput)
        }
        return bytes
    }

    fun fail(code: BotaErrorCode): Nothing =
        throw BotaSDKError.Core(code, operation, false, null, "Protected device operation failed")
}
