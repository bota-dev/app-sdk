package dev.bota.sdk

import dev.bota.sdk.internal.core.CoreField
import dev.bota.sdk.internal.core.CoreNotificationKind
import dev.bota.sdk.model.RecordingTransferProgress
import dev.bota.sdk.model.StreamingUploadDestination
import dev.bota.sdk.model.StreamingUploadMethod
import dev.bota.sdk.model.StreamingRecordingEvent
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RecordingManagerTest {
    @Test
    fun protectedDeviceRequiresProviderBeforeListAndKnownIdEvenAfterCapabilityLoss() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner())
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        fixture.recordingChallenge = ByteArray(17) { 1 }
        assertEquals(true, runCatching { manager.listPendingRecordings(fixture.device) }.isFailure)
        fixture.recordingChallenge = null
        assertEquals(true, runCatching { manager.confirmRecording(fixture.device, fixture.recording.uuid) }.isFailure)
        assertEquals(emptyList<String>(), fixture.actions)
        manager.detach()
    }

    @Test
    fun offlineHandoverNeverUsesALegacyRouteOrAMarkedSourceAndRequiresScopedRecovery() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner())
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        var calls = 0
        val offline = LocalWiFiHandover("capture", { true }, { calls++; error("grant") },
            { _, _, _, _, _ -> calls++; error("backend") })
        for (marked in listOf(true, false)) {
            val source = EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4096u, ByteArray(32), markersRequired = marked)
            val operation = UUID.randomUUID()
            assertTrue(runCatching { manager.syncLocalWiFiHandoverV2(
                fixture.device, source, operation, 2, offline,
            ) { calls++; error("provider") } }.isFailure)
            assertTrue(runCatching { manager.confirmLocalWiFiDelivery(
                fixture.device, source, operation, 2, offline,
            ) { calls++; error("provider") } }.isFailure)
        }
        assertTrue(runCatching { manager.resumeLocalWiFiDelivery(offline, true) }.isFailure)
        assertEquals(0, calls)
        assertTrue(fixture.runner.commands.isEmpty())
        manager.detach()
    }

    @Test
    fun unsupportedLocalRouteFailsBeforeSelectingMaterialAndCannotDowngrade() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner())
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        var callbacks = 0
        for (marked in listOf(false, true)) {
            val entry = EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32), markersRequired = marked)
            val result = runCatching {
                manager.syncLocalWiFiRecordingV2(fixture.device, entry, UUID.randomUUID(), 2,
                    { callbacks++; error("unexpected grant") }) { callbacks++; error("unexpected provider") }
            }
            assertEquals(BotaErrorCode.UnsupportedCapability, (result.exceptionOrNull() as BotaSDKError.Core).code)
        }
        assertEquals(0, callbacks)
        assertTrue(fixture.runner.commands.isEmpty())
        manager.detach()
    }

    @Test
    fun catalogDeviceRejectionRetainsStableProtocolStatus() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner())
        fixture.encryptedV2CatalogFailure = dev.bota.sdk.internal.host.EncryptedUploadV2HostException(
            17u, false, 9u, "device rejected catalog",
        )
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val error = runCatching { manager.listEncryptedUploadV2Recordings(fixture.device) }.exceptionOrNull() as BotaSDKError.Core
        assertEquals(BotaErrorCode.ProtocolRejected, error.code)
        assertEquals(9.toUShort(), error.protocolStatus)
        manager.detach()
    }

    @Test
    fun mixedCatalogReadsLegacyFirstAndSuppressesOnlyFourByteAliases() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner())
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val v2 = EncryptedUploadV2Recording("00112233-4455-6677-8899-aabbccddeeff", 4u, 4_096u, ByteArray(32))
        fixture.encryptedV2Catalog = listOf(v2)
        val unrelated = fixture.recording.copy(uuid = "aabbccdd-0000-0000-0000-000000000000")
        fixture.recordingList = listOf(fixture.recording.copy(uuid = "00112233000000000000000000000000"), unrelated)
        assertEquals(listOf(PendingRecording.EncryptedV2(v2), PendingRecording.Legacy(unrelated)),
            manager.listPendingRecordings(fixture.device))
        assertTrue(fixture.actions.indexOf("write") < fixture.actions.indexOf("v2-list"))
        manager.detach()
    }

    @Test
    fun mixedCatalogRejectsAliasCollisionsAndCapabilityFailures() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner())
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        fixture.encryptedV2Catalog = listOf(
            EncryptedUploadV2Recording("00112233-4455-6677-8899-aabbccddeeff", 4u, 4_096u, ByteArray(32)),
            EncryptedUploadV2Recording("00112233-9999-6677-8899-aabbccddeeff", 5u, 4_096u, ByteArray(32)),
        )
        assertTrue(runCatching { manager.listPendingRecordings(fixture.device) }.exceptionOrNull() is BotaSDKError)
        fixture.actions.clear()
        fixture.encryptedV2CapabilityGate = { error("GATT failed") }
        assertTrue(runCatching { manager.listPendingRecordings(fixture.device) }.isFailure)
        assertTrue(fixture.actions.isEmpty())
        fixture.encryptedV2CapabilityGate = null
        fixture.encryptedV2AdmissionFailure = IllegalStateException("malformed capability")
        assertTrue(runCatching { manager.listPendingRecordings(fixture.device) }.isFailure)
        assertTrue(fixture.actions.isEmpty())
        manager.detach()
    }

    @Test
    fun absentV2CapabilityReturnsLegacyButExplicitListRejects() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner())
        fixture.encryptedV2CapabilityPresent = false
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        assertEquals(listOf(PendingRecording.Legacy(fixture.recording)), manager.listPendingRecordings(fixture.device))
        assertLegacyCatalogCharacteristics(fixture)
        assertTrue("v2-list" !in fixture.actions)
        manager.detach()
    }

    @Test
    fun authNonceReaderRejectsLateProviderCalls() = runTest {
        val runner = ManagerWorkflowRunner(responses = { listOf(completedNotification(operation = 8)) })
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        var read: (suspend () -> ByteArray)? = null
        manager.syncEncryptedRecordingV2(fixture.device,
            EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32))) { context ->
            read = context.readAuthNonce
            assertTrue(context.readAuthNonce().contentEquals(ByteArray(16) { 9 }))
            encryptedMaterial(AtomicInteger())
        }
        assertTrue(runCatching { read!!() }.isFailure)
        manager.detach()
    }

    @Test
    fun connectionReplacementDuringNonceReadCannotStartWorkflow() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner())
        fixture.encryptedV2NonceRead = { fixture.encryptedV2Generation++; ByteArray(16) }
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val error = runCatching {
            manager.syncEncryptedRecordingV2(fixture.device,
                EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32))) { context ->
                assertTrue(runCatching { context.readAuthNonce() }.isFailure)
                encryptedMaterial(AtomicInteger())
            }
        }.exceptionOrNull()
        assertTrue(error is BotaSDKError)
        assertTrue(fixture.runner.commands.isEmpty())
        manager.detach()
    }

    @Test
    fun staleV2CancellationCannotCancelDifferentOperation() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner(), holdRecordingList = true)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val listing = async { manager.listRecordings(fixture.device) }
        withTimeout(5_000) { while ("write" !in fixture.actions) delay(1) }
        manager.cancelEncryptedRecordingV2(UUID.randomUUID())
        assertTrue(listing.isActive)
        assertTrue(fixture.runner.cancelledIds.isEmpty())
        manager.cancelCurrentOperation()
        runCatching { listing.await() }
        manager.detach()
    }

    @Test
    fun encryptedV2MissingContextFailsBeforeStartingCore() = runTest {
        val runner = ManagerWorkflowRunner(responses = { listOf(completedNotification(operation = 8)) })
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val cancelled = AtomicInteger()

        val error = runCatching {
            manager.syncEncryptedRecordingV2(
                fixture.device,
                EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32)),
            ) { encryptedMaterial(cancelled, withContext = false) }
        }.exceptionOrNull()

        assertTrue(error is BotaSDKError)
        assertTrue(runner.commands.isEmpty())
        assertEquals(1, cancelled.get())
        manager.detach()
    }

    @Test
    fun encryptedV2SelectsFromFreshCapabilitiesBeforeStartingAndNeverFallsBack() = runTest {
        val runner = ManagerWorkflowRunner(responses = { listOf(completedNotification(operation = 8)) })
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val calls = mutableListOf<String>()
        fixture.encryptedV2Calls = calls
        val cancelled = AtomicInteger()
        val material = encryptedMaterial(cancelled)

        manager.syncEncryptedRecordingV2(
            fixture.device,
            EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32)),
        ) { context ->
            calls += "provider"
            assertEquals(157u.toUShort(), context.capability.capabilities.maximumDataPayloadBytes)
            material
        }

        assertEquals(listOf("capability", "checkpoint", "maximum-write", "provider", "register", "terminate-Completed"), calls)
        assertEquals(0x010c, runner.commands.single().kind)
        assertEquals(0, cancelled.get())

        val providerFailure = runCatching {
            manager.syncEncryptedRecordingV2(
                fixture.device,
                EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32)),
            ) { throw IllegalStateException("selection failed") }
        }.exceptionOrNull()
        assertTrue(providerFailure is BotaSDKError)
        assertEquals(1, runner.commands.size)
        manager.detach()
    }

    @Test
    fun encryptedV2CancellationDuringLateProviderCleanupNeverStartsCore() = runTest {
        val runner = ManagerWorkflowRunner()
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val cancelled = AtomicInteger()
        val operation = async {
            manager.syncEncryptedRecordingV2(
                fixture.device,
                EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32)),
            ) {
                entered.complete(Unit)
                withContext(NonCancellable) { release.await() }
                encryptedMaterial(cancelled)
            }
        }
        entered.await()

        operation.cancel()
        release.complete(Unit)
        runCatching { operation.await() }

        assertTrue(runner.commands.isEmpty())
        assertEquals(1, cancelled.get())
        manager.detach()
    }

    @Test
    fun encryptedV2DetachCancelsTheAtomicallyRegisteredStartupTask() = runTest {
        val runner = ManagerWorkflowRunner()
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        fixture.encryptedV2CapabilityGate = {
            entered.complete(Unit)
            withContext(NonCancellable) { release.await() }
        }
        val operation = async {
            runCatching {
                manager.syncEncryptedRecordingV2(
                    fixture.device,
                    EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32)),
                ) { encryptedMaterial(AtomicInteger()) }
            }
        }
        entered.await()

        manager.detach()
        release.complete(Unit)
        val error = runCatching { operation.await() }.exceptionOrNull()

        assertTrue(error is CancellationException)
        assertTrue(runner.commands.isEmpty())
    }

    @Test
    fun encryptedV2CleanupFailureIsSuppressedBehindTheProtocolFailure() = runTest {
        val runner = ManagerWorkflowRunner(
            responses = {
                listOf(
                    managerNotification(
                        CoreNotificationKind.Failed,
                        operation = 8,
                        fields = listOf(
                            CoreField.Unsigned(47, 18u),
                            CoreField.BooleanValue(48, false),
                            CoreField.Text(50, "ciphertext digest mismatch"),
                        ),
                    ),
                )
            },
        )
        val fixture = ManagerRuntimeFixture(runner)
        fixture.encryptedV2TerminateFailure = IllegalStateException("cleanup callback failed")
        val manager = RecordingManager()
        manager.attach(fixture.runtime)

        val error = runCatching {
            manager.syncEncryptedRecordingV2(
                fixture.device,
                EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32)),
            ) { encryptedMaterial(AtomicInteger()) }
        }.exceptionOrNull() as BotaSDKError.Core

        assertEquals(BotaErrorCode.IntegrityFailed, error.code)
        assertEquals("ciphertext digest mismatch", error.detail)
        assertTrue(error.suppressed.any { it.message == "cleanup callback failed" })
        fixture.encryptedV2TerminateFailure = null
        manager.detach()
    }

    @Test
    fun encryptedV2CancelDuringConfirmationSettlesExactCompletionBeforeTaskCancellation() = runTest {
        val runner = ManagerWorkflowRunner(keepOpen = { it.kind == 0x010c }).also {
            it.cancellationSettlement = completedNotification(operation = 8)
        }
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val calls = mutableListOf<String>()
        fixture.encryptedV2Calls = calls
        val operation = async {
            manager.syncEncryptedRecordingV2(
                fixture.device,
                EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32)),
            ) { encryptedMaterial(AtomicInteger()) }
        }
        withTimeout(1_000) { while (runner.commands.isEmpty()) delay(1) }

        manager.cancelCurrentOperation()
        operation.await()

        assertEquals(runner.commands.single().cancellationId, runner.cancelledIds.single())
        assertTrue(calls.contains("terminate-Completed"))
        assertTrue("terminate-Cancelled" !in calls)
        manager.detach()
    }

    @Test
    fun encryptedV2CancelDuringUncertainConfirmationSurfacesCode19AndRetainsMaterial() = runTest {
        val runner = ManagerWorkflowRunner(keepOpen = { it.kind == 0x010c }).also {
            it.cancellationSettlement = managerNotification(
                CoreNotificationKind.Failed,
                operation = 8,
                fields = listOf(
                    CoreField.Unsigned(47, 19u),
                    CoreField.BooleanValue(48, false),
                    CoreField.Text(50, "CONFIRM outcome is uncertain"),
                ),
            )
        }
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val calls = mutableListOf<String>()
        fixture.encryptedV2Calls = calls
        val operation = async {
            runCatching {
                manager.syncEncryptedRecordingV2(
                    fixture.device,
                    EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32)),
                ) { encryptedMaterial(AtomicInteger()) }
            }.exceptionOrNull()
        }
        withTimeout(1_000) { while (runner.commands.isEmpty()) delay(1) }

        val cancellationFailure = runCatching { manager.cancelCurrentOperation() }.exceptionOrNull()
        val operationFailure = operation.await()

        assertTrue(cancellationFailure is BotaSDKError.Core)
        assertEquals(BotaErrorCode.UploadOwnershipUnknown, (cancellationFailure as BotaSDKError.Core).code)
        assertTrue(operationFailure is BotaSDKError.Core)
        assertEquals(BotaErrorCode.UploadOwnershipUnknown, (operationFailure as BotaSDKError.Core).code)
        assertTrue(calls.none { it == "terminate-Cancelled" || it == "terminate-Failed" })
        manager.detach()
    }

    @Test
    fun encryptedV2CoroutineCancellationAfterConfirmationAttemptDoesNotRollbackExactSuccess() = runTest {
        val runner = ManagerWorkflowRunner(
            failure = { if (it.kind == 0x010c) CancellationException("caller cancelled") else null },
        ).also {
            it.cancellationSettlement = completedNotification(operation = 8)
        }
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val calls = mutableListOf<String>()
        fixture.encryptedV2Calls = calls

        manager.syncEncryptedRecordingV2(
            fixture.device,
            EncryptedUploadV2Recording(fixture.recording.uuid, 4u, 4_096u, ByteArray(32)),
        ) { encryptedMaterial(AtomicInteger()) }

        assertTrue(calls.none { it == "terminate-Cancelled" || it == "terminate-Failed" })
        manager.detach()
    }

    @Test
    fun listSubscribesBeforeWriteAndUsesTheSharedDecoder() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner())
        val manager = RecordingManager()
        manager.attach(fixture.runtime)

        val recordings = manager.listRecordings(fixture.device)

        assertEquals(listOf(fixture.recording), recordings)
        assertEquals(listOf("subscribe", "collect", "encode-List", "write", "unsubscribe"), fixture.actions)
        assertLegacyCatalogCharacteristics(fixture)
        manager.detach()
    }

    private fun assertLegacyCatalogCharacteristics(fixture: ManagerRuntimeFixture) {
        val service = UUID.fromString("b07a0004-0000-1000-8000-00805f9b34fb")
        val list = UUID.fromString("b07a0004-0002-1000-8000-00805f9b34fb")
        val control = UUID.fromString("b07a0004-0004-1000-8000-00805f9b34fb")
        assertEquals(listOf(service to list), fixture.subscribedCharacteristics)
        assertEquals(listOf(service to control), fixture.writtenCharacteristics)
        assertEquals(listOf(service to list), fixture.unsubscribedCharacteristics)
    }

    @Test
    fun syncMapsProgressAndReturnsOnlyTheNativePath() = runTest {
        val runner = ManagerWorkflowRunner(
            responses = {
                listOf(
                    progressNotification(2_048u, 4_096u),
                    managerNotification(
                        CoreNotificationKind.Completed,
                        operation = 8,
                        fields = listOf(
                            CoreField.BooleanValue(90, true),
                            CoreField.Bytes(123, ByteArray(32) { 0x5a }),
                        ),
                    ),
                )
            },
        )
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)

        val events = manager.syncRecording(
            fixture.device,
            fixture.recording,
            sinkId = "sink-1",
            confirmOnCompletion = false,
        ).toList()

        assertEquals(RecordingSyncEvent.Progress(RecordingTransferProgress(2_048u, 4_096u)), events[0])
        assertEquals(RecordingSyncEvent.Completed(fixture.sinkPaths.getValue("sink-1")), events[1])
        assertEquals(
            RecordingTransferMetadata(true, "5a".repeat(32)),
            manager.transferMetadata("sink-1"),
        )
        assertNull(manager.transferMetadata("sink-1"))
        assertTrue(runner.commands.single().fields.contains(CoreField.BooleanValue(124, false)))
        assertEquals(listOf("sink-1"), fixture.removedSinks)
        manager.detach()
    }

    @Test
    fun confirmRecordingWritesDeleteOnlyAfterTheCallerRequestsIt() = runTest {
        val fixture = ManagerRuntimeFixture(ManagerWorkflowRunner())
        val manager = RecordingManager()
        manager.attach(fixture.runtime)

        manager.confirmRecording(fixture.device, fixture.recording.uuid)

        assertEquals(listOf("encode-Confirm", "write"), fixture.actions)
        manager.detach()
    }

    @Test
    fun uploadOwnershipMapsOnlyPreservedOrFallbackIdentifiers() = runTest {
        val runner = ManagerWorkflowRunner(
            responses = {
                listOf(
                    managerNotification(
                        CoreNotificationKind.BleFallbackReady,
                        operation = 9,
                        fields = listOf(
                            CoreField.Text(13, "recording-1"),
                            CoreField.Text(16, "upload-1"),
                            CoreField.Text(17, "destination-1"),
                        ),
                    ),
                    completedNotification(operation = 9),
                )
            },
        )
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)

        val events = manager.observeUploadOwnership(
            fixture.device,
            recordingUuid = "recording-1",
            uploadId = "upload-1",
            destinationId = "destination-1",
        ).toList()

        assertEquals(
            listOf(
                UploadOwnershipEvent.Result(
                    UploadOwnershipResult.BluetoothFallback("recording-1", "upload-1", "destination-1"),
                ),
            ),
            events,
        )
        manager.detach()
    }

    @Test
    fun streamingRegistersNativeSinkAndMapsLifecycleNotifications() = runTest {
        val runner = ManagerWorkflowRunner(
            responses = {
                listOf(
                    managerNotification(
                        CoreNotificationKind.StreamingPaused,
                        operation = 8,
                        fields = listOf(CoreField.Unsigned(36, 512u)),
                    ),
                    managerNotification(CoreNotificationKind.StreamingResumed, operation = 8),
                    managerNotification(
                        CoreNotificationKind.StreamingCompleted,
                        operation = 8,
                        fields = listOf(
                            CoreField.Unsigned(15, 1_024u),
                            CoreField.Unsigned(126, 2u),
                            CoreField.BooleanValue(90, true),
                        ),
                    ),
                )
            },
        )
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val sinkId = UUID.randomUUID().toString()

        val events = manager.streamRecording(
            fixture.device,
            recordingUuid = fixture.recording.uuid,
            sinkId = sinkId,
            chunkSizeBytes = 512,
            flushIntervalMilliseconds = 1_000u,
            destinationProvider = {
                StreamingUploadDestination(
                    "https://example.test/chunk",
                    StreamingUploadMethod.Put,
                    "audio/ogg",
                )
            },
            finalize = {},
        ).toList()

        assertEquals(
            listOf(
                StreamingRecordingEvent.Paused(512u),
                StreamingRecordingEvent.Resumed,
                StreamingRecordingEvent.Completed(1_024u, 2u, true),
            ),
            events,
        )
        assertEquals(listOf(sinkId), fixture.streamingSinks)
        assertEquals(listOf(sinkId), fixture.removedStreamingSinks)
        assertEquals(0x010b, runner.commands.single().kind)
        manager.detach()
    }

    @Test
    fun collectorCancellationCancelsTheExactTransferAndReleasesTheSink() = runTest {
        val runner = ManagerWorkflowRunner(keepOpen = { it.kind == 0x0105 })
        val fixture = ManagerRuntimeFixture(runner)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val collecting = async {
            manager.syncRecording(fixture.device, fixture.recording, sinkId = "sink-1").toList()
        }
        withTimeout(1_000) {
            while (runner.commands.isEmpty()) delay(1)
        }

        collecting.cancel()
        runCatching { collecting.await() }
        withTimeout(1_000) {
            while (runner.cancelledIds.isEmpty()) delay(1)
        }

        assertEquals(runner.commands.single().cancellationId, runner.cancelledIds.single())
        assertEquals(listOf("sink-1"), fixture.removedSinks)
        assertTrue(fixture.sinkPaths.keys.none { it != "sink-1" })
        manager.detach()
    }

    @Test
    fun activeTransferBlocksOtherManagersThroughTheFacadeCoordinator() = runTest {
        val runner = ManagerWorkflowRunner(keepOpen = { it.kind == 0x0105 })
        val fixture = ManagerRuntimeFixture(runner)
        val recordings = RecordingManager()
        val ota = OTAManager()
        recordings.attach(fixture.runtime)
        ota.attach(fixture.runtime)
        val transfer = async {
            recordings.syncRecording(fixture.device, fixture.recording, sinkId = "sink-1").toList()
        }
        withTimeout(1_000) {
            while (runner.commands.isEmpty()) delay(1)
        }

        val error = runCatching {
            ota.updateFirmware(
                fixture.device,
                FirmwareImage(
                    version = "1.0.18",
                    sizeBytes = 1u,
                    crc32 = 1u,
                    downloadId = 77u,
                    request = Request.Builder().url("https://example.test/firmware.bin").build(),
                ),
            ).toList()
        }.exceptionOrNull() as BotaSDKError.Core

        assertEquals(BotaErrorCode.OperationInProgress, error.code)
        assertTrue(fixture.firmwarePaths.isEmpty())
        transfer.cancel()
        runCatching { transfer.await() }
        recordings.detach()
        ota.detach()
    }

    @Test
    fun cancellingListStopsItsOwnedNotificationCollector() = runTest {
        val runner = ManagerWorkflowRunner()
        val fixture = ManagerRuntimeFixture(runner, holdRecordingList = true)
        val manager = RecordingManager()
        manager.attach(fixture.runtime)
        val listing = async { manager.listRecordings(fixture.device) }
        withTimeout(1_000) {
            while ("write" !in fixture.actions) delay(1)
        }

        manager.cancelCurrentOperation()
        val error = runCatching { listing.await() }.exceptionOrNull()

        assertTrue(error is CancellationException)
        assertEquals(1, runner.cancelledIds.size)
        assertEquals("unsubscribe", fixture.actions.last())
        manager.detach()
    }

    private fun encryptedMaterial(cancelled: AtomicInteger, withContext: Boolean = true) = EncryptedUploadV2Material(
        materialId = "material-1",
        recordingId = "recording-1",
        uploadSessionId = UUID.fromString("00112233-4455-6677-8899-aabbccddeeff"),
        ownerRevision = 2u,
        policy = EncryptedUploadV2SecurityPolicy.V2Required,
        authorization = ByteArray(408),
        stagingRequest = { Request.Builder().url("https://example.test/upload").put(byteArrayOf().toRequestBody()).build() },
        submitManifest = { _, _ -> },
        finalize = {},
        completionReceipt = { ByteArray(336) },
        cancel = { cancelled.incrementAndGet() },
        uploadContext = if (withContext) ({ EncryptedUploadV2ContextExchange(ByteArray(196)) { ByteArray(264) } }) else null,
    )
}
