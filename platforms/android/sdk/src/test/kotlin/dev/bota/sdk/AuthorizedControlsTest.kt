package dev.bota.sdk

import dev.bota.sdk.internal.DeviceRuntime
import dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs as Gatt
import dev.bota.sdk.internal.core.CoreCapabilities
import dev.bota.sdk.internal.core.CoreModelMapper
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class AuthorizedControlsTest {
    @Test
    fun oppositeAndReservedByteResultsNeverAcknowledgeAStartOrStop() {
        CoreModelMapper().use { codec ->
            val on = byteArrayOf(1, 0, 0, 0, 0, 0)
            val off = ByteArray(6)
            assertNull(codec.recordingReceipt(RecordingControlCommand.Start, off))
            assertNull(codec.recordingReceipt(RecordingControlCommand.Stop, on))
            assertNull(codec.recordingReceipt(RecordingControlCommand.Start, byteArrayOf(1, 1, 0, 0, 0, 0)))
            assertTrue(checkNotNull(codec.recordingReceipt(RecordingControlCommand.Start, on)).success)
            assertTrue(checkNotNull(codec.recordingReceipt(RecordingControlCommand.Stop, off)).success)
        }
    }

    @Test
    fun deprovisionRejectsAReplacedNonceAndUsesOnlyOneProtectedConnection() = runTest {
        Fixture().use { f ->
            val provisioning = ProvisioningManager()
            provisioning.attach(f.runtime)
            val stale = runCatching {
                provisioning.deprovision(f.device) { nonce ->
                    f.nonce++
                    f.grant(nonce)
                }
            }
            assertTrue(stale.isFailure)
            assertTrue(f.writes.isEmpty())
            f.nonce = 1
            assertTrue(provisioning.deprovision(f.device, f::grant).success)
            assertEquals(listOf(Gatt.DeviceCommand, Gatt.DeviceCommand), f.writes)
            provisioning.detach()
        }
    }

    @Test
    fun strictlyIdleStartChecksBeforeAndAfterTheReservedGrantAndStopsOnlyThatSource() = runTest {
        Fixture().use { f ->
            assertTrue(runCatching { f.controls.requestStartRecordingWhenIdle(f.device, f::grant) }.isFailure)
            assertEquals(0, f.grants)
            f.idle = true
            assertTrue(runCatching {
                f.controls.requestStartRecordingWhenIdle(f.device) {
                    f.idle = false
                    f.grant(it)
                }
            }.isFailure)
            assertTrue(f.writes.isEmpty())
            f.idle = true
            assertTrue(f.controls.requestStartRecordingWhenIdle(f.device, f::grant).success)
            val id = checkNotNull(f.controls.readRecordingActivity(f.device)?.recordingUuid)
            assertTrue(f.controls.requestStopRecording(f.device, id, f::grant).success)
            assertEquals(listOf(16, 17), f.commands)
            assertEquals("idle", f.controls.readRecordingActivity(f.device)?.state)
        }
    }

    @Test
    fun atomicActivityChecksPhaseAndUuidBeforeAndAfterGrantAndWaitsForReceipt() = runTest {
        Fixture().use { f ->
            val initial = checkNotNull(f.controls.readRecordingActivity(f.device))
            assertTrue(initial.pauseSupported)
            assertEquals("recording", initial.state)
            assertEquals(40L, initial.mediaDurationMs)
            val id = checkNotNull(initial.recordingUuid)
            assertTrue(f.controls.requestPauseRecording(f.device, id, f::grant).success)
            assertEquals("paused", f.controls.readRecordingActivity(f.device)?.state)
            assertTrue(f.controls.requestResumeRecording(f.device, id, f::grant).success)
            assertEquals("recording", f.controls.readRecordingActivity(f.device)?.state)
            assertEquals(2, f.grants)
            assertEquals(listOf(18, 19), f.commands)
        }
    }

    @Test
    fun wrongSessionMissingCapabilityAndChangedGrantContextCannotWrite() = runTest {
        for (change in listOf("wrong id", "capability", "link", "phase", "nonce", "short grant", "insecure")) {
            Fixture().use { f ->
                val id = checkNotNull(f.controls.readRecordingActivity(f.device)?.recordingUuid)
                f.insecure = change == "insecure"
                f.supported = change != "capability"
                val result = runCatching {
                    f.controls.requestPauseRecording(f.device, if (change == "wrong id") "0".repeat(32) else id) {
                        when (change) {
                            "link" -> f.generation++
                            "phase" -> f.paused = true
                            "nonce" -> f.nonce++
                        }
                        if (change == "short grant") "AQID" else f.grant(it)
                    }
                }
                assertTrue(change, result.isFailure)
                assertTrue(change, f.writes.isEmpty())
            }
        }
    }

    @Test
    fun malformedPairingAndLostReceiptCannotAuthorizeSubsequentWrites() = runTest {
        Fixture().use { f ->
            f.pairing = byteArrayOf()
            assertTrue(runCatching { f.controls.readPairingState(f.device) }.isFailure)
            f.pairing = byteArrayOf(2)
            val id = checkNotNull(f.controls.readRecordingActivity(f.device)?.recordingUuid)
            f.reply = false
            assertTrue(runCatching { f.controls.requestPauseRecording(f.device, id, f::grant) }.isFailure)
            f.reply = true
            assertTrue(runCatching { f.controls.requestResumeRecording(f.device, id, f::grant) }.isFailure)
            assertEquals(1, f.grants)
        }
    }

    private class Fixture : AutoCloseable {
        val device = SecureRuntimeFixture().device.copy(mtu = 185)
        val controls = DeviceControlManager()
        var grants = 0
        var supported = true
        var generation = 1
        var nonce = 1
        var insecure = false
        var reply = true
        var pairing = byteArrayOf(2)
        var paused = false
        var idle = false
        var atomic = false
        val writes = mutableListOf<UUID>()
        val commands = mutableListOf<Int>()
        private val codec = CoreModelMapper()
        private fun snapshot() = ByteArray(23).apply {
            if (idle) return@apply
            this[0] = 1
            this[17] = 5
            this[18] = 40
            this[22] = if (paused) 1 else 0
        }
        suspend fun grant(value: String): String {
            assertEquals("01".repeat(16), value)
            grants++
            return Base64.getEncoder().encodeToString(ByteArray(171) { grants.toByte() })
        }
        val runtime = DeviceRuntime(
            engine = SecureWorkflowRunner(), capabilities = CoreCapabilities.Bluetooth + CoreCapabilities.Timer,
            authorize = {}, disconnect = {}, readStatus = { ByteArray(14) }, statusUpdates = { error("unused") },
            stopStatusUpdates = {}, decodeStatus = codec::parseDeviceStatus, closeResources = codec::close,
            connectionMtu = { 185 }, connectionIdentity = { generation.toString() }, wifiCodec = codec,
            createRecordingControlCommand = codec::createRecordingControlCommand,
            encodeDeviceCommand = codec::encodeDeviceCommand,
            directRead = { _, _, characteristic -> when (characteristic) {
                Gatt.PairingState -> pairing
                Gatt.LinkSecurity -> if (insecure) ByteArray(4) else byteArrayOf(1,1,16,0)
                Gatt.RecordingCapabilities -> byteArrayOf(1, if (supported) 1 else 0)
                Gatt.RecordingStatus -> snapshot()
                Gatt.AuthNonce -> ByteArray(16) { nonce.toByte() }
                Gatt.DeviceSettings -> ByteArray(12).apply { this[0] = 2; this[11] = if (atomic) 3 else 1 }
                else -> error("Unexpected read")
            } },
            directWrite = { _, _, characteristic, bytes ->
                if (characteristic == Gatt.DeviceSettings) atomic = true else writes += characteristic
                if (characteristic == Gatt.RecordingControl) {
                    commands += bytes.single().toInt()
                    idle = bytes.single().toInt() == 17
                    paused = bytes.single().toInt() == 18
                }
            },
            directSubscribe = { _, _, characteristic -> flow {
                if (characteristic == SecureUUIDs.ProvisioningResult) emit(byteArrayOf(0))
                else {
                    emit(snapshot())
                    if (reply) emit(if (idle) ByteArray(6) else byteArrayOf(1,0,0,0,0,0))
                }
            } },
        )
        init { runtime.connection.set(device); controls.attach(runtime) }
        override fun close() = runtime.close()
    }
}
