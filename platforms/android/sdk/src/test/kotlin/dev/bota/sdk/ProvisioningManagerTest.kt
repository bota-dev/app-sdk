package dev.bota.sdk

import dev.bota.sdk.internal.DeviceConnectionRegistry
import dev.bota.sdk.internal.DeviceOperationCoordinator
import dev.bota.sdk.internal.DeviceRuntime
import dev.bota.sdk.internal.bluetooth.ProtocolIdentifiers
import dev.bota.sdk.internal.core.CoreCapabilities
import dev.bota.sdk.internal.core.CoreCommand
import dev.bota.sdk.internal.core.CoreField
import dev.bota.sdk.internal.core.CoreNotification
import dev.bota.sdk.internal.core.CoreNotificationKind
import dev.bota.sdk.internal.core.CoreWorkflowRunner
import dev.bota.sdk.internal.core.toNativePacket
import dev.bota.sdk.internal.host.PersistedFactoryResetResult
import dev.bota.sdk.model.ConnectedDevice
import dev.bota.sdk.model.ConnectionState
import dev.bota.sdk.model.DeviceConnectionSettings
import dev.bota.sdk.model.DeviceType
import dev.bota.sdk.model.DeprovisionResult
import dev.bota.sdk.model.FactoryResetGrantRequest
import dev.bota.sdk.model.ProvisioningMaterial
import dev.bota.sdk.model.ProvisioningMaterialRequest
import dev.bota.sdk.model.ProvisioningFailure
import java.util.UUID
import java.util.Base64
import kotlinx.coroutines.channels.SendChannel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProvisioningManagerTest {
    @Test
    fun deviceControlReadsProvisioningIdentityAndWritesTypedPayloads() = runTest {
        val fixture = SecureRuntimeFixture()
        val controls = DeviceControlManager()
        fixture.connect()
        controls.attach(fixture.runtime)

        fixture.readValue = byteArrayOf(2)
        assertTrue(controls.isProvisioned(fixture.device))

        fixture.readValue = ByteArray(64) { 0xab.toByte() }
        assertEquals("ab".repeat(64), controls.readPublicKey(fixture.device))

        fixture.readValue = ByteArray(16) { 0xcd.toByte() }
        assertEquals("cd".repeat(16), controls.readAuthNonce(fixture.device))

        controls.setApiEndpoint(DeviceApiEnvironment.Gamma, fixture.device)
        controls.deliverBackendPublicKey(ByteArray(32) { 0xef.toByte() }, fixture.device)
        controls.writeGrant(Base64.getEncoder().encodeToString(byteArrayOf(1, 2, 3)), fixture.device)
        controls.syncTime(
            epochMilliseconds = 1_725_000_000_321,
            timezoneOffsetMinutes = -420,
            device = fixture.device,
        )

        assertEquals(
            listOf(
                BotaSecureUUIDs.PairingState,
                BotaSecureUUIDs.DevicePublicKey,
                BotaSecureUUIDs.AuthNonce,
            ),
            fixture.reads.map { it.characteristic },
        )
        assertEquals(
            listOf(
                BotaSecureUUIDs.ApiEndpoint,
                BotaSecureUUIDs.BackendPublicKey,
                BotaSecureUUIDs.DeviceCommand,
                BotaSecureUUIDs.TimeSync,
            ),
            fixture.writes.map { it.characteristic },
        )
        assertArrayEquals(byteArrayOf(2), fixture.writes[0].value)
        assertArrayEquals(ByteArray(32) { 0xef.toByte() }, fixture.writes[1].value)
        assertArrayEquals(byteArrayOf(1, 2, 3), fixture.writes[2].value)
        assertArrayEquals(
            byteArrayOf(0x40, 0x69, 0xd1.toByte(), 0x66, 0x41, 0x01, 0x5c, 0xfe.toByte()),
            fixture.writes[3].value,
        )
        controls.detach()
    }

    @Test
    fun deviceCertificateUsesFrozenProvisioningChunkFraming() = runTest {
        val fixture = SecureRuntimeFixture(
            device = secureAndroidDevice(mtu = 20),
        )
        val controls = DeviceControlManager()
        fixture.connect()
        controls.attach(fixture.runtime)

        val payload = "certificate\nprivate-key\n".encodeToByteArray()
        controls.deliverCertificate(" certificate ", " private-key ", fixture.device)

        assertEquals(
            listOf(BotaSecureUUIDs.DeviceCertificate, BotaSecureUUIDs.DeviceCertificate),
            fixture.writes.map { it.characteristic },
        )
        assertArrayEquals(byteArrayOf(0, 2) + payload.take(13), fixture.writes[0].value)
        assertArrayEquals(byteArrayOf(1, 2) + payload.drop(13), fixture.writes[1].value)
        controls.detach()
    }

    @Test
    fun provisionRegistersOneOpaqueMaterialIdAndAlwaysUnregistersIt() = runTest {
        val fixture = SecureRuntimeFixture()
        val manager = ProvisioningManager()
        fixture.connect()
        manager.attach(fixture.runtime)
        var request: ProvisioningMaterialRequest? = null

        manager.provision(fixture.device) {
            request = it
            ProvisioningMaterial(byteArrayOf(1), byteArrayOf(2), mtu = 185u)
        }

        val command = fixture.runner.commands.single()
        val materialId = command.text(12)
        assertNotNull(materialId)
        assertEquals(materialId, fixture.provisioningProviders.keys.single())
        val provider = fixture.provisioningProviders.getValue(materialId!!)
        provider(
            ProvisioningMaterialRequest(
                fixture.device.serialNumber,
                byteArrayOf(3),
                byteArrayOf(4),
            ),
        )
        assertEquals(fixture.device.serialNumber, request?.serialNumber)
        assertEquals(listOf(materialId), fixture.unregisteredMaterial)
        manager.detach()
    }

    @Test
    fun noteConnectionSettingsAreNormalizedBeforeTheSharedEncoderWritesThem() = runTest {
        val fixture = SecureRuntimeFixture()
        val manager = ProvisioningManager()
        fixture.connect()
        manager.attach(fixture.runtime)
        val settings = DeviceConnectionSettings(
            enabledConnections = DeviceConnectionSettings.EnabledConnections(wifi = true, cellular = true),
            heartbeatEnabledConnections = DeviceConnectionSettings.EnabledConnections(wifi = true, cellular = true),
            uploadNetworkPreference = listOf(
                DeviceConnectionSettings.ConnectionType.Cellular,
                DeviceConnectionSettings.ConnectionType.Wifi,
                DeviceConnectionSettings.ConnectionType.Ble,
            ),
        )

        manager.writeConnectionSettings(settings, fixture.device)

        val encoded = fixture.encodedSettings.single()
        assertFalse(encoded.first.enabledConnections.cellular)
        assertFalse(encoded.first.heartbeatEnabledConnections.cellular)
        assertEquals(
            listOf(DeviceConnectionSettings.ConnectionType.Wifi, DeviceConnectionSettings.ConnectionType.Ble),
            encoded.first.uploadNetworkPreference,
        )
        assertEquals(DeviceType.BotaNote, encoded.second)
        assertEquals(BotaSecureUUIDs.DeviceSettings, fixture.writes.single().characteristic)
        manager.detach()
    }

    @Test
    fun readConnectionSettingsUsesTheSharedDecoder() = runTest {
        val fixture = SecureRuntimeFixture()
        fixture.readValue = byteArrayOf(0x02, 0x03)
        fixture.parsedSettings = DeviceConnectionSettings(
            enabledConnections = DeviceConnectionSettings.EnabledConnections(true, true),
            heartbeatEnabledConnections = DeviceConnectionSettings.EnabledConnections(true, false),
            uploadNetworkPreference = listOf(
                DeviceConnectionSettings.ConnectionType.Wifi,
                DeviceConnectionSettings.ConnectionType.Ble,
                DeviceConnectionSettings.ConnectionType.Cellular,
            ),
            powerManagement = DeviceConnectionSettings.PowerManagement(0, -1),
            streamingEnabled = false,
        )
        val manager = ProvisioningManager()
        fixture.connect()
        manager.attach(fixture.runtime)

        val settings = manager.readConnectionSettings(fixture.device)

        assertEquals(DeviceConnectionSettings.EnabledConnections(true, true), settings.enabledConnections)
        assertEquals(DeviceConnectionSettings.EnabledConnections(true, false), settings.heartbeatEnabledConnections)
        assertEquals(
            listOf(
                DeviceConnectionSettings.ConnectionType.Wifi,
                DeviceConnectionSettings.ConnectionType.Ble,
                DeviceConnectionSettings.ConnectionType.Cellular,
            ),
            settings.uploadNetworkPreference,
        )
        assertEquals(DeviceConnectionSettings.PowerManagement(0, -1), settings.powerManagement)
        assertFalse(settings.streamingEnabled)
        assertEquals(BotaSecureUUIDs.DeviceSettings, fixture.reads.single().characteristic)
        assertArrayEquals(fixture.readValue, fixture.decodedSettingsBytes.single())
        manager.detach()
    }

    @Test
    fun deprovisionWritesGrantThenSubscribesBeforeRemoveCommand() = runTest {
        val fixture = SecureRuntimeFixture()
        val manager = ProvisioningManager()
        fixture.connect()
        manager.attach(fixture.runtime)
        fixture.notifications[BotaSecureUUIDs.ProvisioningResult] = listOf(byteArrayOf(0))

        val result = manager.deprovision(
            fixture.device,
            Base64.getEncoder().encodeToString(byteArrayOf(1, 2, 3)),
        )

        assertEquals(DeprovisionResult(true), result)
        assertEquals(
            listOf("write:1,2,3", "subscribe", "write:5", "unsubscribe"),
            fixture.deprovisionActions,
        )
        assertArrayEquals(byteArrayOf(1, 2, 3), fixture.writes[0].value)
        assertArrayEquals(byteArrayOf(5), fixture.writes[1].value)
        assertEquals(listOf(1u.toUByte()), fixture.encodedDeviceCommands)
        assertEquals(
            listOf(BotaSecureUUIDs.DeviceCommand, BotaSecureUUIDs.DeviceCommand),
            fixture.writes.map { it.characteristic },
        )
        assertTrue(fixture.runner.commands.isEmpty())
        manager.detach()
    }

    @Test
    fun deprovisionReturnsFirmwareRejectionWithoutThrowing() = runTest {
        val fixture = SecureRuntimeFixture()
        val manager = ProvisioningManager()
        fixture.connect()
        manager.attach(fixture.runtime)
        val grant = Base64.getEncoder().encodeToString(byteArrayOf(4, 5, 6))
        for ((status, failure) in listOf(
            1 to ProvisioningFailure.InvalidToken, 5 to ProvisioningFailure.DeviceBusy,
            6 to ProvisioningFailure.Unknown, 7 to ProvisioningFailure.Unknown,
        )) {
            fixture.notifications[BotaSecureUUIDs.ProvisioningResult] = listOf(byteArrayOf(status.toByte()))
            assertEquals(DeprovisionResult(false, failure), manager.deprovision(fixture.device, grant))
        }
        for (packet in listOf(byteArrayOf(), byteArrayOf(0, 0), byteArrayOf(5, 0))) {
            fixture.notifications[BotaSecureUUIDs.ProvisioningResult] = listOf(packet)
            val failure = runCatching { manager.deprovision(fixture.device, grant) }.exceptionOrNull()
            assertEquals(BotaErrorCode.InvalidInput, (failure as? BotaSDKError.Core)?.code)
        }
        manager.detach()
    }

    @Test
    fun provisioningRegistrationFailureReleasesFacadeOwnership() = runTest {
        val fixture = SecureRuntimeFixture()
        val manager = ProvisioningManager()
        fixture.connect()
        manager.attach(fixture.runtime)
        fixture.failProvisioningRegistration = true

        val error = runCatching {
            manager.provision(fixture.device) {
                ProvisioningMaterial(byteArrayOf(1), byteArrayOf(2), mtu = 185u)
            }
        }.exceptionOrNull()
        fixture.failProvisioningRegistration = false
        manager.writeConnectionSettings(
            DeviceConnectionSettings(
                enabledConnections = DeviceConnectionSettings.EnabledConnections(wifi = true, cellular = false),
                uploadNetworkPreference = listOf(DeviceConnectionSettings.ConnectionType.Wifi),
            ),
            fixture.device,
        )

        assertEquals("registration failed", error?.message)
        assertEquals(1, fixture.unregisteredMaterial.size)
        assertEquals(1, fixture.writes.size)
        manager.detach()
    }
}

