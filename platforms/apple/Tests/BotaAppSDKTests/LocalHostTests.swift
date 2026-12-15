#if BOTA_LOCAL_MODE
import Foundation
#if canImport(XCTest) && !BOTA_LOCAL_SMOKE
import XCTest
@testable import BotaAppSDK

final class LocalHostTests: XCTestCase {
    func testUnqualifiedProfile() async throws {
        try await LocalHostChecks.run()
    }
}
#endif

enum LocalHostChecks {
    enum Failure: Error { case admitted }
    static func run() async throws {
        let bad = LocalBoard(
            ble: .init(service: "", discovery: "", control: ""),
            sku: "NOTE", root: Data(), deniedKeys: [], commands: [],
            trustedTime: { 1 }
        )
        do {
            _ = try await CoreEngineActor.runLocal(peripheralID: UUID().uuidString, board: bad,
                request: .bind(expectedSerial: nil), prompt: { _ in throw Failure.admitted })
            throw Failure.admitted
        } catch LocalHostError.invalidProfile {}

        // Real Swift -> C -> Rust transport -> Swift. An echo is not a factory
        // proof. No prompt, secret I/O, or access to a catalog is permissible.
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let board = LocalBoard(
            ble: .init(service: UUID().uuidString, discovery: UUID().uuidString, control: UUID().uuidString),
            sku: "NOTE", root: Data([0]), deniedKeys: [], commands: Array(2...12), trustedTime: { 1 }
        )
        let slots = try LocalSecureSlots(root: root, backend: UnusedKeychain())
        for intent in [LocalRequest.bind(expectedSerial: "SERIAL"), .list(serial: "SERIAL")] {
            let driver = LocalBLETestDriver()
            let link = LocalBLELink(peripheralID: UUID().uuidString, profile: board.ble, driver: driver)
            let worker = LocalWorker(link: link, slots: slots, prompt: { _ in fatalError("unverified prompt") })
            do {
                _ = try await worker.perform(board: board, request: intent)
                throw Failure.admitted
            } catch LocalHostError.rejected {}
            let expected = intent.arguments.0 == 1 ? 1 : 0
            guard await driver.writes == expected, await driver.retired == ["first"] else { throw Failure.admitted }
        }

        let driver = LocalBLETestDriver()
        let link = LocalBLELink(peripheralID: UUID().uuidString, profile: board.ble, driver: driver)
        let worker = LocalWorker(link: link, slots: slots, prompt: { _ in fatalError("unverified prompt") })
        let started = await driver.suspendReads()
        let request = Task { try await worker.perform(board: board, request: .bind(expectedSerial: nil)) }
        var iterator = started.makeAsyncIterator()
        guard await iterator.next() != nil else { throw Failure.admitted }
        request.cancel()
        do {
            _ = try await request.value
            throw Failure.admitted
        } catch is CancellationError {}
        guard await driver.retired == ["first"], await driver.writes == 0 else { throw Failure.admitted }
    }
}

private struct UnusedKeychain: KeychainBackend {
    func read(service: String, key: String) throws -> Data? { fatalError("unverified read") }
    func write(service: String, key: String, value: Data) throws { fatalError("unverified write") }
    func delete(service: String, key: String) throws { fatalError("unexpected delete") }
}
#endif
