import Foundation

/// A serial number identifies the device. The protected read must prove the
/// physical connection that supplied it, even when a peripheral ID is reused.
struct BLELinkAdmission: Sendable {
    let transport: String
    private let operation: BotaOperation
    private let identity: @Sendable () async -> String?

    init(operation: BotaOperation, identity: @escaping @Sendable () async -> String?) async throws {
        guard let transport = await identity() else { throw Self.lost(operation) }
        self.transport = transport
        self.operation = operation
        self.identity = identity
    }

    func requireCurrent() async throws {
        guard await identity() == transport else { throw Self.lost(operation) }
        try Task.checkCancellation()
    }

    func verify(
        delay: @escaping @Sendable (UInt64) async throws -> Void = {
            try await Task.sleep(nanoseconds: $0 * 1_000_000)
        },
        read: @escaping @Sendable (String, String) async throws -> Data
    ) async throws {
        try await requireCurrent()
        do {
            // Allow time for the system pairing prompt after public discovery.
            let proof = try await withThrowingTaskGroup(of: Data.self) { group in
                group.addTask {
                    try await read(BotaBluetoothUUIDs.authService, ProtocolIdentifiers.CHAR_LINK_SECURITY)
                }
                group.addTask {
                    try await delay(60_000)
                    throw BotaSDKError(code: .timeout, operation: operation, retryable: true,
                                       detail: "Bluetooth link security verification timed out")
                }
                defer { group.cancelAll() }
                return try await group.next()!
            }
            try await requireCurrent()
            try CoreModelMapper().validateLinkSecurity(proof)
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as BotaSDKError {
            throw BotaSDKError(code: error.code, operation: operation, retryable: error.retryable,
                               protocolStatus: error.protocolStatus, detail: error.detail)
        } catch CentralDriverError.characteristicNotFound, CentralDriverError.serviceNotFound {
            throw BotaSDKError(code: .unsupportedCapability, operation: operation, retryable: false,
                               detail: "Device firmware does not expose LINK_SECURITY")
        } catch CentralDriverError.disconnected, CentralDriverError.peripheralNotFound, CentralDriverError.bluetoothUnavailable {
            throw Self.lost(operation)
        } catch {
            throw BotaSDKError(code: .connectionFailed, operation: operation, retryable: true,
                               detail: "Protected Bluetooth link security read failed")
        }
    }

    private static func lost(_ operation: BotaOperation) -> BotaSDKError {
        BotaSDKError(code: .notConnected, operation: operation, retryable: true,
                     detail: "Bluetooth connection changed during verification")
    }
}
