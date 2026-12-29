import Foundation

public enum DeviceAPIEnvironment: Sendable {
    case development
    case gamma
    case production
}

enum RecordingControlCommand: UInt64, Sendable {
    case start = 1, stop, pause, resume
}

public actor DeviceControlManager {
    private struct RecordingStateObserver {
        let continuation: AsyncThrowingStream<RecordingState, Error>.Continuation
        let lease: RecordingControlSubscriptionLease
        var task: Task<Void, Never>?
    }

    private static let operationTimeoutNanoseconds: UInt64 = 30_000_000_000

    private let grantTimeoutNanoseconds: UInt64
    private var runtime: DeviceRuntime?
    private var uncertainRecording: UUID?
    private var format: (generation: UUID, atomic: Bool?)?
    private var recordingStateObservers: [UUID: RecordingStateObserver] = [:]

    public init() { grantTimeoutNanoseconds = 15_000_000_000 }
    init(grantTimeoutNanoseconds: UInt64) { self.grantTimeoutNanoseconds = grantTimeoutNanoseconds }

    func attach(_ runtime: DeviceRuntime) { self.runtime = runtime }
    func detach() async {
        await stopAllRecordingStateObservers()
        runtime = nil
    }

    public func isProvisioned(_ device: ConnectedDevice) async throws -> Bool {
        try await readPairingState(from: device) == .paired
    }

    public func readPairingState(from device: ConnectedDevice) async throws -> PairingState {
        try await performOperation(device, operation: .decode) { runtime in
            let data = try await runtime.directRead(
                device.id,
                BotaBluetoothUUIDs.provisioningService,
                BotaBluetoothUUIDs.pairingState
            )
            guard data.count == 1, let value = data.first else { throw Self.invalid("invalid pairing state") }
            return Self.pairingState(value)
        }
    }

    public func readPublicKey(from device: ConnectedDevice) async throws -> String? {
        try await performOperation(device, operation: .decode) { runtime in
            guard let data = try? await runtime.directRead(
                device.id,
                BotaBluetoothUUIDs.authService,
                BotaBluetoothUUIDs.devicePublicKey
            ), data.count == 64 else { return nil }
            return data.hexString
        }
    }

    public func readAuthNonce(from device: ConnectedDevice) async throws -> String? {
        try await performOperation(device, operation: .decode) { runtime in
            guard let data = try? await runtime.directRead(
                device.id,
                BotaBluetoothUUIDs.authService,
                BotaBluetoothUUIDs.authNonce
            ), data.count == 16 else { return nil }
            return data.hexString
        }
    }

    public func setAPIEndpoint(
        _ environment: DeviceAPIEnvironment,
        on device: ConnectedDevice
    ) async throws {
        try await write(
            Data([Self.endpointCode(environment)]),
            service: BotaBluetoothUUIDs.provisioningService,
            characteristic: BotaBluetoothUUIDs.apiEndpoint,
            to: device
        )
    }

    public func deliverCertificate(
        _ certificatePEM: String,
        privateKeyPEM: String,
        to device: ConnectedDevice
    ) async throws {
        try await performOperation(device, operation: .encode) { runtime in
            let payload = Data("\(certificatePEM.trimmingCharacters(in: .whitespacesAndNewlines))\n\(privateKeyPEM.trimmingCharacters(in: .whitespacesAndNewlines))\n".utf8)
            let chunks = try runtime.createProvisioningChunks(payload, device.mtu)
            for chunk in chunks {
                try await runtime.directWrite(
                    device.id,
                    BotaBluetoothUUIDs.authService,
                    BotaBluetoothUUIDs.deviceCertificate,
                    chunk
                )
            }
        }
    }

    public func deliverBackendPublicKey(_ publicKey: Data, to device: ConnectedDevice) async throws {
        guard publicKey.count == 32 else { throw Self.invalid("backend public key must be 32 bytes") }
        try await write(
            publicKey,
            service: BotaBluetoothUUIDs.authService,
            characteristic: BotaBluetoothUUIDs.backendPublicKey,
            to: device
        )
    }

    public func writeGrant(_ grantBlob: String, to device: ConnectedDevice) async throws {
        let grant = try Self.grantData(grantBlob)
        try await write(
            grant,
            service: BotaBluetoothUUIDs.controlService,
            characteristic: BotaBluetoothUUIDs.deviceCommand,
            to: device
        )
    }

    public func requestStartRecording(
        _ device: ConnectedDevice,
        grantBlob: String
    ) async throws -> RecordingControlResult {
        try await requestRecordingControl(.start, device: device, grantBlob: grantBlob)
    }

    /// Reads a fresh nonce, asks `fetchGrant` for the matching grant and starts the recording. The device stays
    /// reserved throughout, so no other operation can use up the nonce. `fetchGrant` receives the nonce as 32 hex
    /// characters and has 15 seconds. It must not call the SDK for this device. Its answer is discarded after a
    /// timeout, a cancellation or a disconnect. Retry with a new call.
    public func requestStartRecording(
        _ device: ConnectedDevice,
        fetchGrant: @escaping @Sendable (_ nonce: String) async throws -> String
    ) async throws -> RecordingControlResult {
        try await requestRecordingControl(.start, device: device, fetchGrant: fetchGrant)
    }

    public func requestStopRecording(
        _ device: ConnectedDevice,
        grantBlob: String
    ) async throws -> RecordingControlResult {
        try await requestRecordingControl(.stop, device: device, grantBlob: grantBlob)
    }

    /// Stops the recording. See `requestStartRecording(_:fetchGrant:)` for the rules of `fetchGrant`.
    public func requestStopRecording(
        _ device: ConnectedDevice,
        fetchGrant: @escaping @Sendable (_ nonce: String) async throws -> String
    ) async throws -> RecordingControlResult {
        try await requestRecordingControl(.stop, device: device, fetchGrant: fetchGrant)
    }

    public func readRecordingActivity(from device: ConnectedDevice) async throws -> RecordingActivity? {
        try await performOperation(device, operation: .decode) { runtime in
            let link = try await VerifiedDeviceLink(runtime: runtime, device: device, mapper: CoreModelMapper(), operation: .decode)
            return try await self.readActivity(link)
        }
    }

    /// Verifies idle activity before and after fetching the grant and checks the new recording after the receipt.
    public func requestStartRecordingWhenIdle(
        _ device: ConnectedDevice,
        grant: @escaping DeviceGrantProvider
    ) async throws -> RecordingControlResult {
        try await authorizedControl(.start, device, expected: nil, grant: grant)
    }

    public func requestStopRecording(_ device: ConnectedDevice, recordingUUID: String,
                                     grant: @escaping DeviceGrantProvider) async throws -> RecordingControlResult {
        try await authorizedControl(.stop, device, expected: recordingUUID, grant: grant)
    }

    public func requestPauseRecording(_ device: ConnectedDevice, recordingUUID: String,
                                      grant: @escaping DeviceGrantProvider) async throws -> RecordingControlResult {
        try await authorizedControl(.pause, device, expected: recordingUUID, grant: grant)
    }

    public func requestResumeRecording(_ device: ConnectedDevice, recordingUUID: String,
                                       grant: @escaping DeviceGrantProvider) async throws -> RecordingControlResult {
        try await authorizedControl(.resume, device, expected: recordingUUID, grant: grant)
    }

    public func readRecordingState(from device: ConnectedDevice) async throws -> RecordingState {
        try await performOperation(device, operation: .readStatus) { runtime in
            let data = try await runtime.directRead(
                device.id,
                BotaBluetoothUUIDs.controlService,
                BotaBluetoothUUIDs.recordingStatus
            )
            return try runtime.parseRecordingState(data)
        }
    }

    public func recordingStateUpdates(
        for device: ConnectedDevice
    ) async throws -> AsyncThrowingStream<RecordingState, Error> {
        let runtime = try configuredRuntime()
        try await runtime.connection.require(device)
        let source = try await runtime.directSubscribe(
            device.id,
            BotaBluetoothUUIDs.controlService,
            BotaBluetoothUUIDs.recordingStatus
        )
        let lease = RecordingControlSubscriptionLease(runtime: runtime, deviceID: device.id)
        let id = UUID()
        let pair = AsyncThrowingStream<RecordingState, Error>.makeStream()
        recordingStateObservers[id] = RecordingStateObserver(
            continuation: pair.continuation,
            lease: lease,
            task: nil
        )
        let task = Task {
            do {
                for try await data in source {
                    guard data.count == 18 || data.count == 22 || data.count == 23 else { continue }
                    pair.continuation.yield(try runtime.parseRecordingState(data))
                }
                pair.continuation.finish()
            } catch is CancellationError {
                pair.continuation.finish()
            } catch {
                pair.continuation.finish(throwing: error)
            }
            await self.completeRecordingStateObserver(id)
        }
        recordingStateObservers[id]?.task = task
        pair.continuation.onTermination = { @Sendable _ in
            Task { await self.stopRecordingStateObserver(id) }
        }
        return pair.stream
    }

    public func syncTime(
        _ date: Date = Date(),
        timezoneOffsetMinutes: Int16? = nil,
        to device: ConnectedDevice
    ) async throws {
        guard date.timeIntervalSince1970 >= 0 else { throw Self.invalid("time sync date is before 1970") }
        let milliseconds = date.timeIntervalSince1970 * 1_000
        guard milliseconds <= Double(UInt64.max) else { throw Self.invalid("time sync date is out of range") }
        let offset = timezoneOffsetMinutes ?? Int16(
            clamping: TimeZone.current.secondsFromGMT(for: date) / 60
        )
        try await performOperation(device, operation: .encode) { runtime in
            let data = try runtime.createTimeSyncData(UInt64(milliseconds.rounded(.down)), offset)
            try await runtime.directWrite(
                device.id,
                BotaBluetoothUUIDs.controlService,
                BotaBluetoothUUIDs.timeSync,
                data
            )
        }
    }

    private func write(
        _ data: Data,
        service: String,
        characteristic: String,
        to device: ConnectedDevice
    ) async throws {
        try await performOperation(device, operation: .encode) { runtime in
            try await runtime.directWrite(device.id, service, characteristic, data)
        }
    }

    private func requestRecordingControl(
        _ command: RecordingControlCommand,
        device: ConnectedDevice,
        grantBlob: String
    ) async throws -> RecordingControlResult {
        let grant = try Self.grantData(grantBlob)
        return try await authorizedRecordingControl(command, device: device) { _ in grant }
    }

    private func requestRecordingControl(
        _ command: RecordingControlCommand,
        device: ConnectedDevice,
        fetchGrant: @escaping @Sendable (String) async throws -> String
    ) async throws -> RecordingControlResult {
        let timeout = grantTimeoutNanoseconds
        return try await authorizedRecordingControl(command, device: device) { runtime in
            let generation = try await runtime.connection.generation(for: device)
            let nonce = try await runtime.directRead(
                device.id,
                BotaBluetoothUUIDs.authService,
                BotaBluetoothUUIDs.authNonce
            )
            guard nonce.count == 16, nonce.contains(where: { $0 != 0 }) else {
                throw Self.recordingControlFailure(.unexpectedEvent, "the device returned no usable auth nonce")
            }
            let hexNonce = nonce.hexString
            let grantBlob = try await Self.awaitGrant(
                replaced: await runtime.connection.replacement(of: generation),
                timeoutNanoseconds: timeout
            ) { try await fetchGrant(hexNonce) }
            try Task.checkCancellation()
            guard await runtime.connection.ownsGeneration(generation) else { throw Self.replacedConnection() }
            return try Self.grantData(grantBlob)
        }
    }

    /// Stops waiting on time even when `fetch` ignores its cancellation.
    private static func awaitGrant(
        replaced: AsyncStream<Never>,
        timeoutNanoseconds: UInt64,
        fetch: @escaping @Sendable () async throws -> String
    ) async throws -> String {
        let outcome = AsyncThrowingStream<String, Error>.makeStream()
        let request = Task {
            do {
                outcome.continuation.yield(try await fetch())
                outcome.continuation.finish()
            } catch {
                outcome.continuation.finish(throwing: error)
            }
        }
        let deadline = Task {
            try await Task.sleep(nanoseconds: timeoutNanoseconds)
            outcome.continuation.finish(
                throwing: recordingControlFailure(.timeout, "the recording grant request timed out")
            )
        }
        let loss = Task {
            for await _ in replaced {}
            try Task.checkCancellation()
            outcome.continuation.finish(throwing: replacedConnection())
        }
        defer {
            request.cancel()
            deadline.cancel()
            loss.cancel()
        }
        for try await grant in outcome.stream { return grant }
        throw CancellationError()
    }

    private func authorizedRecordingControl(
        _ command: RecordingControlCommand,
        device: ConnectedDevice,
        authorize: @escaping @Sendable (DeviceRuntime) async throws -> Data
    ) async throws -> RecordingControlResult {
        try await performOperation(device, operation: .encode, recordingControl: command == .stop) { runtime in
            try await self.allowRecording(device)
            let grant = try await authorize(runtime)
            try await runtime.directWrite(
                device.id,
                BotaBluetoothUUIDs.controlService,
                BotaBluetoothUUIDs.deviceCommand,
                grant
            )
            if command == .stop { try await runtime.delay(50) }
            return try await Self.withRecordingSubscription(runtime: runtime, deviceID: device.id) {
                notifications in
                if command == .stop { try await runtime.delay(50) }
                try await runtime.directWrite(
                    device.id,
                    BotaBluetoothUUIDs.controlService,
                    BotaBluetoothUUIDs.recordingControl,
                    try runtime.createRecordingControlCommand(command)
                )
                return try await Self.awaitRecordingControlResult(notifications, runtime: runtime, expectedActive: command == .start)
            }
        }
    }

    private func performOperation<T: Sendable>(
        _ device: ConnectedDevice,
        operation: BotaOperation,
        recordingControl: Bool = false,
        body: @escaping @Sendable (DeviceRuntime) async throws -> T
    ) async throws -> T {
        let runtime = try configuredRuntime()
        try await runtime.connection.require(device)
        let id = UUID()
        try await runtime.operations.begin(id, operation: operation, recordingControl: recordingControl)
        do {
            let value = try await body(runtime)
            await runtime.operations.end(id)
            return value
        } catch {
            await runtime.operations.end(id)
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

    private func completeRecordingStateObserver(_ id: UUID) async {
        guard let observer = recordingStateObservers.removeValue(forKey: id) else { return }
        await observer.lease.close()
    }

    private func stopRecordingStateObserver(_ id: UUID) async {
        guard let observer = recordingStateObservers.removeValue(forKey: id) else { return }
        observer.task?.cancel()
        observer.continuation.finish()
        await observer.lease.close()
    }

    private func stopAllRecordingStateObservers() async {
        let observers = recordingStateObservers
        recordingStateObservers.removeAll()
        for observer in observers.values {
            observer.task?.cancel()
            observer.continuation.finish()
            await observer.lease.close()
        }
    }

    private static func withRecordingSubscription<T: Sendable>(
        runtime: DeviceRuntime,
        deviceID: String,
        body: @escaping @Sendable (AsyncThrowingStream<Data, Error>) async throws -> T
    ) async throws -> T {
        let source = try await runtime.directSubscribe(
            deviceID,
            BotaBluetoothUUIDs.controlService,
            BotaBluetoothUUIDs.recordingStatus
        )
        let lease = RecordingControlSubscriptionLease(runtime: runtime, deviceID: deviceID)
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

    private static func awaitRecordingControlResult(
        _ notifications: AsyncThrowingStream<Data, Error>,
        runtime: DeviceRuntime,
        expectedActive: Bool
    ) async throws -> RecordingControlResult {
        try await withThrowingTaskGroup(of: RecordingControlResult.self) { group in
            group.addTask {
                for try await data in notifications {
                    if data.count == 22 || data.count == 23 { continue }
                    if data.count == 18 {
                        guard try runtime.parseRecordingState(data).active == expectedActive else { continue }
                    }
                    return try runtime.parseRecordingControlResult(data)
                }
                throw BotaSDKError(
                    code: .unexpectedEvent,
                    operation: .encode,
                    retryable: true,
                    detail: "Recording control ended without a result"
                )
            }
            group.addTask {
                try await Task.sleep(nanoseconds: operationTimeoutNanoseconds)
                throw BotaSDKError(
                    code: .timeout,
                    operation: .encode,
                    retryable: true,
                    detail: "Recording control timed out"
                )
            }
            let result = try await group.next()!
            group.cancelAll()
            return result
        }
    }

    private static func recordingControlFailure(_ code: BotaSDKErrorCode, _ detail: String) -> BotaSDKError {
        BotaSDKError(code: code, operation: .encode, retryable: true, detail: detail)
    }

    private static func replacedConnection() -> BotaSDKError {
        recordingControlFailure(.notConnected, "the device connection ended during the recording grant request")
    }

    private static func grantData(_ value: String) throws -> Data {
        guard let data = Data(base64Encoded: value), !data.isEmpty else {
            throw invalid("grant blob is not valid base64 data")
        }
        return data
    }

    static func pairingState(_ value: UInt8) -> PairingState {
        switch value {
        case 0: .unpaired
        case 1: .pairing
        case 2: .paired
        case 3: .error
        default: .unknown(value)
        }
    }

    private static func endpointCode(_ environment: DeviceAPIEnvironment) -> UInt8 {
        switch environment {
        case .development: 0
        case .production: 1
        case .gamma: 2
        }
    }

    private static func invalid(_ detail: String) -> BotaSDKError {
        BotaSDKError(
            code: .invalidInput,
            operation: .validate,
            retryable: false,
            detail: detail
        )
    }
}

private actor RecordingControlSubscriptionLease {
    private let runtime: DeviceRuntime
    private let deviceID: String
    private var closed = false

    init(runtime: DeviceRuntime, deviceID: String) {
        self.runtime = runtime
        self.deviceID = deviceID
    }

    func close() async {
        guard !closed else { return }
        closed = true
        try? await runtime.directUnsubscribe(
            deviceID,
            BotaBluetoothUUIDs.controlService,
            BotaBluetoothUUIDs.recordingStatus
        )
    }
}

extension Data {
    var hexString: String { map { String(format: "%02x", $0) }.joined() }
}

extension DeviceControlManager {
    private func allowRecording(_ device: ConnectedDevice) async throws {
        let generation = try await configuredRuntime().connection.generation(for: device)
        guard uncertainRecording != generation else { throw Self.unconfirmed }
    }

    private static let unconfirmed = BotaSDKError(code: .unexpectedEvent, operation: .encode, retryable: false,
        detail: "Recording transition unconfirmed. Reconnect and check the recording before retrying.")

    private func negotiateFormat(_ link: VerifiedDeviceLink) async throws -> Bool {
        if let format, format.generation == link.generation {
            guard let atomic = format.atomic else { throw Self.unconfirmed }
            return atomic
        }
        let settings = BotaBluetoothUUIDs.deviceSettings, service = BotaBluetoothUUIDs.provisioningService
        let plan = try link.mapper.recordingFormat()
        guard link.capacity + 3 >= plan.minimumMTU else { return false }
        let offered: String?
        do { offered = try link.mapper.recordingFormat(await link.read(service, settings)).state }
        catch CentralDriverError.characteristicNotFound(settings) { try await link.check(); return false }
        catch CentralDriverError.serviceNotFound(service) { try await link.check(); return false }
        if offered == "legacy" { format = (link.generation, false); return false }
        format = (link.generation, nil)
        guard offered == "selectable" else { throw Self.unconfirmed }
        try await link.write(service, settings, plan.selection)
        let confirmed = try link.mapper.recordingFormat(await link.read(service, settings)).state
        guard confirmed == "selected" || confirmed == "selectable" else { throw Self.unconfirmed }
        format = (link.generation, confirmed == "selected")
        return confirmed == "selected"
    }

    private func readActivity(_ link: VerifiedDeviceLink) async throws -> RecordingActivity? {
        try await link.requirePaired()
        let atomic = try await negotiateFormat(link)
        let service = BotaBluetoothUUIDs.controlService, characteristic = BotaBluetoothUUIDs.recordingStatus
        var before = try await link.read(service, characteristic)
        var capability = Data()
        if uncertainRecording != link.generation {
            do { capability = try await link.read(service, ProtocolIdentifiers.CHAR_RECORDING_CAPABILITIES) }
            catch CentralDriverError.characteristicNotFound(ProtocolIdentifiers.CHAR_RECORDING_CAPABILITIES) {
                try await link.check()
            }
        }
        if let result = try link.mapper.recordingActivity(before: before, capability: capability, capacity: link.capacity) {
            return atomic ? result : nil
        }
        if atomic {
            format = (link.generation, nil)
            let data = try await link.read(BotaBluetoothUUIDs.provisioningService, BotaBluetoothUUIDs.deviceSettings)
            guard try link.mapper.recordingFormat(data).state == "selectable" else { return nil }
            format = (link.generation, false)
            before = try await link.read(service, characteristic)
        }
        let status = try await link.read(service, BotaBluetoothUUIDs.deviceStatus)
        let after = try await link.read(service, characteristic)
        return try link.mapper.recordingActivity(before: before, capability: capability, capacity: link.capacity,
                                                  status: status, after: after)
    }

    private func source(_ command: RecordingControlCommand, _ link: VerifiedDeviceLink,
                        expected: String?, previous: RecordingActivity? = nil) async throws -> RecordingActivity {
        guard let state = try await readActivity(link), state.recordingUUID == expected else { throw Self.unconfirmed }
        switch command {
        case .start: guard state.state == "idle" else { throw Self.unconfirmed }
        case .stop: guard state.state != "idle", previous == nil || previous?.state == state.state else { throw Self.unconfirmed }
        case .pause, .resume:
            guard state.pauseSupported, let duration = state.mediaDurationMs,
                  state.state == (command == .pause ? "recording" : "paused") else { throw Self.unconfirmed }
            if let old = previous?.mediaDurationMs, duration < old || (command == .resume && duration != old) {
                throw Self.unconfirmed
            }
        }
        return state
    }

    private func authorizedControl(_ command: RecordingControlCommand, _ device: ConnectedDevice, expected: String?,
                                   grant: @escaping DeviceGrantProvider) async throws -> RecordingControlResult {
        try await performOperation(device, operation: .encode, recordingControl: command != .start) { runtime in
            try await self.allowRecording(device)
            let link = try await VerifiedDeviceLink(runtime: runtime, device: device, mapper: CoreModelMapper(), operation: .encode)
            let initial = try await self.source(command, link, expected: expected)
            let authorization = try await link.requestGrant(grant)
            let confirmed = try await self.source(command, link, expected: expected, previous: initial)
            let opcode = try link.mapper.createRecordingControlCommand(command)
            let service = BotaBluetoothUUIDs.controlService, status = BotaBluetoothUUIDs.recordingStatus
            try await link.write(service, BotaBluetoothUUIDs.deviceCommand, authorization)
            if command == .stop { try await runtime.delay(50) }
            let replies = try await link.subscribe(service, status)
            let outcome: Result<RecordingControlResult, Error>
            var submitted = false
            do {
                if command == .stop { try await runtime.delay(50) }
                submitted = true
                try await link.write(service, BotaBluetoothUUIDs.recordingControl, opcode)
                outcome = .success(try await Self.receipt(replies, mapper: link.mapper, command: command))
            } catch { outcome = .failure(error) }
            // CoreBluetooth uses the same callback for reads and notifications on this characteristic.
            do { try await Task.detached { try await link.unsubscribe(service, status) }.value }
            catch {
                await link.quarantine()
                await self.blockRecording(link.generation)
                throw Self.unconfirmed
            }
            do {
                try await link.check()
                let result = try outcome.get()
                if result.success {
                    // Receipts have no command ID. Require a fresh device snapshot before declaring success.
                    guard let after = try await self.readActivity(link) else { throw Self.unconfirmed }
                    switch command {
                    case .start:
                        guard after.state == "recording", after.recordingUUID != nil else { throw Self.unconfirmed }
                    case .stop:
                        guard after.state == "idle", after.recordingUUID == nil else { throw Self.unconfirmed }
                    case .pause, .resume:
                        guard after.state == (command == .pause ? "paused" : "recording"),
                              after.pauseSupported, after.recordingUUID == expected,
                              let duration = after.mediaDurationMs, let old = confirmed.mediaDurationMs, duration >= old
                        else { throw Self.unconfirmed }
                    }
                }
                return result
            } catch {
                if submitted { await self.blockRecording(link.generation) }
                throw error
            }
        }
    }

    private func blockRecording(_ generation: UUID) { uncertainRecording = generation }

    private static func receipt(_ replies: AsyncThrowingStream<Data, Error>, mapper: CoreModelMapper,
                                command: RecordingControlCommand) async throws -> RecordingControlResult {
        try await withThrowingTaskGroup(of: RecordingControlResult.self) { group in
            group.addTask {
                for try await frame in replies {
                    if let result = try mapper.recordingReceipt(frame, command: command) { return result }
                }
                throw unconfirmed
            }
            group.addTask { try await Task.sleep(nanoseconds: operationTimeoutNanoseconds); throw unconfirmed }
            defer { group.cancelAll() }
            guard let result = try await group.next() else { throw unconfirmed }
            return result
        }
    }
}
