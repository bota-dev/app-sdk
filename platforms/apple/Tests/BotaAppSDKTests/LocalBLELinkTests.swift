#if BOTA_LOCAL_MODE
import Foundation
#if canImport(XCTest) && !BOTA_LOCAL_SMOKE
import XCTest
@testable import BotaAppSDK

final class LocalBLELinkTests: XCTestCase {
    func testNativePeripheralLifecycle() async throws {
        try await LocalBLEChecks.run()
    }
}
#endif

// Exercise the same production adapter in XCTest and the command line smoke target.
// These tests simulate callbacks only; they do not qualify link security on a board.
enum LocalBLEChecks {
    private enum Failure: Error { case expectedRejection, unexpectedResult }
    private static func reject(_ operation: () async throws -> Void) async throws {
        do { try await operation() } catch { return }
        throw Failure.expectedRejection
    }

    static func run() async throws {
        let bounded = AsyncThrowingStream<Data, Error>.makeStream(bufferingPolicy: .bufferingOldest(1))
        let receiver = BluetoothNotificationSubscription(bounded.continuation, afterWrite: nil)
        guard receiver.enqueueLocal(Data([1])), !receiver.enqueueLocal(Data([2])) else {
            throw Failure.unexpectedResult
        }
        bounded.continuation.finish()
        guard !receiver.enqueueLocal(Data([3])) else { throw Failure.unexpectedResult }
        let board = LocalBLEProfile(
            service: "B07A0005-0000-1000-8000-00805F9B34FB",
            discovery: "B07A0005-0009-1000-8000-00805F9B34FB",
            control: "B07A0005-000A-1000-8000-00805F9B34FB"
        )
        for legacy in ["0006", "0007", "0008"] {
            let occupied = "B07A0005-" + legacy + "-1000-8000-00805F9B34FB"
            try await reject { try LocalBLEProfile(service: board.service, discovery: occupied, control: board.control).validate() }
            try await reject { try LocalBLEProfile(service: board.service, discovery: board.discovery, control: occupied).validate() }
        }
        let id = UUID().uuidString
        let a = LocalBLETestDriver()
        let link = LocalBLELink(peripheralID: id, profile: board, driver: a)
        guard try await link.open() == 182 else { throw Failure.unexpectedResult }
        try await reject { _ = try await link.open() }
        let competitor = LocalBLELink(peripheralID: id, profile: board, driver: LocalBLETestDriver())
        try await reject { _ = try await competitor.open() }
        await competitor.close()
        guard try await link.read(0) == Data([1, 1, 16, 0]),
              try await link.read(1) == Data("SERIAL".utf8),
              try await link.read(2) == nil else { throw Failure.unexpectedResult }
        try await link.subscribe()
        let packet = Data([0, 0, 1, 0, 7])
        try await link.write(packet)
        guard try await link.indicate() == packet, await a.wroteWithResponse else {
            throw Failure.unexpectedResult
        }
        await a.changeIdentity()
        try await reject { try await link.check() }
        try await reject { try await link.write(packet) }
        await link.close()
        await link.close()
        guard await a.writes == 1, await a.retired == ["first"] else { throw Failure.unexpectedResult }

        let b = LocalBLETestDriver()
        let replacement = LocalBLELink(peripheralID: id, profile: board, driver: b)
        _ = try await replacement.open()
        _ = try await replacement.read(0)
        try await replacement.subscribe()
        try await replacement.write(packet)
        _ = try await replacement.indicate()
        await b.changeIdentityOnRead()
        try await reject { _ = try await replacement.read(1) }
        await replacement.close()

        let c = LocalBLETestDriver()
        let waiting = LocalBLELink(peripheralID: id, profile: board, driver: c)
        _ = try await waiting.open()
        _ = try await waiting.read(0)
        try await waiting.subscribe()
        try await waiting.write(packet)
        _ = try await waiting.indicate()
        await c.finish()
        try await reject { _ = try await waiting.indicate() }
        await waiting.close()
        // Block after admission. Close must settle the captured attempt and wake
        // its waiter before another client reuses the peripheral identifier.
        let d = LocalBLETestDriver()
        let interrupted = LocalBLELink(peripheralID: id, profile: board, driver: d)
        _ = try await interrupted.open()
        let events = await d.suspendReads()
        let pending = Task { try await interrupted.read(0) }
        var started = events.makeAsyncIterator()
        guard await started.next() != nil else { throw Failure.unexpectedResult }
        try await reject { _ = try await interrupted.read(1) }
        pending.cancel()
        await interrupted.close()
        try await reject { _ = try await pending.value }
        let restored = LocalBLELink(peripheralID: id, profile: board, driver: LocalBLETestDriver())
        _ = try await restored.open()
        await restored.close()

        let bad = LocalBLELink(
            peripheralID: id,
            profile: .init(service: board.service, discovery: board.discovery, control: board.discovery),
            driver: LocalBLETestDriver()
        )
        try await reject { _ = try await bad.open() }
        await bad.close()
    }
}

