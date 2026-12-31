import Foundation

/// Captures both the verified SDK session and the physical CoreBluetooth connection.
/// The coordinator grants exclusive access to the manager's Rust codec.
struct VerifiedDeviceLink: Sendable {
    let mapper: CoreModelMapper
    let generation: UUID
    let capacity: Int
    private let runtime: DeviceRuntime
    private let device: ConnectedDevice
    private let transport: String

    private let validateScope: @Sendable () throws -> Void

    init(runtime: DeviceRuntime, device: ConnectedDevice, mapper: CoreModelMapper, operation: BotaOperation = .provision,
         validateScope: @escaping @Sendable () throws -> Void = {}) async throws {
        self.validateScope = validateScope
        try runtime.authorize(operation)
        self.runtime = runtime
        self.device = device
        generation = try await runtime.connection.generation(for: device)
        guard let identity = await runtime.connectionIdentity(device.id) else { throw Self.lost }
        transport = identity
        let mtu = try await runtime.connectionMtu(device.id)
        guard mtu > 3 else { throw Self.lost }
        capacity = min(mtu - 3, 512)
        self.mapper = mapper
        let security = try await read(BotaBluetoothUUIDs.authService, ProtocolIdentifiers.CHAR_LINK_SECURITY)
        try mapper.validateLinkSecurity(security)
    }

    private static let lost = BotaSDKError(code: .notConnected, operation: .provision, retryable: true,
                                           detail: "Operation lost its Bluetooth connection")

    func check() async throws {
        try await checkTransport()
        try validateScope()
    }

    private func checkTransport() async throws {
        try Task.checkCancellation()
        guard await runtime.connectionIdentity(device.id) == transport,
              await runtime.connection.ownsGeneration(generation) else { throw Self.lost }
        try Task.checkCancellation()
    }

    func quarantine() async {
        await runtime.operations.quarantine(runtime.connection, generation: generation)
    }

    func version() async throws -> Int {
        let capability = try await read(BotaBluetoothUUIDs.wifiService, BotaBluetoothUUIDs.wifiGrant)
        return try mapper.wiFiProvisioningVersion(capability)
    }

    func read(_ service: String, _ characteristic: String) async throws -> Data {
        try await check()
        let bytes = try await runtime.directRead(device.id, service, characteristic)
        try await check()
        return bytes
    }

    func write(_ service: String, _ characteristic: String, _ bytes: Data, expiry: Date? = nil) async throws {
        try await check()
        if let expiry, expiry <= Date() {
            throw BotaSDKError(code: .invalidInput, operation: .provision, retryable: false, detail: "Wi-Fi grant expired")
        }
        try await runtime.directWrite(device.id, service, characteristic, bytes)
        try await check()
    }

    func subscribe(_ service: String, _ characteristic: String, afterWrite: Data? = nil) async throws -> AsyncThrowingStream<Data, Error> {
        try await check()
        return try await runtime.directSubscribe(device.id, service, characteristic, afterWrite: afterWrite)
    }

    func unsubscribe(_ service: String, _ characteristic: String) async throws {
        // The original subscription still needs cleanup after account invalidation.
        try await checkTransport()
        try await runtime.directUnsubscribe(device.id, service, characteristic)
    }
}

/// Exchange the fresh nonce for a base64-encoded, single-use grant via your authenticated server.
public typealias DeviceGrantProvider = @Sendable (_ nonceHex: String) async throws -> String

extension VerifiedDeviceLink {
    func requirePaired() async throws {
        let data = try await read(BotaBluetoothUUIDs.provisioningService, BotaBluetoothUUIDs.pairingState)
        guard data.count == 1, let code = data.first, DeviceControlManager.pairingState(code) == .paired else {
            throw BotaSDKError(code: .identityMismatch, operation: .validate, retryable: false, detail: "Device is not paired")
        }
    }

    func requestGrant(_ provider: @escaping DeviceGrantProvider) async throws -> Data {
        try await requirePaired()
        let nonce = try await read(BotaBluetoothUUIDs.authService, BotaBluetoothUUIDs.authNonce)
        guard nonce.count == 16, nonce.contains(where: { $0 != 0 }) else { throw Self.invalidGrant }
        let encoded = try await boundedGrant { try await provider(nonce.hexString) }
        try await requirePaired()
        guard encoded.utf8.count <= 1024, let bytes = Data(base64Encoded: encoded),
              bytes.base64EncodedString() == encoded else { throw Self.invalidGrant }
        try mapper.validateDeviceGrant(bytes, capacity: capacity)
        return bytes
    }

    func boundedGrant(_ issue: @escaping @Sendable () async throws -> String) async throws -> String {
        try await check()
        let pair = AsyncThrowingStream<String, Error>.makeStream()
        let task = Task {
            do {
                try await check()
                pair.continuation.yield(try await issue())
            } catch { pair.continuation.finish(throwing: Self.invalidGrant) }
        }
        let timer = Task {
            try await Task.sleep(nanoseconds: 20_000_000_000)
            pair.continuation.finish(throwing: BotaSDKError(code: .timeout, operation: .validate,
                retryable: false, detail: "Grant request timed out"))
        }
        defer { task.cancel(); timer.cancel(); pair.continuation.finish() }
        var iterator = pair.stream.makeAsyncIterator()
        let result = try await iterator.next()
        try await check()
        guard let result else { throw Self.invalidGrant }
        return result
    }

    private static let invalidGrant = BotaSDKError(code: .invalidInput, operation: .validate, retryable: false,
                                                    detail: "Fresh device grant required")
}
