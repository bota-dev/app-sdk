@preconcurrency import CoreBluetooth
import BotaDeviceSDKC
import Foundation
import XCTest

@testable import BotaAppSDK

private actor PresenceTransport {
    var id: String? = "initial"
    func set(_ id: String?) { self.id = id }
}

final class DeviceManagerTests: XCTestCase {
    func testCancellationDuringPresenceLookupDoesNotPublishConnection() async throws {
        try await assertPresenceLookupInvalidation(detach: false)
    }

    func testDetachDuringPresenceLookupDoesNotRestoreConnection() async throws {
        try await assertPresenceLookupInvalidation(detach: true)
    }

    private func assertPresenceLookupInvalidation(detach: Bool) async throws {
        let entered = expectation(description: "connection identity lookup entered")
        // Failure cleanup rechecks the transport before disconnecting it.
        entered.assertForOverFulfill = false
        let release = AsyncStream<Void>.makeStream()
        let disconnects = DisconnectRecorder()
        let manager = DeviceManager()
        let configured = runtime(
            runner: FakeWorkflowRunner(responses: connectionResponse),
            disconnect: { await disconnects.record($0) },
            connectionIdentity: { _ in
                entered.fulfill()
                var iterator = release.stream.makeAsyncIterator()
                _ = await iterator.next()
                return "transport"
            }
        )
        await manager.attach(configured)
        let connection = Task {
            try await manager.connect(device: DiscoveredDevice(id: "first", rssi: -30))
        }
        await fulfillment(of: [entered], timeout: 5)
        if detach { await manager.detach() }
        else { try await manager.cancelCurrentOperation() }
        release.continuation.finish()
        do {
            _ = try await connection.value
            XCTFail("invalidated connection must not return success")
        } catch {}
        let registered = await configured.connection.current
        XCTAssertNil(registered, "late lookup must not restore the connection registry")
        let disconnected = await disconnects.values
        XCTAssertEqual(disconnected, ["first"])
        await manager.detach()
    }

