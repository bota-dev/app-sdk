package dev.bota.sdk.internal.bluetooth

import dev.bota.sdk.BotaOperation
import dev.bota.sdk.BotaSDKError
import dev.bota.sdk.DeviceManager
import dev.bota.sdk.FakeWorkflowRunner
import dev.bota.sdk.RuntimeFixture
import dev.bota.sdk.connectionResponses
import dev.bota.sdk.model.DiscoveredDevice
import dev.bota.sdk.model.ConnectedDevice
import dev.bota.sdk.internal.core.CoreEffect
import dev.bota.sdk.internal.core.CoreEffectKind
import dev.bota.sdk.internal.core.CoreModelMapper
import dev.bota.sdk.internal.jni.NativePacket
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.async
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BluetoothGattHostTest {
    @Test
    fun coreStandardUuidReadsExpandToTheBluetoothBaseUuid() = runTest {
        val platform = FakeBluetoothPlatform()
        val host = host(platform)
        host.execute(effect(CoreEffectKind.BluetoothConnect, peripheralId = "device")).toList()

        for ((service, characteristic) in listOf(
            "180A" to "2A25",
            "0000180a" to "00002a25",
            BotaBluetoothUUIDs.DeviceInformationService.toString() to BotaBluetoothUUIDs.SerialNumber.toString(),
        )) {
            host.execute(effect(
                CoreEffectKind.BluetoothRead,
                serviceUuid = service,
                characteristicUuid = characteristic,
            )).toList()
        }

        assertEquals(
            List(3) { BotaBluetoothUUIDs.DeviceInformationService to BotaBluetoothUUIDs.SerialNumber },
            platform.readUuids,
        )
    }

    @Test
    fun otaCannotReadReconnectedFirmwareWithoutSecurityAdmission() = runTest {
        for (secure in listOf(true, false)) {
            val platform = FakeBluetoothPlatform(securityProof = if (secure) byteArrayOf(1, 1, 16, 0) else ByteArray(4))
            CoreModelMapper().use { mapper ->
                val host = BluetoothGattHost(
                    BluetoothGattDriver(platform), BluetoothPermissionChecker(platform.apiLevel) { true }, mapper = mapper,
                )
                host.execute(effect(CoreEffectKind.BluetoothConnect, operation = 10, peripheralId = "device")).toList()
                host.execute(effect(
                    CoreEffectKind.BluetoothRead, operation = 10, serviceUuid = "180A", characteristicUuid = "2A25",
                )).toList()
                val firmware = runCatching {
                    host.execute(effect(
                        CoreEffectKind.BluetoothRead, operation = 10, serviceUuid = "180A", characteristicUuid = "2A26",
                    )).toList()
                }
                assertEquals(secure, firmware.isSuccess)
                if (!secure) assertEquals(-5306, (firmware.exceptionOrNull() as BluetoothTransportException).platformCode)
                assertEquals(listOf("read:device", "bond:device", "read:device"),
                    platform.calls.filter { it.startsWith("read:") || it.startsWith("bond:") }.take(3))
                val expected = listOf(BotaBluetoothUUIDs.SerialNumber, BotaBluetoothUUIDs.LinkSecurity)
                assertEquals(if (secure) expected + BotaBluetoothUUIDs.FirmwareRevision else expected,
                    platform.readUuids.map { it.second })
                assertEquals(!secure, platform.disconnected.isNotEmpty())
            }
        }
    }

    @Test
    fun firmwarePollsCheckSecurityOnlyOnTheFirstReadAfterEmbeddedReconnect() = runTest {
        val platform = FakeBluetoothPlatform(securityProof = byteArrayOf(1, 1, 16, 0))
        val driver = BluetoothGattDriver(platform)
        CoreModelMapper().use { mapper ->
            val host = BluetoothGattHost(driver, BluetoothPermissionChecker(platform.apiLevel) { true }, mapper = mapper)
            suspend fun read(uuid: String, operation: Int = 10) {
                host.execute(effect(
                    CoreEffectKind.BluetoothRead, operation = operation, serviceUuid = "180A", characteristicUuid = uuid,
                )).toList()
            }
            host.execute(effect(CoreEffectKind.BluetoothConnect, operation = 5, peripheralId = "device")).toList()
            read("2A25", 5)
            read("2A26")
            assertEquals(0, platform.calls.count { it == "bond:device" })
            host.execute(effect(CoreEffectKind.BluetoothConnect, operation = 10, peripheralId = "device")).toList()
            read("2A25")
            read("2A26")
            read("2A26")
            read("2A25")
            read("2A26")
            assertEquals(1, platform.calls.count { it == "bond:device" })
            assertEquals(1, platform.readUuids.count { it.second == BotaBluetoothUUIDs.LinkSecurity })
            platform.nextStatus = 133
            val failedRead = runCatching { read("2A26") }.exceptionOrNull() as BluetoothTransportException
            assertEquals(133, failedRead.platformCode)
        }
    }

    @Test
    fun otaCannotAdmitReplacementBetweenSerialAndFirmwareReads() = runTest {
        val platform = FakeBluetoothPlatform(securityProof = byteArrayOf(1, 1, 16, 0))
        val driver = BluetoothGattDriver(platform)
        CoreModelMapper().use { mapper ->
            val host = BluetoothGattHost(driver, BluetoothPermissionChecker(platform.apiLevel) { true }, mapper = mapper)
            host.execute(effect(CoreEffectKind.BluetoothConnect, operation = 10, peripheralId = "device")).toList()
            host.execute(effect(
                CoreEffectKind.BluetoothRead, operation = 10, serviceUuid = "180A", characteristicUuid = "2A25",
            )).toList()
            driver.connect("device")
            val failure = runCatching {
                host.execute(effect(
                    CoreEffectKind.BluetoothRead, operation = 10, serviceUuid = "180A", characteristicUuid = "2A26",
                )).toList()
            }
            assertEquals(409, (failure.exceptionOrNull() as BluetoothTransportException).platformCode)
            assertEquals(listOf(BotaBluetoothUUIDs.SerialNumber), platform.readUuids.map { it.second })
            assertEquals(2L, driver.connectionGeneration("device"))
            assertTrue(platform.disconnected.isEmpty())
        }
    }

    @Test
    fun serialReceiptBelongsToItsWorkflowAndCleanupCannotTouchNewGeneration() = runTest {
        val platform = FakeBluetoothPlatform()
        val driver = BluetoothGattDriver(platform)
        val host = BluetoothGattHost(driver, BluetoothPermissionChecker(platform.apiLevel) { true })
        host.execute(effect(CoreEffectKind.BluetoothConnect, operation = 5, peripheralId = "device")).toList()
        host.execute(effect(
            CoreEffectKind.BluetoothRead, operation = 5, serviceUuid = "180A", characteristicUuid = "2A25",
        )).toList()
        assertEquals("1", host.serialConnectionIdentity("device", UUID(2, 3)))
        assertEquals(null, host.serialConnectionIdentity("device", UUID(2, 4)))
        driver.connect("device")
        assertTrue(runCatching { driver.ensureBond("device", 1) }.isFailure)
        assertTrue(runCatching {
            driver.readOnLink("device", 1, BotaBluetoothUUIDs.AuthService, BotaBluetoothUUIDs.LinkSecurity)
        }.isFailure)
        driver.disconnectGeneration("device", 1)
        assertEquals(2L, driver.connectionGeneration("device"))
        assertTrue(platform.disconnected.isEmpty())
        assertEquals(listOf(BotaBluetoothUUIDs.SerialNumber), platform.readUuids.map { it.second })
    }

    @Test
    fun subscriptionsPreserveTheCoreCharacteristicIdentityInCallbacks() = runTest {
        val platform = FakeBluetoothPlatform()
        val host = host(platform)
        host.execute(effect(CoreEffectKind.BluetoothConnect, peripheralId = "device")).toList()
        val characteristic = "B07A0007-0002-1000-8000-00805F9B34FB"

        val events = host.execute(effect(
            CoreEffectKind.BluetoothSubscribe,
            serviceUuid = "B07A0007-0000-1000-8000-00805F9B34FB",
            characteristicUuid = characteristic,
        )).toList()

        assertEquals(listOf(characteristic, characteristic), events.map { it.fields.text(32) })
    }

    @Test
    fun malformedShortUuidsFailBeforeNativeRead() = runTest {
        val platform = FakeBluetoothPlatform()
        val host = host(platform)
        host.execute(effect(CoreEffectKind.BluetoothConnect, peripheralId = "device")).toList()

        for (uuid in listOf("180G", "0000180Z", "", "2A2")) {
            assertTrue(runCatching {
                host.execute(effect(
                    CoreEffectKind.BluetoothRead,
                    serviceUuid = uuid,
                    characteristicUuid = "2A25",
                )).toList()
            }.isFailure)
        }
        assertTrue(platform.readUuids.isEmpty())
    }

    @Test
    fun notificationOverflowTerminatesTheStreamInsteadOfDroppingSilently() = runTest {
        val buffer = AndroidNotificationBuffer(generation = 7, capacity = 1)
        buffer.offer(byteArrayOf(1))
        buffer.offer(byteArrayOf(2))

        val error = runCatching { buffer.flow().toList() }.exceptionOrNull()

        assertTrue(error.toString(), error is BluetoothTransportException)
    }

    @Test
    fun confirmedDisconnectDeliveryBroadcastsAndFailsClosedOnOverflow() = runTest {
        val broadcast = AndroidDisconnectBuffer(capacity = 1)
        val first = async(start = CoroutineStart.UNDISPATCHED) { broadcast.flow().first() }
        val second = async(start = CoroutineStart.UNDISPATCHED) { broadcast.flow().first() }
        val event = ConfirmedBluetoothDisconnect("device", 4)
        broadcast.offer(event)
        assertEquals(event, first.await())
        assertEquals(event, second.await())

        val overflow = AndroidDisconnectBuffer(capacity = 1)
        overflow.offer(event)
        overflow.offer(ConfirmedBluetoothDisconnect("device", 5))
        assertTrue(runCatching { overflow.flow().toList() }.exceptionOrNull() is BluetoothTransportException)
    }

    @Test
    fun notificationBufferBroadcastsEveryValueToEveryCollector() = runTest {
        val buffer = AndroidNotificationBuffer(generation = 7, capacity = 2)
        val first = async(start = CoroutineStart.UNDISPATCHED) { buffer.flow().take(2).toList() }
        val second = async(start = CoroutineStart.UNDISPATCHED) { buffer.flow().take(2).toList() }

        buffer.offer(byteArrayOf(1))
        buffer.offer(byteArrayOf(2))

        assertEquals(listOf(1, 2), first.await().map { it.value.single().toInt() })
        assertEquals(listOf(1, 2), second.await().map { it.value.single().toInt() })
    }
    @Test
    fun scanMergesConnectedDevicesAndDeduplicatesUnlessRequested() = runTest {
        val advertisement = BluetoothAdvertisement("device-1", "Bota Note", -42, "aabbccddeeff")
        val platform = FakeBluetoothPlatform(
            initialConnected = listOf(advertisement),
            scans = flowOf(advertisement, advertisement.copy(rssi = -41)),
        )
        val host = host(platform)

        val deduplicated = host.execute(effect(CoreEffectKind.BluetoothStartScan, allowDuplicates = false)).toList()
        assertEquals(1, deduplicated.size)

        val duplicated = host.execute(effect(CoreEffectKind.BluetoothStartScan, allowDuplicates = true)).toList()
        assertEquals(3, duplicated.size)
        assertEquals(listOf("device-1", "device-1", "device-1"), duplicated.map { it.fields.text(4) })
    }

    @Test
    fun permissionPreflightUsesTheAndroidApiContract() {
        val api30 = BluetoothPermissionChecker(30) { it == BluetoothPermissionChecker.FineLocation }
        api30.requireScan(BotaOperation.Discover)
        assertEquals(setOf(BluetoothPermissionChecker.FineLocation), api30.requiredPermissions)

        val api35 = BluetoothPermissionChecker(35) { false }
        val error = runCatching { api35.requireConnect(BotaOperation.Connect) }.exceptionOrNull()
        assertTrue(error is BotaSDKError.AuthorizationRequired)
        assertEquals(
            setOf(BluetoothPermissionChecker.BluetoothScan, BluetoothPermissionChecker.BluetoothConnect),
            api35.requiredPermissions,
        )
    }

    @Test
    fun manualSelectionPreemptsReconnectWithoutNameIdentity() = runTest {
        val platform = FakeBluetoothPlatform()
        val host = host(platform)
        host.execute(effect(CoreEffectKind.BluetoothConnect, operation = 6, peripheralId = "reconnect-id")).toList()

        host.execute(effect(CoreEffectKind.BluetoothConnect, operation = 5, peripheralId = "manual-id")).toList()

        assertEquals(listOf("reconnect-id"), platform.disconnected)
        assertEquals(listOf("reconnect-id", "manual-id"), platform.connected)
    }

    @Test
    fun driverSerializesPerDeviceButLetsOtherDevicesProgress() = runTest {
        val platform = FakeBluetoothPlatform()
        val driver = BluetoothGattDriver(platform, operationTimeoutMilliseconds = 2_000)
        driver.connect("a")
        driver.connect("b")
        val releaseA = CompletableDeferred<Unit>()
        platform.writeGate["a"] = releaseA
        val a = async { driver.write("a", Service, Characteristic, byteArrayOf(1), true) }
        val secondA = async { driver.read("a", Service, Characteristic) }
        val b = async { driver.write("b", Service, Characteristic, byteArrayOf(2), true) }

        b.await()
        assertFalse(secondA.isCompleted)
        releaseA.complete(Unit)
        a.await()
        secondA.await()
    }

    @Test
    fun connectNegotiatesMtuAndRejectsStatusTimeoutAndStaleGeneration() = runTest {
        val platform = FakeBluetoothPlatform(negotiatedMtu = 185)
        val driver = BluetoothGattDriver(platform, operationTimeoutMilliseconds = 20)
        driver.connect("device")
        assertEquals(listOf("connect:device:1", "mtu:device:1:517"), platform.calls.take(2))
        assertEquals(182, driver.maximumWriteLength("device"))

        platform.nextStatus = 133
        assertTrue(runCatching { driver.discoverServices("device") }.exceptionOrNull() is BluetoothTransportException)

        platform.nextStatus = 0
        platform.staleGeneration = true
        assertTrue(runCatching { driver.read("device", Service, Characteristic) }.exceptionOrNull() is BluetoothTransportException)

        platform.staleGeneration = false
        platform.suspendReads = true
        assertTrue(runCatching { driver.read("device", Service, Characteristic) }.exceptionOrNull() is BluetoothTransportException)
    }

    @Test
    fun writesAndSubscriptionsUseApiSpecificCallsAndCccdOrder() = runTest {
        val platform = FakeBluetoothPlatform(apiLevel = 35)
        val driver = BluetoothGattDriver(platform)
        driver.connect("device")
        driver.discoverServices("device")

        driver.write("device", Service, Characteristic, byteArrayOf(1), true)
        val notifications = driver.subscribe("device", Service, Characteristic).toList()
        driver.unsubscribe("device", Service, Characteristic)

        assertTrue(platform.calls.contains("write:Api33"))
        assertEquals(
            listOf("notify:true", "descriptor:true", "notify:false", "descriptor:false"),
            platform.calls.filter { it.startsWith("notify:") || it.startsWith("descriptor:") },
        )
        assertTrue(notifications.single().value.contentEquals(byteArrayOf(7)))

        val legacy = FakeBluetoothPlatform(apiLevel = 30)
        val legacyDriver = BluetoothGattDriver(legacy)
        legacyDriver.connect("legacy")
        legacyDriver.write("legacy", Service, Characteristic, byteArrayOf(1), true)
        assertTrue(legacy.calls.contains("write:Legacy"))
    }

    @Test
    fun disconnectBypassesAndCancelsBlockedDeviceWork() = runTest {
        val platform = FakeBluetoothPlatform()
        val driver = BluetoothGattDriver(platform)
        driver.connect("device")
        val gate = CompletableDeferred<Unit>()
        platform.writeGate["device"] = gate
        val blocked = launch { runCatching { driver.write("device", Service, Characteristic, byteArrayOf(1), true) } }
        val queued = launch { runCatching { driver.read("device", Service, Characteristic) } }

        driver.disconnect("device")

        blocked.join()
        queued.join()
        assertEquals(listOf("device"), platform.disconnected)
    }

    @Test
    fun spontaneousDisconnectIsReportedAndClearsDriverOwnership() = runTest {
        val platform = FakeBluetoothPlatform()
        val driver = BluetoothGattDriver(platform)
        driver.connect("device")
        val disconnected = async(start = CoroutineStart.UNDISPATCHED) { driver.confirmedDisconnects().first() }

        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))

        assertEquals(ConfirmedBluetoothDisconnect("device", 1), disconnected.await())
        assertTrue(runCatching { driver.maximumWriteLength("device") }.exceptionOrNull() is BluetoothTransportException)
    }

    @Test
    fun delayedDisconnectCompletionDoesNotEraseAReplacementGeneration() = runTest {
        val platform = FakeBluetoothPlatform()
        val driver = BluetoothGattDriver(platform)
        driver.connect("device")
        val gate = CompletableDeferred<Unit>()
        platform.disconnectGate = gate
        val disconnecting = async(start = CoroutineStart.UNDISPATCHED) { driver.disconnect("device") }
        val lost = async(start = CoroutineStart.UNDISPATCHED) { driver.confirmedDisconnects().first() }
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        lost.await()
        driver.connect("device")
        gate.complete(Unit)
        disconnecting.await()
        assertEquals(2L, driver.connectionGeneration("device"))
        assertEquals(514, driver.maximumWriteLength("device"))
    }

    @Test
    fun confirmedDisconnectIgnoresOldAndDuplicateGattGenerations() = runTest {
        val platform = FakeBluetoothPlatform()
        val driver = BluetoothGattDriver(platform)
        driver.connect("device")
        val observed = async(start = CoroutineStart.UNDISPATCHED) {
            driver.confirmedDisconnects().take(2).toList()
        }

        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 0))
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        driver.connect("device")
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 2))

        assertEquals(
            listOf(ConfirmedBluetoothDisconnect("device", 1), ConfirmedBluetoothDisconnect("device", 2)),
            observed.await(),
        )
    }

    @Test
    fun mtuTimeoutRetiresTheConnectedHandshakeAndPreservesTimeout() = runTest {
        val platform = FakeBluetoothPlatform().apply { mtuGate = CompletableDeferred() }
        val driver = BluetoothGattDriver(platform, operationTimeoutMilliseconds = 100)
        val connecting = async(start = CoroutineStart.UNDISPATCHED) { runCatching { driver.connect("device") } }
        withTimeout(5_000) { platform.mtuStarted.await() }
        val failure = withTimeout(5_000) { connecting.await() }.exceptionOrNull()
        assertTrue(failure is BluetoothTransportException && failure.message?.contains("timed out") == true)
        assertEquals(408, (failure as BluetoothTransportException).platformCode)
        assertTrue(runCatching { driver.connectionGeneration("device") }.isFailure)
        assertTrue(runCatching { driver.maximumWriteLength("device") }.isFailure)
        assertEquals(listOf("abort:device:1"), platform.calls.filter { it.startsWith("abort:") })
    }

    @Test
    fun callerCancellationDuringMtuRetiresOnlyItsHandshake() = runTest {
        val platform = FakeBluetoothPlatform().apply { mtuGate = CompletableDeferred() }
        val driver = BluetoothGattDriver(platform)
        val connecting = async(start = CoroutineStart.UNDISPATCHED) { driver.connect("device") }
        withTimeout(5_000) { platform.mtuStarted.await() }
        val cancellation = CancellationException("caller cancelled handshake")
        connecting.cancel(cancellation)
        val failure = runCatching { withTimeout(5_000) { connecting.await() } }.exceptionOrNull()
        assertTrue(failure is CancellationException && failure !is TimeoutCancellationException)
        assertEquals(cancellation.message, failure?.message)
        assertTrue(runCatching { driver.connectionGeneration("device") }.isFailure)
        assertEquals(listOf("abort:device:1"), platform.calls.filter { it.startsWith("abort:") })
        platform.mtuGate = null
        driver.connect("device")
        assertEquals(2L, driver.connectionGeneration("device"))
        assertEquals(514, driver.maximumWriteLength("device"))
    }

    @Test
    fun mtuFailurePreservesItsErrorAndRetiresTheHandshake() = runTest {
        val platform = FakeBluetoothPlatform().apply { mtuGate = CompletableDeferred() }
        val driver = BluetoothGattDriver(platform)
        val connecting = async(start = CoroutineStart.UNDISPATCHED) { runCatching { driver.connect("device") } }
        withTimeout(5_000) { platform.mtuStarted.await() }
        platform.nextStatus = 133
        platform.mtuGate!!.complete(Unit)
        val failure = withTimeout(5_000) { connecting.await() }.exceptionOrNull()
        assertTrue(failure is BluetoothTransportException && failure.message?.contains("133") == true)
        assertEquals(133, (failure as BluetoothTransportException).platformCode)
        assertTrue(runCatching { driver.connectionGeneration("device") }.isFailure)
        assertEquals(listOf("abort:device:1"), platform.calls.filter { it.startsWith("abort:") })
    }

    @Test
    fun cancellationBeforeQueueEntryDoesNotAbortTheCurrentConnection() = runTest {
        val platform = FakeBluetoothPlatform()
        val queue = GattOperationQueue()
        val driver = BluetoothGattDriver(platform, queue)
        driver.connect("device")
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val holding = async(start = CoroutineStart.UNDISPATCHED) {
            queue.run("device") { entered.complete(Unit); release.await() }
        }
        withTimeout(5_000) { entered.await() }
        val queued = async(start = CoroutineStart.UNDISPATCHED) { driver.connect("device") }
        queued.cancel()
        withTimeout(5_000) { queued.join() }
        assertFalse(platform.calls.any { it.startsWith("abort:") })
        assertEquals(1L, driver.connectionGeneration("device"))
        assertEquals(514, driver.maximumWriteLength("device"))
        release.complete(Unit)
        withTimeout(5_000) { holding.await() }
    }

    @Test
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun retiredHandshakeClosurePreservesReplacementWaitingForCleanup() = runTest {
        val platform = FakeBluetoothPlatform().apply {
            mtuGate = CompletableDeferred()
            abortGate = CompletableDeferred()
        }
        val driver = BluetoothGattDriver(platform)
        val events = Channel<ConfirmedBluetoothDisconnect>(Channel.UNLIMITED)
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            driver.confirmedDisconnects().collect { events.send(it) }
        }
        val first = async(start = CoroutineStart.UNDISPATCHED) { driver.connect("device") }
        withTimeout(5_000) { platform.mtuStarted.await() }
        first.cancel(CancellationException("cancel first handshake"))
        withTimeout(5_000) { platform.abortStarted.await() }
        val replacement = async(start = CoroutineStart.UNDISPATCHED) { driver.connect("device") }
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        assertEquals(ConfirmedBluetoothDisconnect("device", 1), withTimeout(5_000) { events.receive() })
        assertFalse(replacement.isCompleted)
        platform.mtuGate = null
        platform.abortGate!!.complete(Unit)
        withTimeout(5_000) { first.join(); replacement.await() }
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        runCurrent()
        assertTrue(events.tryReceive().isFailure)
        assertEquals(2L, driver.connectionGeneration("device"))
        assertEquals(514, driver.maximumWriteLength("device"))
        assertEquals(listOf("abort:device:1"), platform.calls.filter { it.startsWith("abort:") })
    }

    @Test
    fun cleanupFailureDoesNotReplaceTheConnectFailure() = runTest {
        val cleanupError = IllegalStateException("native cleanup failed")
        val platform = FakeBluetoothPlatform().apply { nextStatus = 133; abortError = cleanupError }
        val driver = BluetoothGattDriver(platform)
        val failure = runCatching { driver.connect("device") }.exceptionOrNull()
        assertTrue(failure is BluetoothTransportException && failure.message?.contains("133") == true)
        assertEquals(133, (failure as BluetoothTransportException).platformCode)
        assertEquals(cleanupError.javaClass, failure.suppressed.single().javaClass)
        assertEquals(cleanupError.message, failure.suppressed.single().message)
        assertTrue(runCatching { driver.connectionGeneration("device") }.isFailure)
    }

    @Test
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun stalledCleanupIsBoundedAndPreservesCallerCancellation() = runTest {
        val platform = FakeBluetoothPlatform().apply {
            mtuGate = CompletableDeferred()
            abortGate = CompletableDeferred()
        }
        val driver = BluetoothGattDriver(platform)
        val first = async(start = CoroutineStart.UNDISPATCHED) { driver.connect("device") }
        withTimeout(5_000) { platform.mtuStarted.await() }
        val cancellation = CancellationException("cancel handshake with stalled cleanup")
        first.cancel(cancellation)
        withTimeout(5_000) { platform.abortStarted.await(); first.join() }
        val failure = runCatching { first.await() }.exceptionOrNull()
        assertTrue(failure is CancellationException && failure !is TimeoutCancellationException)
        assertEquals(cancellation.message, failure?.message)
        assertEquals(1_000L, testScheduler.currentTime)
        assertTrue(runCatching { driver.connectionGeneration("device") }.isFailure)
    }

    @Test
    fun nativeLossBeforeHandshakeCatchDoesNotCancelQueuedReplacementOrRestoreMtu() = runTest {
        val platform = FakeBluetoothPlatform().apply { mtuGate = CompletableDeferred() }
        val driver = BluetoothGattDriver(platform)
        val events = Channel<ConfirmedBluetoothDisconnect>(Channel.UNLIMITED)
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            driver.confirmedDisconnects().collect { events.send(it) }
        }
        val first = async(start = CoroutineStart.UNDISPATCHED) { runCatching { driver.connect("device") } }
        withTimeout(5_000) { platform.mtuStarted.await() }
        val replacement = async(start = CoroutineStart.UNDISPATCHED) { runCatching { driver.connect("device") } }
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        assertEquals(ConfirmedBluetoothDisconnect("device", 1), withTimeout(5_000) { events.receive() })
        assertTrue(runCatching { driver.maximumWriteLength("device") }.isFailure)
        platform.mtuGate!!.complete(Unit) // A queued MTU success for the lost session must not restore it.
        assertTrue(withTimeout(5_000) { first.await() }.isFailure)
        assertTrue(withTimeout(5_000) { replacement.await() }.isSuccess)
        assertEquals(2L, driver.connectionGeneration("device"))
        assertEquals(514, driver.maximumWriteLength("device"))
    }

    @Test
    fun failedConnectRetiresGenerationWithoutRequestingMtu() = runTest {
        val platform = FakeBluetoothPlatform().apply { nextStatus = 133 }
        val driver = BluetoothGattDriver(platform)
        val failure = runCatching { driver.connect("device") }.exceptionOrNull()
        assertTrue(failure is BluetoothTransportException && failure.message?.contains("133") == true)
        assertTrue(runCatching { driver.connectionGeneration("device") }.isFailure)
        assertFalse(platform.calls.any { it.startsWith("mtu:") })
        assertEquals(listOf("abort:device:1"), platform.calls.filter { it.startsWith("abort:") })
    }

    @Test
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun timedOutDisconnectStillReportsItsDelayedNativeClosureOnce() = runTest {
        val platform = FakeBluetoothPlatform()
        val driver = BluetoothGattDriver(platform, operationTimeoutMilliseconds = 100)
        val events = Channel<ConfirmedBluetoothDisconnect>(Channel.UNLIMITED)
        val observer = backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            driver.confirmedDisconnects().collect { events.send(it) }
        }
        driver.connect("device")
        platform.disconnectGate = CompletableDeferred()
        val result = runCatching { driver.disconnect("device") }
        assertTrue(result.exceptionOrNull() is TimeoutCancellationException)
        assertTrue(runCatching { driver.connectionGeneration("device") }.isFailure)

        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        assertEquals(ConfirmedBluetoothDisconnect("device", 1), withTimeout(5_000) { events.receive() })
        assertTrue(driver.isCurrentDisconnectedGeneration(ConfirmedBluetoothDisconnect("device", 1)))
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        runCurrent()
        assertTrue(events.tryReceive().isFailure)
        driver.connect("device")
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        runCurrent()
        assertEquals(2L, driver.connectionGeneration("device"))
        assertEquals(514, driver.maximumWriteLength("device"))
        assertTrue(events.tryReceive().isFailure)
        observer.cancel()
    }

    @Test
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun replacementBeforeDelayedDisconnectClosureRejectsTheRetiredEvent() = runTest {
        val platform = FakeBluetoothPlatform()
        val driver = BluetoothGattDriver(platform, operationTimeoutMilliseconds = 100)
        val events = Channel<ConfirmedBluetoothDisconnect>(Channel.UNLIMITED)
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            driver.confirmedDisconnects().collect { events.send(it) }
        }
        driver.connect("device")
        platform.disconnectGate = CompletableDeferred()
        assertTrue(runCatching { driver.disconnect("device") }.exceptionOrNull() is TimeoutCancellationException)
        driver.connect("device")
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        runCurrent()
        assertTrue(events.tryReceive().isFailure)
        assertEquals(2L, driver.connectionGeneration("device"))
        assertEquals(514, driver.maximumWriteLength("device"))
    }

    @Test
    fun retiredClosureDoesNotCancelAReplacementWaitingForTheOperationQueue() = runTest {
        val platform = FakeBluetoothPlatform()
        val queue = GattOperationQueue()
        val driver = BluetoothGattDriver(platform, queue, operationTimeoutMilliseconds = 100)
        val events = Channel<ConfirmedBluetoothDisconnect>(Channel.UNLIMITED)
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            driver.confirmedDisconnects().collect { events.send(it) }
        }
        driver.connect("device")
        platform.disconnectGate = CompletableDeferred()
        assertTrue(runCatching { driver.disconnect("device") }.exceptionOrNull() is TimeoutCancellationException)
        val releaseQueue = CompletableDeferred<Unit>()
        val queueEntered = CompletableDeferred<Unit>()
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            queue.run("device") {
                queueEntered.complete(Unit)
                releaseQueue.await()
            }
        }
        queueEntered.await()
        val reconnecting = async(start = CoroutineStart.UNDISPATCHED) { driver.connect("device") }
        assertTrue(runCatching { driver.connectionGeneration("device") }.isFailure)
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        assertEquals(ConfirmedBluetoothDisconnect("device", 1), withTimeout(5_000) { events.receive() })
        assertFalse(reconnecting.isCompleted)
        releaseQueue.complete(Unit)
        reconnecting.await()
        assertEquals(2L, driver.connectionGeneration("device"))
        assertEquals(514, driver.maximumWriteLength("device"))
    }

    @Test
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun closeRejectsTheRetiredSessionsDelayedClosure() = runTest {
        val platform = FakeBluetoothPlatform()
        val driver = BluetoothGattDriver(platform, operationTimeoutMilliseconds = 100)
        val events = Channel<ConfirmedBluetoothDisconnect>(Channel.UNLIMITED)
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            driver.confirmedDisconnects().collect { events.send(it) }
        }
        driver.connect("device")
        platform.disconnectGate = CompletableDeferred()
        assertTrue(runCatching { driver.disconnect("device") }.exceptionOrNull() is TimeoutCancellationException)
        driver.close()
        platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("device", 1))
        runCurrent()
        assertTrue(events.tryReceive().isFailure)
    }

    @Test
    fun delayedNativeClosureClearsManagerAfterExplicitDisconnectTimesOut() = kotlinx.coroutines.runBlocking {
        verifyDelayedManagerDisconnect(cancelCaller = false)
    }

    @Test
    fun delayedNativeClosureClearsManagerAfterCallerCancelsDisconnect() = kotlinx.coroutines.runBlocking {
        verifyDelayedManagerDisconnect(cancelCaller = true)
    }

    private suspend fun verifyDelayedManagerDisconnect(cancelCaller: Boolean) = kotlinx.coroutines.coroutineScope {
        withTimeout(5_000) {
            val platform = FakeBluetoothPlatform()
            val driver = BluetoothGattDriver(platform, operationTimeoutMilliseconds = 100)
            val handled = CompletableDeferred<Unit>()
            val fixture = RuntimeFixture(
                runner = FakeWorkflowRunner(connectionResponses()),
                connectionIdentity = { runCatching { driver.connectionGeneration(it).toString() }.getOrNull() },
                disconnectAction = driver::disconnect,
                confirmedDisconnects = flow {
                    driver.confirmedDisconnects().collect {
                        emit(it)
                        handled.complete(Unit)
                    }
                },
            )
            val manager = DeviceManager()
            driver.connect("peripheral-1")
            manager.attach(fixture.runtime)
            val states = Channel<ConnectedDevice?>(Channel.UNLIMITED)
            val observer = launch(start = CoroutineStart.UNDISPATCHED) {
                manager.connectionUpdates().collect { states.send(it) }
            }
            try {
                assertEquals(null, states.receive())
                manager.connect("SERIAL-1", DiscoveredDevice("peripheral-1", rssi = -30))
                assertEquals("SERIAL-1", states.receive()?.serialNumber)
                platform.disconnectGate = CompletableDeferred()
                val disconnecting = async(start = CoroutineStart.UNDISPATCHED) { manager.disconnect() }
                platform.disconnectStarted.await()
                if (cancelCaller) disconnecting.cancel(CancellationException("caller cancelled disconnect"))
                val failure = runCatching { disconnecting.await() }.exceptionOrNull()
                if (cancelCaller) {
                    assertTrue(failure is CancellationException && failure !is TimeoutCancellationException)
                } else {
                    assertTrue(failure is TimeoutCancellationException)
                }
                platform.confirmedDisconnects.emit(ConfirmedBluetoothDisconnect("peripheral-1", 1))
                handled.await()
                assertEquals(null, states.receive())
                assertEquals(null, fixture.runtime.connection.current())
                assertEquals(null, manager.nextClientReport("peripheral-1"))
                assertTrue(runCatching { manager.readStatus() }.exceptionOrNull() is BotaSDKError.Core)
            } finally {
                observer.cancel()
                manager.detach()
            }
        }
    }
}