actor LocalBLETestDriver: LocalBLEDriver {
    var discovery: String?
    var identity = "first"
    var moveOnRead = false
    var writes = 0
    var wroteWithResponse = false
    var retired: [String] = []
    var pipe = AsyncThrowingStream<Data, Error>.makeStream()
    var readStart: AsyncStream<Void>.Continuation?
    var pending: CheckedContinuation<Data, Error>?
    func suspendReads() -> AsyncStream<Void> {
        let events = AsyncStream<Void>.makeStream()
        readStart = events.continuation
        return events.stream
    }
    func prepareForLocal() {}
    func connectionIdentity(peripheralID: String) -> String? { identity }
    func changeIdentity() { identity = "second" }
    func changeIdentityOnRead() { moveOnRead = true }
    func validateLocalProfile(_ profile: LocalBLEProfile, peripheralID: String) { discovery = profile.discovery }
    func retireLocal(peripheralID: String, identity: String?) {
        if let identity { retired.append(identity) }
        if identity == self.identity { finish() }
    }
    func finish() {
        pipe.continuation.finish()
        pending?.resume(throwing: CancellationError())
        pending = nil
    }
    func connectedPeripherals(serviceUUIDs: [String]) -> [CentralAdvertisement] { [] }
    func startScan(allowDuplicates: Bool) throws -> AsyncThrowingStream<CentralAdvertisement, Error> {
        throw CentralDriverError.bluetoothUnavailable
    }
    func stopScan() {}
    func connect(peripheralID: String) {}
    func discoverServices(peripheralID: String, serviceUUIDs: [String]) -> [String] { serviceUUIDs }
    func discoverCharacteristics(peripheralID: String, serviceUUIDs: [String]) {}
    func disconnect(peripheralID: String, ifCurrent transport: String?) {
        if transport == nil || transport == identity { finish() }
    }
    func read(peripheralID: String, serviceUUID: String, characteristicUUID: String) async throws -> Data {
        if let readStart {
            return try await withCheckedThrowingContinuation { continuation in
                pending = continuation
                readStart.yield()
                readStart.finish()
            }
        }
        if moveOnRead { changeIdentity() }
        if characteristicUUID == discovery { return Data([1, 0, 0, 0, 3, 0]) }
        switch characteristicUUID {
        case ProtocolIdentifiers.CHAR_PAIRING_STATE: return Data([0])
        case ProtocolIdentifiers.CHAR_LINK_SECURITY: return Data([1, 1, 16, 0])
        case ProtocolIdentifiers.CHAR_SERIAL_NUMBER: return Data("SERIAL".utf8)
        default: throw CentralDriverError.characteristicNotFound(characteristicUUID)
        }
    }
    func maximumWriteValueLength(peripheralID: String, withResponse: Bool) -> Int { withResponse ? 512 : 182 }
    func write(peripheralID: String, serviceUUID: String, characteristicUUID: String, data: Data, withResponse: Bool) {
        writes += 1
        wroteWithResponse = withResponse
        pipe.continuation.yield(data)
    }
    func subscribe(peripheralID: String, serviceUUID: String, characteristicUUID: String, afterWrite: Data?) -> AsyncThrowingStream<Data, Error> {
        pipe.stream
    }
    func unsubscribe(peripheralID: String, serviceUUID: String, characteristicUUID: String) { finish() }
}
#endif
