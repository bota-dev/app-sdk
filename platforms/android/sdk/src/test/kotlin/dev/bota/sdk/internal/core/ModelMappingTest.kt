package dev.bota.sdk.internal.core

import com.bota.sdk.toLegacy
import dev.bota.sdk.BotaErrorCode
import dev.bota.sdk.BotaOperation
import dev.bota.sdk.BotaSDKError
import dev.bota.sdk.model.DeviceConnectionSettings
import dev.bota.sdk.model.DeviceState
import dev.bota.sdk.model.DeviceType
import dev.bota.sdk.model.RecordingControlError
import dev.bota.sdk.model.RecordingControlResult
import dev.bota.sdk.model.WireValue
import dev.bota.sdk.model.TransferPacket
import dev.bota.sdk.model.TransferPacketType
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class ModelMappingTest {
    @Test
    fun recordingRejectionsCarryTheFirmwareReason() {
        CoreModelMapper().use { mapper ->
            for ((code, error) in listOf(7 to RecordingControlError.LowBattery, 8 to RecordingControlError.StorageFull)) {
                assertEquals(
                    RecordingControlResult(false, error),
                    mapper.parseRecordingControlResult(byteArrayOf(0, 0, 0, 0, 0, code.toByte())),
                )
            }
        }
    }

    @Suppress("DEPRECATION")
    @Test
    fun otaAndPausedSurviveBothStatusAdapters() {
        CoreModelMapper().use { mapper ->
            fun read(mode: Byte) = mapper.parseDeviceStatus(ByteArray(14).apply {
                this[2] = mode
                this[8] = 1
            })
            val paused = read(8)
            val ota = read(9)
            val unknown = read(10)
            assertEquals(WireValue.Known(DeviceState.Paused), paused.state)
            assertEquals(WireValue.Known(DeviceState.Ota), ota.state)
            assertEquals(true, ota.flags.charging)
            assertEquals(WireValue.Unknown(10uL), unknown.state)
            assertEquals(com.bota.sdk.DeviceState.PAUSED, paused.toLegacy().state)
            assertEquals(com.bota.sdk.DeviceState.OTA, ota.toLegacy().state)
            assertEquals(com.bota.sdk.DeviceState.ERROR, unknown.toLegacy().state)
        }
    }

    @Test
    fun botaNoteNormalizationRemovesCellularEverywhere() {
        val settings = DeviceConnectionSettings(
            enabledConnections = DeviceConnectionSettings.EnabledConnections(wifi = true, cellular = true),
            heartbeatEnabledConnections = DeviceConnectionSettings.EnabledConnections(wifi = true, cellular = true),
            uploadNetworkPreference = listOf(
                DeviceConnectionSettings.ConnectionType.Wifi,
                DeviceConnectionSettings.ConnectionType.Cellular,
                DeviceConnectionSettings.ConnectionType.Ble,
            ),
            powerManagement = DeviceConnectionSettings.PowerManagement(
                wifiIdleTimeoutSeconds = 180,
                cellularIdleTimeoutSeconds = 180,
            ),
            streamingEnabled = false,
            streamingFlushIntervalSeconds = 60,
        )

        val normalized = settings.normalized(DeviceType.BotaNote)

        assertFalse(normalized.enabledConnections.cellular)
        assertFalse(normalized.heartbeatEnabledConnections.cellular)
        assertEquals(
            listOf(DeviceConnectionSettings.ConnectionType.Wifi, DeviceConnectionSettings.ConnectionType.Ble),
            normalized.uploadNetworkPreference,
        )
    }

    @Test
    fun transferPacketUsesByteContentEqualityAndDefensiveCopies() {
        val source = byteArrayOf(1, 2, 3)
        val first = TransferPacket(type = TransferPacketType.Data, data = source)
        val second = TransferPacket(type = TransferPacketType.Data, data = byteArrayOf(1, 2, 3))

        source[0] = 9

        assertEquals(first, second)
        assertArrayEquals(byteArrayOf(1, 2, 3), first.data)
        assertEquals(first.hashCode(), second.hashCode())
    }

    @Test
    fun coreErrorsExposeStableMachineReadableFields() {
        val error = BotaSDKError.Core(
            code = BotaErrorCode.TruncatedPacket,
            operation = BotaOperation.Decode,
            retryable = false,
            protocolStatus = 7u,
            detail = "diagnostic only",
        )

        assertEquals(BotaErrorCode.TruncatedPacket, error.code)
        assertEquals(BotaOperation.Decode, error.operation)
        assertFalse(error.retryable)
        assertEquals(7u.toUShort(), error.protocolStatus)
    }
}
