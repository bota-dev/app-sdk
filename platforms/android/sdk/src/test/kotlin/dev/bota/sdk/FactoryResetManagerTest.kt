package dev.bota.sdk

import dev.bota.sdk.internal.core.CoreModelMapper
import dev.bota.sdk.internal.host.PersistedFactoryResetResult
import dev.bota.sdk.model.DeviceConnectionSettings
import dev.bota.sdk.model.FactoryResetCompletion
import dev.bota.sdk.model.FactoryResetPersistenceResult
import kotlinx.coroutines.async
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FactoryResetManagerTest {
    @Test
    fun factoryResetStatusSurvivesTheNativeDecoderAndJniBridge() {
        CoreModelMapper().use { mapper ->
            for (status in listOf(1, 5, 6, 7)) {
                for (size in 1..4) {
                    val bytes = ByteArray(size).also { it[0] = status.toByte() }
                    val failure = runCatching { mapper.parseFactoryResetResult(bytes) }.exceptionOrNull() as BotaSDKError.Core
                    assertEquals(if (status == 5) BotaErrorCode.DeviceBusy else BotaErrorCode.ProtocolRejected, failure.code)
                    assertEquals(BotaOperation.FactoryReset, failure.operation)
                    assertEquals(status.toUShort(), failure.protocolStatus)
                    assertEquals(false, failure.retryable)
                }
            }
            for (bytes in listOf(byteArrayOf(), byteArrayOf(0), byteArrayOf(0, 1), byteArrayOf(0, 1, 2, 3))) {
                val failure = runCatching { mapper.parseFactoryResetResult(bytes) }.exceptionOrNull() as BotaSDKError.Core
                assertEquals(BotaErrorCode.ProtocolRejected, failure.code)
                assertNull(failure.protocolStatus)
            }
            assertEquals(0x1234u.toUShort(), mapper.parseFactoryResetResult(byteArrayOf(0, 0x34, 0x12)).deletedRecordingCount)
        }
    }

    @Test
    fun resetProviderRejectsDeprovisionAndStaleGenerationGrants() = runTest {
        for (grant in listOf(ByteArray(171), byteArrayOf(0, 0, 0, 8) + ByteArray(175))) {
            val fixture = SecureRuntimeFixture()
            val manager = FactoryResetManager()
            fixture.connect()
            manager.attach(fixture.runtime)
            manager.factoryReset(fixture.device, "reset-command-1", 9u) { grant }
            val provider = fixture.resetProviders.values.single()
            val error = runCatching { provider(fixture.device.serialNumber, ByteArray(16)) }.exceptionOrNull()
            assertTrue(error is IllegalArgumentException)
            assertTrue(error?.message?.contains("deprovision permission is insufficient") == true)
            manager.detach()
        }
    }

    @Test
    fun resetBindsOpaqueGrantToCommandAndBindingGeneration() = runTest {
        val fixture = SecureRuntimeFixture()
        val manager = FactoryResetManager()
        fixture.connect()
        manager.attach(fixture.runtime)

        val completion = manager.factoryReset(
            fixture.device,
            commandId = "reset-command-1",
            bindingGeneration = 9u,
        ) { request ->
            assertEquals("reset-command-1", request.commandId)
            assertEquals(9uL, request.bindingGeneration)
            byteArrayOf(0, 0, 0, 9) + ByteArray(175) { 0x44 }
        }

        val command = fixture.runner.commands.single()
        val grantId = command.textField(23)
        fixture.resetProviders.getValue(requireNotNull(grantId))(fixture.device.serialNumber, byteArrayOf(3))
        assertEquals("reset-command-1", command.textField(22))
        assertEquals(setOf(grantId), fixture.resetProviders.keys)
        assertEquals(listOf("reset-command-1" to 9uL), fixture.registeredGenerations)
        assertEquals(FactoryResetCompletion("reset-command-1", 9u), completion)
        assertEquals(listOf(grantId), fixture.unregisteredMaterial)
        assertEquals(listOf("reset-command-1"), fixture.unregisteredGenerations)
        manager.detach()
    }

    @Test
    fun resumeUsesOnlyTheExactDurableResultAndNoGrant() = runTest {
        val fixture = SecureRuntimeFixture(
            pendingReset = PersistedFactoryResetResult("reset-command-1", 0u, 7u, 9u),
        )
        val manager = FactoryResetManager()
        fixture.connect()
        manager.attach(fixture.runtime)

        val completion = manager.resumePendingFactoryReset(fixture.device, currentBindingGeneration = 9u)

        val command = fixture.runner.commands.single()
        assertEquals(0x010a, command.kind)
        assertEquals("reset-command-1", command.textField(22))
        assertNull(command.textField(23))
        assertEquals(FactoryResetCompletion("reset-command-1", 9u), completion)
        manager.detach()
    }

    @Test
    fun resumeAfterReinstallWaitsForFirmwareReplayWithoutGrantOrResetOpcode() = runTest {
        val fixture = SecureRuntimeFixture()
        val manager = FactoryResetManager()
        fixture.connect()
        manager.attach(fixture.runtime)

        val completion = manager.resumeUnjournaledFactoryReset(
            fixture.device,
            commandId = "reset-after-reinstall",
            bindingGeneration = 0u,
        ) {}

        val command = fixture.runner.commands.single()
        assertEquals(0x010a, command.kind)
        assertEquals("reset-after-reinstall", command.textField(22))
        assertNull(command.fields.firstOrNull { it.id == 24 })
        assertNull(command.fields.firstOrNull { it.id == 25 })
        assertNull(command.textField(23))
        assertEquals(FactoryResetCompletion("reset-after-reinstall", 0u), completion)
        manager.detach()
    }

    @Test
    fun persistenceCallbackIncludesExactCommandAndBindingGeneration() = runTest {
        val fixture = SecureRuntimeFixture()
        val manager = FactoryResetManager()
        fixture.connect()
        manager.attach(fixture.runtime)
        var persisted: FactoryResetPersistenceResult? = null
        fixture.onResetResultPersisterRegistered = { commandId, persister ->
            persister(PersistedFactoryResetResult(commandId, 0u, 7u, 9u))
        }

        manager.factoryReset(
            fixture.device,
            commandId = "reset-command-1",
            bindingGeneration = 9u,
            persistResult = { persisted = it },
        ) { byteArrayOf(1) }

        assertEquals("reset-command-1", persisted?.commandId)
        assertEquals(9uL, persisted?.bindingGeneration)
        assertEquals(7u.toUShort(), persisted?.localRecordingsDeleted)
        manager.detach()
    }

    @Test
    fun persistenceResultPreservesLegacyDataClassShapeAndRejectsMissingMetadata() {
        val result = FactoryResetPersistenceResult(7u)
        val (localRecordingsDeleted) = result
        val copied = result.copy(localRecordingsDeleted = 8u)

        assertEquals(7u.toUShort(), localRecordingsDeleted)
        assertEquals(FactoryResetPersistenceResult(8u), copied)
        assertTrue(runCatching { result.commandId }.exceptionOrNull() is IllegalStateException)
        assertTrue(runCatching { result.bindingGeneration }.exceptionOrNull() is IllegalStateException)
        assertTrue(runCatching { copied.commandId }.exceptionOrNull() is IllegalStateException)
        assertTrue(runCatching { copied.bindingGeneration }.exceptionOrNull() is IllegalStateException)
    }

    @Test
    fun staleBindingGenerationFailsBeforeRustStarts() = runTest {
        val fixture = SecureRuntimeFixture(
            pendingReset = PersistedFactoryResetResult("old-reset", 0u, 7u, 8u),
        )
        val manager = FactoryResetManager()
        fixture.connect()
        manager.attach(fixture.runtime)

        val error = runCatching {
            manager.resumePendingFactoryReset(fixture.device, currentBindingGeneration = 9u)
        }.exceptionOrNull() as BotaSDKError.Core

        assertEquals(BotaErrorCode.IdentityMismatch, error.code)
        assertTrue(fixture.runner.commands.isEmpty())
        manager.detach()
    }

    @Test
    fun cancellationUnregistersMaterialWithoutDeletingDurableResult() = runTest {
        val runner = SecureWorkflowRunner(keepOpen = true)
        val saved = PersistedFactoryResetResult("reset-command-1", 0u, 3u, 9u)
        val fixture = SecureRuntimeFixture(runner = runner, pendingReset = saved)
        val manager = FactoryResetManager()
        fixture.connect()
        manager.attach(fixture.runtime)
        val error = supervisorScope {
            val reset = async {
                manager.factoryReset(fixture.device, "reset-command-2", 10u) { byteArrayOf(1) }
            }
            withTimeout(1_000) {
                while (runner.commands.isEmpty()) yield()
            }
            manager.cancelCurrentOperation()
            runCatching { reset.await() }.exceptionOrNull() as BotaSDKError.Core
        }

        assertEquals(BotaErrorCode.Cancelled, error.code)
        assertEquals(1, fixture.unregisteredMaterial.size)
        assertEquals(saved, fixture.pendingReset)
        manager.detach()
    }

    @Test
    fun grantRegistrationFailureReleasesGenerationAndFacadeOwnership() = runTest {
        val fixture = SecureRuntimeFixture()
        val reset = FactoryResetManager()
        val provisioning = ProvisioningManager()
        fixture.connect()
        reset.attach(fixture.runtime)
        provisioning.attach(fixture.runtime)
        fixture.failResetRegistration = true

        val error = runCatching {
            reset.factoryReset(fixture.device, "reset-command-1", 9u) { byteArrayOf(1) }
        }.exceptionOrNull()
        fixture.failResetRegistration = false
        provisioning.writeConnectionSettings(
            DeviceConnectionSettings(
                enabledConnections = DeviceConnectionSettings.EnabledConnections(wifi = true, cellular = false),
                uploadNetworkPreference = listOf(DeviceConnectionSettings.ConnectionType.Wifi),
            ),
            fixture.device,
        )

        assertEquals("reset registration failed", error?.message)
        assertEquals(listOf("reset-command-1"), fixture.unregisteredGenerations)
        assertEquals(1, fixture.unregisteredMaterial.size)
        assertEquals(1, fixture.writes.size)
        reset.detach()
        provisioning.detach()
    }
}

private fun dev.bota.sdk.internal.core.CoreCommand.textField(id: Int): String? =
    (fields.firstOrNull { it.id == id } as? dev.bota.sdk.internal.core.CoreField.Text)?.value
