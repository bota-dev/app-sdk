import BotaDeviceSDKC
import Foundation

public struct DeviceCapabilities: OptionSet, Equatable, Sendable {
    public let rawValue: UInt64

    public static let bluetooth = Self(rawValue: 1 << 0)
    public static let persistence = Self(rawValue: 1 << 1)
    public static let secureStorage = Self(rawValue: 1 << 2)
    public static let networkTransfer = Self(rawValue: 1 << 3)
    public static let recordingSink = Self(rawValue: 1 << 4)
    public static let firmwareBlob = Self(rawValue: 1 << 5)

    public init(rawValue: UInt64) { self.rawValue = rawValue }

    init(core: CoreCapabilities) {
        var value: Self = []
        if core.contains(.bluetooth) { value.insert(.bluetooth) }
        if core.contains(.persistence) { value.insert(.persistence) }
        if core.contains(.secureStorage) { value.insert(.secureStorage) }
        if core.contains(.networkTransfer) { value.insert(.networkTransfer) }
        if core.contains(.recordingSink) { value.insert(.recordingSink) }
        if core.contains(.firmwareBlob) { value.insert(.firmwareBlob) }
        self = value
    }
}

public struct DeviceReconnectHint: Equatable, Sendable {
    public var storedPeripheralID: String?
    public var advertisedAddress: String?
    public var storedName: String?
    public var scanTimeoutMilliseconds: UInt64
    public var connectionTimeoutMilliseconds: UInt64

    public init(
        storedPeripheralID: String? = nil,
        advertisedAddress: String? = nil,
        storedName: String? = nil,
        scanTimeoutMilliseconds: UInt64 = 10_000,
        connectionTimeoutMilliseconds: UInt64 = 10_000
    ) {
        self.storedPeripheralID = storedPeripheralID
        self.advertisedAddress = advertisedAddress
        self.storedName = storedName
        self.scanTimeoutMilliseconds = scanTimeoutMilliseconds
        self.connectionTimeoutMilliseconds = connectionTimeoutMilliseconds
    }
}

protocol CoreWorkflowRunning: Sendable {
    func run(
        _ command: CoreCommand,
        capabilities: CoreCapabilities
    ) async -> AsyncThrowingStream<CoreNotification, Error>
    func cancel(_ id: UUID) async throws
    func cancelAndReportExactSettlement(_ id: UUID) async throws -> Bool
}

extension CoreWorkflowRunning {
    func cancelAndReportExactSettlement(_ id: UUID) async throws -> Bool {
        try await cancel(id)
        return false
    }
}

extension CoreEngineActor: CoreWorkflowRunning {}

struct DeviceRuntime: Sendable {
    func directSubscribe(
        _ peripheralID: String, _ service: String, _ characteristic: String, afterWrite: Data? = nil
    ) async throws -> AsyncThrowingStream<Data, Error> {
        try await subscribe(peripheralID, service, characteristic, afterWrite)
    }