private class FakeBluetoothPlatform(
    override val apiLevel: Int = 35,
    private val initialConnected: List<BluetoothAdvertisement> = emptyList(),
    private val scans: Flow<BluetoothAdvertisement> = flowOf(),
    private val negotiatedMtu: Int = 517,
    private val securityProof: ByteArray = byteArrayOf(3),
) : AndroidBluetoothPlatform {
    val calls = mutableListOf<String>()
    val connected = mutableListOf<String>()
    val disconnected = mutableListOf<String>()
    var disconnectGate: CompletableDeferred<Unit>? = null
    val disconnectStarted = CompletableDeferred<Unit>()
    var mtuGate: CompletableDeferred<Unit>? = null
    val mtuStarted = CompletableDeferred<Unit>()
    var abortGate: CompletableDeferred<Unit>? = null
    val abortStarted = CompletableDeferred<Unit>()
    var abortError: Throwable? = null
    val readUuids = mutableListOf<Pair<UUID, UUID>>()
    val writeGate = mutableMapOf<String, CompletableDeferred<Unit>>()
    var nextStatus = 0
    var staleGeneration = false
    var suspendReads = false
    val confirmedDisconnects = MutableSharedFlow<ConfirmedBluetoothDisconnect>()

    override suspend fun connectedAdvertisements(): List<BluetoothAdvertisement> = initialConnected
    override fun scan(allowDuplicates: Boolean): Flow<BluetoothAdvertisement> = scans
    override suspend fun stopScan() { calls += "stop-scan" }

    override suspend fun connect(peripheralId: String, generation: Long): GattResult<Unit> {
        calls += "connect:$peripheralId:$generation"
        connected += peripheralId
        return result(generation, Unit)
    }

    override suspend fun requestMtu(peripheralId: String, generation: Long, mtu: Int): GattResult<Int> {
        calls += "mtu:$peripheralId:$generation:$mtu"
        mtuStarted.complete(Unit)
        mtuGate?.await()
        return result(generation, negotiatedMtu)
    }

    override suspend fun ensureBond(peripheralId: String, generation: Long) {
        calls += "bond:$peripheralId"
    }

    override suspend fun discoverServices(peripheralId: String, generation: Long): GattResult<GattDiscovery> {
        calls += "discover:$peripheralId:$generation"
        return result(generation, GattDiscovery(setOf(Service), setOf(GattCharacteristic(Service, Characteristic))))
    }

    override suspend fun read(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
    ): GattResult<ByteArray> {
        if (suspendReads) CompletableDeferred<Unit>().await()
        calls += "read:$peripheralId"
        readUuids += serviceUuid to characteristicUuid
        return result(generation, if (characteristicUuid == BotaBluetoothUUIDs.LinkSecurity) securityProof else byteArrayOf(3))
    }

    override suspend fun write(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
        value: ByteArray,
        withResponse: Boolean,
        api: GattWriteApi,
        onSubmit: (() -> Unit)?,
    ): GattResult<Unit> {
        writeGate[peripheralId]?.await()
        onSubmit?.invoke()
        calls += "write:${api.name}"
        return result(generation, Unit)
    }

    override suspend fun setNotification(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
        enabled: Boolean,
    ): GattResult<Unit> {
        calls += "notify:$enabled"
        return result(generation, Unit)
    }

    override suspend fun writeCccd(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
        enabled: Boolean,
        api: GattWriteApi,
    ): GattResult<Unit> {
        calls += "descriptor:$enabled"
        return result(generation, Unit)
    }

    override suspend fun notifications(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
    ): Flow<BluetoothNotification> = flowOf(BluetoothNotification(generation, byteArrayOf(7)))

    override suspend fun disconnect(peripheralId: String, generation: Long): GattResult<Unit> {
        disconnected += peripheralId
        disconnectStarted.complete(Unit)
        disconnectGate?.await()
        return result(generation, Unit)
    }

    override fun confirmedDisconnects(): Flow<ConfirmedBluetoothDisconnect> = confirmedDisconnects

    override suspend fun abortConnection(peripheralId: String, generation: Long) {
        calls += "abort:$peripheralId:$generation"
        abortStarted.complete(Unit)
        abortGate?.await()
        abortError?.let { throw it }
    }

    override fun close() = Unit

    private fun <T> result(generation: Long, value: T): GattResult<T> =
        GattResult(if (staleGeneration) generation - 1 else generation, nextStatus.also { nextStatus = 0 }, value)
}

