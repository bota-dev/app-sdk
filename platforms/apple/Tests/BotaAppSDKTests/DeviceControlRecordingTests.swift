import Foundation
import XCTest

@testable import BotaAppSDK

final class DeviceControlRecordingTests: XCTestCase {
    func testStartRecordingSubscribesBeforeWritingTheSharedOpcode() async throws {
        let fixture = await RecordingControlRuntimeFixture(
            notifications: [BotaBluetoothUUIDs.recordingStatus: [
                Data(repeating: 0, count: 18),
                Data([1, 0, 1]) + Data(repeating: 0, count: 19),
                Data([1, 0, 1]) + Data(repeating: 0, count: 20),
                Data([1, 1, 0, 0, 0, 0]),
            ]]
        )
        let controls = DeviceControlManager()
        await controls.attach(fixture.runtime)

        let result = try await controls.requestStartRecording(
            fixture.device,
            grantBlob: Data([1, 2, 3]).base64EncodedString()
        )

        XCTAssertEqual(result, RecordingControlResult(success: true))
        let actions = await fixture.recorder.actions
        XCTAssertEqual(actions, [
            .write(BotaBluetoothUUIDs.deviceCommand, Data([1, 2, 3])),
            .subscribe(BotaBluetoothUUIDs.recordingStatus),
            .write(BotaBluetoothUUIDs.recordingControl, Data([0x10])),
            .unsubscribe(BotaBluetoothUUIDs.recordingStatus),
        ])
    }

    func testStartReportsLowBatteryAndFullStorage() async throws {
        let cases: [(UInt8, RecordingControlError)] = [(7, .lowBattery), (8, .storageFull)]
        for (code, reason) in cases {
            let fixture = await RecordingControlRuntimeFixture(
                notifications: [BotaBluetoothUUIDs.recordingStatus: [Data([0, 0, 0, 0, 0, code])]]
            )
            let controls = DeviceControlManager()
            await controls.attach(fixture.runtime)
            let result = try await controls.requestStartRecording(
                fixture.device,
                grantBlob: Data([1]).base64EncodedString()
            )
            XCTAssertEqual(result, RecordingControlResult(success: false, error: reason))
        }
    }

    func testStopRecordingPreservesPacingAroundTheResultSubscription() async throws {
        let fixture = await RecordingControlRuntimeFixture(
            notifications: [BotaBluetoothUUIDs.recordingStatus: [Data([0, 1, 0, 0, 0, 0])]]
        )
        let controls = DeviceControlManager()
        await controls.attach(fixture.runtime)

        let result = try await controls.requestStopRecording(
            fixture.device,
            grantBlob: Data([4, 5, 6]).base64EncodedString()
        )

        XCTAssertEqual(result, RecordingControlResult(success: true))
        let actions = await fixture.recorder.actions
        XCTAssertEqual(actions, [
            .write(BotaBluetoothUUIDs.deviceCommand, Data([4, 5, 6])),
            .delay(50),
            .subscribe(BotaBluetoothUUIDs.recordingStatus),
            .delay(50),
            .write(BotaBluetoothUUIDs.recordingControl, Data([0x11])),
            .unsubscribe(BotaBluetoothUUIDs.recordingStatus),
        ])
    }

    func testReadRecordingStateUsesTheSharedDecoder() async throws {
        let bytes = Data([0x01, 0x01]) + Data([
            0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77,
            0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff,
        ])
        let fixture = await RecordingControlRuntimeFixture(
            reads: [BotaBluetoothUUIDs.recordingStatus: bytes]
        )
        let controls = DeviceControlManager()
        await controls.attach(fixture.runtime)

        let state = try await controls.readRecordingState(from: fixture.device)

        XCTAssertEqual(state, RecordingState(
            active: true,
            recordingID: "00112233-4455-6677-8899-aabbccddeeff",
            initiatedBy: .remote
        ))
        let actions = await fixture.recorder.actions
        XCTAssertEqual(actions, [.read(BotaBluetoothUUIDs.recordingStatus)])
    }

    func testFailedResultAndEndedSubscriptionAreUnsubscribed() async throws {
        let fixture = await RecordingControlRuntimeFixture(
            notifications: [BotaBluetoothUUIDs.recordingStatus: [Data([0, 0, 0, 0, 0, 4])]]
        )
        let controls = DeviceControlManager()
        await controls.attach(fixture.runtime)

        let result = try await controls.requestStartRecording(
            fixture.device,
            grantBlob: Data([1]).base64EncodedString()
        )

        XCTAssertEqual(result, RecordingControlResult(success: false, error: .invalidGrant))
        let actions = await fixture.recorder.actions
        XCTAssertEqual(
            actions.filter { $0 == .unsubscribe(BotaBluetoothUUIDs.recordingStatus) }.count,
            1
        )
    }