    func testIdentityMismatchInvalidatesEarlierPresenceForTheSameHandle() async throws {
        let runner = FakeWorkflowRunner(responses: { command in
            if command.packet.fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_SERIAL_NUMBER)) == "SERIAL-1" {
                return connectionResponse(command)
            }
            return [notification(UInt32(BOTA_DEVICE_SDK_V1_NOTIFICATION_FAILED), fields: [
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_ERROR_CODE), value: 11),
                .bool(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_RETRYABLE), value: false),
            ])]
        })
        let manager = DeviceManager()
        await manager.attach(runtime(runner: runner))
        let selected = DiscoveredDevice(id: "first", rssi: -30)
        _ = try await manager.connect(serialNumber: "SERIAL-1", device: selected)
        let first = await manager.nextClientReport(deviceID: selected.id)
        XCTAssertNotNil(first)
        do {
            _ = try await manager.connect(serialNumber: "SERIAL-2", device: selected)
            XCTFail("expected identity rejection")
        } catch {}
        let rejected = await manager.nextClientReport(deviceID: selected.id)
        XCTAssertNil(rejected)
        await manager.detach()
    }

    func testPresenceUsesVerifiedConnectionAndStopsAfterTransportLoss() async throws {
        let runner = FakeWorkflowRunner(responses: connectionResponse)
        let transport = PresenceTransport()
        let client = BotaDeviceClient()
        let configured = runtime(runner: runner, connectionIdentity: { _ in await transport.id })
        try await client.configure(BotaConfiguration { configured })
        let initial = try await client.clientPresence.nextReport(deviceID: "first")
        XCTAssertNil(initial)
        _ = try await client.devices.connect(serialNumber: "SERIAL-1", device: .init(id: "first", rssi: -30))
        let first = try await client.clientPresence.nextReport(deviceID: "first")
        let second = try await client.clientPresence.nextReport(deviceID: "first")
        let wrong = try await client.clientPresence.nextReport(deviceID: "wrong")
        XCTAssertEqual(first?.sequence, 1)
        XCTAssertEqual(second?.sequence, 2)
        XCTAssertEqual(first?.sessionID, second?.sessionID)
        XCTAssertNil(wrong)
        await transport.set(nil)
        let lost = try await client.clientPresence.nextReport(deviceID: "first")
        XCTAssertNil(lost)
        await transport.set("replacement")
        let unverified = try await client.clientPresence.nextReport(deviceID: "first")
        XCTAssertNil(unverified)
        _ = try await client.devices.connect(serialNumber: "SERIAL-1", device: .init(id: "first", rssi: -30))
        let replacement = try await client.clientPresence.nextReport(deviceID: "first")
        XCTAssertNotEqual(first?.sessionID, replacement?.sessionID)
        XCTAssertEqual(replacement?.sequence, 1)
        await client.destroy()
        let destroyed = try await client.clientPresence.nextReport(deviceID: "first")
        XCTAssertNil(destroyed)
        let commands = await runner.commands
        XCTAssertEqual(commands.count, 2, "metadata must not create core/Bluetooth commands")
    }

    func testReconnectRefreshesFirmwareAndMtu() async throws {
        let manager = DeviceManager()
        await manager.attach(runtime(runner: FakeWorkflowRunner(responses: connectionResponse)))
        let connected = try await manager.reconnect(serialNumber: "SERIAL-1")
        XCTAssertEqual(connected.firmwareVersion, "1.0.17")
        XCTAssertEqual(connected.mtu, 185)
        await manager.detach()
    }

    func testMetadataFailureDisconnectsAndReleasesConnectionOperation() async throws {
        let manager = DeviceManager()
        let disconnects = DisconnectRecorder()
        await manager.attach(runtime(
            runner: FakeWorkflowRunner(responses: connectionResponse),
            disconnect: { await disconnects.record($0) },
            firmwareRead: { _ in throw CentralDriverError.bluetoothUnavailable }
        ))
        for _ in 0..<2 {
            do {
                _ = try await manager.connect(device: DiscoveredDevice(id: "first", rssi: -30))
                XCTFail("metadata failure must not publish a connected device")
            } catch {}
        }
        let values = await disconnects.values
        XCTAssertEqual(values, ["first", "first"])
        await manager.detach()
    }

    func testConnectionReadsFreshFirmwareFromDeviceInformation() async throws {
        let manager = DeviceManager()
        await manager.attach(runtime(runner: FakeWorkflowRunner(responses: connectionResponse)))
        let connected = try await manager.connect(
            serialNumber: "SERIAL-1",
            device: DiscoveredDevice(id: "first", firmwareVersion: "stale", rssi: -30)
        )
        XCTAssertEqual(connected.firmwareVersion, "1.0.17")
        XCTAssertEqual(connected.mtu, 185)
        await manager.detach()
    }

    func testDeniedBluetoothAuthorizationHasAStablePublicError() throws {
        XCTAssertThrowsError(try BotaConfiguration.validateBluetoothAuthorization(.denied)) { error in
            guard let error = error as? BotaSDKError else {
                return XCTFail("expected BotaSDKError")
            }
            XCTAssertEqual(error.code, .featureUnavailable)
            XCTAssertEqual(error.operation, .discover)
        }
    }

    func testClientConfiguresOnlyOnceAndDestroyReleasesObserversAndConnection() async throws {
        let runner = FakeWorkflowRunner(responses: connectionResponse)
        let factory = RuntimeFactoryRecorder(runtime: runtime(runner: runner))
        let client = BotaDeviceClient()
        let configuration = BotaConfiguration { await factory.make() }

        try await client.configure(configuration)
        try await client.configure(configuration)
        let updates = await client.devices.connectionUpdates()
        var iterator = updates.makeAsyncIterator()
        let initialUpdate = await iterator.next()
        XCTAssertNil(initialUpdate ?? nil)
        _ = try await client.devices.connect(
            serialNumber: "SERIAL-1",
            device: DiscoveredDevice(id: "first", rssi: -30)
        )
        let connectedUpdate = await iterator.next()
        XCTAssertEqual(connectedUpdate.flatMap { $0 }?.id, "first")

        await client.destroy()

        let terminalUpdate = await iterator.next()
        let makeCount = await factory.makeCount
        let disconnects = await factory.disconnects
        XCTAssertTrue(terminalUpdate == nil)
        XCTAssertEqual(makeCount, 1)
        XCTAssertEqual(disconnects, ["first"])
    }

    func testConfigurationIsRequiredAndCapabilitiesReportTheHostContract() async throws {
        let manager = DeviceManager()
        do {
            _ = try await manager.capabilities()
            XCTFail("configuration must be required")
        } catch let error as BotaSDKError {
            XCTAssertEqual(error.code, .featureUnavailable)
        }

        let runner = FakeWorkflowRunner()
        await manager.attach(runtime(runner: runner))
        let capabilities = try await manager.capabilities()

        XCTAssertTrue(capabilities.contains(.bluetooth))
        XCTAssertTrue(capabilities.contains(.persistence))
        XCTAssertTrue(capabilities.contains(.networkTransfer))
    }

    func testScanMapsCoreDiscoveryAndCancellationStopsTheWorkflow() async throws {
        let runner = FakeWorkflowRunner(responses: { command in
            guard command.kind == UInt32(BOTA_DEVICE_SDK_V1_COMMAND_DISCOVER_DEVICES) else { return [] }
            return [
                notification(
                    UInt32(BOTA_DEVICE_SDK_V1_NOTIFICATION_DEVICE_DISCOVERED),
                    fields: [
                        .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_PERIPHERAL_ID), value: "device-1"),
                        .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_NAME), value: "Bota Note"),
                        .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_ADVERTISED_ADDRESS), value: "aabbccddeeff"),
                        .signed(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_RSSI), value: -41),
                    ]
                ),
            ]
        }, keepOpen: true)
        let manager = DeviceManager()
        await manager.attach(runtime(runner: runner))
        let stream = try await manager.startScan(timeoutMilliseconds: 10_000)
        var iterator = stream.makeAsyncIterator()

        let device = try await iterator.next()
        XCTAssertEqual(device?.id, "device-1")
        XCTAssertEqual(device?.macAddress, "aabbccddeeff")

        try await manager.cancelCurrentOperation()
        let cancelled = await runner.cancelledIDs
        XCTAssertEqual(cancelled.count, 1)
    }

    func testManualConnectionCarriesSelectedIdentityAndReplacesThePreviousDevice() async throws {
        let runner = FakeWorkflowRunner(responses: connectionResponse)
        let disconnects = DisconnectRecorder()
        let manager = DeviceManager()
        await manager.attach(runtime(runner: runner) { id in await disconnects.record(id) })
        let first = DiscoveredDevice(id: "first", name: "Bota Pin", rssi: -30)
        let second = DiscoveredDevice(id: "second", name: "Bota Note", rssi: -20)

        _ = try await manager.connect(serialNumber: "SERIAL-1", device: first)
        let connected = try await manager.connect(serialNumber: "SERIAL-2", device: second)

        let commands = await runner.commands
        XCTAssertEqual(commands.count, 2)
        XCTAssertEqual(commands[0].packet.fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_SERIAL_NUMBER)), "SERIAL-1")
        XCTAssertEqual(commands[0].packet.fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_PERIPHERAL_ID)), "first")
        XCTAssertEqual(connected.id, "second")
        let disconnected = await disconnects.values
        XCTAssertEqual(disconnected, ["first"])
    }

    func testSelectedDeviceConnectionLearnsIdentityFromTheCore() async throws {
        let runner = FakeWorkflowRunner(responses: connectionResponse)
        let manager = DeviceManager()
        await manager.attach(runtime(runner: runner))
        let selected = DiscoveredDevice(id: "selected", name: "Bota Pin", rssi: -20)

        let connected = try await manager.connect(device: selected)

        let commands = await runner.commands
        let command = try XCTUnwrap(commands.first)
        XCTAssertNil(command.packet.fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_SERIAL_NUMBER)))
        XCTAssertEqual(
            command.packet.fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_PERIPHERAL_ID)),
            "selected"
        )
        XCTAssertEqual(connected.serialNumber, "SERIAL-1")
    }

    func testReconnectForwardsExactIdentityHints() async throws {
        let runner = FakeWorkflowRunner(responses: connectionResponse)
        let manager = DeviceManager()
        await manager.attach(runtime(runner: runner))
        let hint = DeviceReconnectHint(
            storedPeripheralID: "stored-id",
            advertisedAddress: "aabbccddeeff",
            storedName: "Bota Pin",
            scanTimeoutMilliseconds: 5_000,
            connectionTimeoutMilliseconds: 8_000
        )

        _ = try await manager.reconnect(serialNumber: "SERIAL-1", hint: hint)

        let commands = await runner.commands
        let command = try XCTUnwrap(commands.first)
        XCTAssertEqual(command.kind, UInt32(BOTA_DEVICE_SDK_V1_COMMAND_RECONNECT))
        XCTAssertEqual(
            command.packet.fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_STORED_PERIPHERAL_ID)),
            "stored-id"
        )
        XCTAssertEqual(
            command.packet.fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_ADVERTISED_ADDRESS)),
            "aabbccddeeff"
        )
    }

    func testStatusReadAndUpdatesUseTheConfiguredStatusHost() async throws {
        let expected = Self.status(batteryLevel: 73)
        let runner = FakeWorkflowRunner(responses: connectionResponse)
        let manager = DeviceManager()
        await manager.attach(runtime(runner: runner, status: expected))
        _ = try await manager.connect(
            serialNumber: "SERIAL-1",
            device: DiscoveredDevice(id: "first", rssi: -30)
        )

        let current = try await manager.readStatus()
        XCTAssertEqual(current, expected)
        let updates = try await manager.statusUpdates()
        var iterator = updates.makeAsyncIterator()
        let statusUpdate = try await iterator.next()
        let terminalStatus = try await iterator.next()
        XCTAssertEqual(statusUpdate, expected)
        XCTAssertNil(terminalStatus)
    }

    func testFailedNotificationBecomesStablePublicError() async throws {
        let runner = FakeWorkflowRunner(responses: { _ in [
            notification(
                UInt32(BOTA_DEVICE_SDK_V1_NOTIFICATION_FAILED),
                fields: [
                    .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_ERROR_CODE), value: 11),
                    .bool(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_RETRYABLE), value: false),
                    .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_ERROR_DETAIL), value: "serial mismatch"),
                ]
            ),
        ] })
        let manager = DeviceManager()
        await manager.attach(runtime(runner: runner))

        do {
            _ = try await manager.connect(
                serialNumber: "SERIAL-1",
                device: DiscoveredDevice(id: "wrong", rssi: -40)
            )
            XCTFail("the failed terminal notification should throw")
        } catch let error as BotaSDKError {
            XCTAssertEqual(error.code, .identityMismatch)
            XCTAssertEqual(error.operation, .connect)
            XCTAssertEqual(error.detail, "serial mismatch")
        }
    }

    private func runtime(
        runner: FakeWorkflowRunner,
        disconnect: @escaping @Sendable (String) async throws -> Void = { _ in },
        status: DeviceStatus? = nil,
        connectionIdentity: @escaping @Sendable (String) async -> String? = { _ in "connection" },
        firmwareRead: @escaping @Sendable (String) async throws -> Data = { _ in Data("1.0.17\0".utf8) }
    ) -> DeviceRuntime {
        DeviceRuntime(
            engine: runner,
            capabilities: [.bluetooth, .timer, .persistence, .networkTransfer],
            connectionMtu: { _ in 185 },
            disconnect: disconnect,
            connectionIdentity: connectionIdentity,
            readStatus: { _ in
                guard let status else { throw CentralDriverError.bluetoothUnavailable }
                return status
            },
            statusUpdates: { _ in
                AsyncThrowingStream { continuation in
                    if let status { continuation.yield(status) }
                    continuation.finish()
                }
            },
            stopStatusUpdates: { _ in },
            directRead: { id, service, characteristic in
                if characteristic == ProtocolIdentifiers.CHAR_LINK_SECURITY {
                    XCTAssertEqual(service, BotaBluetoothUUIDs.authService)
                    return Data([1, 1, 16, 0])
                }
                XCTAssertEqual(service, "180A")
                XCTAssertEqual(characteristic, "2A26")
                return try await firmwareRead(id)
            }
        )
    }

    private static func status(batteryLevel: Int) -> DeviceStatus {
        DeviceStatus(
            batteryLevel: batteryLevel,
            storageTotalMb: 100,
            storageUsedMb: 20,
            state: .known(.idle),
            pendingRecordings: 0,
            lastTimeSyncAt: nil,
            flags: .init(
                charging: false,
                lowBattery: false,
                storageFull: false,
                wifiConnected: false,
                lteConnected: false,
                syncActive: false
            ),
            timestamp: 0,
            lteStatus: .known(.off)
        )
    }
}

