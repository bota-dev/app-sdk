#if BOTA_LOCAL_MODE
import BotaLocalHostC
import Foundation
import Security

// Internal qualification API. No board, trust root or command defaults.
// Configuration comes from a trusted integration, never a BLE advertisement.
struct LocalBoard: Sendable {
    static let rc1Commands: [UInt8] = [2, 3, 4, 5, 6, 7, 17, 18, 19, 48, 112]
    let ble: LocalBLEProfile
    let sku: String
    let root: Data
    let deniedKeys: [Data]
    let commands: [UInt8]
    let trustedTime: @Sendable () throws -> UInt64

    func validate() throws {
        guard !sku.isEmpty, sku.utf8.count <= 255, (1...4096).contains(root.count),
              deniedKeys.count <= 4096, deniedKeys.allSatisfy({ $0.count == 32 }),
              commands == Self.rc1Commands
        else { throw LocalHostError.invalidProfile }
        try ble.validate()
    }
}

struct LocalRetirementCommands: Sendable {
    let submit: UInt8
    let query: UInt8
    let capability: UInt16

    var matchesProfile: Bool {
        submit == 0x54 && query == 0x55 && capability == 0x10
    }
}

enum LocalRetirementStatus: UInt8, Sendable {
    case protected = 1
    case erased = 2
}

// Advisory only. Never use a reason as evidence of erasure or ownership.
enum LocalProtectionReason: UInt8, Sendable {
    case revoked = 1
    case erasing = 2
    case eraseFailed = 3
    case inconsistent = 4
}

enum LocalRetirementAction: UInt8, Sendable {
    case revoke = 1
    case reset = 2
}

enum LocalRequest: Sendable {
    case inspectProtection(expectedSerial: String?)
    case bind(expectedSerial: String?)
    case reconnect(serial: String)
    case retryPending(serial: String)
    case list(serial: String)
    // Only after transfers have settled and the user explicitly confirms.
    case confirmedRevoke(serial: String, binding: Data, commands: LocalRetirementCommands)
    case confirmedReset(serial: String, binding: Data, commands: LocalRetirementCommands)
    case recoverRetirement(serial: String, binding: Data, action: LocalRetirementAction, commands: LocalRetirementCommands)

    // Bind confirmation and recovery to the identity shown to the original user.
    var retirement: (binding: Data, action: LocalRetirementAction, commands: LocalRetirementCommands)? {
        switch self {
        case .confirmedRevoke(_, let binding, let ops): (binding, .revoke, ops)
        case .confirmedReset(_, let binding, let ops): (binding, .reset, ops)
        case .recoverRetirement(_, let binding, let action, let ops): (binding, action, ops)
        case .bind, .reconnect, .retryPending, .list, .inspectProtection: nil
        }
    }

    var arguments: (UInt8, String?) {
        switch self {
        case .inspectProtection(let serial): (8, serial)
        case .bind(let serial): (1, serial)
        case .reconnect(let serial): (2, serial)
        case .retryPending(let serial): (3, serial)
        case .list(let serial): (4, serial)
        case .confirmedRevoke(let serial, _, _): (5, serial)
        case .confirmedReset(let serial, _, _): (6, serial)
        case .recoverRetirement(let serial, _, _, _): (7, serial)
        }
    }
}

struct LocalSnapshot: Sendable {
    struct Entry: Sendable {
        let recordingID: UUID
        let generation: UInt32
    }
    let serial: String
    let binding: Data?
    let authenticatedFeatures: UInt16?

    // Presentation only. The owner must still authenticate and refresh
    // protected state at submission. Receipt queries remain independent.
    func canOfferReset(using commands: LocalRetirementCommands?) -> Bool {
        guard let commands, commands.matchesProfile, binding != nil, let authenticatedFeatures
        else { return false }
        let required = commands.capability | 0x0003
        return authenticatedFeatures & required == required
    }

    let entries: [Entry]
    let retirement: LocalRetirementStatus?
    let protection: LocalProtectionReason?
}

