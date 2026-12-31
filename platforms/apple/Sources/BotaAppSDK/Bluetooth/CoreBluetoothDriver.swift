@preconcurrency import CoreBluetooth
import Foundation

private enum CoreBluetoothRequestError: Error {
    case characteristicQuarantined
}

final class CoreBluetoothPendingRequest<Value: Sendable>: @unchecked Sendable {
    private enum State {
        case awaitingContinuation
        case suspended(CheckedContinuation<Value, Error>)
        case cancellationRequested(CheckedContinuation<Value, Error>?)
        case cancellationReady
        case finished
    }

    let id = UUID()
    private let lock = NSLock()
    private var state: State = .awaitingContinuation

    func value(
        start: @escaping @Sendable () -> Void,
        onCancel: @escaping @Sendable () -> Void
    ) async throws -> Value {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                if install(continuation) { start() }
            }
        } onCancel: {
            onCancel()
            if self.beginCancellation() {
                self.finishCancellation()
            }
        }
    }

    var isPending: Bool {
        lock.lock()
        defer { lock.unlock() }
        if case .suspended = state { return true }
        return false
    }

    var cannotReceiveCallback: Bool {
        lock.lock()
        defer { lock.unlock() }
        switch state {
        case .cancellationRequested, .cancellationReady, .finished: return true
        case .awaitingContinuation, .suspended: return false
        }
    }

    @discardableResult
    func succeed(_ value: sending Value) -> Bool {
        guard let continuation = takeContinuation() else { return false }
        continuation.resume(returning: value)
        return true
    }

    @discardableResult
    func fail(_ error: any Error) -> Bool {
        guard let continuation = takeContinuation() else { return false }
        continuation.resume(throwing: error)
        return true
    }

    private func install(_ continuation: CheckedContinuation<Value, Error>) -> Bool {
        lock.lock()
        switch state {
        case .awaitingContinuation:
            state = .suspended(continuation)
            lock.unlock()
            return true
        case .cancellationRequested(nil):
            state = .cancellationRequested(continuation)
            lock.unlock()
            return false
        case .cancellationReady:
            state = .finished
            lock.unlock()
            continuation.resume(throwing: CancellationError())
            return false
        case .cancellationRequested(.some), .suspended, .finished:
            lock.unlock()
            preconditionFailure("Core Bluetooth request continuation installed more than once")
        }
    }

    private func beginCancellation() -> Bool {
        lock.lock()
        switch state {
        case .awaitingContinuation:
            state = .cancellationRequested(nil)
            lock.unlock()
            return true
        case .suspended(let continuation):
            state = .cancellationRequested(continuation)
            lock.unlock()
            return true
        case .cancellationRequested, .cancellationReady, .finished:
            lock.unlock()
            return false
        }
    }

    private func finishCancellation() {
        lock.lock()
        guard case .cancellationRequested(let continuation) = state else {
            lock.unlock()
            return
        }
        if continuation == nil {
            state = .cancellationReady
            lock.unlock()
        } else {
            state = .finished
            lock.unlock()
            continuation?.resume(throwing: CancellationError())
        }
    }

    private func takeContinuation() -> CheckedContinuation<Value, Error>? {
        lock.lock()
        guard case .suspended(let continuation) = state else {
            lock.unlock()
            return nil
        }
        state = .finished
        lock.unlock()
        return continuation
    }
}

struct CoreBluetoothPendingCallbacks<Key: Hashable, Value: Sendable> {
    enum Resolution {
        case ignored
        case pending(CoreBluetoothPendingRequest<Value>)
        case unowned
    }

    private var requests: [Key: CoreBluetoothPendingRequest<Value>] = [:]
    private var quarantinedKeys: Set<Key> = []

    @discardableResult
    mutating func install(_ request: CoreBluetoothPendingRequest<Value>, for key: Key) -> Bool {
        guard requests[key] == nil, !quarantinedKeys.contains(key) else { return false }
        requests[key] = request
        return true
    }

    @discardableResult
    mutating func cancel(_ requestID: UUID) -> Bool {
        guard let key = requests.first(where: { $0.value.id == requestID })?.key else {
            return false
        }
        requests.removeValue(forKey: key)
        quarantinedKeys.insert(key)
        return true
    }