private actor FakeWorkflowRunner: CoreWorkflowRunning {
    typealias Responses = @Sendable (CoreCommand) -> [CoreNotification]

    private let responses: Responses
    private let keepOpen: Bool
    private(set) var commands: [CoreCommand] = []
    private(set) var cancelledIDs: [UUID] = []
    private var continuations: [UUID: AsyncThrowingStream<CoreNotification, Error>.Continuation] = [:]

    init(responses: @escaping Responses = { _ in [] }, keepOpen: Bool = false) {
        self.responses = responses
        self.keepOpen = keepOpen
    }

    func run(
        _ command: CoreCommand,
        capabilities: CoreCapabilities
    ) -> AsyncThrowingStream<CoreNotification, Error> {
        commands.append(command)
        let notifications = responses(command)
        return AsyncThrowingStream { continuation in
            notifications.forEach { continuation.yield($0) }
            if keepOpen {
                continuations[command.cancellationID] = continuation
            } else {
                continuation.finish()
            }
        }
    }

    func cancel(_ id: UUID) async throws {
        cancelledIDs.append(id)
        continuations.removeValue(forKey: id)?.finish()
    }
}

private actor DisconnectRecorder {
    private(set) var values: [String] = []
    func record(_ value: String) { values.append(value) }
}

private actor RuntimeFactoryRecorder {
    private let storedRuntime: DeviceRuntime
    private(set) var makeCount = 0
    private(set) var disconnects: [String] = []

    init(runtime: DeviceRuntime) {
        storedRuntime = DeviceRuntime(
            engine: runtime.engine,
            capabilities: runtime.capabilities,
            connectionMtu: runtime.connectionMtu,
            disconnect: { _ in },
            connectionIdentity: runtime.connectionIdentity,
            readStatus: runtime.readStatus,
            statusUpdates: runtime.statusUpdates,
            stopStatusUpdates: runtime.stopStatusUpdates,
            directRead: runtime.directRead
        )
    }

    func make() -> DeviceRuntime {
        makeCount += 1
        return DeviceRuntime(
            engine: storedRuntime.engine,
            capabilities: storedRuntime.capabilities,
            connectionMtu: storedRuntime.connectionMtu,
            disconnect: { id in await self.recordDisconnect(id) },
            connectionIdentity: storedRuntime.connectionIdentity,
            readStatus: storedRuntime.readStatus,
            statusUpdates: storedRuntime.statusUpdates,
            stopStatusUpdates: storedRuntime.stopStatusUpdates,
            directRead: storedRuntime.directRead
        )
    }

    private func recordDisconnect(_ id: String) { disconnects.append(id) }
}

