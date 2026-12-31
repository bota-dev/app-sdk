import BotaDeviceSDKC
import Foundation
import Testing

@testable import BotaAppSDK

private struct UnusedHost: PersistenceHost, NetworkHost, MaterialHost, RecordingSinkHost, FirmwareBlobHost {
    func execute(_ effect: CoreEffect) async -> AsyncThrowingStream<CoreHostEventPayload, Error> {
        Issue.record("Unexpected non-Bluetooth host effect")
        return AsyncThrowingStream { $0.finish() }
    }
}

private actor AdmissionProbe {
    var identity: String? = "first-link"
    var events: [String] = []
    var proof = Data([1, 1, 16, 0])
    var replaceOn: String?
    var blocked = false
    var missingSecurityCharacteristic = false
    let reading = AsyncStream<Void>.makeStream()

    func setProof(_ value: Data) { proof = value }
    func setIdentity(_ value: String?) { identity = value }
    func replaceDuringRead(_ step: String) { replaceOn = step }
    func blockRead() { blocked = true }
    func omitSecurity() { missingSecurityCharacteristic = true }
    func disconnected() { events.append("disconnect") }

    func read(_ service: String, _ characteristic: String) async throws -> Data {
        switch (service, characteristic) {
        case (BotaBluetoothUUIDs.authService, ProtocolIdentifiers.CHAR_LINK_SECURITY):
            events.append("security")
            if missingSecurityCharacteristic { throw CentralDriverError.characteristicNotFound(characteristic) }
            if blocked {
                reading.continuation.finish()
                do { try await Task.sleep(nanoseconds: 5_000_000_000) }
                catch { events.append("cancelled"); throw error }
            }
            if replaceOn == "security" { identity = "replacement" }
            return proof
        case (BotaBluetoothUUIDs.deviceInformationService, BotaBluetoothUUIDs.firmwareRevision):
            events.append("firmware")
            if replaceOn == "firmware" { identity = "replacement" }
            return Data("1.0.46".utf8)
        default:
            throw CentralDriverError.bluetoothUnavailable
        }
    }
}

struct BLELinkAdmissionTests {
    private let first = DiscoveredDevice(id: "first", rssi: -30)