    mutating func removeAll(where predicate: (Key) -> Bool) -> [CoreBluetoothPendingRequest<Value>] {
        let requestKeys = requests.keys.filter(predicate)
        let removed = requestKeys.compactMap { requests.removeValue(forKey: $0) }
        for key in quarantinedKeys.filter(predicate) {
            quarantinedKeys.remove(key)
        }
        return removed
    }

    mutating func take(for key: Key, hasActiveSubscription: Bool = false) -> Resolution {
        if let request = requests[key], request.cannotReceiveCallback {
            requests.removeValue(forKey: key)
            quarantinedKeys.insert(key)
        }
        if quarantinedKeys.contains(key) {
            guard !hasActiveSubscription else { return .unowned }
            quarantinedKeys.remove(key)
            return .ignored
        }
        guard let request = requests.removeValue(forKey: key) else { return .unowned }
        return .pending(request)
    }
}

/// Confined to the CoreBluetooth queue. Filter at receipt, before the stream
/// can buffer a notification for a consumer that runs after the write.
struct BluetoothNotificationSubscription {
    private let continuation: AsyncThrowingStream<Data, Error>.Continuation
    private var pendingWrite: Data?

    init(_ continuation: AsyncThrowingStream<Data, Error>.Continuation, afterWrite: Data?) {
        self.continuation = continuation
        self.pendingWrite = afterWrite
    }

    mutating func willSubmit(_ data: Data) {
        if pendingWrite == data { pendingWrite = nil }
    }

    func yield(_ value: Data) {
        guard pendingWrite == nil else { return }
        continuation.yield(value)
    }

    #if BOTA_LOCAL_MODE
    func enqueueLocal(_ value: Data) -> Bool {
        guard pendingWrite == nil, case .enqueued = continuation.yield(value) else { return false }
        return true
    }
    #endif

    func finish(throwing error: Error? = nil) {
        continuation.finish(throwing: error)
    }
}

/// Peripheral and characteristic UUIDs can repeat after a reconnect. Only
/// handles returned by the current discovery may satisfy a pending operation.
struct CoreBluetoothCharacteristics {
    struct Key: Hashable {
        let peripheralID: UUID
        let serviceUUID: CBUUID
        let characteristicUUID: CBUUID
    }

    private var handles: [Key: CBCharacteristic] = [:]

    subscript(key: Key) -> CBCharacteristic? {
        get { handles[key] }
        set { handles[key] = newValue }
    }

    mutating func clear(_ peripheralID: UUID) {
        handles = handles.filter { $0.key.peripheralID != peripheralID }
    }

    func currentKey(_ value: CBCharacteristic, peripheralID: UUID, service: CBUUID) -> Key? {
        let key = Key(peripheralID: peripheralID, serviceUUID: service, characteristicUUID: value.uuid)
        return handles[key] === value ? key : nil
    }
}

final class CoreBluetoothDriver: NSObject, CentralDriver, @unchecked Sendable {
    private typealias CharacteristicKey = CoreBluetoothCharacteristics.Key

    private struct CharacteristicDiscovery {
        var remainingServices: Set<CBUUID>
        let continuation: CheckedContinuation<Void, Error>
    }

    private struct NotificationSetup {
        let enabling: Bool
        let continuation: CheckedContinuation<Void, Error>
    }

    private let queue: DispatchQueue
    private let queueKey = DispatchSpecificKey<Void>()
    private var manager: CBCentralManager!
    private var peripherals: [UUID: CBPeripheral] = [:]
    private var connections = CoreBluetoothConnectionOwnership()
    private var characteristics = CoreBluetoothCharacteristics()
    private var scanContinuation: AsyncThrowingStream<CentralAdvertisement, Error>.Continuation?
    private var serviceContinuations: [UUID: CheckedContinuation<[String], Error>] = [:]
    private var characteristicDiscoveries: [UUID: CharacteristicDiscovery] = [:]
    private var disconnectContinuations: [UUID: CheckedContinuation<Void, Error>] = [:]
    private var readCallbacks = CoreBluetoothPendingCallbacks<CharacteristicKey, Data>()
    private var writeCallbacks = CoreBluetoothPendingCallbacks<CharacteristicKey, Void>()
    private var notificationSetups: [CharacteristicKey: NotificationSetup] = [:]
    private var subscriptions: [CharacteristicKey: BluetoothNotificationSubscription] = [:]