private func connectionResponse(_ command: CoreCommand) -> [CoreNotification] {
    let fields = command.packet.fields
    return [
        notification(
            UInt32(BOTA_DEVICE_SDK_V1_NOTIFICATION_CONNECTION_ESTABLISHED),
            fields: [
                .text(
                    id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_SERIAL_NUMBER),
                    value: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_SERIAL_NUMBER)) ?? "SERIAL-1"
                ),
                .text(
                    id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_PERIPHERAL_ID),
                    value: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_PERIPHERAL_ID))
                        ?? fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_STORED_PERIPHERAL_ID))
                        ?? "reconnected"
                ),
                .signed(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_RSSI), value: -30),
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_CONNECTION_MODE), value: 1),
            ]
        ),
        notification(UInt32(BOTA_DEVICE_SDK_V1_NOTIFICATION_COMPLETED)),
    ]
}

private func notification(_ kind: UInt32, fields: [CoreField] = []) -> CoreNotification {
    try! CoreNotification(packet: CorePacket(
        kind: kind,
        operation: UInt32(BOTA_DEVICE_SDK_V1_OPERATION_CONNECT),
        requestID: 1,
        cancellationHigh: 1,
        cancellationLow: 2,
        fields: fields
    ))
}

private extension Array where Element == CoreField {
    func text(_ id: UInt32) -> String? {
        for field in self {
            if case let .text(fieldID, value) = field, fieldID == id { return value }
        }
        return nil
    }
}
