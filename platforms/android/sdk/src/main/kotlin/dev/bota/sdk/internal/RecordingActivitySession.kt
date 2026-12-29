package dev.bota.sdk.internal

import dev.bota.sdk.BotaErrorCode
import dev.bota.sdk.RecordingControlCommand
import dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs as Gatt
import dev.bota.sdk.internal.bluetooth.BluetoothCharacteristicNotFoundException
import dev.bota.sdk.model.DeviceState
import dev.bota.sdk.model.RecordingActivity
import dev.bota.sdk.model.RecordingControlResult
import dev.bota.sdk.model.WireValue
import java.util.UUID
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** All entries run under the facade operation owner. A format selector is never retried on the same link. */
internal class RecordingActivitySession {
    private var generation: UUID? = null
    private var format: String? = null
    private var previous: RecordingActivity? = null
    @Volatile private var uncertain: UUID? = null

    fun requireReceiptChannel(id: UUID, link: AuthorizedLink) {
        if (uncertain == id) link.fail(BotaErrorCode.UnexpectedEvent)
    }

    private suspend fun ensureFormat(link: AuthorizedLink): String {
        if (generation != link.generation) {
            generation = link.generation
            format = null
            previous = null
        }
        if (format == "uncertain") link.fail(BotaErrorCode.UnexpectedEvent)
        format?.let { return it }
        val (minimum, selector) = link.codec.recordingFormat()
        if (link.capacity + 3 < minimum) return "legacy"
        val offered = try { readFormat(link) }
        catch (_: BluetoothCharacteristicNotFoundException) { link.check(); "legacy" }
        if (offered == "legacy") {
            format = "legacy"
            return "legacy"
        }
        format = "uncertain"
        if (offered != "selectable") link.fail(BotaErrorCode.UnexpectedEvent)
        link.write(Gatt.ProvisioningService, Gatt.DeviceSettings, selector)
        val selected = when (readFormat(link)) {
            "selected" -> "selected"
            "selectable" -> "legacy"
            else -> link.fail(BotaErrorCode.UnexpectedEvent)
        }
        format = selected
        return selected
    }

    private suspend fun readFormat(link: AuthorizedLink) =
        link.codec.recordingFormat(link.read(Gatt.ProvisioningService, Gatt.DeviceSettings)).third

    suspend fun read(link: AuthorizedLink): RecordingActivity? {
        link.requireSecurity()
        val selected = ensureFormat(link) == "selected"
        suspend fun snapshot() = link.read(Gatt.ControlService, Gatt.RecordingStatus)
        var before = snapshot()
        if (!selected && before.size == 23) return null
        if (selected && before.size != 23) {
            format = "uncertain"
            if (readFormat(link) != "selectable") return null
            format = "legacy"
            before = snapshot()
            if (before.size == 23) return null
        }
        val caps = if (before.size >= 22 && uncertain != link.generation) {
            try { link.read(Gatt.ControlService, Gatt.RecordingCapabilities) }
            catch (_: BluetoothCharacteristicNotFoundException) { link.check(); byteArrayOf() }
        } else byteArrayOf()
        val next = if (before.size == 23) link.codec.recordingActivity(before, caps, link.capacity)
        else {
            val status = link.read(Gatt.ControlService, Gatt.DeviceStatus)
            link.codec.recordingActivity(before, caps, link.capacity, status, snapshot())
        } ?: return null
        val prior = previous
        if (prior?.recordingUuid == next.recordingUuid && prior?.mediaDurationMs != null) {
            if (next.mediaDurationMs == null) return next
            if (next.mediaDurationMs < prior.mediaDurationMs) return null
        }
        previous = next
        return next
    }

    suspend fun control(
        link: AuthorizedLink,
        command: RecordingControlCommand,
        recordingUuid: String?,
        grant: suspend (String) -> String,
    ): RecordingControlResult {
        val runtime = link.runtime
        requireReceiptChannel(link.generation, link)
        if (link.capacity < link.codec.recordingGrantLength()) link.fail(BotaErrorCode.UnsupportedCapability)
        suspend fun verify() {
            val activity = read(link) ?: link.fail(BotaErrorCode.UnexpectedEvent)
            if (activity.recordingUuid != recordingUuid) link.fail(BotaErrorCode.IdentityMismatch)
            val permitted = when (command) {
                RecordingControlCommand.Start -> {
                    val status = runtime.decodeStatus(runtime.readStatus(link.device.id))
                    link.check()
                    activity.state == "idle" && status.state == WireValue.Known(DeviceState.Idle) && !status.flags.syncActive
                }
                RecordingControlCommand.Stop -> recordingUuid != null && activity.state != "idle"
                RecordingControlCommand.Pause -> activity.pauseSupported && activity.state == "recording"
                RecordingControlCommand.Resume -> activity.pauseSupported && activity.state == "paused"
            }
            if (!permitted) link.fail(BotaErrorCode.UnsupportedCapability)
        }
        verify()
        val authority = link.grant(grant)
        val result = try {
            link.codec.verifyRecordingGrant(authority, link.capacity)
            verify()
            send(link, command, authority)
        } finally { authority.fill(0) }
        if (!result.success) return result
        val updated = read(link)
        val expected = when (command) {
            RecordingControlCommand.Start, RecordingControlCommand.Resume -> "recording"
            RecordingControlCommand.Pause -> "paused"
            RecordingControlCommand.Stop -> "idle"
        }
        if (updated?.state != expected ||
            (command == RecordingControlCommand.Resume || command == RecordingControlCommand.Pause) &&
            updated.recordingUuid != recordingUuid
        ) link.fail(BotaErrorCode.UnexpectedEvent)
        return result
    }

    private suspend fun send(
        link: AuthorizedLink,
        command: RecordingControlCommand,
        authority: ByteArray,
    ): RecordingControlResult {
        val runtime = link.runtime
        val opcode = runtime.createRecordingControlCommand(command)
        link.write(Gatt.ControlService, Gatt.DeviceCommand, authority)
        if (command == RecordingControlCommand.Stop) runtime.delay(50)
        link.check()
        val replies = runtime.directSubscribe(link.device.id, Gatt.ControlService, Gatt.RecordingStatus)
        var failure: Throwable? = null
        try {
            if (command == RecordingControlCommand.Stop) runtime.delay(50)
            link.check()
            uncertain = link.generation
            link.write(Gatt.ControlService, Gatt.RecordingControl, opcode)
            val result = withTimeoutOrNull(30_000) {
                replies.mapNotNull {
                    link.check()
                    link.codec.recordingReceipt(command, it)
                }.firstOrNull() ?: link.fail(BotaErrorCode.UnexpectedEvent)
            } ?: link.fail(BotaErrorCode.Timeout)
            uncertain = null
            return result
        } catch (error: Throwable) {
            failure = error
            throw error
        } finally {
            withContext(NonCancellable) {
                if (link.ownsConnection()) runCleanupAfter(failure, {
                    try { runtime.directUnsubscribe(link.device.id, Gatt.ControlService, Gatt.RecordingStatus) }
                    catch (_: Exception) {
                        uncertain = link.generation
                        link.fail(BotaErrorCode.ConnectionFailed)
                    }
                })
            }
        }
    }
}