    let engine: any CoreWorkflowRunning
    let capabilities: CoreCapabilities
    let authorize: @Sendable (BotaOperation) throws -> Void
    let connection: DeviceConnectionRegistry
    let connectionMtu: @Sendable (String) async throws -> Int
    let operations: DeviceOperationCoordinator
    let disconnect: @Sendable (String) async throws -> Void
    let connectionIdentity: @Sendable (String) async -> String?
    let disconnectIfCurrent: @Sendable (String, String) async throws -> Void
    let readStatus: @Sendable (String) async throws -> DeviceStatus
    let statusUpdates: @Sendable (String) async throws -> AsyncThrowingStream<DeviceStatus, Error>
    let stopStatusUpdates: @Sendable (String) async throws -> Void
    let directRead: @Sendable (String, String, String) async throws -> Data
    let directWrite: @Sendable (String, String, String, Data) async throws -> Void
    private let subscribe: @Sendable (String, String, String, Data?) async throws -> AsyncThrowingStream<Data, Error>
    let directUnsubscribe: @Sendable (String, String, String) async throws -> Void
    let decodeDiagnosticEvents: @Sendable (Data) throws -> DeviceDiagnosticsBatch?
    let createDiagnosticCommand: @Sendable (String?) throws -> Data
    let readEncryptedUploadV2Capabilities: @Sendable (String) async throws -> EncryptedUploadV2CapabilitySnapshot
    let listEncryptedUploadV2Recordings: @Sendable (String) async throws -> [EncryptedUploadV2Recording]
    let validateEncryptedUploadV2Selection: @Sendable (EncryptedUploadV2Material, EncryptedUploadV2Recording, EncryptedUploadV2CapabilitySnapshot, EncryptedUploadV2Checkpoint?) throws -> Void
    let encryptedUploadV2Checkpoint: @Sendable (String, String, UInt32) async throws -> EncryptedUploadV2Checkpoint?
    let encryptedUploadV2MaximumWriteLength: @Sendable (String) async throws -> Int
    let localServices: LocalWiFiServices?
    let registerEncryptedUploadV2Material: @Sendable (String, EncryptedUploadV2Material) async throws -> Void
    let terminateEncryptedUploadV2Material: @Sendable (String, EncryptedUploadV2TerminalOutcome) async -> Void
    let delay: @Sendable (UInt64) async throws -> Void
    let parseRecordingState: @Sendable (Data) throws -> RecordingState
    let parseRecordingControlResult: @Sendable (Data) throws -> RecordingControlResult
    let createRecordingControlCommand: @Sendable (RecordingControlCommand) throws -> Data
    let parseWiFiConfigResult: @Sendable (Data) throws -> WiFiConfigResult
    let parseWiFiStatusInfo: @Sendable (Data) throws -> WiFiStatusInfo
    let parseWiFiScanResult: @Sendable (Data) throws -> WiFiScanUpdate
    let createWiFiGrantPacket: @Sendable (String) throws -> Data
    let createWiFiCredentialPacket: @Sendable (String, String) throws -> Data
    let createWiFiScanCommand: @Sendable () throws -> Data
    let createProvisioningChunks: @Sendable (Data, Int) throws -> [Data]
    let createTimeSyncData: @Sendable (UInt64, Int16) throws -> Data
    let parseConnectionSettings: @Sendable (Data) throws -> ParsedConnectionSettings
    let serializeConnectionSettings: @Sendable (DeviceConnectionSettings, DeviceType) throws -> Data
    let encodeDeviceCommand: @Sendable (UInt8) throws -> Data
    let parseRecordingList: @Sendable (Data) throws -> [DeviceRecording]
    let createTransferCommand: @Sendable (TransferCommand) throws -> Data
    let recordingFileURL: @Sendable (String) async throws -> URL
    let registerStreamingSink: @Sendable (
        String,
        Int,
        UInt64,
        @escaping StreamingChunkDestinationProvider,
        @escaping StreamingFinalizeHandler
    ) async throws -> Void
    let unregisterStreamingSink: @Sendable (String) async -> Void
    let registerFirmwareAuthorization: @Sendable (UInt64, @escaping FirmwareAdmission) async throws -> Void
    let registerFirmwareDownload: @Sendable (UInt64, URLRequest, URL) async throws -> Void
    let unregisterFirmwareDownload: @Sendable (UInt64) async -> Void
    let firmwareFileURL: @Sendable (UInt64) -> URL
    let registerProvisioning: @Sendable (String, @escaping ProvisioningMaterialProvider) async -> Void
    let registerFactoryReset: @Sendable (String, @escaping FactoryResetMaterialProvider) async -> Void
    let unregisterMaterial: @Sendable (String) async -> Void
    let registerFactoryResetGeneration: @Sendable (String, UInt64) async -> Void
    let unregisterFactoryResetGeneration: @Sendable (String) async -> Void
    let registerFactoryResetResultPersister: @Sendable (
        String,
        @escaping @Sendable (PersistedFactoryResetResult) async throws -> Void
    ) async -> Void
    let unregisterFactoryResetResultPersister: @Sendable (String) async -> Void
    let loadPendingFactoryReset: @Sendable () async throws -> PersistedFactoryResetResult?