    private func makeRuntime(
        _ probe: AdmissionProbe,
        missReconnectTarget: Bool = false,
        cleanup: @escaping @Sendable () async -> Void = {},
        delay: @escaping @Sendable (UInt64) async throws -> Void = {
            try await Task.sleep(nanoseconds: $0 * 1_000_000)
        }
    ) -> DeviceRuntime {
        let runner = SecureWorkflowRunner { command in
            let operation = command.kind == UInt32(BOTA_DEVICE_SDK_V1_COMMAND_RECONNECT)
                ? UInt32(BOTA_DEVICE_SDK_V1_OPERATION_RECONNECT)
                : UInt32(BOTA_DEVICE_SDK_V1_OPERATION_CONNECT)
            if missReconnectTarget, operation == UInt32(BOTA_DEVICE_SDK_V1_OPERATION_RECONNECT) {
                // The scan ended before the core selected a peripheral to disconnect.
                return [secureNotification(UInt32(BOTA_DEVICE_SDK_V1_NOTIFICATION_FAILED), operation: operation)]
            }
            return [
                secureNotification(
                    UInt32(BOTA_DEVICE_SDK_V1_NOTIFICATION_CONNECTION_ESTABLISHED),
                    operation: operation,
                    fields: [
                        .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_SERIAL_NUMBER), value: "SERIAL-1"),
                        .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_PERIPHERAL_ID), value: "first"),
                        .signed(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_RSSI), value: -30),
                        .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_CONNECTION_MODE), value: 1),
                    ]
                ),
                secureNotification(UInt32(BOTA_DEVICE_SDK_V1_NOTIFICATION_COMPLETED), operation: operation),
            ]
        }
        return DeviceRuntime(
            engine: runner,
            capabilities: [.bluetooth, .timer],
            connectionMtu: { _ in 185 },
            disconnect: { _ in
                await probe.disconnected()
                await cleanup()
            },
            connectionIdentity: { _ in await probe.identity },
            directRead: { _, service, characteristic in try await probe.read(service, characteristic) },
            delay: delay
        )
    }

    @Test func verifiesEveryConnectionBeforeFirmwareRead() async throws {
        let probe = AdmissionProbe()
        let manager = DeviceManager()
        await manager.attach(makeRuntime(probe))
        _ = try await manager.connect(device: first)
        await probe.setIdentity("second-link")
        let device = try await manager.reconnect(serialNumber: "SERIAL-1")
        #expect(device.firmwareVersion == "1.0.46")
        #expect(await probe.events == ["security", "firmware", "security", "firmware"])
        #expect(await manager.nextClientReport(deviceID: first.id) != nil)
    }

    @Test(arguments: [Data(), Data([1, 0, 16, 0]), Data([1, 1, 7, 0])])
    func rejectsInvalidProofBeforePublishing(proof: Data) async throws {
        let probe = AdmissionProbe()
        await probe.setProof(proof)
        let manager = DeviceManager()
        let runtime = makeRuntime(probe)
        await manager.attach(runtime)
        await #expect(throws: BotaSDKError.self) {
            _ = try await manager.connect(serialNumber: "SERIAL-1", device: first)
        }
        #expect(await probe.events == ["security", "disconnect"])
        #expect(await runtime.connection.current == nil)
        #expect(await manager.nextClientReport(deviceID: first.id) == nil)
    }

    @Test(arguments: ["security", "firmware"])
    func proofCannotBeTransferredToReplacementLink(step: String) async throws {
        let probe = AdmissionProbe()
        await probe.replaceDuringRead(step)
        let manager = DeviceManager()
        let runtime = makeRuntime(probe)
        await manager.attach(runtime)
        await #expect(throws: BotaSDKError.self) {
            _ = try await manager.reconnect(serialNumber: "SERIAL-1")
        }
        let expected = step == "security" ? ["security"] : ["security", "firmware"]
        #expect(await probe.events == expected)
        #expect(await runtime.connection.current == nil)
    }

    @Test func missingTransportCannotPublishConnection() async throws {
        let probe = AdmissionProbe()
        await probe.setIdentity(nil)
        let manager = DeviceManager()
        let runtime = makeRuntime(probe)
        await manager.attach(runtime)
        await #expect(throws: BotaSDKError.self) {
            _ = try await manager.connect(device: first)
        }
        #expect(await probe.events.isEmpty)
        #expect(await runtime.connection.current == nil)
    }

    @Test func failedReconnectScanReleasesPreviousManualSelection() async throws {
        let probe = AdmissionProbe()
        let manager = DeviceManager()
        let radio = RadioArbiter()
        let runtime = makeRuntime(probe, missReconnectTarget: true, cleanup: {
            await radio.release(peripheralID: "first")
        })
        await manager.attach(runtime)
        _ = await radio.acquire(peripheralID: first.id, priority: .manualSelection)
        _ = try await manager.connect(device: first)
        await #expect(throws: BotaSDKError.self) {
            _ = try await manager.reconnect(serialNumber: "SERIAL-2")
        }
        #expect(await runtime.connection.current == nil)
        #expect(await probe.events == ["security", "firmware", "disconnect"])
        _ = await radio.acquire(peripheralID: "second", priority: .manualSelection)
        #expect(await radio.owner?.peripheralID == "second")
    }

    @Test func failedReconnectScanDoesNotDisconnectReplacement() async throws {
        let probe = AdmissionProbe()
        let manager = DeviceManager()
        await manager.attach(makeRuntime(probe, missReconnectTarget: true))
        _ = try await manager.connect(device: first)
        await probe.setIdentity("replacement")
        await #expect(throws: BotaSDKError.self) {
            _ = try await manager.reconnect(serialNumber: "SERIAL-2")
        }
        #expect(await probe.events == ["security", "firmware"])
    }

    @Test(arguments: [false, true])
    func staleCleanupReleasesRadioOnlyAfterPhysicalLoss(replaced: Bool) async throws {
        let driver = FakeCentralDriver()
        let radio = RadioArbiter()
        let host = CoreBluetoothHost(driver: driver, radioArbiter: radio)
        _ = await radio.acquire(peripheralID: first.id, priority: .manualSelection)
        await driver.setConnectionID(replaced ? "replacement" : nil)
        try? await host.disconnect(peripheralID: first.id, ifCurrent: "first-link")
        #expect(await driver.disconnectCount == 0)
        #expect(await radio.owner?.peripheralID == (replaced ? first.id : nil))
    }

    @Test func failureOnReconnectDropsPreviousSession() async throws {
        let probe = AdmissionProbe()
        let manager = DeviceManager()
        let runtime = makeRuntime(probe)
        await manager.attach(runtime)
        _ = try await manager.connect(device: first)
        await probe.setProof(Data([1, 0, 16, 0]))
        do {
            _ = try await manager.reconnect(serialNumber: "SERIAL-1")
            Issue.record("An insecure reconnect was accepted")
        } catch let error as BotaSDKError {
            #expect(error.operation == .reconnect)
            #expect(error.code == .protocolRejected)
        }
        #expect(await runtime.connection.current == nil)
        #expect(await manager.nextClientReport(deviceID: first.id) == nil)
        #expect(await probe.events == ["security", "firmware", "security", "disconnect"])
    }

    @Test func missingCharacteristicDoesNotFallBackToAnInsecureConnection() async throws {
        let probe = AdmissionProbe()
        await probe.omitSecurity()
        let manager = DeviceManager()
        let runtime = makeRuntime(probe)
        await manager.attach(runtime)
        do {
            _ = try await manager.connect(device: first)
            Issue.record("A device without LINK_SECURITY was accepted")
        } catch let error as BotaSDKError {
            #expect(error.code == .unsupportedCapability)
            #expect(!error.retryable)
        }
        #expect(await probe.events == ["security", "disconnect"])
        #expect(await runtime.connection.current == nil)
    }

    @Test(.timeLimit(.minutes(1))) func blockedProtectedReadTimesOutAndDisconnects() async throws {
        let probe = AdmissionProbe()
        await probe.blockRead()
        let manager = DeviceManager()
        let runtime = makeRuntime(probe, delay: { milliseconds in
            #expect(milliseconds == 60_000)
            for await _ in probe.reading.stream {}
        })
        await manager.attach(runtime)
        do {
            _ = try await manager.connect(device: first)
            Issue.record("Connection succeeded without a timely proof")
        } catch let error as BotaSDKError {
            #expect(error.code == .timeout)
        }
        #expect(await probe.events == ["security", "cancelled", "disconnect"])
        #expect(await runtime.connection.current == nil)
    }

    @Test(.timeLimit(.minutes(1))) func cancellingAPairingPromptStopsTheReadAndRetainsOwnershipUntilCleanup() async throws {
        let probe = AdmissionProbe()
        await probe.blockRead()
        let manager = DeviceManager()
        let disconnecting = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        let runtime = makeRuntime(probe, cleanup: {
            disconnecting.continuation.finish()
            for await _ in release.stream {}
        })
        await manager.attach(runtime)
        let task = Task { try await manager.connect(device: first) }
        for await _ in probe.reading.stream {}
        try await manager.cancelCurrentOperation()
        for await _ in disconnecting.stream {}
        let replacement = UUID()
        await #expect(throws: BotaSDKError.self) {
            try await runtime.operations.begin(replacement, operation: .connect)
        }
        release.continuation.finish()
        await #expect(throws: CancellationError.self) { _ = try await task.value }
        #expect(await probe.events == ["security", "cancelled", "disconnect"])
        #expect(await runtime.connection.current == nil)
        try await runtime.operations.begin(replacement, operation: .connect)
        await runtime.operations.end(replacement)
    }

    private func readEffect(
        _ characteristic: String,
        operation: UInt32 = UInt32(BOTA_DEVICE_SDK_V1_OPERATION_UPDATE_FIRMWARE)
    ) -> CoreEffect {
        CoreEffect.bluetoothRead(CorePacket(
            kind: UInt32(BOTA_DEVICE_SDK_V1_HOST_EFFECT_BLE_READ),
            operation: operation,
            requestID: 1, cancellationHigh: 1, cancellationLow: 2,
            fields: [
                .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_PERIPHERAL_ID), value: "first"),
                .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_SERVICE_UUID), value: BotaBluetoothUUIDs.deviceInformationService),
                .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_CHARACTERISTIC_UUID), value: characteristic),
            ]
        ))
    }

    private func otaRead(_ host: CoreBluetoothHost, _ characteristic: String) async throws {
        for try await _ in await host.execute(readEffect(characteristic)) {}
    }

    private func versionFailureCode(_ host: CoreBluetoothHost) async throws -> Int64 {
        let unused = UnusedHost()
        let executor = HostEffectExecutor(
            bluetooth: host, persistence: unused, network: unused,
            material: unused, recordingSink: unused, firmwareBlob: unused
        )
        let events = await executor.execute(readEffect(BotaBluetoothUUIDs.firmwareRevision))
        var iterator = events.makeAsyncIterator()
        let event = try #require(try await iterator.next())
        #expect(event.kind == UInt32(BOTA_DEVICE_SDK_V1_HOST_EVENT_BLE_FAILED))
        for case let .signed(field, code) in event.fields where field == UInt32(BOTA_DEVICE_SDK_V1_FIELD_PLATFORM_CODE) {
            return code
        }
        throw CentralDriverError.bluetoothUnavailable
    }

    @Test func otaRecoveryProvesLinkAfterSerialBeforeFirmware() async throws {
        let driver = FakeCentralDriver()
        let host = CoreBluetoothHost(driver: driver)
        let initial = readEffect(ProtocolIdentifiers.CHAR_SERIAL_NUMBER, operation: UInt32(BOTA_DEVICE_SDK_V1_OPERATION_CONNECT))
        for try await _ in await host.execute(initial) {}
        await driver.setConnectionID("ota-reconnect")
        let reconnect = CoreEffect.bluetoothConnect(CorePacket(
            kind: UInt32(BOTA_DEVICE_SDK_V1_HOST_EFFECT_BLE_CONNECT),
            operation: UInt32(BOTA_DEVICE_SDK_V1_OPERATION_UPDATE_FIRMWARE),
            requestID: 1, cancellationHigh: 1, cancellationLow: 2,
            fields: [.text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_PERIPHERAL_ID), value: "first")]
        ))
        for try await _ in await host.execute(reconnect) {}
        try await otaRead(host, ProtocolIdentifiers.CHAR_SERIAL_NUMBER)
        try await otaRead(host, BotaBluetoothUUIDs.firmwareRevision)
        try await otaRead(host, BotaBluetoothUUIDs.firmwareRevision)
        await driver.setConnectionID("replacement")
        #expect(try await versionFailureCode(host) != -5306)
        #expect(await driver.readCharacteristics == [
            ProtocolIdentifiers.CHAR_SERIAL_NUMBER,
            ProtocolIdentifiers.CHAR_SERIAL_NUMBER,
            ProtocolIdentifiers.CHAR_LINK_SECURITY,
            BotaBluetoothUUIDs.firmwareRevision,
            BotaBluetoothUUIDs.firmwareRevision,
        ])
    }

    @Test func versionPollingOnOriginalLinkSkipsAdditionalSecurityReads() async throws {
        let driver = FakeCentralDriver()
        let host = CoreBluetoothHost(driver: driver)
        let initial = readEffect(ProtocolIdentifiers.CHAR_SERIAL_NUMBER, operation: UInt32(BOTA_DEVICE_SDK_V1_OPERATION_CONNECT))
        for try await _ in await host.execute(initial) {}
        try await otaRead(host, BotaBluetoothUUIDs.firmwareRevision)
        try await otaRead(host, ProtocolIdentifiers.CHAR_SERIAL_NUMBER)
        try await otaRead(host, BotaBluetoothUUIDs.firmwareRevision)
        #expect(await driver.readCharacteristics == [
            ProtocolIdentifiers.CHAR_SERIAL_NUMBER, BotaBluetoothUUIDs.firmwareRevision,
            ProtocolIdentifiers.CHAR_SERIAL_NUMBER, BotaBluetoothUUIDs.firmwareRevision,
        ])
    }

    @Test func otaRecoveryCannotUseAnotherLinksSerial() async throws {
        let driver = FakeCentralDriver()
        let host = CoreBluetoothHost(driver: driver)
        try await otaRead(host, ProtocolIdentifiers.CHAR_SERIAL_NUMBER)
        await driver.setConnectionID("replacement")
        #expect(try await versionFailureCode(host) != -5306)
        #expect(await driver.readCharacteristics == [ProtocolIdentifiers.CHAR_SERIAL_NUMBER])
        #expect(await driver.disconnectCount == 0)
    }

    @Test func otaRecoveryDisconnectsOnInvalidProof() async throws {
        let driver = FakeCentralDriver()
        await driver.setSecurityProof(Data([1, 0, 16, 0]))
        let host = CoreBluetoothHost(driver: driver)
        try await otaRead(host, ProtocolIdentifiers.CHAR_SERIAL_NUMBER)
        #expect(try await versionFailureCode(host) == -5306)
        #expect(await driver.readCharacteristics == [
            ProtocolIdentifiers.CHAR_SERIAL_NUMBER, ProtocolIdentifiers.CHAR_LINK_SECURITY,
        ])
        #expect(await driver.disconnectCount == 1)
    }

    @Test(arguments: [ProtocolIdentifiers.CHAR_LINK_SECURITY, BotaBluetoothUUIDs.firmwareRevision])
    func otaTransportFailuresRetainReconnectBehavior(characteristic: String) async throws {
        let driver = FakeCentralDriver()
        let host = CoreBluetoothHost(driver: driver)
        try await otaRead(host, ProtocolIdentifiers.CHAR_SERIAL_NUMBER)
        await driver.failRead(characteristic, error: .disconnected("first"))
        #expect(try await versionFailureCode(host) != -5306)
    }

    @Test func failedOtaAdmissionDoesNotDisconnectAReplacementQueuedAheadOfCleanup() async throws {
        let driver = FakeCentralDriver()
        await driver.setSecurityProof(Data())
        await driver.replaceBeforeDisconnect("replacement")
        let host = CoreBluetoothHost(driver: driver)
        try await otaRead(host, ProtocolIdentifiers.CHAR_SERIAL_NUMBER)
        _ = try await versionFailureCode(host)
        #expect(await driver.disconnectCount == 0)
    }
}
