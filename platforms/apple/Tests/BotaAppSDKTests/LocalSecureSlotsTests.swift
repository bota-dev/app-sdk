#if BOTA_LOCAL_MODE
import Darwin
import Foundation
#if canImport(XCTest) && !BOTA_LOCAL_SMOKE
import XCTest
@testable import BotaAppSDK

final class LocalSecureSlotsTests: XCTestCase {
    func testInstallationAndPersistence() async throws {
        try await LocalSlotChecks.run()
    }
}
#endif

// The filesystem and locking are real. No user Keychain items are created.
struct LocalSlotChecks {
    private enum Failure: Error { case expectedRejection, unexpectedResult, missingBackupProtection }
    private func checkBackupExclusion(_ url: URL) throws {
        if try url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true { return }
        #if os(macOS)
        // On already excluded macOS temp volumes NSURL can report false even
        // though the explicit Time Machine exclusion was set on the file.
        if getxattr(url.path, "com.apple.metadata:com_apple_backup_excludeItem", nil, 0, 0, 0) > 0 { return }
        #endif
        throw Failure.missingBackupProtection
    }
    private func reject<T>(_ operation: () throws -> T) throws {
        do { _ = try operation() } catch { return }
        throw Failure.expectedRejection
    }

    static func run() async throws {
        try Self().durableConditionalReplacementAndInstallationIsolation()
        try Self().rejectInvalidNamesSizesAndDamagedInstallation()
        try Self().lockedDamagedOrUnconfirmedWritesAreNeverAbsenceOrSuccess()
        try await Self().simultaneousHostCreationAndPromotionHaveOneWinner()
    }

    private let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    private let keychain = TestSlotKeychain()
    private let name = "local." + String(repeating: "A", count: 43)
    private let binding = Data(repeating: 1, count: 82)
    private let reset = Data(repeating: 2, count: 98)

    private func durableConditionalReplacementAndInstallationIsolation() throws {
        defer { try? FileManager.default.removeItem(at: root) }
        let first = try LocalSecureSlots(root: root, backend: keychain)
        guard try first.read(name) == nil else { throw Failure.unexpectedResult }
        guard try first.compareExchange(name, expected: nil, replacement: binding) else { throw Failure.unexpectedResult }
        let restarted = try LocalSecureSlots(root: root, backend: keychain)
        guard try !restarted.compareExchange(name, expected: nil, replacement: reset) else { throw Failure.unexpectedResult }
        guard try !restarted.compareExchange(name, expected: reset, replacement: binding) else { throw Failure.unexpectedResult }
        guard try restarted.compareExchange(name, expected: binding, replacement: reset) else { throw Failure.unexpectedResult }
        guard try first.read(name) == reset else { throw Failure.unexpectedResult }
        try checkBackupExclusion(root)
        try checkBackupExclusion(root.appendingPathComponent("install-id"))

        // An uninstall can leave the old Keychain item behind.
        try FileManager.default.removeItem(at: root)
        let reinstalled = try LocalSecureSlots(root: root, backend: keychain)
        guard try reinstalled.read(name) == nil else { throw Failure.unexpectedResult }
        try reject { try first.read(name) }
        guard try reinstalled.compareExchange(name, expected: nil, replacement: binding) else { throw Failure.unexpectedResult }
    }

    private func rejectInvalidNamesSizesAndDamagedInstallation() throws {
        defer { try? FileManager.default.removeItem(at: root) }
        let slots = try LocalSecureSlots(root: root, backend: keychain)
        for invalid in ["", "other." + String(name.suffix(43)), name + "=", String(name.dropLast()) + "/", String(name.dropLast())] {
            try reject { try slots.read(invalid) }
        }
        let bad = Data(repeating: 3, count: 83)
        try reject { try slots.compareExchange(name, expected: nil, replacement: bad) }
        try reject { try slots.compareExchange(name, expected: bad, replacement: reset) }
        try Data([1]).write(to: root.appendingPathComponent("install-id"))
        try reject { try LocalSecureSlots(root: root, backend: keychain) }
        try reject { try slots.read(name) }
    }

    private func lockedDamagedOrUnconfirmedWritesAreNeverAbsenceOrSuccess() throws {
        defer { try? FileManager.default.removeItem(at: root) }
        for fault in [TestSlotKeychain.Fault.locked, .damaged, .lostWrite] {
            let slots = try LocalSecureSlots(root: root, backend: TestSlotKeychain(fault: fault))
            if fault != .lostWrite {
                try reject { try slots.read(name) }
            }
            try reject { try slots.compareExchange(name, expected: nil, replacement: binding) }
        }
    }

    private func simultaneousHostCreationAndPromotionHaveOneWinner() async throws {
        defer { try? FileManager.default.removeItem(at: root) }
        for old in [nil, binding] as [Data?] {
            let winners = try await withThrowingTaskGroup(of: Bool.self) { group in
                for _ in 0..<12 {
                    group.addTask { [root, keychain, name, binding, reset] in
                        let slots = try LocalSecureSlots(root: root, backend: keychain)
                        return try slots.compareExchange(name, expected: old, replacement: old == nil ? binding : reset)
                    }
                }
                var count = 0
                for try await won in group where won { count += 1 }
                return count
            }
            guard winners == 1 else { throw Failure.unexpectedResult }
        }
    }
}

final class TestSlotKeychain: KeychainBackend, @unchecked Sendable {
    enum Fault: Error { case locked, damaged, lostWrite }
    private let lock = NSLock()
    private var entries: [String: Data] = [:]
    private let fault: Fault?
    init(fault: Fault? = nil) { self.fault = fault }

    func read(service: String, key: String) throws -> Data? {
        if fault == .locked { throw Fault.locked }
        if fault == .damaged { return Data([0]) }
        return lock.withLock { entries[service + key] }
    }

    func write(service: String, key: String, value: Data) throws {
        if fault == .lostWrite { return }
        lock.withLock { entries[service + key] = value }
    }

    func delete(service: String, key: String) throws {
        throw Fault.damaged
    }
}
#endif
