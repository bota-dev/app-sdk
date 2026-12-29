package dev.bota.sdk.internal

import dev.bota.sdk.BotaErrorCode
import dev.bota.sdk.BotaOperation
import dev.bota.sdk.BotaSDKError
import dev.bota.sdk.model.ConnectedDevice
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first

internal class DeviceConnectionRegistry {
    private val lock = Any()
    private var current: ConnectedDevice? = null
    private val connectionGeneration = MutableStateFlow(UUID.randomUUID())

    fun set(device: ConnectedDevice) {
        synchronized(lock) { connectionGeneration.value = UUID.randomUUID(); current = device }
    }

    fun clear() {
        synchronized(lock) { connectionGeneration.value = UUID.randomUUID(); current = null }
    }

    fun current(): ConnectedDevice? = synchronized(lock) { current }

    fun generation(device: ConnectedDevice): UUID = synchronized(lock) {
        require(device)
        connectionGeneration.value
    }

    suspend fun awaitReplacement(generation: UUID) {
        connectionGeneration.first { it != generation }
    }

    fun ownsGeneration(generation: UUID): Boolean = synchronized(lock) { connectionGeneration.value == generation }

    fun require(device: ConnectedDevice, generation: UUID) {
        synchronized(lock) {
            require(device)
            if (connectionGeneration.value != generation) throw BotaSDKError.Core(
                BotaErrorCode.NotConnected, BotaOperation.ReadDeviceLogs, retryable = true,
                protocolStatus = null, detail = "the diagnostic connection was replaced",
            )
        }
    }

    fun require(device: ConnectedDevice) {
        val matches = synchronized(lock) {
            current?.id == device.id && current?.serialNumber == device.serialNumber
        }
        if (!matches) throw BotaSDKError.Core(
            BotaErrorCode.NotConnected,
            BotaOperation.Validate,
            retryable = true,
            protocolStatus = null,
            detail = "the device is not the current verified connection",
        )
    }
}

internal class DeviceOperationCoordinator {
    private val lock = Any()
    private var owner: UUID? = null
    private var control: UUID? = null
    private var live = false

    fun begin(id: UUID, operation: BotaOperation, allowRecordingControl: Boolean = false, recordingControl: Boolean = false) {
        synchronized(lock) {
            if (owner != null && live && recordingControl && control == null) { control = id; return }
            if (owner != null || control != null) throw BotaSDKError.Core(
                BotaErrorCode.OperationInProgress,
                operation,
                retryable = false,
                protocolStatus = null,
                detail = "another device operation is already active",
            )
            owner = id; live = allowRecordingControl
        }
    }

    fun end(id: UUID) {
        synchronized(lock) { if (control == id) control = null; if (owner == id) {owner = null; live = false} }
    }
}
