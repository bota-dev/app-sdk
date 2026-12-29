import Foundation

/// One authenticated binding and one verified Bluetooth connection. Recreate after reconnect.
/// The callback receives only relative backend paths and request JSON, never network credentials.
public final class WiFiSetupSession: @unchecked Sendable {
    private struct Reply: Decodable {
        struct Failure: Decodable { let code: String }
        let state: String?
        let device_id: String?
        let binding_generation: Int64?
        let country_sync_result: String?
        let country_config: CountryConfigurationDelivery?
        let error: Failure?
    }

    private enum Observation {
        case applied(CountryConfigurationResult)
        case failed(String, UInt16)

        var json: [String: Any] {
            switch self {
            case let .applied(result):
                ["status": "applied", "country_alpha2": result.countryAlpha2, "country_revision": result.countryRevision]
            case let .failed(revision, status):
                ["status": "failed", "attempted_revision": revision, "result": status]
            }
        }
    }

    private let manager: WiFiManager
    let device: ConnectedDevice
    private let generation: UUID
    private let transport: String
    private let deviceID: String
    private let bindingGeneration: Int64
    private let post: @Sendable (String, Data) async throws -> Data
    private let isCurrent: @Sendable () -> Bool

    // The lock protects all mutable state. No host callback runs while the lock is held.
    private let lock = NSLock()
    private var closed = false
    private var cancel: (@Sendable () -> Void)?
    private var pending: Observation?

    init(manager: WiFiManager, device: ConnectedDevice, generation: UUID, transport: String,
         deviceID: String, bindingGeneration: Int64,
         post: @escaping @Sendable (String, Data) async throws -> Data,
         isCurrent: @escaping @Sendable () -> Bool) {
        self.manager = manager
        self.device = device
        self.generation = generation
        self.transport = transport
        self.deviceID = deviceID
        self.bindingGeneration = bindingGeneration
        self.post = post
        self.isCurrent = isCurrent
    }

    /// Pass the entire successful response from your backend's pairing confirmation.
    @discardableResult
    public func onBound(_ confirmation: Data) async throws -> CountryConfigurationResult {
        let reply = try decode(Reply.self, confirmation)
        guard reply.state == "paired", reply.device_id == deviceID,
              reply.binding_generation == bindingGeneration, reply.error == nil else { throw Self.stale }
        return try await run { link, runtime in
            try await self.synchronize(reply.country_config, link: link, runtime: runtime)
        }
    }

    /// An already paired device or a replayed confirmation can obtain a fresh signed package.
    @discardableResult
    public func onReconnect() async throws -> CountryConfigurationResult {
        try await run { link, runtime in try await self.synchronize(nil, link: link, runtime: runtime) }
    }

    /// Forward a heartbeat response requested for this session's account, device and generation.
    @discardableResult
    public func handleHeartbeat(_ response: Data) async throws -> CountryConfigurationResult? {
        let reply = try decode(Reply.self, response)
        return try await run { link, runtime in
            if reply.country_sync_result == nil, reply.country_config == nil, reply.error == nil { return nil }
            try self.validate(reply)
            if let delivery = reply.country_config {
                return try await self.synchronize(delivery, link: link, runtime: runtime)
            }
            try await self.reportPending(link)
            return nil
        }
    }

    /// Country delivery is best effort for scanning. The firmware decides if it can scan offline.
    public func scan() async throws -> DeviceWiFiScanResult {
        try await run { link, runtime in
            do { _ = try await self.synchronize(nil, link: link, runtime: runtime) }
            catch let error as BotaSDKError where [.timeout, .protocolRejected, .unsupportedCapability,
                                                    .featureUnavailable].contains(error.code) {
                try await link.check()
            }
            try await self.requireIdle(link, runtime)
            return try await self.manager.scanOnLink(link, runtime: runtime)
        }
    }

    public func connect(ssid: String, password: String) async throws -> WiFiConfigResult {
        try await configure(ssid: ssid, password: password, saved: false)
    }

    public func connectSaved(ssid: String) async throws -> WiFiConfigResult {
        try await configure(ssid: ssid, password: "", saved: true)
    }

    /// Disconnect uses a fresh grant even when the country service is unavailable.
    public func disconnect() async throws -> WiFiConfigResult {
        try await configure(ssid: nil, password: "", saved: false)
    }

    public func status() async throws -> WiFiStatusInfo {
        try await run(requireIdle: false) { link, runtime in
            let bytes = try await link.read(BotaBluetoothUUIDs.wifiService, BotaBluetoothUUIDs.wifiStatus)
            return try runtime.parseWiFiStatusInfo(bytes)
        }
    }

    /// Call when leaving the account, unpairing, or losing the connection.
    public func close() {
        let stop = lock.withLock {
            closed = true
            pending = nil
            return cancel
        }
        stop?()
    }

    public func savedCapabilities() async throws -> SavedWiFiCapabilities {
        try await run { link, _ in try await self.manager.probeSavedWiFi(link) }
    }