    #if BOTA_LOCAL_MODE
    // Populated only on a dedicated Local driver. All access stays on queue.
    private var localControl: CharacteristicKey?
    private var localStartedWrite = false
    private var localRetired = false
    #endif

    init(queue: DispatchQueue = DispatchQueue(label: "dev.bota.device-sdk.bluetooth")) {
        self.queue = queue
        super.init()
        queue.setSpecific(key: queueKey, value: ())
        manager = CBCentralManager(delegate: self, queue: queue)
    }

    /// Local adapter state only; no discovery or GATT operation.
    func connectionIdentity(peripheralID: String) async -> String? {
        await withCheckedContinuation { continuation in
            queue.async {
                guard let id = UUID(uuidString: peripheralID),
                      self.manager.state == .poweredOn,
                      self.peripherals[id]?.state == .connected else {
                    continuation.resume(returning: nil)
                    return
                }
                continuation.resume(returning: self.connections.identity(id))
            }
        }
    }

    func connectedPeripherals(serviceUUIDs: [String]) async -> [CentralAdvertisement] {
        await withCheckedContinuation { continuation in
            queue.async {
                guard self.manager.state == .poweredOn else {
                    continuation.resume(returning: [])
                    return
                }
                let values = self.manager.retrieveConnectedPeripherals(
                    withServices: serviceUUIDs.map(CBUUID.init(string:))
                ).map { peripheral in
                    self.peripherals[peripheral.identifier] = peripheral
                    peripheral.delegate = self
                    return CentralAdvertisement(id: peripheral.identifier.uuidString, name: peripheral.name, rssi: 0)
                }
                continuation.resume(returning: values)
            }
        }
    }

    func startScan(allowDuplicates: Bool) async throws -> AsyncThrowingStream<CentralAdvertisement, Error> {
        try await withCheckedThrowingContinuation {
            (continuation: CheckedContinuation<AsyncThrowingStream<CentralAdvertisement, Error>, Error>) in
            queue.async {
                guard self.manager.state == .poweredOn else {
                    continuation.resume(throwing: CentralDriverError.bluetoothUnavailable)
                    return
                }
                self.scanContinuation?.finish()
                let pair = AsyncThrowingStream<CentralAdvertisement, Error>.makeStream()
                self.scanContinuation = pair.continuation
                self.manager.scanForPeripherals(
                    withServices: nil,
                    options: [CBCentralManagerScanOptionAllowDuplicatesKey: allowDuplicates]
                )
                continuation.resume(returning: pair.stream)
            }
        }
    }

    func stopScan() async throws {
        await withCheckedContinuation { continuation in
            queue.async {
                self.manager.stopScan()
                self.scanContinuation?.finish()
                self.scanContinuation = nil
                continuation.resume()
            }
        }
    }