    init(
        engine: any CoreWorkflowRunning,
        capabilities: CoreCapabilities,
        authorize: @escaping @Sendable (BotaOperation) throws -> Void = { _ in },
        connection: DeviceConnectionRegistry = DeviceConnectionRegistry(),
        connectionMtu: @escaping @Sendable (String) async throws -> Int = { _ in 23 },
        operations: DeviceOperationCoordinator = DeviceOperationCoordinator(),
        disconnect: @escaping @Sendable (String) async throws -> Void,
        connectionIdentity: @escaping @Sendable (String) async -> String? = { _ in nil },
        disconnectIfCurrent: (@Sendable (String, String) async throws -> Void)? = nil,
        readStatus: @escaping @Sendable (String) async throws -> DeviceStatus = { _ in
            throw NativeHostError.missingResource("device status")
        },
        statusUpdates: @escaping @Sendable (String) async throws -> AsyncThrowingStream<DeviceStatus, Error> = { _ in
            throw NativeHostError.missingResource("device status subscription")
        },
        stopStatusUpdates: @escaping @Sendable (String) async throws -> Void = { _ in },
        directRead: @escaping @Sendable (String, String, String) async throws -> Data = { _, _, _ in
            throw NativeHostError.missingResource("direct device read")
        },
        directWrite: @escaping @Sendable (String, String, String, Data) async throws -> Void = { _, _, _, _ in
            throw NativeHostError.missingResource("direct device write")
        },
        directSubscribe: @escaping @Sendable (String, String, String, Data?) async throws -> AsyncThrowingStream<Data, Error> = { _, _, _, _ in
            throw NativeHostError.missingResource("direct device subscription")
        },
        directUnsubscribe: @escaping @Sendable (String, String, String) async throws -> Void = { _, _, _ in },
        decodeDiagnosticEvents: @escaping @Sendable (Data) throws -> DeviceDiagnosticsBatch? = { _ in
            throw NativeHostError.missingResource("diagnostics decoder")
        },
        createDiagnosticCommand: @escaping @Sendable (String?) throws -> Data = { _ in
            throw NativeHostError.missingResource("diagnostics command encoder")
        },
        readEncryptedUploadV2Capabilities: @escaping @Sendable
            (String) async throws -> EncryptedUploadV2CapabilitySnapshot = { _ in
            throw NativeHostError.missingResource("encrypted upload v2 capabilities")
        },
        listEncryptedUploadV2Recordings: @escaping @Sendable (String) async throws -> [EncryptedUploadV2Recording] = { _ in
            throw NativeHostError.missingResource("encrypted upload v2 catalog")
        },
        validateEncryptedUploadV2Selection: @escaping @Sendable (EncryptedUploadV2Material, EncryptedUploadV2Recording, EncryptedUploadV2CapabilitySnapshot, EncryptedUploadV2Checkpoint?) throws -> Void = {
            try CoreModelMapper().validateEncryptedUploadV2Selection(material: $0, recording: $1, capability: $2, checkpoint: $3)
        },
        encryptedUploadV2Checkpoint: @escaping @Sendable
            (String, String, UInt32) async throws -> EncryptedUploadV2Checkpoint? = { _, _, _ in nil },
        encryptedUploadV2MaximumWriteLength: @escaping @Sendable (String) async throws -> Int = { _ in
            throw NativeHostError.missingResource("encrypted upload v2 write limit")
        },
        localServices: LocalWiFiServices? = nil,
        registerEncryptedUploadV2Material: @escaping @Sendable
            (String, EncryptedUploadV2Material) async throws -> Void = { _, _ in },
        terminateEncryptedUploadV2Material: @escaping @Sendable
            (String, EncryptedUploadV2TerminalOutcome) async -> Void = { _, _ in },
        delay: @escaping @Sendable (UInt64) async throws -> Void = { milliseconds in
            try await Task.sleep(nanoseconds: milliseconds * 1_000_000)
        },
        parseRecordingState: @escaping @Sendable (Data) throws -> RecordingState = { _ in
            throw NativeHostError.missingResource("recording-state decoder")
        },
        parseRecordingControlResult: @escaping @Sendable (Data) throws -> RecordingControlResult = { _ in
            throw NativeHostError.missingResource("recording-control-result decoder")
        },
        createRecordingControlCommand: @escaping @Sendable (RecordingControlCommand) throws -> Data = { _ in
            throw NativeHostError.missingResource("recording-control encoder")
        },
        parseWiFiConfigResult: @escaping @Sendable (Data) throws -> WiFiConfigResult = { _ in
            throw NativeHostError.missingResource("WiFi config-result decoder")
        },
        parseWiFiStatusInfo: @escaping @Sendable (Data) throws -> WiFiStatusInfo = { _ in
            throw NativeHostError.missingResource("WiFi status decoder")
        },
        parseWiFiScanResult: @escaping @Sendable (Data) throws -> WiFiScanUpdate = { _ in
            throw NativeHostError.missingResource("WiFi scan decoder")
        },
        createWiFiGrantPacket: @escaping @Sendable (String) throws -> Data = { _ in
            throw NativeHostError.missingResource("WiFi grant encoder")
        },
        createWiFiCredentialPacket: @escaping @Sendable (String, String) throws -> Data = { _, _ in
            throw NativeHostError.missingResource("WiFi credential encoder")
        },
        createWiFiScanCommand: @escaping @Sendable () throws -> Data = {
            throw NativeHostError.missingResource("WiFi scan-command encoder")
        },
        createProvisioningChunks: @escaping @Sendable (Data, Int) throws -> [Data] = { _, _ in
            throw NativeHostError.missingResource("provisioning chunk encoder")
        },
        createTimeSyncData: @escaping @Sendable (UInt64, Int16) throws -> Data = { _, _ in
            throw NativeHostError.missingResource("time-sync encoder")
        },
        parseConnectionSettings: @escaping @Sendable (Data) throws -> ParsedConnectionSettings = { _ in
            throw NativeHostError.missingResource("connection-settings decoder")
        },
        serializeConnectionSettings: @escaping @Sendable (DeviceConnectionSettings, DeviceType) throws -> Data = { _, _ in
            throw NativeHostError.missingResource("connection-settings encoder")
        },
        encodeDeviceCommand: @escaping @Sendable (UInt8) throws -> Data = { _ in
            throw NativeHostError.missingResource("device-command encoder")
        },
        parseRecordingList: @escaping @Sendable (Data) throws -> [DeviceRecording] = { _ in
            throw NativeHostError.missingResource("recording-list decoder")
        },
        createTransferCommand: @escaping @Sendable (TransferCommand) throws -> Data = { _ in
            throw NativeHostError.missingResource("transfer-command encoder")
        },
        recordingFileURL: @escaping @Sendable (String) async throws -> URL = { _ in
            throw NativeHostError.missingResource("recording sink")
        },
        registerStreamingSink: @escaping @Sendable (
            String,
            Int,
            UInt64,
            @escaping StreamingChunkDestinationProvider,
            @escaping StreamingFinalizeHandler
        ) async throws -> Void = { _, _, _, _, _ in
            throw NativeHostError.missingResource("streaming sink")
        },
        unregisterStreamingSink: @escaping @Sendable (String) async -> Void = { _ in },
        registerFirmwareAuthorization: @escaping @Sendable (UInt64, @escaping FirmwareAdmission) async throws -> Void = { _, _ in
            throw FirmwareAuthorization.invalid
        },
        registerFirmwareDownload: @escaping @Sendable (UInt64, URLRequest, URL) async throws -> Void = { _, _, _ in
            throw NativeHostError.missingResource("firmware download")
        },
        unregisterFirmwareDownload: @escaping @Sendable (UInt64) async -> Void = { _ in },
        firmwareFileURL: @escaping @Sendable (UInt64) -> URL = { id in
            FileManager.default.temporaryDirectory.appendingPathComponent("bota-firmware-\(id).bin")
        },
        registerProvisioning: @escaping @Sendable (String, @escaping ProvisioningMaterialProvider) async -> Void = { _, _ in },
        registerFactoryReset: @escaping @Sendable (String, @escaping FactoryResetMaterialProvider) async -> Void = { _, _ in },
        unregisterMaterial: @escaping @Sendable (String) async -> Void = { _ in },
        registerFactoryResetGeneration: @escaping @Sendable (String, UInt64) async -> Void = { _, _ in },
        unregisterFactoryResetGeneration: @escaping @Sendable (String) async -> Void = { _ in },
        registerFactoryResetResultPersister: @escaping @Sendable (
            String,
            @escaping @Sendable (PersistedFactoryResetResult) async throws -> Void
        ) async -> Void = { _, _ in },
        unregisterFactoryResetResultPersister: @escaping @Sendable (String) async -> Void = { _ in },
        loadPendingFactoryReset: @escaping @Sendable () async throws -> PersistedFactoryResetResult? = { nil }
    ) {
        self.engine = engine
        self.capabilities = capabilities
        self.authorize = authorize
        self.connection = connection
        self.connectionMtu = connectionMtu
        self.operations = operations
        self.disconnect = disconnect
        self.connectionIdentity = connectionIdentity
        self.disconnectIfCurrent = disconnectIfCurrent ?? { id, expected in
            guard await connectionIdentity(id) == expected else { return }
            try await disconnect(id)
        }
        self.readStatus = readStatus
        self.statusUpdates = statusUpdates
        self.stopStatusUpdates = stopStatusUpdates
        self.directRead = directRead
        self.directWrite = directWrite
        self.subscribe = directSubscribe
        self.directUnsubscribe = directUnsubscribe
        self.decodeDiagnosticEvents = decodeDiagnosticEvents
        self.createDiagnosticCommand = createDiagnosticCommand
        self.readEncryptedUploadV2Capabilities = readEncryptedUploadV2Capabilities
        self.listEncryptedUploadV2Recordings = listEncryptedUploadV2Recordings
        self.validateEncryptedUploadV2Selection = validateEncryptedUploadV2Selection
        self.encryptedUploadV2Checkpoint = encryptedUploadV2Checkpoint
        self.encryptedUploadV2MaximumWriteLength = encryptedUploadV2MaximumWriteLength
        self.localServices = localServices
        self.registerEncryptedUploadV2Material = registerEncryptedUploadV2Material
        self.terminateEncryptedUploadV2Material = terminateEncryptedUploadV2Material
        self.delay = delay
        self.parseRecordingState = parseRecordingState
        self.parseRecordingControlResult = parseRecordingControlResult
        self.createRecordingControlCommand = createRecordingControlCommand
        self.parseWiFiConfigResult = parseWiFiConfigResult
        self.parseWiFiStatusInfo = parseWiFiStatusInfo
        self.parseWiFiScanResult = parseWiFiScanResult
        self.createWiFiGrantPacket = createWiFiGrantPacket
        self.createWiFiCredentialPacket = createWiFiCredentialPacket
        self.createWiFiScanCommand = createWiFiScanCommand
        self.createProvisioningChunks = createProvisioningChunks
        self.createTimeSyncData = createTimeSyncData
        self.parseConnectionSettings = parseConnectionSettings
        self.serializeConnectionSettings = serializeConnectionSettings
        self.encodeDeviceCommand = encodeDeviceCommand
        self.parseRecordingList = parseRecordingList
        self.createTransferCommand = createTransferCommand
        self.recordingFileURL = recordingFileURL
        self.registerStreamingSink = registerStreamingSink
        self.unregisterStreamingSink = unregisterStreamingSink
        self.registerFirmwareAuthorization = registerFirmwareAuthorization
        self.registerFirmwareDownload = registerFirmwareDownload
        self.unregisterFirmwareDownload = unregisterFirmwareDownload
        self.firmwareFileURL = firmwareFileURL
        self.registerProvisioning = registerProvisioning
        self.registerFactoryReset = registerFactoryReset
        self.unregisterMaterial = unregisterMaterial
        self.registerFactoryResetGeneration = registerFactoryResetGeneration
        self.unregisterFactoryResetGeneration = unregisterFactoryResetGeneration
        self.registerFactoryResetResultPersister = registerFactoryResetResultPersister
        self.unregisterFactoryResetResultPersister = unregisterFactoryResetResultPersister
        self.loadPendingFactoryReset = loadPendingFactoryReset
    }
}

