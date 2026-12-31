package dev.bota.sdk.internal.bluetooth

import dev.bota.sdk.internal.core.CoreModelMapper
import java.util.UUID
import kotlinx.coroutines.withTimeoutOrNull

/** A retained Android bond is not proof of encryption on the current GATT connection. */
internal suspend fun verifyBleLink(
    peripheralId: String,
    isCurrent: () -> Boolean,
    ensureBond: suspend () -> Unit,
    read: suspend (String, UUID, UUID) -> ByteArray,
    mapper: CoreModelMapper,
) {
    fun requireCurrent() {
        if (!isCurrent()) throw BluetoothTransportException(409, "BLE connection changed during link verification")
    }
    withTimeoutOrNull(60_000L) {
        requireCurrent()
        ensureBond()
        requireCurrent()
        val proof = read(peripheralId, BotaBluetoothUUIDs.AuthService, BotaBluetoothUUIDs.LinkSecurity)
        requireCurrent()
        mapper.validateLinkSecurity(proof)
    } ?: throw BluetoothTransportException(408, "BLE link verification timed out")
}