private fun secureAndroidDevice(mtu: Int = 185): ConnectedDevice = ConnectedDevice(
    id = "peripheral-1",
    serialNumber = "EVFXXW67KP",
    deviceType = DeviceType.BotaNote,
    firmwareVersion = "1.0.17",
    isProvisioned = true,
    connectionState = ConnectionState.Connected,
    mtu = mtu,
)

internal class SecureRuntimeFixture(
    val runner: SecureWorkflowRunner = SecureWorkflowRunner(),
    pendingReset: PersistedFactoryResetResult? = null,
    val device: ConnectedDevice = secureAndroidDevice(),
) {
    data class Write(val peripheralId: String, val service: UUID, val characteristic: UUID, val value: ByteArray)
    data class Read(val peripheralId: String, val service: UUID, val characteristic: UUID)

    val connection = DeviceConnectionRegistry()
    val operations = DeviceOperationCoordinator()
    val writes = mutableListOf<Write>()
    val reads = mutableListOf<Read>()
    val notifications = mutableMapOf<UUID, List<ByteArray>>()
    val deprovisionActions = mutableListOf<String>()
    val decodedSettingsBytes = mutableListOf<ByteArray>()
    var readValue = byteArrayOf()
    var parsedSettings = DeviceConnectionSettings(
        enabledConnections = DeviceConnectionSettings.EnabledConnections(true, false),
        uploadNetworkPreference = listOf(DeviceConnectionSettings.ConnectionType.Wifi),
    )
    val encodedSettings = mutableListOf<Pair<DeviceConnectionSettings, DeviceType>>()
    val encodedDeviceCommands = mutableListOf<UByte>()
    val provisioningProviders = mutableMapOf<String, suspend (ProvisioningMaterialRequest) -> ProvisioningMaterial>()
    val resetProviders = mutableMapOf<String, suspend (String, ByteArray) -> ByteArray>()
    val resetResultPersisters =
        mutableMapOf<String, suspend (PersistedFactoryResetResult) -> Unit>()
    var onResetResultPersisterRegistered:
        (suspend (String, suspend (PersistedFactoryResetResult) -> Unit) -> Unit)? = null
    val unregisteredMaterial = mutableListOf<String>()
    val resetGenerations = mutableMapOf<String, ULong>()
    val registeredGenerations = mutableListOf<Pair<String, ULong>>()
    val unregisteredGenerations = mutableListOf<String>()
    var failProvisioningRegistration = false
    var failResetRegistration = false
    var pendingReset: PersistedFactoryResetResult? = pendingReset
    val runtime = DeviceRuntime(
        engine = runner,
        capabilities = CoreCapabilities.Bluetooth + CoreCapabilities.Timer +
            CoreCapabilities.Persistence + CoreCapabilities.HostMaterial,
        authorize = {},
        disconnect = {},
        readStatus = { error("unused") },
        statusUpdates = { error("unused") },
        stopStatusUpdates = {},
        decodeStatus = { error("unused") },
        closeResources = {},
        connection = connection,
        operations = operations,
        directWrite = { peripheralId, service, characteristic, value ->
            writes += Write(peripheralId, service, characteristic, value.copyOf())
            if (characteristic == BotaSecureUUIDs.DeviceCommand) {
                deprovisionActions += "write:${value.joinToString(",") { it.toUByte().toString() }}"
            }
        },
        directRead = { peripheralId, service, characteristic ->
            reads += Read(peripheralId, service, characteristic)
            readValue.copyOf()
        },
        directSubscribe = { _, _, characteristic ->
            deprovisionActions += "subscribe"
            flow { notifications[characteristic].orEmpty().forEach { emit(it.copyOf()) } }
        },
        directUnsubscribe = { _, _, _ -> deprovisionActions += "unsubscribe" },
        parseConnectionSettings = {
            decodedSettingsBytes += it.copyOf()
            parsedSettings
        },
        serializeConnectionSettings = { settings, model ->
            val normalized = settings.normalized(model)
            encodedSettings += normalized to model
            byteArrayOf(0x33)
        },
        encodeDeviceCommand = {
            encodedDeviceCommands += it
            byteArrayOf(5)
        },
        createProvisioningChunks = { data, mtu ->
            val capacity = mtu - 7
            val chunks = data.toList().chunked(capacity)
            chunks.mapIndexed { index, chunk ->
                byteArrayOf(index.toByte(), chunks.size.toByte()) + chunk
            }
        },
        createTimeSyncData = { epochMilliseconds, timezoneOffsetMinutes ->
            java.nio.ByteBuffer.allocate(8)
                .order(java.nio.ByteOrder.LITTLE_ENDIAN)
                .putInt((epochMilliseconds / 1_000u).toInt())
                .putShort((epochMilliseconds % 1_000u).toShort())
                .putShort(timezoneOffsetMinutes)
                .array()
        },
        registerProvisioning = { id, provider ->
            if (failProvisioningRegistration) error("registration failed")
            provisioningProviders[id] = provider
        },
        registerFactoryReset = { id, provider ->
            if (failResetRegistration) error("reset registration failed")
            resetProviders[id] = provider
        },
        unregisterMaterial = { id -> unregisteredMaterial += id },
        registerFactoryResetGeneration = { commandId, generation ->
            resetGenerations[commandId] = generation
            registeredGenerations += commandId to generation
        },
        unregisterFactoryResetGeneration = { commandId ->
            resetGenerations.remove(commandId)
            unregisteredGenerations += commandId
        },
        registerFactoryResetResultPersister = { commandId, persister ->
            resetResultPersisters[commandId] = persister
            onResetResultPersisterRegistered?.invoke(commandId, persister)
        },
        unregisterFactoryResetResultPersister = { commandId ->
            resetResultPersisters.remove(commandId)
        },
        loadPendingFactoryReset = { this.pendingReset },
    )

    suspend fun connect() {
        connection.set(device)
    }
}