    func connect(peripheralID: String) async throws {
        let id = try uuid(peripheralID)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async {
                guard self.manager.state == .poweredOn else {
                    continuation.resume(throwing: CentralDriverError.bluetoothUnavailable)
                    return
                }
                guard let peripheral = self.peripheral(id) else {
                    continuation.resume(throwing: CentralDriverError.peripheralNotFound(peripheralID))
                    return
                }
                self.connections.connect(
                    id,
                    systemConnected: peripheral.state == .connected,
                    continuation: continuation
                ) {
                    self.manager.connect(peripheral)
                }
            }
        }
    }

    func discoverServices(peripheralID: String, serviceUUIDs: [String]) async throws -> [String] {
        let id = try uuid(peripheralID)
        return try await withCheckedThrowingContinuation { continuation in
            queue.async {
                guard let peripheral = self.peripheral(id) else {
                    continuation.resume(throwing: CentralDriverError.peripheralNotFound(peripheralID))
                    return
                }
                peripheral.delegate = self
                self.characteristics.clear(id)
                self.serviceContinuations[id] = continuation
                peripheral.discoverServices(serviceUUIDs.map(CBUUID.init(string:)))
            }
        }
    }

    func discoverCharacteristics(peripheralID: String, serviceUUIDs: [String]) async throws {
        let id = try uuid(peripheralID)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async {
                guard let peripheral = self.peripheral(id) else {
                    continuation.resume(throwing: CentralDriverError.peripheralNotFound(peripheralID))
                    return
                }
                let requested = Set(serviceUUIDs.map(CBUUID.init(string:)))
                let services = (peripheral.services ?? []).filter { requested.contains($0.uuid) }
                guard !services.isEmpty else {
                    continuation.resume(throwing: CentralDriverError.serviceNotFound(serviceUUIDs.joined(separator: ",")))
                    return
                }
                self.characteristicDiscoveries[id] = CharacteristicDiscovery(
                    remainingServices: Set(services.map(\.uuid)),
                    continuation: continuation
                )
                services.forEach { peripheral.discoverCharacteristics(nil, for: $0) }
            }
        }
    }

    func disconnect(peripheralID: String, ifCurrent transport: String?) async throws {
        let id = try uuid(peripheralID)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async {
                // Compare and cancel on the same queue as didConnect. A new
                // connection may already have reused the peripheral ID.
                if let transport, self.connections.identity(id) != transport {
                    continuation.resume(throwing: CentralDriverError.disconnected(peripheralID))
                    return
                }
                guard let peripheral = self.peripheral(id) else {
                    continuation.resume(throwing: CentralDriverError.peripheralNotFound(peripheralID))
                    return
                }
                guard peripheral.state != .disconnected else {
                    self.connections.didDisconnect(id, error: CentralDriverError.disconnected(peripheralID))
                    self.failPending(id, error: CentralDriverError.disconnected(peripheralID))
                    continuation.resume()
                    return
                }
                self.disconnectContinuations[id] = continuation
                self.manager.cancelPeripheralConnection(peripheral)
            }
        }
    }

    func read(peripheralID: String, serviceUUID: String, characteristicUUID: String) async throws -> Data {
        let id = try uuid(peripheralID)
        let request = CoreBluetoothPendingRequest<Data>()
        return try await request.value {
            self.queue.async {
                guard request.isPending else { return }
                do {
                    let (peripheral, characteristic, key) = try self.characteristic(
                        peripheralID: id,
                        serviceUUID: serviceUUID,
                        characteristicUUID: characteristicUUID
                    )
                    guard request.isPending else { return }
                    guard self.readCallbacks.install(request, for: key) else {
                        request.fail(CoreBluetoothRequestError.characteristicQuarantined)
                        return
                    }
                    peripheral.readValue(for: characteristic)
                } catch {
                    request.fail(error)
                }
            }
        } onCancel: {
            self.onQueue { self.removeReadRequest(request.id) }
        }
    }

    func maximumWriteValueLength(peripheralID: String, withResponse: Bool) async throws -> Int {
        let id = try uuid(peripheralID)
        return try await withCheckedThrowingContinuation { continuation in
            queue.async {
                guard let peripheral = self.peripheral(id) else {
                    continuation.resume(throwing: CentralDriverError.peripheralNotFound(peripheralID))
                    return
                }
                continuation.resume(returning: peripheral.maximumWriteValueLength(
                    for: withResponse ? .withResponse : .withoutResponse
                ))
            }
        }
    }

    func write(
        peripheralID: String,
        serviceUUID: String,
        characteristicUUID: String,
        data: Data,
        withResponse: Bool
    ) async throws {
        let id = try uuid(peripheralID)
        let request = CoreBluetoothPendingRequest<Void>()
        try await request.value {
            self.queue.async {
                guard request.isPending else { return }
                do {
                    let (peripheral, characteristic, key) = try self.characteristic(
                        peripheralID: id,
                        serviceUUID: serviceUUID,
                        characteristicUUID: characteristicUUID
                    )
                    guard request.isPending else { return }
                    #if BOTA_LOCAL_MODE
                    if self.localControl == key,
                       self.localRetired || !withResponse || self.subscriptions[key] == nil || !characteristic.isNotifying {
                        request.fail(LocalBLEFailure.lost)
                        self.retireLocalOnQueue(id)
                        return
                    }
                    #endif
                    guard withResponse else {
                        peripheral.writeValue(data, for: characteristic, type: .withoutResponse)
                        request.succeed(())
                        return
                    }
                    guard request.isPending else { return }
                    guard self.writeCallbacks.install(request, for: key) else {
                        request.fail(CoreBluetoothRequestError.characteristicQuarantined)
                        return
                    }
                    // A device can notify before the write acknowledgement arrives.
                    self.subscriptions[key]?.willSubmit(data)
                    #if BOTA_LOCAL_MODE
                    if self.localControl == key { self.localStartedWrite = true }
                    #endif
                    peripheral.writeValue(data, for: characteristic, type: .withResponse)
                } catch {
                    request.fail(error)
                }
            }
        } onCancel: {
            self.onQueue { self.removeWriteRequest(request.id) }
        }
    }

    func subscribe(
        peripheralID: String,
        serviceUUID: String,
        characteristicUUID: String,
        afterWrite: Data?
    ) async throws -> AsyncThrowingStream<Data, Error> {
        let id = try uuid(peripheralID)
        #if BOTA_LOCAL_MODE
        let bounded = await withCheckedContinuation { continuation in
            queue.async { continuation.resume(returning: self.localControl != nil) }
        }
        let pair = AsyncThrowingStream<Data, Error>.makeStream(bufferingPolicy: bounded ? .bufferingOldest(64) : .unbounded)
        #else
        let pair = AsyncThrowingStream<Data, Error>.makeStream()
        #endif
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async {
                do {
                    let (peripheral, characteristic, key) = try self.characteristic(
                        peripheralID: id,
                        serviceUUID: serviceUUID,
                        characteristicUUID: characteristicUUID
                    )
                    self.subscriptions[key]?.finish()
                    self.subscriptions[key] = BluetoothNotificationSubscription(pair.continuation, afterWrite: afterWrite)
                    self.notificationSetups[key] = NotificationSetup(enabling: true, continuation: continuation)
                    peripheral.setNotifyValue(true, for: characteristic)
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
        return pair.stream
    }

    func unsubscribe(peripheralID: String, serviceUUID: String, characteristicUUID: String) async throws {
        let id = try uuid(peripheralID)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async {
                do {
                    let (peripheral, characteristic, key) = try self.characteristic(
                        peripheralID: id,
                        serviceUUID: serviceUUID,
                        characteristicUUID: characteristicUUID
                    )
                    self.notificationSetups[key] = NotificationSetup(enabling: false, continuation: continuation)
                    peripheral.setNotifyValue(false, for: characteristic)
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    private func uuid(_ value: String) throws -> UUID {
        guard let id = UUID(uuidString: value) else { throw CentralDriverError.peripheralNotFound(value) }
        return id
    }

    private func peripheral(_ id: UUID) -> CBPeripheral? {
        #if BOTA_LOCAL_MODE
        if localRetired { return nil }
        #endif
        if let known = peripherals[id] { return known }
        let retrieved = manager.retrievePeripherals(withIdentifiers: [id]).first
        if let retrieved {
            peripherals[id] = retrieved
            retrieved.delegate = self
        }
        return retrieved
    }

    private func characteristic(
        peripheralID: UUID,
        serviceUUID: String,
        characteristicUUID: String
    ) throws -> (CBPeripheral, CBCharacteristic, CharacteristicKey) {
        guard let peripheral = peripheral(peripheralID) else {
            throw CentralDriverError.peripheralNotFound(peripheralID.uuidString)
        }
        let key = CharacteristicKey(
            peripheralID: peripheralID,
            serviceUUID: CBUUID(string: serviceUUID),
            characteristicUUID: CBUUID(string: characteristicUUID)
        )
        guard let characteristic = characteristics[key] else {
            throw CentralDriverError.characteristicNotFound(characteristicUUID)
        }
        return (peripheral, characteristic, key)
    }

    private func failPending(_ id: UUID, error: Error) {
        characteristics.clear(id)
        connections.failPending(id, error: error)
        serviceContinuations.removeValue(forKey: id)?.resume(throwing: error)
        characteristicDiscoveries.removeValue(forKey: id)?.continuation.resume(throwing: error)
        for request in readCallbacks.removeAll(where: { $0.peripheralID == id }) {
            request.fail(error)
        }
        for request in writeCallbacks.removeAll(where: { $0.peripheralID == id }) {
            request.fail(error)
        }
        for key in notificationSetups.keys.filter({ $0.peripheralID == id }) {
            notificationSetups.removeValue(forKey: key)?.continuation.resume(throwing: error)
        }
        for key in subscriptions.keys.filter({ $0.peripheralID == id }) {
            subscriptions.removeValue(forKey: key)?.finish(throwing: error)
        }
    }

    private func removeReadRequest(_ requestID: UUID) {
        readCallbacks.cancel(requestID)
    }

    private func removeWriteRequest(_ requestID: UUID) {
        writeCallbacks.cancel(requestID)
    }

    private func onQueue(_ body: () -> Void) {
        if DispatchQueue.getSpecific(key: queueKey) != nil {
            body()
        } else {
            queue.sync(execute: body)
        }
    }
}

extension CoreBluetoothDriver: CBCentralManagerDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central.state != .poweredOn else { return }
        #if BOTA_LOCAL_MODE
        if let localControl { retireLocalOnQueue(localControl.peripheralID) }
        #endif
        connections.clear(error: CentralDriverError.bluetoothUnavailable)
        scanContinuation?.finish(throwing: CentralDriverError.bluetoothUnavailable)
        scanContinuation = nil
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        peripherals[peripheral.identifier] = peripheral
        peripheral.delegate = self
        let serviceUUIDs = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? [])
            .map(\.uuidString)
        let rawRSSI = RSSI.intValue
        scanContinuation?.yield(CentralAdvertisement(
            id: peripheral.identifier.uuidString,
            name: advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name,
            rssi: Int16(clamping: rawRSSI),
            manufacturerData: advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data,
            serviceUUIDs: serviceUUIDs
        ))
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.delegate = self
        connections.didConnect(peripheral.identifier)
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        let failure = error ?? CentralDriverError.disconnected(peripheral.identifier.uuidString)
        connections.didFailToConnect(peripheral.identifier, error: failure)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        let id = peripheral.identifier
        connections.didDisconnect(id, error: error ?? CentralDriverError.disconnected(id.uuidString))
        disconnectContinuations.removeValue(forKey: id)?.resume()
        failPending(id, error: error ?? CentralDriverError.disconnected(id.uuidString))
    }
}

extension CoreBluetoothDriver: CBPeripheralDelegate {
    #if BOTA_LOCAL_MODE
    func peripheral(_ peripheral: CBPeripheral, didModifyServices invalidatedServices: [CBService]) {
        if localControl?.peripheralID == peripheral.identifier {
            retireLocalOnQueue(peripheral.identifier)
        }
    }
    #endif

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard let continuation = serviceContinuations.removeValue(forKey: peripheral.identifier) else { return }
        if let error {
            continuation.resume(throwing: error)
        } else {
            continuation.resume(returning: (peripheral.services ?? []).map { $0.uuid.uuidString })
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        let id = peripheral.identifier
        guard var discovery = characteristicDiscoveries[id],
              discovery.remainingServices.contains(service.uuid),
              peripheral.services?.contains(where: { $0 === service }) == true else { return }
        if let error {
            characteristicDiscoveries[id] = nil
            discovery.continuation.resume(throwing: error)
            return
        }
        for characteristic in service.characteristics ?? [] {
            let key = CharacteristicKey(peripheralID: id, serviceUUID: service.uuid, characteristicUUID: characteristic.uuid)
            characteristics[key] = characteristic
        }
        discovery.remainingServices.remove(service.uuid)
        if discovery.remainingServices.isEmpty {
            characteristicDiscoveries[id] = nil
            discovery.continuation.resume()
        } else {
            characteristicDiscoveries[id] = discovery
        }
    }

    private func currentKey(_ peripheral: CBPeripheral, _ characteristic: CBCharacteristic) -> CharacteristicKey? {
        guard let service = characteristic.service else { return nil }
        return characteristics.currentKey(characteristic, peripheralID: peripheral.identifier, service: service.uuid)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard let key = currentKey(peripheral, characteristic) else { return }
        switch readCallbacks.take(for: key, hasActiveSubscription: subscriptions[key] != nil) {
        case .ignored:
            return
        case .pending(let request):
            if let error {
                request.fail(error)
            } else {
                request.succeed(characteristic.value ?? Data())
            }
            return
        case .unowned:
            break
        }
        #if BOTA_LOCAL_MODE
        if key == localControl {
            guard error == nil, let value = characteristic.value, !value.isEmpty,
                  localStartedWrite, let receiver = subscriptions[key], receiver.enqueueLocal(value) else {
                retireLocalOnQueue(peripheral.identifier)
                return
            }
            return
        }
        #endif
        if let error {
            subscriptions.removeValue(forKey: key)?.finish(throwing: error)
        } else if let value = characteristic.value {
            subscriptions[key]?.yield(value)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard let key = currentKey(peripheral, characteristic) else { return }
        guard case .pending(let request) = writeCallbacks.take(for: key) else { return }
        if let error { request.fail(error) } else { request.succeed(()) }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard let key = currentKey(peripheral, characteristic) else { return }
        guard let setup = notificationSetups.removeValue(forKey: key) else {
            #if BOTA_LOCAL_MODE
            if key == localControl, error != nil || !characteristic.isNotifying {
                retireLocalOnQueue(peripheral.identifier)
            }
            #endif
            return
        }
        if let error {
            subscriptions.removeValue(forKey: key)?.finish(throwing: error)
            setup.continuation.resume(throwing: error)
            return
        }
        #if BOTA_LOCAL_MODE
        if key == localControl, setup.enabling != characteristic.isNotifying {
            subscriptions.removeValue(forKey: key)?.finish(throwing: LocalBLEFailure.profile)
            setup.continuation.resume(throwing: LocalBLEFailure.profile)
            return
        }
        #endif
        if !setup.enabling { subscriptions.removeValue(forKey: key)?.finish() }
        setup.continuation.resume()
    }
}

#if BOTA_LOCAL_MODE
extension CoreBluetoothDriver: LocalBLEDriver {
    func prepareForLocal() async throws {
        // CBCentralManager starts in .unknown. The host imposes the outer deadline.
        while true {
            try Task.checkCancellation()
            let ready: Bool = try await withCheckedThrowingContinuation { continuation in
                queue.async {
                    guard !self.localRetired else { return continuation.resume(throwing: LocalBLEFailure.lost) }
                    switch self.manager.state {
                    case .poweredOn: continuation.resume(returning: true)
                    case .unknown, .resetting: continuation.resume(returning: false)
                    default: continuation.resume(throwing: CentralDriverError.bluetoothUnavailable)
                    }
                }
            }
            if ready { return }
            try await Task.sleep(nanoseconds: 30_000_000)
        }
    }

    func validateLocalProfile(_ profile: LocalBLEProfile, peripheralID: String) async throws {
        let id = try uuid(peripheralID)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async {
                guard let services = self.peripherals[id]?.services, !self.localRetired else {
                    return continuation.resume(throwing: LocalBLEFailure.lost)
                }
                // Keep the Local qualification profile strict. Reject duplicates
                // or mismatched services before the first ATT read, including serial aliases.
                let values = services.flatMap { $0.characteristics ?? [] }
                for (i, field) in profile.reads.enumerated() {
                    let matches = values.filter { $0.uuid == CBUUID(string: field.characteristic) }
                    if matches.isEmpty, i == 1 || i == 2 { continue }
                    guard matches.count == 1, matches[0].service?.uuid == CBUUID(string: field.service),
                          matches[0].properties.contains(.read) else {
                        return continuation.resume(throwing: LocalBLEFailure.profile)
                    }
                }
                let control = CBUUID(string: profile.control)
                let matches = values.filter { $0.uuid == control }
                // If notify and indicate are both offered, CoreBluetooth selects notify.
                guard matches.count == 1, matches[0].service?.uuid == CBUUID(string: profile.service),
                      matches[0].properties.contains([.write, .indicate]),
                      !matches[0].properties.contains(.notify) else {
                    return continuation.resume(throwing: LocalBLEFailure.profile)
                }
                self.localControl = CharacteristicKey(peripheralID: id, serviceUUID: CBUUID(string: profile.service), characteristicUUID: control)
                continuation.resume()
            }
        }
    }

    func retireLocal(peripheralID: String, identity: String?) async {
        guard let id = UUID(uuidString: peripheralID) else { return }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            queue.async {
                defer { continuation.resume() }
                if let identity, let live = self.connections.identity(id), live != identity { return }
                self.retireLocalOnQueue(id)
            }
        }
    }

    private func retireLocalOnQueue(_ id: UUID) {
        guard !localRetired else { return }
        localRetired = true
        let failure = CentralDriverError.disconnected(id.uuidString)
        connections.didDisconnect(id, error: failure)
        failPending(id, error: failure)
        if let peripheral = peripherals[id], peripheral.state != .disconnected {
            manager.cancelPeripheralConnection(peripheral)
        }
    }
}
#endif