    public func listSaved() async throws -> SavedWiFiList {
        let reply = try await manageSaved(nil)
        guard reply.result == .success, let list = reply.list else {
            throw BotaSDKError(code: .protocolRejected, operation: .provision, retryable: false,
                               detail: "Device did not return an authorized Wi-Fi list")
        }
        return list
    }

    /// Use the exact snapshot, reference and SSID from a personal entry. Refresh after every attempt.
    public func forget(snapshotID: String, reference: Int, ssid: String) async throws -> WiFiConfigResult {
        try await manageSaved(.init(snapshotID: snapshotID, reference: reference, ssid: ssid)).result
    }

    private func manageSaved(_ target: SavedWiFiTarget?) async throws -> SecureWiFiReceipt {
        try await run(configuring: true) { link, runtime in
            try await self.manager.reserveSavedTarget(target)
            let capabilities = try await self.manager.probeSavedWiFi(link)
            guard capabilities.list, target == nil || capabilities.forget,
                  (target?.ssid.utf8.count ?? 0) <= capabilities.maxForgetSsidBytes else {
                throw BotaSDKError(code: .unsupportedCapability, operation: .provision, retryable: false,
                                   detail: "Saved Wi-Fi management unavailable")
            }
            let grant = try await self.grant(target == nil ? "list_saved" : "forget", link: link, runtime: runtime)
            return try await self.manager.submit(self.device, ssid: target?.ssid ?? "", password: "", grant: grant,
                useSaved: false, expiry: grant.expiration(), link: link, target: target)
        }
    }

    private func grant(_ action: String, link: VerifiedDeviceLink, runtime: DeviceRuntime) async throws -> WiFiConfigGrant {
        let version = try await link.version()
        let nonce = try await link.read(BotaBluetoothUUIDs.authService, BotaBluetoothUUIDs.authNonce)
        guard nonce.count == 16, nonce.contains(where: { $0 != 0 }) else { throw Self.invalid }
        let hex = nonce.map { String(format: "%02x", $0) }.joined()
        let body = try JSONSerialization.data(withJSONObject: [
            "protocol_version": version, "auth_nonce": hex, "action": action,
            "binding_generation": self.bindingGeneration,
        ] as [String: Any])
        let bytes = try await self.request("wifi-config/grant", body, link: link)
        let grant = try self.decode(WiFiConfigGrant.self, bytes)
        guard grant.bindingGeneration == self.bindingGeneration, grant.serialNumber == self.device.serialNumber,
              grant.action == action, grant.authNonce == hex, grant.format == "bota-wifi-config-v\(version)"
        else { throw Self.stale }
        try grant.consume()
        try await self.requireIdle(link, runtime)
        return grant
    }

    private func configure(ssid: String?, password: String, saved: Bool) async throws -> WiFiConfigResult {
        guard ssid?.isEmpty != true else { throw Self.invalid }
        let action = ssid == nil ? "disconnect" : "set"
        return try await run(configuring: true) { link, runtime in
            if ssid != nil { _ = try await self.synchronize(nil, link: link, runtime: runtime) }
            try await self.requireIdle(link, runtime)
            let grant = try await self.grant(action, link: link, runtime: runtime)
            return try await self.manager.submit(self.device, ssid: ssid ?? "", password: password, grant: grant,
                                                 useSaved: saved, expiry: grant.expiration(), link: link).result
        }
    }

    private func synchronize(_ initial: CountryConfigurationDelivery?, link: VerifiedDeviceLink,
                             runtime: DeviceRuntime) async throws -> CountryConfigurationResult {
        let delivery: CountryConfigurationDelivery
        if let initial {
            delivery = initial
        } else {
            let reply = try await heartbeat(force: true, link: link)
            guard let fresh = reply.country_config else { throw Self.unavailable }
            delivery = fresh
        }
        guard delivery.bindingGeneration == bindingGeneration, delivery.expectedFirmwareVersion == device.firmwareVersion
        else { throw Self.stale }
        try await requireIdle(link, runtime)
        let result: CountryConfigurationResult
        do {
            result = try await manager.sendCountry(device, delivery: delivery, link: link, deviceID: deviceID)
        } catch let error as BotaSDKError {
            if error.code == .protocolRejected, let status = error.protocolStatus, status != 0 {
                lock.withLock { pending = .failed(delivery.countryRevision, status) }
                try await reportPending(link)
            }
            throw error
        }
        lock.withLock { pending = .applied(result) }
        try await reportPending(link)
        return result
    }

    private func heartbeat(force: Bool, link: VerifiedDeviceLink) async throws -> Reply {
        var body: [String: Any] = ["binding_generation": bindingGeneration,
                                   "firmware_version": device.firmwareVersion, "force": force]
        body["state"] = lock.withLock { pending?.json }
        let data = try JSONSerialization.data(withJSONObject: body)
        let response = try await request("country-sync", data, link: link)
        let reply = try decode(Reply.self, response)
        try validate(reply)
        lock.withLock { pending = nil }
        return reply
    }

