import Foundation

actor DeviceConnectionRegistry {
    private(set) var current: ConnectedDevice?
    private var connectionGeneration = UUID()
    private var replacementWaiters: [UUID: AsyncStream<Never>.Continuation] = [:]

    func set(_ device: ConnectedDevice) { replace(with: device) }
    func clear() { replace(with: nil) }

    /// Ends when the connection of this generation is gone.
    func replacement(of generation: UUID) -> AsyncStream<Never> {
        let pair = AsyncStream<Never>.makeStream()
        guard ownsGeneration(generation) else {
            pair.continuation.finish()
            return pair.stream
        }
        let id = UUID()
        replacementWaiters[id] = pair.continuation
        pair.continuation.onTermination = { @Sendable _ in
            Task { await self.removeReplacementWaiter(id) }
        }
        return pair.stream
    }

    private func replace(with device: ConnectedDevice?) {
        connectionGeneration = UUID()
        current = device
        let waiters = replacementWaiters.values
        replacementWaiters.removeAll()
        waiters.forEach { $0.finish() }
    }

    private func removeReplacementWaiter(_ id: UUID) { replacementWaiters[id] = nil }

    func generation(for device: ConnectedDevice) throws -> UUID {
        try require(device)
        return connectionGeneration
    }

    func ownsGeneration(_ generation: UUID) -> Bool { connectionGeneration == generation }

    func require(_ device: ConnectedDevice, generation: UUID) throws {
        try require(device)
        guard ownsGeneration(generation) else {
            throw BotaSDKError(code: .notConnected, operation: .readDeviceLogs, retryable: true,
                               detail: "the diagnostic connection was replaced")
        }
    }

    func require(_ device: ConnectedDevice) throws {
        guard current?.id == device.id, current?.serialNumber == device.serialNumber else {
            throw BotaSDKError(
                code: .notConnected,
                operation: .validate,
                retryable: true,
                detail: "the device is not the current verified connection"
            )
        }
    }
}