private fun host(platform: AndroidBluetoothPlatform): BluetoothGattHost = BluetoothGattHost(
    BluetoothGattDriver(platform),
    BluetoothPermissionChecker(platform.apiLevel) { true },
)

private fun effect(
    kind: CoreEffectKind,
    operation: Int = 4,
    peripheralId: String? = null,
    allowDuplicates: Boolean = false,
    serviceUuid: String? = null,
    characteristicUuid: String? = null,
): CoreEffect {
    val fields = buildList {
        peripheralId?.let { add(NativeField(4, NativePacket.FIELD_TYPE_UTF8, data = it.encodeToByteArray())) }
        serviceUuid?.let { add(NativeField(31, NativePacket.FIELD_TYPE_UTF8, data = it.encodeToByteArray())) }
        characteristicUuid?.let { add(NativeField(32, NativePacket.FIELD_TYPE_UTF8, data = it.encodeToByteArray())) }
        if (kind == CoreEffectKind.BluetoothStartScan) {
            add(NativeField(2, NativePacket.FIELD_TYPE_BOOL, unsigned = if (allowDuplicates) 1 else 0))
        }
    }
    return CoreEffect.fromPacket(
        NativePacket(
            kind = kind.wireValue,
            operation = operation,
            requestIdBits = 1,
            cancellationHighBits = 2,
            cancellationLowBits = 3,
            fieldIds = fields.map(NativeField::id).toIntArray(),
            fieldTypes = fields.map(NativeField::type).toIntArray(),
            unsignedValues = fields.map(NativeField::unsigned).toLongArray(),
            signedValues = LongArray(fields.size),
            dataValues = fields.map(NativeField::data).toTypedArray(),
        ),
    )
}

private data class NativeField(val id: Int, val type: Int, val unsigned: Long = 0, val data: ByteArray? = null)
private fun List<dev.bota.sdk.internal.core.CoreField>.text(id: Int): String? =
    filterIsInstance<dev.bota.sdk.internal.core.CoreField.Text>().firstOrNull { it.id == id }?.value

private val Service = UUID.fromString("b07a0002-0000-1000-8000-00805f9b34fb")
private val Characteristic = UUID.fromString("b07a0002-0001-1000-8000-00805f9b34fb")
