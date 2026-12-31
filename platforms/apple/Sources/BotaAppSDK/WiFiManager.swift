import Foundation

public actor WiFiManager {
    private struct ActiveOperation {
        let id: UUID
        let cancel: @Sendable () -> Void
        let wait: @Sendable () async -> Void
    }

    private struct StatusObserver {
        let continuation: AsyncThrowingStream<WiFiStatusInfo, Error>.Continuation
        let lease: WiFiSubscriptionLease
        let generation: UUID
        var task: Task<Void, Never>?
    }

    private static let operationTimeoutNanoseconds: UInt64 = 30_000_000_000

    private var runtime: DeviceRuntime?
    private var secureMapper: CoreModelMapper?
    private weak var currentSetup: WiFiSetupSession?
    private var blockedGeneration: UUID?
    private var savedSnapshot: SavedWiFiList?
    private var nextCountryWriteID: UInt32 = 1
    private var usingWiFiStatus = false
    private var activeOperation: ActiveOperation?
    private var statusObservers: [UUID: StatusObserver] = [:]

    public init() {}

    func attach(_ runtime: DeviceRuntime) { self.runtime = runtime }

    func detach() async {
        currentSetup?.close()
        savedSnapshot = nil
        currentSetup = nil
        let configured = runtime
        if let operation = activeOperation {
            operation.cancel()
            await operation.wait()
            await configured?.operations.end(operation.id)
            activeOperation = nil
        }
        await stopAllStatusObservers()
        runtime = nil
    }

    // Keep the Rust request history for this manager across calls and reconnects.
    private func secureCodec() throws -> CoreModelMapper {
        if let secureMapper { return secureMapper }
        let mapper = try CoreModelMapper()
        secureMapper = mapper
        return mapper
    }

    /// Relay the current binding's signed project country before Wi-Fi setup.
    public func applyCountryConfiguration(_ device: ConnectedDevice,
                                          delivery: CountryConfigurationDelivery) async throws -> CountryConfigurationResult {
        return try await performOperation(device, operation: .provision) { runtime in
            let link = try await VerifiedDeviceLink(runtime: runtime, device: device, mapper: self.secureCodec())
            return try await self.sendCountry(device, delivery: delivery, link: link)
        }
    }

    func sendCountry(_ device: ConnectedDevice, delivery: CountryConfigurationDelivery,
                     link: VerifiedDeviceLink, deviceID: String? = nil) async throws -> CountryConfigurationResult {
        let writeID = nextCountryWriteID
        nextCountryWriteID = writeID == UInt32.max ? 1 : writeID + 1
        let version = try await link.read(BotaBluetoothUUIDs.deviceInformationService, BotaBluetoothUUIDs.firmwareRevision)
        guard var firmware = String(data: version, encoding: .utf8) else {
            throw BotaSDKError(code: .invalidInput, operation: .provision, retryable: false, detail: "invalid firmware version")
        }
        while firmware.last == "\0" { firmware.removeLast() }
        let (kind, bytes) = try link.mapper.prepareCountry(delivery, firmware: firmware, capacity: link.capacity, deviceID: deviceID)
        let writer = EncryptedUploadV2SignedBlobWriter(
            mapper: link.mapper, maximumWriteLength: { _ in link.capacity },
            subscribe: { _, commit in
                try await link.subscribe(BotaBluetoothUUIDs.storageService, BotaBluetoothUUIDs.transferSignedBlobV2,
                                         afterWrite: commit)
            },
            write: { _, frame in try await link.write(BotaBluetoothUUIDs.storageService, BotaBluetoothUUIDs.transferSignedBlobV2, frame) },
            unsubscribe: { _ in try await link.unsubscribe(BotaBluetoothUUIDs.storageService, BotaBluetoothUUIDs.transferSignedBlobV2) }
        )
        do {
            try await writer.send(peripheralID: device.id, kind: kind, writeID: writeID,
                                  document: bytes, maximumDocumentBytes: UInt16(bytes.count))
        } catch {
            if await writer.cleanupUncertain { block(link.generation) }
            try await link.check()
            if let failure = error as? BotaSDKError {
                throw BotaSDKError(code: failure.code, operation: .provision, retryable: failure.retryable,
                                   protocolStatus: failure.protocolStatus, detail: failure.detail)
            }
            throw error
        }
        try await link.check()
        return CountryConfigurationResult(bindingGeneration: delivery.bindingGeneration,
            countryAlpha2: delivery.countryAlpha2, countryRevision: delivery.countryRevision)
    }

    public func readProvisioningVersion(_ device: ConnectedDevice) async throws -> Int {
        try await performOperation(device, operation: .readStatus) { runtime in
            let link = try await VerifiedDeviceLink(runtime: runtime, device: device, mapper: self.secureCodec())
            return try await link.version()
        }
    }

    /// Obtain a fresh grant per call. Use an empty password with useSaved, or two empty fields to disconnect.
    public func configureSecure(_ device: ConnectedDevice, ssid: String, password: String, grant: WiFiConfigGrant,
                                useSaved: Bool = false) async throws -> WiFiConfigResult {
        guard !usingWiFiStatus, statusObservers.isEmpty else { throw Self.statusInUse }
        usingWiFiStatus = true
        defer { usingWiFiStatus = false }
        try grant.consume()
        let expiry = try grant.expiration()
        return try await performOperation(device, operation: .provision) { runtime in
            let link = try await VerifiedDeviceLink(runtime: runtime, device: device, mapper: self.secureCodec())
            return try await self.submit(device, ssid: ssid, password: password, grant: grant,
                                         useSaved: useSaved, expiry: expiry, link: link).result
        }
    }

    func submit(_ device: ConnectedDevice, ssid: String, password: String, grant: WiFiConfigGrant,
                useSaved: Bool, expiry: Date, link: VerifiedDeviceLink,
                target: SavedWiFiTarget? = nil) async throws -> SecureWiFiReceipt {
        savedSnapshot = nil
        let version = try await link.version()
        let nonce = try await link.read(BotaBluetoothUUIDs.authService, BotaBluetoothUUIDs.authNonce)
        let plan = try link.mapper.beginSecureWiFi(grant, version: version, nonce: nonce, serial: device.serialNumber,
            ssid: ssid, password: password, useSaved: useSaved, capacity: link.capacity, target: target)
        defer { link.mapper.releaseSecureWiFi(plan.handle) }
        let service = BotaBluetoothUUIDs.wifiService
        let status = BotaBluetoothUUIDs.wifiStatus
        let outcome: Result<SecureWiFiReceipt, Error>
        do {
            let replies = try await link.subscribe(service, status)
            for chunk in plan.chunks {
                try await link.write(service, BotaBluetoothUUIDs.wifiGrant, chunk, expiry: expiry)
            }
            try await link.write(service, BotaBluetoothUUIDs.wifiCredential, plan.credentials, expiry: expiry)
            let result = try await Self.awaitConfigResult(replies) {
                try link.mapper.acceptSecureWiFiResult($0, handle: plan.handle)
            }
            outcome = .success(result)
        } catch {
            outcome = .failure(error)
        }
        // Join cleanup even when the caller cancelled before the device answered.
        do { try await Task.detached { try await link.unsubscribe(service, status) }.value }
        catch {
            block(link.generation)
            throw Self.uncertain
        }
        try await link.check()
        let receipt = try outcome.get()
        if receipt.result == .success, grant.action == "list_saved" { savedSnapshot = receipt.list }
        return receipt
    }

    private func invalidateSavedProfiles() { savedSnapshot = nil }

    func reserveSavedTarget(_ target: SavedWiFiTarget?) throws {
        defer { savedSnapshot = nil }
        if let target, savedSnapshot?.allows(target) != true { throw WiFiSetupSession.stale }
    }

    func probeSavedWiFi(_ link: VerifiedDeviceLink) async throws -> SavedWiFiCapabilities {
        let service = BotaBluetoothUUIDs.wifiService, scan = BotaBluetoothUUIDs.wifiScan
        let probe = try link.mapper.savedWiFiProbe()
        let replies = try await link.subscribe(service, scan)
        let outcome: Result<SavedWiFiCapabilities, Error>
        do {
            try await link.write(service, scan, probe)
            outcome = .success(try await Self.awaitConfigResult(replies, timeoutNs: 1_500_000_000) {
                try link.mapper.savedWiFiCapabilities($0, capacity: link.capacity)
            })
        } catch let error as BotaSDKError where error.code == .timeout {
            outcome = .success(.init(list: false, forget: false, maxForgetSsidBytes: 0))
        } catch { outcome = .failure(error) }
        do { try await Task.detached { try await link.unsubscribe(service, scan) }.value }
        catch { block(link.generation); throw Self.uncertain }
        try await link.check()
        return try outcome.get()
    }

    private static let statusInUse = BotaSDKError(code: .operationInProgress, operation: .provision, retryable: false,
                                                  detail: "stop Wi-Fi status updates before provisioning")
    private static let uncertain = BotaSDKError(code: .uploadOwnershipUnknown, operation: .provision, retryable: false,
                                                detail: "Wi-Fi cleanup failed, disconnect before retrying")
    private func block(_ generation: UUID) { blockedGeneration = generation }

    public func configure(
        _ device: ConnectedDevice,
        ssid: String,
        password: String,
        grantBlob: String
    ) async throws -> WiFiConfigResult {
        try await performOperation(device, operation: .provision) { runtime in
            await self.invalidateSavedProfiles()
            let grant = try runtime.createWiFiGrantPacket(grantBlob)
            let credentials = try runtime.createWiFiCredentialPacket(ssid, password)
            try await runtime.directWrite(
                device.id,
                BotaBluetoothUUIDs.wifiService,
                BotaBluetoothUUIDs.wifiGrant,
                grant
            )
            return try await Self.withSubscription(
                runtime: runtime,
                deviceID: device.id,
                characteristicUUID: BotaBluetoothUUIDs.wifiStatus
            ) { notifications in
                try await runtime.directWrite(
                    device.id,
                    BotaBluetoothUUIDs.wifiService,
                    BotaBluetoothUUIDs.wifiCredential,
                    credentials
                )
                return try await Self.awaitConfigResult(notifications) { try? runtime.parseWiFiConfigResult($0) }
            }
        }
    }

    public func disconnect(_ device: ConnectedDevice) async throws -> WiFiConfigResult {
        try await performOperation(device, operation: .provision) { runtime in
            await self.invalidateSavedProfiles()
            let command = try runtime.createWiFiCredentialPacket("", "")
            return try await Self.withSubscription(
                runtime: runtime,
                deviceID: device.id,
                characteristicUUID: BotaBluetoothUUIDs.wifiStatus
            ) { notifications in
                try await runtime.directWrite(
                    device.id,
                    BotaBluetoothUUIDs.wifiService,
                    BotaBluetoothUUIDs.wifiCredential,
                    command
                )
                return try await Self.awaitConfigResult(notifications) { try? runtime.parseWiFiConfigResult($0) }
            }
        }
    }

    public func readStatus(_ device: ConnectedDevice) async throws -> WiFiStatusInfo {
        try await performOperation(device, operation: .readStatus) { runtime in
            let data = try await runtime.directRead(
                device.id,
                BotaBluetoothUUIDs.wifiService,
                BotaBluetoothUUIDs.wifiStatus
            )
            return try runtime.parseWiFiStatusInfo(data)
        }
    }

    public func statusUpdates(
        _ device: ConnectedDevice
    ) async throws -> AsyncThrowingStream<WiFiStatusInfo, Error> {
        guard !usingWiFiStatus else { throw Self.statusInUse }
        usingWiFiStatus = true
        defer { usingWiFiStatus = false }
        let runtime = try configuredRuntime()
        let generation = try await runtime.connection.generation(for: device)
        guard blockedGeneration != generation else { throw Self.uncertain }
        let source = try await runtime.directSubscribe(
            device.id,
            BotaBluetoothUUIDs.wifiService,
            BotaBluetoothUUIDs.wifiStatus
        )
        let lease = WiFiSubscriptionLease(
            runtime: runtime,
            deviceID: device.id,
            characteristicUUID: BotaBluetoothUUIDs.wifiStatus,
            generation: generation
        )
        let id = UUID()
        let pair = AsyncThrowingStream<WiFiStatusInfo, Error>.makeStream()
        statusObservers[id] = StatusObserver(continuation: pair.continuation, lease: lease, generation: generation, task: nil)
        let task = Task {
            do {
                for try await data in source {
                    pair.continuation.yield(try runtime.parseWiFiStatusInfo(data))
                }
                pair.continuation.finish()
            } catch is CancellationError {
                pair.continuation.finish()
            } catch {
                pair.continuation.finish(throwing: error)
            }
            await self.completeStatusObserver(id)
        }
        statusObservers[id]?.task = task
        pair.continuation.onTermination = { @Sendable _ in
            Task { await self.stopStatusObserver(id) }
        }
        return pair.stream
    }

    public func scanNetworks(_ device: ConnectedDevice) async throws -> DeviceWiFiScanResult {
        try await performOperation(device, operation: .readStatus) { runtime in
            let command = try runtime.createWiFiScanCommand()
            return try await Self.withSubscription(
                runtime: runtime,
                deviceID: device.id,
                characteristicUUID: BotaBluetoothUUIDs.wifiScan
            ) { notifications in
                try await runtime.directWrite(
                    device.id,
                    BotaBluetoothUUIDs.wifiService,
                    BotaBluetoothUUIDs.wifiScan,
                    command
                )
                return try await Self.awaitScanResult(notifications, runtime: runtime)
            }
        }
    }

    /// Create a new session after your server confirms the owner of this verified connection.
    /// Return JSON error bodies for authorization failures. Throw on transport failures.
    public func setupSession(
        _ device: ConnectedDevice, deviceID: String, bindingGeneration: Int64,
        post: @escaping @Sendable (String, Data) async throws -> Data,
        isCurrent: @escaping @Sendable () -> Bool
    ) async throws -> WiFiSetupSession {
        let runtime = try configuredRuntime()
        let generation = try await runtime.connection.generation(for: device)
        guard let transport = await runtime.connectionIdentity(device.id),
              await runtime.connection.ownsGeneration(generation), isCurrent(),
              (1...9_007_199_254_740_991).contains(bindingGeneration), !device.firmwareVersion.isEmpty,
              deviceID.utf8.count <= 128, deviceID.range(of: #"^dev_[a-zA-Z0-9]+\z"#, options: .regularExpression) != nil
        else { throw WiFiSetupSession.stale }
        let session = WiFiSetupSession(manager: self, device: device, generation: generation, transport: transport,
                                       deviceID: deviceID, bindingGeneration: bindingGeneration, post: post, isCurrent: isCurrent)
        currentSetup?.close()
        savedSnapshot = nil
        currentSetup = session
        return session
    }

    // Hold one lease from country synchronization through the authenticated Wi-Fi result.
    func setupOperation<T: Sendable>(
        _ session: WiFiSetupSession, configuring: Bool,
        body: @escaping @Sendable (VerifiedDeviceLink, DeviceRuntime) async throws -> T
    ) async throws -> T {
        if configuring {
            guard !usingWiFiStatus, statusObservers.isEmpty else { throw Self.statusInUse }
            usingWiFiStatus = true
        }
        defer { if configuring { usingWiFiStatus = false } }
        return try await performOperation(session.device, operation: .provision) { runtime in
            try await session.check(runtime)
            let link = try await VerifiedDeviceLink(runtime: runtime, device: session.device, mapper: self.secureCodec(),
                                                  validateScope: session.validateScope)
            try await session.check(runtime)
            let value = try await body(link, runtime)
            try await link.check()
            return value
        }
    }

    func scanOnLink(_ link: VerifiedDeviceLink, runtime: DeviceRuntime) async throws -> DeviceWiFiScanResult {
        guard blockedGeneration != link.generation else { throw Self.uncertain }
        let service = BotaBluetoothUUIDs.wifiService, scan = BotaBluetoothUUIDs.wifiScan
        let command = try runtime.createWiFiScanCommand()
        let source = try await link.subscribe(service, scan)
        let outcome: Result<DeviceWiFiScanResult, Error>
        do {
            try await link.write(service, scan, command)
            outcome = .success(try await Self.awaitScanResult(source, runtime: runtime))
        } catch { outcome = .failure(error) }
        do { try await Task.detached { try await link.unsubscribe(service, scan) }.value }
        catch { block(link.generation); throw Self.uncertain }
        try await link.check()
        return try outcome.get()
    }

    public func cancelCurrentOperation() async {
        guard let operation = activeOperation else { return }
        operation.cancel()
        await operation.wait()
        await finishOperation(operation.id, runtime: runtime)
    }

    private func performOperation<T: Sendable>(
        _ device: ConnectedDevice,
        operation: BotaOperation,
        body: @escaping @Sendable (DeviceRuntime) async throws -> T
    ) async throws -> T {
        let runtime = try configuredRuntime()
        let generation = try await runtime.connection.generation(for: device)
        guard blockedGeneration != generation else { throw Self.uncertain }
        let id = UUID()
        try await runtime.operations.begin(id, operation: operation)
        let task = Task {
            try await runtime.connection.require(device, generation: generation)
            try Task.checkCancellation()
            return try await body(runtime)
        }
        activeOperation = ActiveOperation(
            id: id,
            cancel: { task.cancel() },
            wait: { _ = try? await task.value }
        )
        do {
            let value = try await withTaskCancellationHandler {
                try await task.value
            } onCancel: {
                task.cancel()
            }
            await finishOperation(id, runtime: runtime)
            return value
        } catch is CancellationError {
            await finishOperation(id, runtime: runtime)
            throw Self.cancelled(operation)
        } catch {
            await finishOperation(id, runtime: runtime)
            throw error
        }
    }

    private func finishOperation(_ id: UUID, runtime: DeviceRuntime?) async {
        if activeOperation?.id == id { activeOperation = nil }
        await runtime?.operations.end(id)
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

    private func completeStatusObserver(_ id: UUID) async {
        guard let observer = statusObservers[id] else { return }
        if !(await observer.lease.close()) { block(observer.generation) }
        statusObservers.removeValue(forKey: id)
    }

    private func stopStatusObserver(_ id: UUID) async {
        guard let observer = statusObservers[id] else { return }
        observer.task?.cancel()
        observer.continuation.finish()
        await completeStatusObserver(id)
    }

    private func stopAllStatusObservers() async {
        for id in Array(statusObservers.keys) { await stopStatusObserver(id) }
    }

    private static func withSubscription<T: Sendable>(
        runtime: DeviceRuntime,
        deviceID: String,
        characteristicUUID: String,
        body: @escaping @Sendable (AsyncThrowingStream<Data, Error>) async throws -> T
    ) async throws -> T {
        let source = try await runtime.directSubscribe(
            deviceID,
            BotaBluetoothUUIDs.wifiService,
            characteristicUUID
        )
        let lease = WiFiSubscriptionLease(
            runtime: runtime,
            deviceID: deviceID,
            characteristicUUID: characteristicUUID
        )
        return try await withTaskCancellationHandler {
            do {
                let value = try await body(source)
                await lease.close()
                return value
            } catch {
                await lease.close()
                throw error
            }
        } onCancel: {
            Task { await lease.close() }
        }
    }

    private static func awaitConfigResult<T: Sendable>(
        _ notifications: AsyncThrowingStream<Data, Error>,
        timeoutNs: UInt64 = operationTimeoutNanoseconds,
        decode: @escaping @Sendable (Data) throws -> T?
    ) async throws -> T {
        try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask {
                for try await data in notifications {
                    if let result = try decode(data) { return result }
                }
                throw endedWithoutResult("WiFi configuration")
            }
            group.addTask {
                try await Task.sleep(nanoseconds: timeoutNs)
                throw timeout("WiFi configuration")
            }
            let result = try await group.next()!
            group.cancelAll()
            return result
        }
    }

    private static func awaitScanResult(
        _ notifications: AsyncThrowingStream<Data, Error>,
        runtime: DeviceRuntime
    ) async throws -> DeviceWiFiScanResult {
        try await withThrowingTaskGroup(of: DeviceWiFiScanResult.self) { group in
            group.addTask {
                for try await data in notifications {
                    switch try runtime.parseWiFiScanResult(data) {
                    case .pending:
                        continue
                    case let .done(result):
                        return result
                    }
                }
                throw endedWithoutResult("WiFi scan")
            }
            group.addTask {
                try await Task.sleep(nanoseconds: operationTimeoutNanoseconds)
                throw timeout("WiFi scan")
            }
            let result = try await group.next()!
            group.cancelAll()
            return result
        }
    }

    private static func timeout(_ label: String) -> BotaSDKError {
        BotaSDKError(
            code: .timeout,
            operation: .provision,
            retryable: true,
            detail: "\(label) timed out"
        )
    }

    private static func endedWithoutResult(_ label: String) -> BotaSDKError {
        BotaSDKError(
            code: .unexpectedEvent,
            operation: .provision,
            retryable: true,
            detail: "\(label) ended without a result"
        )
    }

    private static func cancelled(_ operation: BotaOperation) -> BotaSDKError {
        BotaSDKError(
            code: .cancelled,
            operation: operation,
            retryable: true,
            detail: "WiFi operation was cancelled"
        )
    }
}

private actor WiFiSubscriptionLease {
    private let runtime: DeviceRuntime
    private let deviceID: String
    private let characteristicUUID: String
    private let generation: UUID?
    private var cleanup: Task<Bool, Never>?

    init(runtime: DeviceRuntime, deviceID: String, characteristicUUID: String, generation: UUID? = nil) {
        self.runtime = runtime
        self.deviceID = deviceID
        self.characteristicUUID = characteristicUUID
        self.generation = generation
    }

    @discardableResult
    func close() async -> Bool {
        if let cleanup { return await cleanup.value }
        let task = Task.detached { [runtime, deviceID, characteristicUUID, generation] in
            if let generation, !(await runtime.connection.ownsGeneration(generation)) { return true }
            do {
                try await runtime.directUnsubscribe(deviceID, BotaBluetoothUUIDs.wifiService, characteristicUUID)
                return true
            } catch { return false }
        }
        cleanup = task
        return await task.value
    }
}
