#if BOTA_LOCAL_MODE
import Darwin
import Foundation
import Security

/// The slot contains one opaque Rust record. No key material goes in the lock
/// or the non-backed-up marker. A new app container gets a new Keychain namespace.
struct LocalSecureSlots: Sendable {
    private enum Failure: Error { case unavailable, invalidRecord, uncertainWrite }
    private static let processLock = NSLock()
    private let root: URL
    private let service: String
    private let backend: any KeychainBackend

    init() throws {
        #if os(macOS)
        // Do not use a shared, user-wide Application Support directory.
        guard let task = SecTaskCreateFromSelf(nil),
              SecTaskCopyValueForEntitlement(task, "com.apple.security.app-sandbox" as CFString, nil) as? Bool == true
        else { throw Failure.unavailable }
        #endif
        let support = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        )
        try self.init(
            root: support.appendingPathComponent("BotaDeviceSDK/Local", isDirectory: true),
            backend: SecurityKeychainBackend(localSlots: true)
        )
    }

    init(root: URL, backend: any KeychainBackend) throws {
        try FileManager.default.createDirectory(
            at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]
        )
        self.root = root
        self.backend = backend
        service = try Self.locked(root) {
            var directory = root
            var attributes = URLResourceValues()
            attributes.isExcludedFromBackup = true
            try directory.setResourceValues(attributes)
            let namespace = try Self.namespace(root, create: true)
            var marker = root.appendingPathComponent("install-id")
            try marker.setResourceValues(attributes)
            return namespace
        }
    }

    func read(_ name: String) throws -> Data? {
        try Self.locked(root) { try load(name) }
    }

    func compareExchange(_ name: String, expected: Data?, replacement: Data) throws -> Bool {
        if let expected { try Self.check(expected) }
        try Self.check(replacement)
        return try Self.locked(root) {
            guard try load(name) == expected else { return false }
            // SecItemUpdate or SecItemAdd writes the complete record without
            // an intervening delete. An uncertain outcome must be reconciled.
            try backend.write(service: service, key: name, value: replacement)
            guard try load(name) == replacement else { throw Failure.uncertainWrite }
            return true
        }
    }

    private func load(_ name: String) throws -> Data? {
        guard name.utf8.count == 49,
              name.range(of: #"^local\.[A-Za-z0-9_-]{43}$"#, options: .regularExpression) != nil,
              try Self.namespace(root, create: false) == service else { throw Failure.unavailable }
        guard let value = try backend.read(service: service, key: name) else { return nil }
        try Self.check(value)
        return value
    }

    private static func check(_ value: Data) throws {
        guard value.count == 82 || value.count == 98 else { throw Failure.invalidRecord }
    }

    private static func namespace(_ root: URL, create: Bool) throws -> String {
        let file = root.appendingPathComponent("install-id")
        let bytes: Data
        do {
            bytes = try Data(contentsOf: file)
        } catch CocoaError.fileReadNoSuchFile where create {
            var options: Data.WritingOptions = [.atomic]
            #if os(iOS)
            options.insert(.completeFileProtection)
            #endif
            try Data(UUID().uuidString.utf8).write(to: file, options: options)
            bytes = try Data(contentsOf: file)
        }
        let id = String(decoding: bytes, as: UTF8.self)
        guard bytes.count == 36, UUID(uuidString: id)?.uuidString == id else { throw Failure.unavailable }
        return "dev.bota.device-sdk.local." + id
    }

    // All instances lock the same stable file before creating the marker or
    // reading and conditionally updating a Keychain item, across processes.
    private static func locked<T>(_ root: URL, _ body: () throws -> T) throws -> T {
        try processLock.withLock {
            let path = root.appendingPathComponent("slots.lock").path
            let file = Darwin.open(path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
            guard file >= 0 else { throw Failure.unavailable }
            defer { Darwin.close(file) }
            guard flock(file, LOCK_EX) == 0 else { throw Failure.unavailable }
            defer { _ = flock(file, LOCK_UN) }
            return try body()
        }
    }
}
#endif