    private func reportPending(_ link: VerifiedDeviceLink) async throws {
        guard let state = lock.withLock({ pending }) else { return }
        do {
            let reply = try await heartbeat(force: false, link: link)
            if let target = reply.country_config, case let .applied(applied) = state {
                guard target.countryRevision == applied.countryRevision,
                      target.countryAlpha2 == applied.countryAlpha2,
                      target.expectedFirmwareVersion == device.firmwareVersion else { throw Self.stale }
            }
        } catch let error as BotaSDKError where error.code == .featureUnavailable || error.code == .timeout {
            // Retry the observation with the next heartbeat. A missing cloud ACK is not a failed device result.
            try await link.check()
        }
    }

    private func validate(_ reply: Reply) throws {
        guard reply.country_sync_result != "stale_binding",
              !["stale_binding", "not_found", "unauthorized", "forbidden", "expired", "session_expired"].contains(reply.error?.code ?? ""),
              reply.device_id.map({ $0 == deviceID }) ?? true,
              reply.binding_generation.map({ $0 == bindingGeneration }) ?? true,
              reply.country_config.map({ $0.bindingGeneration == bindingGeneration }) ?? true else { throw Self.stale }
        if reply.country_sync_result == "unavailable" || reply.error != nil { throw Self.unavailable }
        guard reply.country_sync_result == "accepted" else { throw Self.invalid }
    }

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        guard data.count <= 64 * 1024, let value = try? JSONDecoder().decode(type, from: data)
        else { throw Self.invalid }
        return value
    }

    private func request(_ endpoint: String, _ body: Data, link: VerifiedDeviceLink) async throws -> Data {
        try await link.check()
        let path = "/api/devices/\(deviceID)/\(endpoint)"
        // A host may ignore cancellation. Its late response must never resume the BLE workflow.
        let pair = AsyncThrowingStream<Data, Error>.makeStream()
        let request = Task { [post] in
            do {
                try Task.checkCancellation()
                pair.continuation.yield(try await post(path, body))
            }
            catch { pair.continuation.finish(throwing: Self.unavailable) }
        }
        let timer = Task {
            try await Task.sleep(nanoseconds: 20_000_000_000)
            pair.continuation.finish(throwing: BotaSDKError(code: .timeout, operation: .provision, retryable: true,
                                                          detail: "Wi-Fi backend request timed out"))
        }
        defer { request.cancel(); timer.cancel(); pair.continuation.finish() }
        var iterator = pair.stream.makeAsyncIterator()
        let response = try await iterator.next()
        try await link.check()
        guard let response else { throw Self.unavailable }
        return response
    }

    private func run<T: Sendable>(
        configuring: Bool = false, requireIdle: Bool = true,
        _ body: @escaping @Sendable (VerifiedDeviceLink, DeviceRuntime) async throws -> T
    ) async throws -> T {
        try validateScope()
        let task = try lock.withLock {
            guard !closed else { throw Self.stale }
            guard cancel == nil else {
                throw BotaSDKError(code: .operationInProgress, operation: .provision,
                                   retryable: true, detail: "Wi-Fi setup is already active")
            }
            let task = Task {
                try await manager.setupOperation(self, configuring: configuring) { link, runtime in
                    if requireIdle { try await self.requireIdle(link, runtime) }
                    return try await body(link, runtime)
                }
            }
            cancel = { task.cancel() }
            return task
        }
        defer { lock.withLock { cancel = nil } }
        return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
    }

    private func requireIdle(_ link: VerifiedDeviceLink, _ runtime: DeviceRuntime) async throws {
        try await link.check()
        let pairing = try await link.read(BotaBluetoothUUIDs.provisioningService, BotaBluetoothUUIDs.pairingState)
        guard pairing.count == 1, let value = pairing.first, DeviceControlManager.pairingState(value) == .paired else { throw Self.stale }
        let status = try await runtime.readStatus(device.id)
        try await link.check()
        guard case let .known(state) = status.state, !status.flags.syncActive,
              ![.ota, .syncing, .uploading].contains(state)
        else { throw BotaSDKError(code: .deviceBusy, operation: .provision, retryable: true,
                                  detail: "Wait for the device transfer or update to finish") }
    }

    func check(_ runtime: DeviceRuntime) async throws {
        guard await runtime.connection.ownsGeneration(generation), await runtime.connectionIdentity(device.id) == transport
        else { throw Self.stale }
        try validateScope()
    }

    func validateScope() throws {
        try Task.checkCancellation()
        guard !lock.withLock({ closed }), isCurrent() else { throw Self.stale }
    }

    static let stale = BotaSDKError(code: .identityMismatch, operation: .provision, retryable: false,
                                    detail: "Check the account, pairing and Bluetooth connection before Wi-Fi setup")
    private static let invalid = BotaSDKError(code: .invalidInput, operation: .provision, retryable: false,
                                              detail: "Invalid Wi-Fi setup input or response")
    private static let unavailable = BotaSDKError(code: .featureUnavailable, operation: .provision, retryable: true,
                                                   detail: "The Wi-Fi setup backend is unavailable")
}