    func testDetachStopsActiveRecordingStateObservationExactlyOnce() async throws {
        let fixture = await RecordingControlRuntimeFixture(
            openSubscriptions: [BotaBluetoothUUIDs.recordingStatus]
        )
        let controls = DeviceControlManager()
        await controls.attach(fixture.runtime)

        let updates = try await controls.recordingStateUpdates(for: fixture.device)
        let collector = Task { for try await _ in updates {} }
        await fixture.recorder.waitForAction(.subscribe(BotaBluetoothUUIDs.recordingStatus))
        await controls.detach()
        _ = try await collector.value

        let actions = await fixture.recorder.actions
        XCTAssertEqual(
            actions.filter { $0 == .unsubscribe(BotaBluetoothUUIDs.recordingStatus) }.count,
            1
        )
    }

    func testGrantRequestKeepsTheDeviceReservedFromNonceToOpcode() async throws {
        for command in [RecordingControlCommand.start, .stop] {
            let fixture = await grantFixture()
            let controls = DeviceControlManager()
            await controls.attach(fixture.runtime)
            let backend = GrantBackend()
            let result = Task { try await controls.request(command, fixture.device) { await backend.grant(for: $0) } }
            await backend.waitForRequest()

            await assertFailure(.operationInProgress) { _ = try await controls.readAuthNonce(from: fixture.device) }
            await assertFailure(.operationInProgress) { try await controls.writeGrant(Self.grant, to: fixture.device) }
            for other in [RecordingControlCommand.start, .stop] {
                await assertFailure(.operationInProgress) {
                    _ = try await controls.request(other, fixture.device) { _ in
                        XCTFail("must not be asked")
                        return ""
                    }
                }
            }
            let reserved = await fixture.recorder.actions
            XCTAssertEqual(reserved, [.read(BotaBluetoothUUIDs.authNonce)])

            await backend.answer(Self.grant)
            let value = try await result.value
            XCTAssertEqual(value, RecordingControlResult(success: true))
            let nonces = await backend.nonces
            XCTAssertEqual(nonces, ["0102030405060708090a0b0c0d0e0f10"])
            let writes = await fixture.recorder.writes
            XCTAssertEqual(writes, [
                .write(BotaBluetoothUUIDs.deviceCommand, Data([1, 2, 3])),
                .write(BotaBluetoothUUIDs.recordingControl, Data([command == .start ? 0x10 : 0x11])),
            ])
            _ = try await controls.readAuthNonce(from: fixture.device)
        }
    }

    func testReconnectDuringTheGrantRequestRefusesTheLateGrant() async throws {
        let fixture = await grantFixture()
        let controls = DeviceControlManager()
        await controls.attach(fixture.runtime)
        let backend = GrantBackend()
        let result = Task {
            try await controls.requestStartRecording(fixture.device) { await backend.grant(for: $0) }
        }
        await backend.waitForRequest()

        await fixture.runtime.connection.clear()
        await assertFailure(.notConnected) { _ = try await result.value }
        await fixture.runtime.connection.set(fixture.device)
        _ = try await controls.readAuthNonce(from: fixture.device)
        await backend.answer(Self.grant)

        let writes = await fixture.recorder.writes
        XCTAssertEqual(writes, [])
    }

    func testGrantRequestThatIgnoresCancellationStillReleasesTheDevice() async throws {
        for cancelled in [false, true] {
            let fixture = await grantFixture()
            let controls = DeviceControlManager(grantTimeoutNanoseconds: cancelled ? 60_000_000_000 : 1_000_000)
            await controls.attach(fixture.runtime)
            let backend = GrantBackend()
            let result = Task {
                try await controls.requestStopRecording(fixture.device) { await backend.grant(for: $0) }
            }
            if cancelled {
                await backend.waitForRequest()
                result.cancel()
                do {
                    _ = try await result.value
                    XCTFail("expected a cancellation")
                } catch { XCTAssertTrue(error is CancellationError) }
            } else {
                await assertFailure(.timeout) { _ = try await result.value }
            }
            _ = try await controls.readAuthNonce(from: fixture.device)
            await backend.answer(Self.grant)
            let writes = await fixture.recorder.writes
            XCTAssertEqual(writes, [])
        }
    }

    func testFailedGrantRequestsWriteNothingAndAllowAFreshAttempt() async throws {
        struct BackendRefusal: Error {}
        let fixture = await grantFixture()
        let controls = DeviceControlManager()
        await controls.attach(fixture.runtime)
        do {
            _ = try await controls.requestStartRecording(fixture.device) { _ in throw BackendRefusal() }
            XCTFail("expected a refusal")
        } catch { XCTAssertTrue(error is BackendRefusal) }
        await assertFailure(.invalidInput) {
            _ = try await controls.requestStartRecording(fixture.device) { _ in "not base64!" }
        }
        let refused = await fixture.recorder.writes
        XCTAssertEqual(refused, [])

        let result = try await controls.requestStartRecording(fixture.device) { _ in Self.grant }
        XCTAssertEqual(result, RecordingControlResult(success: true))
        let actions = await fixture.recorder.actions
        XCTAssertEqual(actions.filter { $0 == .read(BotaBluetoothUUIDs.authNonce) }.count, 3)
    }

