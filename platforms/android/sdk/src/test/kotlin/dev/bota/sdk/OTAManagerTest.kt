package dev.bota.sdk

import dev.bota.sdk.model.FirmwareUpdatePhase
import dev.bota.sdk.internal.DeviceRuntime
import dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs as Gatt
import dev.bota.sdk.internal.core.CoreCapabilities
import dev.bota.sdk.internal.core.CoreCommand
import dev.bota.sdk.internal.core.CoreModelMapper
import dev.bota.sdk.internal.core.CoreWorkflowRunner
import dev.bota.sdk.internal.host.FirmwareAdmission
import java.nio.file.Path
import java.util.Base64
import kotlinx.coroutines.flow.flow
import dev.bota.sdk.model.FirmwareUpdateProgress
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Test

class OTAManagerTest {
    @Test
    fun onlyTheDedicatedReleaseGrantOnTheSameConnectionCanStartBluetoothDelivery() = runTest {
        for (case in listOf("accepted", "replacement", "old grant", "wrong version")) {
            val device = SecureRuntimeFixture().device.copy(mtu = 247)
            val mapper = CoreModelMapper()
            lateinit var download: FirmwareAdmission
            var generation = "one"
            var writes = 0
            val runtime = DeviceRuntime(
                engine = object : CoreWorkflowRunner by ManagerWorkflowRunner() {
                    override fun run(command: CoreCommand, capabilities: CoreCapabilities) = flow {
                        download.authorize()
                        emit(firmwareProgressNotification(7uL, 1024uL, 1024uL))
                    }
                },
                capabilities = CoreCapabilities.Bluetooth + CoreCapabilities.Timer +
                    CoreCapabilities.NetworkTransfer + CoreCapabilities.FirmwareBlob,
                authorize = {}, disconnect = {}, readStatus = { error("unused") }, statusUpdates = { error("unused") },
                stopStatusUpdates = {}, decodeStatus = mapper::parseDeviceStatus, closeResources = mapper::close,
                connectionIdentity = { generation }, connectionMtu = { device.mtu }, wifiCodec = mapper,
                directRead = { _, _, characteristic -> when (characteristic) {
                    Gatt.PairingState -> byteArrayOf(2)
                    Gatt.LinkSecurity -> byteArrayOf(1, 1, 16, 0)
                    else -> error("Unexpected read")
                } },
                directWrite = { _, _, characteristic, bytes ->
                    assertEquals(Gatt.DeviceCommand, characteristic)
                    assertEquals(207, bytes.size)
                    writes++
                },
                registerFirmwareDownload = { _, _, admission ->
                    download = checkNotNull(admission)
                    Path.of("unused")
                },
            )
            runtime.connection.set(device)
            val manager = OTAManager()
            manager.attach(runtime)
            try {
                val outcome = runCatching {
                    manager.updateFirmware(device, firmwareImage(), "01".repeat(32)) {
                        if (case == "replacement") generation = "two"
                        val raw = ByteArray(if (case == "old grant") 171 else 207)
                        raw[0] = if (case == "wrong version") 3 else 4
                        Base64.getEncoder().encodeToString(raw)
                    }.toList()
                }
                assertEquals(case, case == "accepted", outcome.isSuccess)
                assertEquals(if (case == "accepted") 1 else 0, writes)
            } finally {
                manager.detach()
                runtime.close()
            }
        }
    }

    @Test
    fun authorizedUpdateRequiresCanonicalShaAndNeverRequestsGrantOnAdmissionFailure() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner())
        val manager = OTAManager()
        manager.attach(fixture.runtime)
        var grants = 0
        val error = runCatching {
            manager.updateFirmware(fixture.device, firmwareImage(), "not-a-digest") {
                grants++
                "invalid"
            }.toList()
        }.exceptionOrNull()
        assertEquals(BotaErrorCode.InvalidInput, (error as BotaSDKError.Core).code)
        assertEquals(0, grants)
        assertEquals(0, fixture.firmwarePaths.size)
        manager.detach()
    }

    @Test
    fun updateRegistersOneNativeBlobAndMapsFirmwareProgress() = runTest {
        val runner = ManagerWorkflowRunner(
            responses = {
                listOf(firmwareProgressNotification(3u, 512u, 1_024u), completedNotification(operation = 10))
            },
        )
        val fixture = ManagerRuntimeFixture(runner)
        val manager = OTAManager()
        manager.attach(fixture.runtime)
        val image = firmwareImage()

        val progress = manager.updateFirmware(fixture.device, image).toList()

        assertEquals(listOf(FirmwareUpdateProgress(FirmwareUpdatePhase.Transferring, 512u, 1_024u)), progress)
        assertEquals(setOf(image.downloadId), fixture.firmwarePaths.keys)
        assertEquals(listOf(image.downloadId), fixture.removedFirmware)
        manager.detach()
    }

    @Test
    fun collectorCancellationCancelsFirmwareAndUnregistersTheBlob() = runTest {
        val runner = ManagerWorkflowRunner(keepOpen = { it.kind == 0x0107 })
        val fixture = ManagerRuntimeFixture(runner)
        val manager = OTAManager()
        manager.attach(fixture.runtime)
        val image = firmwareImage()
        val collecting = async { manager.updateFirmware(fixture.device, image).toList() }
        withTimeout(1_000) {
            while (runner.commands.isEmpty()) delay(1)
        }

        collecting.cancel()
        runCatching { collecting.await() }
        withTimeout(1_000) {
            while (runner.cancelledIds.isEmpty()) delay(1)
        }

        assertEquals(runner.commands.single().cancellationId, runner.cancelledIds.single())
        assertEquals(listOf(image.downloadId), fixture.removedFirmware)
        manager.detach()
    }

    private fun firmwareImage(): FirmwareImage = FirmwareImage(
        version = "1.0.18",
        sizeBytes = 1_024u,
        crc32 = 0x1234u,
        downloadId = 77u,
        request = Request.Builder().url("https://example.test/firmware.bin").build(),
    )
}