enum LocalHostError: Error { case invalidProfile, invalidResult, timeout, rejected(UInt32) }
typealias LocalPrompt = @MainActor @Sendable ([Bool]) async throws -> Void

extension CoreEngineActor {
    private static let localCoordinator = DeviceOperationCoordinator()

    // Use a new driver per attempt. This path does not construct the Online runtime.
    static func runLocal(
        peripheralID: String, board: LocalBoard, request: LocalRequest,
        prompt: @escaping LocalPrompt
    ) async throws -> LocalSnapshot {
        try board.validate()
        try BotaConfiguration.validateBluetoothAuthorization()
        let id = UUID()
        try await localCoordinator.begin(id, operation: .connect)
        do {
            let link = LocalBLELink(peripheralID: peripheralID, profile: board.ble)
            let slots: LocalSecureSlots?
            if case .inspectProtection = request { slots = nil } else { slots = try LocalSecureSlots() }
            let worker = LocalWorker(link: link, slots: slots, prompt: prompt)
            let result = try await worker.perform(board: board, request: request)
            await localCoordinator.end(id)
            return result
        } catch {
            await localCoordinator.end(id)
            throw error
        }
    }
}

// A blocking Rust workflow never occupies the main actor or the cooperative
// pool. Only immutable data crosses the callback boundary. The worker alone
// accesses the result, and cancellation is the sole cross-thread mutation.
final class LocalWorker: @unchecked Sendable {
    private let link: LocalBLELink
    private let slots: LocalSecureSlots?
    private let prompt: LocalPrompt
    private let lock = NSLock()
    private var cancelled = false
    private var claimed = false
    fileprivate private(set) var profileInputs: [Data] = []
    private var serial: String?
    private var authenticatedBinding: Data?
    private var authenticatedFeatures: UInt16?
    private var statusResult: LocalRetirementStatus?
    private var protection: LocalProtectionReason?
    private var entries: [LocalSnapshot.Entry] = []
    private static func now() -> UInt64 { clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) / 1_000_000 }
    private var stopped: Bool { lock.withLock { cancelled } }

    init(link: LocalBLELink, slots: LocalSecureSlots?, prompt: @escaping LocalPrompt) {
        self.link = link
        self.slots = slots
        self.prompt = prompt
    }

    func perform(board: LocalBoard, request: LocalRequest) async throws -> LocalSnapshot {
        try board.validate()
        guard lock.withLock({ if claimed { return false }; claimed = true; return true })
        else { throw LocalHostError.invalidResult }
        let result: Result<LocalSnapshot, Error> = await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                DispatchQueue.global(qos: .userInitiated).async { [self] in
                    continuation.resume(returning: Result { try drive(board, request) })
                }
            }
        } onCancel: {
            self.lock.withLock { self.cancelled = true }
        }
        await link.close()
        try Task.checkCancellation()
        return try result.get()
    }

    private func drive(_ board: LocalBoard, _ request: LocalRequest) throws -> LocalSnapshot {
        let (intent, target) = request.arguments
        if let target, target.isEmpty || target.utf8.count > 255 || target.utf8.contains(0) {
            throw LocalHostError.invalidProfile
        }
        let targetOwner = request.retirement
        let ops = targetOwner?.commands
        if let targetOwner, let ops {
            guard targetOwner.binding.count == 16, targetOwner.binding.contains(where: { $0 != 0 }),
                  ops.matchesProfile,
                  [ops.submit, ops.query].allSatisfy({ $0 > 1 && !board.commands.contains($0) })
            else { throw LocalHostError.invalidProfile }
        }
        let size = try blocking(until: Self.now() + 60_000) { [link] in try await link.open() }
        guard (20...512).contains(size) else { throw LocalHostError.invalidProfile }
        let now = try board.trustedTime()
        let denial = board.deniedKeys.reduce(into: Data()) { $0.append($1) }
        profileInputs = [
            Data((target ?? "").utf8), Data(board.sku.utf8), board.root, denial, Data(board.commands)
        ]
        if let targetOwner {
            profileInputs += [targetOwner.binding, Data([targetOwner.action.rawValue])]
        }
        var call = LMCall(
            context: Unmanaged.passUnretained(self).toOpaque(),
            now: { _ in LocalWorker.now() }, io: localIO, slot: localSlot, profile: localProfile,
            trusted_time: now, limit: UInt16(size), intent: intent,
            submit: ops?.submit ?? 0, query: ops?.query ?? 0, capability: ops?.capability ?? 0
        )
        let status = bota_local_qualify_retirement(&call)
        guard status == 0 else { throw LocalHostError.rejected(status) }
        guard let serial, !stopped, (intent == 8) == (protection != nil),
              intent == 4 || entries.isEmpty else { throw LocalHostError.invalidResult }
        guard (1...4).contains(intent) == (authenticatedBinding != nil) else { throw LocalHostError.invalidResult }
        switch (targetOwner?.action, statusResult) {
        case (nil, nil), (.reset, .erased), (.revoke, .protected): break
        default: throw LocalHostError.invalidResult
        }
        return LocalSnapshot(serial: serial, binding: authenticatedBinding,
                             authenticatedFeatures: authenticatedFeatures, entries: entries,
                             retirement: statusResult, protection: protection)
    }

    private func blocking<T: Sendable>(
        until end: UInt64, _ operation: @escaping @Sendable () async throws -> T
    ) throws -> T {
        guard !stopped, Self.now() < end else { throw LocalHostError.timeout }
        let box = LocalReply<T>()
        let task = Task.detached {
            do {
                try Task.checkCancellation()
                box.finish(.success(try await operation()))
            } catch { box.finish(.failure(error)) }
        }
        defer { task.cancel() }
        while !stopped {
            let now = Self.now()
            guard now < end else { throw LocalHostError.timeout }
            if let reply = box.wait(for: min(25, end - now)) {
                guard !stopped, Self.now() < end else { throw LocalHostError.timeout }
                return try reply.get()
            }
        }
        throw CancellationError()
    }

    fileprivate func io(
        _ op: UInt8, _ end: UInt64, _ input: Data, _ output: UnsafeMutablePointer<UInt8>?, _ limit: Int
    ) throws -> Int32 {
        guard !stopped else { throw CancellationError() }
        switch op {
        case 0...4:
            let bytes = try blocking(until: end) { [link] in try await link.read(op) }
            guard let bytes else { return -2 }
            return try bytes.copyResult(output, limit)
        case 5: try blocking(until: end) { [link] in try await link.check() }
        case 6: try blocking(until: end) { [link] in try await link.subscribe() }
        case 7: try blocking(until: end) { [link] in try await link.write(input) }
        case 8:
            let value = try blocking(until: end) { [link] in try await link.indicate() }
            return try value.copyResult(output, limit)
        case 9:
            guard let output, limit > 0, limit <= 512,
                  SecRandomCopyBytes(kSecRandomDefault, limit, output) == errSecSuccess else { return -1 }
            return Int32(limit)
        case 10:
            guard input.count == 4, input.allSatisfy({ $0 <= 1 }) else { return -1 }
            try blocking(until: end) { [prompt] in try await prompt(input.map { $0 != 0 }) }
        case 11:
            while !stopped {
                let now = Self.now()
                if now >= end { return 0 }
                Thread.sleep(forTimeInterval: Double(min(25, end - now)) / 1000)
            }
            throw CancellationError()
        case 12: break // perform() always joins close, even on a failed open.
        case 13:
            guard input.count == 20 else { return -1 }
            entries.append(input.withUnsafeBytes { bytes in
                .init(recordingID: UUID(uuid: bytes.loadUnaligned(as: uuid_t.self)),
                      generation: UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: 16, as: UInt32.self)))
            })
        case 17:
            guard serial == nil, authenticatedBinding == nil, input.count == 18,
                  input.prefix(16).contains(where: { $0 != 0 }) else { return -1 }
            authenticatedBinding = Data(input.prefix(16))
            authenticatedFeatures = UInt16(input[16]) | (UInt16(input[17]) << 8)
        case 16:
            guard serial == nil, protection == nil, input.count == 1, let raw = input.first,
                  let value = LocalProtectionReason(rawValue: raw) else { return -1 }
            protection = value
        case 14:
            guard serial == nil, let value = String(data: input, encoding: .utf8), !value.isEmpty
            else { return -1 }
            serial = value
        case 15:
            guard input.count == 1, statusResult == nil, let result = LocalRetirementStatus(rawValue: input[0])
            else { return -1 }
            statusResult = result
        default: return -1
        }
        return 0
    }

    fileprivate func slot(
        _ name: LMBytes, _ previous: LMBytes, _ replacement: LMBytes,
        _ output: UnsafeMutablePointer<UInt8>?, _ limit: Int
    ) throws -> Int32 {
        guard !stopped, let slots, let key = String(data: try name.copyBytes(), encoding: .utf8) else { return -1 }
        if replacement.len == 0 {
            guard var bytes = try slots.read(key) else { return -2 }
            defer { bytes.resetBytes(in: 0..<bytes.count) }
            return try bytes.copyResult(output, limit)
        }
        var expected = try previous.copyBytes()
        var value = try replacement.copyBytes()
        defer {
            expected.resetBytes(in: 0..<expected.count)
            value.resetBytes(in: 0..<value.count)
        }
        return try slots.compareExchange(key, expected: expected.isEmpty ? nil : expected, replacement: value) ? 1 : 0
    }
}