    func testMissingOrZeroNonceNeverReachesTheGrantRequest() async throws {
        for nonce in [Data(), Data(repeating: 1, count: 15), Data(count: 16)] {
            let fixture = await grantFixture(nonce: nonce)
            let controls = DeviceControlManager()
            await controls.attach(fixture.runtime)
            await assertFailure(.unexpectedEvent) {
                _ = try await controls.requestStartRecording(fixture.device) { _ in
                    XCTFail("must not be asked")
                    return ""
                }
            }
            let actions = await fixture.recorder.actions
            XCTAssertEqual(actions, [.read(BotaBluetoothUUIDs.authNonce)])
        }
    }

    private static let grant = Data([1, 2, 3]).base64EncodedString()

    private func grantFixture(nonce: Data = Data(1...16)) async -> RecordingControlRuntimeFixture {
        await RecordingControlRuntimeFixture(
            reads: [BotaBluetoothUUIDs.authNonce: nonce],
            notifications: [BotaBluetoothUUIDs.recordingStatus: [Data([1, 1, 0, 0, 0, 0])]]
        )
    }

    private func assertFailure(
        _ code: BotaSDKErrorCode,
        line: UInt = #line,
        _ body: () async throws -> Void
    ) async {
        do {
            try await body()
            XCTFail("expected \(code)", line: line)
        } catch { XCTAssertEqual((error as? BotaSDKError)?.code, code, line: line) }
    }
}

private extension DeviceControlManager {
    func request(
        _ command: RecordingControlCommand,
        _ device: ConnectedDevice,
        fetchGrant: @escaping @Sendable (String) async throws -> String
    ) async throws -> RecordingControlResult {
        switch command {
        case .start: try await requestStartRecording(device, fetchGrant: fetchGrant)
        case .stop: try await requestStopRecording(device, fetchGrant: fetchGrant)
        case .pause, .resume: preconditionFailure("This fixture only tests start and stop")
        }
    }
}

/// Answers only when told to and ignores cancellation, like a host whose HTTP client does.
private actor GrantBackend {
    private(set) var nonces: [String] = []
    private var pending: CheckedContinuation<String, Never>?
    private var early: String?
    private var requestWaiter: CheckedContinuation<Void, Never>?

    func grant(for nonce: String) async -> String {
        nonces.append(nonce)
        requestWaiter?.resume()
        requestWaiter = nil
        if let early { return early }
        return await withCheckedContinuation { pending = $0 }
    }

    func waitForRequest() async {
        guard nonces.isEmpty else { return }
        await withCheckedContinuation { requestWaiter = $0 }
    }

    func answer(_ grant: String) {
        early = grant
        pending?.resume(returning: grant)
        pending = nil
    }
}

private actor RecordingControlActionRecorder {
    enum Action: Equatable, Sendable {
        case read(String)
        case write(String, Data)
        case subscribe(String)
        case unsubscribe(String)
        case delay(UInt64)
    }

    private(set) var actions: [Action] = []

    var writes: [Action] { actions.filter { if case .write = $0 { true } else { false } } }

    func append(_ action: Action) { actions.append(action) }

    func waitForAction(_ action: Action) async {
        while !actions.contains(action) { await Task.yield() }
    }
}

private struct RecordingControlRuntimeFixture: Sendable {
    let device: ConnectedDevice
    let recorder: RecordingControlActionRecorder
    let runtime: DeviceRuntime

    init(
        reads: [String: Data] = [:],
        notifications: [String: [Data]] = [:],
        openSubscriptions: Set<String> = []
    ) async {
        let device = secureDevice()
        let recorder = RecordingControlActionRecorder()
        let mapper = try! CoreModelMapper()
        let connection = DeviceConnectionRegistry()
        await connection.set(device)
        self.device = device
        self.recorder = recorder
        runtime = DeviceRuntime(
            engine: SecureWorkflowRunner(),
            capabilities: [.bluetooth, .timer],
            connection: connection,
            disconnect: { _ in },
            directRead: { _, _, characteristic in
                await recorder.append(.read(characteristic))
                return reads[characteristic] ?? Data()
            },
            directWrite: { _, _, characteristic, data in
                await recorder.append(.write(characteristic, data))
            },
            directSubscribe: { _, _, characteristic, _ in
                await recorder.append(.subscribe(characteristic))
                let pair = AsyncThrowingStream<Data, Error>.makeStream()
                for value in notifications[characteristic] ?? [] {
                    pair.continuation.yield(value)
                }
                if !openSubscriptions.contains(characteristic) { pair.continuation.finish() }
                return pair.stream
            },
            directUnsubscribe: { _, _, characteristic in
                await recorder.append(.unsubscribe(characteristic))
            },
            delay: { milliseconds in await recorder.append(.delay(milliseconds)) },
            parseRecordingState: { try mapper.parseRecordingState($0) },
            parseRecordingControlResult: { try mapper.parseRecordingControlResult($0) },
            createRecordingControlCommand: { try mapper.createRecordingControlCommand($0) }
        )
    }
}
