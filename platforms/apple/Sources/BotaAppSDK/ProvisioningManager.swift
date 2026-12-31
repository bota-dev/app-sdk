import Foundation

public enum ProvisioningFailure: String, Equatable, Sendable {
    case invalidToken = "invalid_token"
    case storageError = "storage_error"
    case chunkError = "chunk_error"
    case alreadyPaired = "already_paired"
    case deviceBusy = "device_busy"
    case unknown
}

public struct DeprovisionResult: Equatable, Sendable {
    public let success: Bool
    public let error: ProvisioningFailure?

    public init(success: Bool, error: ProvisioningFailure? = nil) {
        self.success = success
        self.error = error
    }
}

public actor ProvisioningManager {
    private static let deprovisionCommandVariant: UInt8 = 1
    private static let deprovisionTimeoutNanoseconds: UInt64 = 30_000_000_000

    private var runtime: DeviceRuntime?
    private var activeCancellationID: UUID?

    public init() {}

    func attach(_ runtime: DeviceRuntime) { self.runtime = runtime }

    func detach() async {
        if let activeCancellationID {
            try? await runtime?.engine.cancel(activeCancellationID)
            await runtime?.operations.end(activeCancellationID)
        }
        activeCancellationID = nil
        runtime = nil
    }

    public func provision(
        _ device: ConnectedDevice,
        materialID: String,
        using provider: @escaping ProvisioningMaterialProvider
    ) async throws {
        let runtime = try configuredRuntime()
        try await runtime.connection.require(device)
        await runtime.registerProvisioning(materialID, provider)
        do {
            try await run(
                .provision(serialNumber: device.serialNumber, materialID: materialID),
                runtime: runtime
            )
            await runtime.unregisterMaterial(materialID)
        } catch {
            await runtime.unregisterMaterial(materialID)
            throw error
        }
    }

    public func writeConnectionSettings(
        _ settings: DeviceConnectionSettings,
        to device: ConnectedDevice
    ) async throws {
        let runtime = try configuredRuntime()
        try await runtime.connection.require(device)
        let operationID = UUID()
        try await runtime.operations.begin(operationID, operation: .encode)
        do {
            let data = try runtime.serializeConnectionSettings(settings, device.deviceType)
            try await runtime.directWrite(
                device.id,
                BotaBluetoothUUIDs.provisioningService,
                BotaBluetoothUUIDs.deviceSettings,
                data
            )
            await runtime.operations.end(operationID)
        } catch {
            await runtime.operations.end(operationID)
            throw error
        }
    }

    public func readConnectionSettings(
        from device: ConnectedDevice
    ) async throws -> DeviceConnectionSettings {
        let runtime = try configuredRuntime()
        try await runtime.connection.require(device)
        let operationID = UUID()
        try await runtime.operations.begin(operationID, operation: .decode)
        do {
            let data = try await runtime.directRead(
                device.id,
                BotaBluetoothUUIDs.provisioningService,
                BotaBluetoothUUIDs.deviceSettings
            )
            let settings = try runtime.parseConnectionSettings(data).settings
            await runtime.operations.end(operationID)
            return settings
        } catch {
            await runtime.operations.end(operationID)
            throw error
        }
    }

    public func deprovision(
        _ device: ConnectedDevice,
        grantBlob: String
    ) async throws -> DeprovisionResult {
        try await removeCredential(device, encoded: grantBlob, provider: nil)
    }

    public func deprovision(_ device: ConnectedDevice, grant: @escaping DeviceGrantProvider) async throws -> DeprovisionResult {
        try await removeCredential(device, encoded: nil, provider: grant)
    }

    private func removeCredential(_ device: ConnectedDevice, encoded: String?,
                                  provider: DeviceGrantProvider?) async throws -> DeprovisionResult {
        let runtime = try configuredRuntime()
        let generation = try await runtime.connection.generation(for: device)
        let operationID = UUID()
        try await runtime.operations.begin(operationID, operation: .provision)
        do {
            let link: VerifiedDeviceLink?
            if let provider {
                let current = try await VerifiedDeviceLink(runtime: runtime, device: device, mapper: CoreModelMapper())
                let grant = try await current.requestGrant(provider)
                try await current.write(BotaBluetoothUUIDs.controlService, BotaBluetoothUUIDs.deviceCommand, grant)
                link = current
            } else {
                guard let encoded, let grant = Data(base64Encoded: encoded), !grant.isEmpty else {
                    throw BotaSDKError(code: .invalidInput, operation: .validate, retryable: false,
                                       detail: "deprovision grant is not valid base64 data")
                }
                try await runtime.directWrite(device.id, BotaBluetoothUUIDs.controlService, BotaBluetoothUUIDs.deviceCommand, grant)
                link = nil
            }
            try await runtime.connection.require(device, generation: generation)
            let data = try runtime.encodeDeviceCommand(Self.deprovisionCommandVariant)
            let source = try await runtime.directSubscribe(
                device.id,
                BotaBluetoothUUIDs.provisioningService,
                BotaBluetoothUUIDs.provisioningResult
            )
            let outcome: Result<DeprovisionResult, Error>
            do {
                try await link?.check()
                try await runtime.directWrite(
                    device.id,
                    BotaBluetoothUUIDs.controlService,
                    BotaBluetoothUUIDs.deviceCommand,
                    data
                )
                let result = try await Self.awaitDeprovisionResult(source)
                try await link?.check()
                outcome = .success(result)
            } catch { outcome = .failure(error) }
            do {
                try await Task.detached {
                    if let link {
                        try await link.unsubscribe(BotaBluetoothUUIDs.provisioningService, BotaBluetoothUUIDs.provisioningResult)
                    } else {
                        try await runtime.connection.require(device, generation: generation)
                        try await runtime.directUnsubscribe(device.id, BotaBluetoothUUIDs.provisioningService,
                                                            BotaBluetoothUUIDs.provisioningResult)
                    }
                }.value
            } catch {
                await runtime.operations.quarantine(runtime.connection, generation: generation)
                throw BotaSDKError(code: .uploadOwnershipUnknown, operation: .provision, retryable: false,
                                   detail: "Deprovision cleanup uncertain. Reconnect and check pairing.")
            }
            let result = try outcome.get()
            await runtime.operations.end(operationID)
            return result
        } catch {
            await runtime.operations.end(operationID)
            throw error
        }
    }

    public func cancelCurrentOperation() async throws {
        guard let activeCancellationID else { return }
        let runtime = try configuredRuntime()
        try await runtime.engine.cancel(activeCancellationID)
        self.activeCancellationID = nil
        await runtime.operations.end(activeCancellationID)
    }

    private func run(_ command: CoreCommand, runtime: DeviceRuntime) async throws {
        guard activeCancellationID == nil else { throw operationInProgress() }
        try await runtime.operations.begin(command.cancellationID, operation: .provision)
        activeCancellationID = command.cancellationID
        do {
            try await awaitWorkflowCompletion(command, runtime: runtime)
            activeCancellationID = nil
            await runtime.operations.end(command.cancellationID)
        } catch {
            activeCancellationID = nil
            await runtime.operations.end(command.cancellationID)
            throw error
        }
    }

    private func configuredRuntime() throws -> DeviceRuntime {
        guard let runtime else {
            throw BotaSDKError(
                code: .featureUnavailable,
                operation: .validate,
                retryable: false,
                detail: "BotaDeviceClient.configure() must be called first"
            )
        }
        return runtime
    }

    private static func awaitDeprovisionResult(
        _ notifications: AsyncThrowingStream<Data, Error>
    ) async throws -> DeprovisionResult {
        try await withThrowingTaskGroup(of: DeprovisionResult.self) { group in
            group.addTask {
                for try await data in notifications {
                    guard data.count == 1, let status = data.first else {
                        throw BotaSDKError(code: .invalidInput, operation: .provision, retryable: false,
                                           detail: "Deprovision result must contain exactly one status byte")
                    }
                    return deprovisionResult(status)
                }
                throw BotaSDKError(
                    code: .unexpectedEvent,
                    operation: .provision,
                    retryable: true,
                    detail: "deprovision result subscription ended without a result"
                )
            }
            group.addTask {
                try await Task.sleep(nanoseconds: deprovisionTimeoutNanoseconds)
                throw BotaSDKError(
                    code: .timeout,
                    operation: .provision,
                    retryable: true,
                    detail: "deprovision timed out"
                )
            }
            let result = try await group.next()!
            group.cancelAll()
            return result
        }
    }

    private static func deprovisionResult(_ status: UInt8) -> DeprovisionResult {
        switch status {
        case 0: DeprovisionResult(success: true)
        case 1: DeprovisionResult(success: false, error: .invalidToken)
        case 2: DeprovisionResult(success: false, error: .storageError)
        case 3: DeprovisionResult(success: false, error: .chunkError)
        case 4: DeprovisionResult(success: false, error: .alreadyPaired)
        case 5: DeprovisionResult(success: false, error: .deviceBusy)
        default: DeprovisionResult(success: false, error: .unknown)
        }
    }

    private func operationInProgress() -> BotaSDKError {
        BotaSDKError(
            code: .operationInProgress,
            operation: .provision,
            retryable: false,
            detail: "another provisioning workflow is already active"
        )
    }
}