extension CoreCapabilities {
    static let all: Self = [
        .bluetooth, .timer, .persistence, .secureStorage, .networkTransfer,
        .progress, .hostMaterial, .recordingSink, .firmwareBlob,
    ]
}

public actor DeviceManager {
    private struct ActiveOperation {
        let cancellationID: UUID
        let operation: BotaOperation
        var cancelled = false
        var cancelTask: (@Sendable () -> Void)?
    }

    private struct StatusObserver {
        let peripheralID: String
        let continuation: AsyncThrowingStream<DeviceStatus, Error>.Continuation
        var task: Task<Void, Never>?
    }

    private var runtime: DeviceRuntime?
    private var presence = ConnectionClientPresence()
    private var presenceGeneration = UUID()
    private var activeOperation: ActiveOperation?
    // Presence can expire independently. Keep the verified transport for
    // conditional cleanup until another connection has taken ownership.
    private var verifiedConnection: (device: ConnectedDevice, transport: String)?
    private var connectedDevice: ConnectedDevice? { verifiedConnection?.device }
    private var connectionObservers: [UUID: AsyncStream<ConnectedDevice?>.Continuation] = [:]
    private var statusObservers: [UUID: StatusObserver] = [:]

    public init() {}

    func attach(_ runtime: DeviceRuntime) {
        self.runtime = runtime
        presenceGeneration = UUID()
        presence = ConnectionClientPresence()
    }

    func stopClientPresence() {
        presenceGeneration = UUID()
        presence.destroy()
    }

    func nextClientReport(deviceID: String) async -> SDKClientContext? {
        guard let runtime, connectedDevice?.id == deviceID, let session = presence.sessionID else { return nil }
        let generation = presenceGeneration
        let transport = await runtime.connectionIdentity(deviceID)
        guard generation == presenceGeneration, session == presence.sessionID else { return nil }
        guard let transport, transport == presence.transportID else {
            presence.disconnected(sessionID: session)
            return nil
        }
        return presence.nextReport(deviceID: deviceID)
    }

    func detach() async {
        stopClientPresence()
        if let activeOperation {
            activeOperation.cancelTask?()
            try? await runtime?.engine.cancel(activeOperation.cancellationID)
            await runtime?.operations.end(activeOperation.cancellationID)
        }
        await stopAllStatusObservers()
        if let connectedDevice { try? await runtime?.disconnect(connectedDevice.id) }
        await runtime?.connection.clear()
        activeOperation = nil
        verifiedConnection = nil
        runtime = nil
        connectionObservers.values.forEach { $0.finish() }
        connectionObservers.removeAll()
    }

    public func capabilities() throws -> DeviceCapabilities {
        DeviceCapabilities(core: try configuredRuntime().capabilities)
    }

    public func startScan(
        timeoutMilliseconds: UInt64 = 10_000,
        allowDuplicates: Bool = false
    ) async throws -> AsyncThrowingStream<DiscoveredDevice, Error> {
        let runtime = try await beginOperation(operation: .discover)
        let cancellationID = activeOperation!.cancellationID
        let command = CoreCommand.discoverDevices(
            timeoutMilliseconds: timeoutMilliseconds,
            allowDuplicates: allowDuplicates,
            cancellationID: cancellationID
        )
        let pair = AsyncThrowingStream<DiscoveredDevice, Error>.makeStream()
        let task = Task {
            do {
                let notifications = await runtime.engine.run(command, capabilities: runtime.capabilities)
                for try await notification in notifications {
                    switch notification.kind {
                    case .deviceDiscovered:
                        pair.continuation.yield(try Self.discoveredDevice(notification))
                    case .failed:
                        throw Self.publicError(notification)
                    case .started, .connectionEstablished, .progress, .retrying,
                         .deviceUploadPreserved, .bleFallbackReady, .firmwareProgress,
                         .deviceLog, .streamingPaused, .streamingResumed, .streamingCompleted,
                         .encryptedUploadV2Staged, .completed, .cancelled:
                        break
                    }
                }
                pair.continuation.finish()
            } catch is CancellationError {
                pair.continuation.finish()
            } catch {
                pair.continuation.finish(throwing: Self.publicError(error))
            }
            await finishOperation(cancellationID)
        }
        activeOperation?.cancelTask = { task.cancel() }
        pair.continuation.onTermination = { @Sendable _ in
            Task { await self.cancelIfActive(cancellationID) }
        }
        return pair.stream
    }

    public func connect(serialNumber: String, device: DiscoveredDevice) async throws -> ConnectedDevice {
        if let connectedDevice, connectedDevice.id != device.id {
            let runtime = try configuredRuntime()
            await stopAllStatusObservers()
            try await runtime.disconnect(connectedDevice.id)
            await runtime.connection.clear()
            verifiedConnection = nil
            publishConnection()
        }
        return try await runConnection(
            .connect(
                serialNumber: serialNumber,
                peripheralID: device.id,
                name: device.name,
                advertisedAddress: device.macAddress,
                rssi: Int16(clamping: device.rssi)
            ),
            source: device
        )
    }

    public func connect(device: DiscoveredDevice) async throws -> ConnectedDevice {
        if let connectedDevice, connectedDevice.id != device.id {
            let runtime = try configuredRuntime()
            await stopAllStatusObservers()
            try await runtime.disconnect(connectedDevice.id)
            await runtime.connection.clear()
            verifiedConnection = nil
            publishConnection()
        }
        return try await runConnection(
            .connectSelected(
                peripheralID: device.id,
                name: device.name,
                advertisedAddress: device.macAddress,
                rssi: Int16(clamping: device.rssi)
            ),
            source: device
        )
    }

    public func reconnect(
        serialNumber: String,
        hint: DeviceReconnectHint = .init()
    ) async throws -> ConnectedDevice {
        try await runConnection(
            .reconnect(
                serialNumber: serialNumber,
                storedPeripheralID: hint.storedPeripheralID,
                advertisedAddress: hint.advertisedAddress,
                storedName: hint.storedName,
                scanTimeoutMilliseconds: hint.scanTimeoutMilliseconds,
                connectionTimeoutMilliseconds: hint.connectionTimeoutMilliseconds
            ),
            source: nil
        )
    }

    public func disconnect() async throws {
        guard let connectedDevice else { return }
        let presenceSession = presence.sessionID
        presence.disconnected(sessionID: presenceSession)
        let runtime = try configuredRuntime()
        await stopAllStatusObservers()
        try await runtime.disconnect(connectedDevice.id)
        await runtime.connection.clear()
        verifiedConnection = nil
        publishConnection()
    }

    public func cancelCurrentOperation() async throws {
        guard let activeOperation else { return }
        let runtime = try configuredRuntime()
        self.activeOperation?.cancelled = true
        activeOperation.cancelTask?()
        try await runtime.engine.cancel(activeOperation.cancellationID)
        // A cancelled connection still owns the peripheral until runConnection
        // has retired the pending protected read and disconnected that link.
        if activeOperation.operation == .discover {
            await finishOperation(activeOperation.cancellationID)
        }
    }

    public func connectionUpdates() -> AsyncStream<ConnectedDevice?> {
        let id = UUID()
        let pair = AsyncStream<ConnectedDevice?>.makeStream()
        connectionObservers[id] = pair.continuation
        pair.continuation.yield(connectedDevice)
        pair.continuation.onTermination = { @Sendable _ in
            Task { await self.removeConnectionObserver(id) }
        }
        return pair.stream
    }

    public func readStatus() async throws -> DeviceStatus {
        guard let connectedDevice else {
            throw BotaSDKError(
                code: .notConnected,
                operation: .readStatus,
                retryable: true,
                detail: "a verified device connection is required"
            )
        }
        return try await configuredRuntime().readStatus(connectedDevice.id)
    }

    public func statusUpdates() throws -> AsyncThrowingStream<DeviceStatus, Error> {
        guard let connectedDevice else {
            throw BotaSDKError(
                code: .notConnected,
                operation: .readStatus,
                retryable: true,
                detail: "a verified device connection is required"
            )
        }
        let runtime = try configuredRuntime()
        let id = UUID()
        let pair = AsyncThrowingStream<DeviceStatus, Error>.makeStream()
        statusObservers[id] = StatusObserver(
            peripheralID: connectedDevice.id,
            continuation: pair.continuation,
            task: nil
        )
        let task = Task {
            do {
                let updates = try await runtime.statusUpdates(connectedDevice.id)
                for try await status in updates { pair.continuation.yield(status) }
                pair.continuation.finish()
            } catch is CancellationError {
                pair.continuation.finish()
            } catch {
                pair.continuation.finish(throwing: Self.publicError(error))
            }
            statusObserverCompleted(id)
        }
        statusObservers[id]?.task = task
        pair.continuation.onTermination = { @Sendable _ in Task { await self.stopStatusObserver(id) } }
        return pair.stream
    }

    private func runConnection(_ command: CoreCommand, source: DiscoveredDevice?) async throws -> ConnectedDevice {
        let generation = presenceGeneration
        let operation: BotaOperation = command.kind == UInt32(BOTA_DEVICE_SDK_V1_COMMAND_RECONNECT) ? .reconnect : .connect
        let runtime = try await beginOperation(cancellationID: command.cancellationID, operation: operation)
        let previous = verifiedConnection
        presence.disconnected(sessionID: presence.sessionID)
        if previous != nil {
            verifiedConnection = nil
            await runtime.connection.clear()
            publishConnection()
            await stopAllStatusObservers()
        }
        var established: ConnectedDevice?
        var admission: BLELinkAdmission?
        do {
            try requireActiveConnection(command, generation: generation)
            let notifications = await runtime.engine.run(command, capabilities: runtime.capabilities)
            for try await notification in notifications {
                switch notification.kind {
                case .connectionEstablished:
                    established = try Self.connectedDevice(notification, source: source)
                case .failed:
                    throw Self.publicError(notification)
                case .cancelled:
                    throw CancellationError()
                case .started, .deviceDiscovered, .progress, .retrying,
                     .deviceUploadPreserved, .bleFallbackReady, .firmwareProgress,
                     .deviceLog, .streamingPaused, .streamingResumed, .streamingCompleted,
                     .encryptedUploadV2Staged, .completed:
                    break
                }
            }
            guard var device = established else {
                throw BotaSDKError(code: .connectionFailed, operation: operation, retryable: true,
                                   detail: "connection completed without verified identity")
            }
            let id = device.id
            let link = try await BLELinkAdmission(operation: operation) { await runtime.connectionIdentity(id) }
            admission = link
            try requireActiveConnection(command, generation: generation)

            // The core has finished serial verification. Cancellation must also
            // cancel the pending CoreBluetooth read while iOS prompts for pairing.
            let task = Task {
                try await link.verify(delay: runtime.delay) { service, characteristic in
                    try await runtime.directRead(id, service, characteristic)
                }
                let firmware = try await runtime.directRead(
                    id, BotaBluetoothUUIDs.deviceInformationService, BotaBluetoothUUIDs.firmwareRevision
                )
                try await link.requireCurrent()
                let mtu = try await runtime.connectionMtu(id)
                return (firmware, mtu)
            }
            activeOperation?.cancelTask = { task.cancel() }
            let (firmware, mtu) = try await withTaskCancellationHandler {
                try await task.value
            } onCancel: {
                task.cancel()
            }
            try await link.requireCurrent()
            try requireActiveConnection(command, generation: generation)
            device.firmwareVersion = String(decoding: firmware, as: UTF8.self)
                .replacingOccurrences(of: "\0", with: "")
            device.mtu = mtu
            presence.connected(deviceID: id, transportID: link.transport)
            verifiedConnection = (device, link.transport)
            await runtime.connection.set(device)
            publishConnection()
            await finishOperation(command.cancellationID)
            return device
        } catch {
            if let established, let admission {
                try? await runtime.disconnectIfCurrent(established.id, admission.transport)
            } else if let previous {
                // A cancelled or unsuccessful scan can end before the core
                // owns a candidate. Retire only our original radio owner.
                try? await runtime.disconnectIfCurrent(previous.device.id, previous.transport)
            }
            await finishOperation(command.cancellationID)
            throw Self.publicError(error)
        }
    }

    private func requireActiveConnection(_ command: CoreCommand, generation: UUID) throws {
        try Task.checkCancellation()
        guard generation == presenceGeneration, activeOperation?.cancellationID == command.cancellationID,
              activeOperation?.cancelled == false else {
            throw CancellationError()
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

    private func beginOperation(
        cancellationID: UUID = UUID(),
        operation: BotaOperation
    ) async throws -> DeviceRuntime {
        let runtime = try configuredRuntime()
        guard activeOperation == nil else {
            throw BotaSDKError(
                code: .operationInProgress,
                operation: .validate,
                retryable: false,
                detail: "another device workflow is already active"
            )
        }
        try await runtime.operations.begin(cancellationID, operation: operation)
        activeOperation = ActiveOperation(cancellationID: cancellationID, operation: operation)
        return runtime
    }

    private func finishOperation(_ cancellationID: UUID) async {
        if activeOperation?.cancellationID == cancellationID {
            activeOperation = nil
            await runtime?.operations.end(cancellationID)
        }
    }

    private func cancelIfActive(_ cancellationID: UUID) async {
        guard activeOperation?.cancellationID == cancellationID else { return }
        activeOperation?.cancelTask?()
        try? await runtime?.engine.cancel(cancellationID)
        activeOperation = nil
        await runtime?.operations.end(cancellationID)
    }

    private func publishConnection() {
        connectionObservers.values.forEach { $0.yield(connectedDevice) }
    }

    private func removeConnectionObserver(_ id: UUID) { connectionObservers[id] = nil }
    private func statusObserverCompleted(_ id: UUID) { statusObservers[id] = nil }

    private func stopStatusObserver(_ id: UUID) async {
        guard let observer = statusObservers.removeValue(forKey: id) else { return }
        observer.task?.cancel()
        observer.continuation.finish()
        try? await runtime?.stopStatusUpdates(observer.peripheralID)
    }

    private func stopAllStatusObservers() async {
        let observers = statusObservers
        statusObservers.removeAll()
        for observer in observers.values {
            observer.task?.cancel()
            observer.continuation.finish()
            try? await runtime?.stopStatusUpdates(observer.peripheralID)
        }
    }

    private static func discoveredDevice(_ notification: CoreNotification) throws -> DiscoveredDevice {
        DiscoveredDevice(
            id: try text(notification, UInt32(BOTA_DEVICE_SDK_V1_FIELD_PERIPHERAL_ID)),
            name: optionalText(notification, UInt32(BOTA_DEVICE_SDK_V1_FIELD_NAME)),
            macAddress: optionalText(notification, UInt32(BOTA_DEVICE_SDK_V1_FIELD_ADVERTISED_ADDRESS)),
            rssi: Int(try signed(notification, UInt32(BOTA_DEVICE_SDK_V1_FIELD_RSSI)))
        )
    }

    private static func connectedDevice(
        _ notification: CoreNotification,
        source: DiscoveredDevice?
    ) throws -> ConnectedDevice {
        ConnectedDevice(
            id: try text(notification, UInt32(BOTA_DEVICE_SDK_V1_FIELD_PERIPHERAL_ID)),
            serialNumber: try text(notification, UInt32(BOTA_DEVICE_SDK_V1_FIELD_SERIAL_NUMBER)),
            deviceType: source?.deviceType ?? .unknown(0),
            firmwareVersion: source?.firmwareVersion ?? "",
            isProvisioned: false,
            connectionState: .connected,
            mtu: 0
        )
    }

    private static func publicError(_ notification: CoreNotification) -> BotaSDKError {
        let errorCode = notification.packet.fields.unsigned(UInt32(BOTA_DEVICE_SDK_V1_FIELD_ERROR_CODE)) ?? 21
        return BotaSDKError(
            code: BotaSDKError.code(UInt32(clamping: errorCode)),
            operation: BotaSDKError.operation(notification.packet.operation),
            retryable: notification.packet.fields.bool(UInt32(BOTA_DEVICE_SDK_V1_FIELD_RETRYABLE)) ?? false,
            protocolStatus: notification.packet.fields
                .unsigned(UInt32(BOTA_DEVICE_SDK_V1_FIELD_PROTOCOL_STATUS))
                .flatMap(UInt16.init(exactly:)),
            detail: optionalText(notification, UInt32(BOTA_DEVICE_SDK_V1_FIELD_ERROR_DETAIL)) ?? "device workflow failed"
        )
    }

    private static func publicError(_ error: Error) -> Error {
        if let error = error as? BotaSDKError { return error }
        if let error = error as? CoreError { return BotaSDKError(error) }
        return error
    }

    private static func text(_ notification: CoreNotification, _ id: UInt32) throws -> String {
        guard let value = optionalText(notification, id) else { throw NativeHostError.missingField(id) }
        return value
    }

    private static func optionalText(_ notification: CoreNotification, _ id: UInt32) -> String? {
        notification.packet.fields.text(id)
    }

    private static func signed(_ notification: CoreNotification, _ id: UInt32) throws -> Int64 {
        for field in notification.packet.fields {
            if case let .signed(fieldID, value) = field, fieldID == id { return value }
        }
        throw NativeHostError.missingField(id)
    }
}

private extension Array where Element == CoreField {
    func bool(_ id: UInt32) -> Bool? {
        for field in self {
            if case let .bool(fieldID, value) = field, fieldID == id { return value }
        }
        return nil
    }

    func text(_ id: UInt32) -> String? {
        for field in self {
            if case let .text(fieldID, value) = field, fieldID == id { return value }
        }
        return nil
    }
}