private final class LocalReply<T: Sendable>: @unchecked Sendable {
    private let done = DispatchSemaphore(value: 0)
    private var result: Result<T, Error>?
    func finish(_ value: Result<T, Error>) {
        result = value
        done.signal()
    }
    func wait(for millis: UInt64) -> Result<T, Error>? {
        done.wait(timeout: .now() + .milliseconds(Int(millis))) == .success ? result : nil
    }
}

private extension Data {
    func copyResult(_ output: UnsafeMutablePointer<UInt8>?, _ capacity: Int) throws -> Int32 {
        guard let output, count <= capacity else { throw LocalHostError.invalidResult }
        copyBytes(to: output, count: count)
        return Int32(count)
    }
}

private extension LMBytes {
    func copyBytes() throws -> Data {
        if len == 0 { return Data() }
        guard let data, (1...512).contains(len) else { throw LocalHostError.invalidResult }
        return Data(bytes: data, count: len)
    }
}

private func localProfile(
    _ context: UnsafeMutableRawPointer?, _ field: UInt8,
    _ output: UnsafeMutablePointer<UInt8>?, _ limit: Int
) -> Int32 {
    guard let context else { return -1 }
    let worker = Unmanaged<LocalWorker>.fromOpaque(context).takeUnretainedValue()
    guard worker.profileInputs.indices.contains(Int(field)) else { return -1 }
    do { return try worker.profileInputs[Int(field)].copyResult(output, limit) }
    catch { return -1 }
}

private func localIO(
    _ context: UnsafeMutableRawPointer?, _ op: UInt8, _ end: UInt64, _ input: LMBytes,
    _ output: UnsafeMutablePointer<UInt8>?, _ limit: Int
) -> Int32 {
    guard let context else { return -1 }
    let worker = Unmanaged<LocalWorker>.fromOpaque(context).takeUnretainedValue()
    do { return try worker.io(op, end, input.copyBytes(), output, limit) }
    catch { return -1 }
}

private func localSlot(
    _ context: UnsafeMutableRawPointer?, _ name: LMBytes, _ previous: LMBytes, _ replacement: LMBytes,
    _ output: UnsafeMutablePointer<UInt8>?, _ limit: Int
) -> Int32 {
    guard let context else { return -1 }
    let worker = Unmanaged<LocalWorker>.fromOpaque(context).takeUnretainedValue()
    do { return try worker.slot(name, previous, replacement, output, limit) }
    catch { return -1 }
}
#endif