internal class SecureWorkflowRunner(
    private val keepOpen: Boolean = false,
) : CoreWorkflowRunner {
    val commands = mutableListOf<CoreCommand>()
    val cancelledIds = mutableListOf<UUID>()
    private val channels = mutableMapOf<UUID, SendChannel<CoreNotification>>()

    override fun run(command: CoreCommand, capabilities: CoreCapabilities): Flow<CoreNotification> = callbackFlow {
        commands += command
        if (keepOpen) {
            channels[command.cancellationId] = channel
        } else {
            trySend(secureNotification(CoreNotificationKind.Completed, command.operation()))
            close()
        }
        awaitClose { channels.remove(command.cancellationId) }
    }

    override suspend fun cancel(cancellationId: UUID) {
        cancelledIds += cancellationId
        val operation = commands.firstOrNull { it.cancellationId == cancellationId }?.operation() ?: 12
        channels.remove(cancellationId)?.let { channel ->
            channel.trySend(secureNotification(CoreNotificationKind.Cancelled, operation))
            channel.close()
        }
    }

    override fun close() = Unit
}

internal object BotaSecureUUIDs {
    val ControlService: UUID = UUID.fromString("b07a0002-0000-1000-8000-00805f9b34fb")
    val TimeSync: UUID = UUID.fromString("b07a0002-0004-1000-8000-00805f9b34fb")
    val DeviceCommand: UUID = UUID.fromString("b07a0002-0005-1000-8000-00805f9b34fb")
    val ProvisioningService: UUID = UUID.fromString("b07a0003-0000-1000-8000-00805f9b34fb")
    val ProvisioningResult: UUID = UUID.fromString(ProtocolIdentifiers.CHAR_PROVISIONING_RESULT)
    val PairingState: UUID = UUID.fromString("b07a0003-0001-1000-8000-00805f9b34fb")
    val ApiEndpoint: UUID = UUID.fromString("b07a0003-0003-1000-8000-00805f9b34fb")
    val DeviceSettings: UUID = UUID.fromString("b07a0003-0006-1000-8000-00805f9b34fb")
    val DevicePublicKey: UUID = UUID.fromString("b07a0005-0001-1000-8000-00805f9b34fb")
    val AuthNonce: UUID = UUID.fromString("b07a0005-0002-1000-8000-00805f9b34fb")
    val BackendPublicKey: UUID = UUID.fromString("b07a0005-0003-1000-8000-00805f9b34fb")
    val DeviceCertificate: UUID = UUID.fromString("b07a0005-0004-1000-8000-00805f9b34fb")
}

private fun secureNotification(kind: CoreNotificationKind, operation: Int): CoreNotification = CoreNotification(
    kind,
    emptyList<CoreField>().toNativePacket(kind.wireValue, operation = operation),
)

private fun CoreCommand.operation(): Int = when (kind) {
    0x0104 -> 7
    else -> 12
}

private fun CoreCommand.text(id: Int): String? = (fields.firstOrNull { it.id == id } as? CoreField.Text)?.value
