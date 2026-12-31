#if BOTA_LOCAL_MODE
import Foundation

/// The qualified board profile is supplied by the SDK, never by an advertisement.
struct LocalBLEProfile: Sendable {
    static let rc1 = LocalBLEProfile(
        service: ProtocolIdentifiers.SERVICE_BOTA_AUTH,
        discovery: "B07A0005-0009-1000-8000-00805F9B34FB",
        control: "B07A0005-000A-1000-8000-00805F9B34FB"
    )

    let service: String
    let discovery: String
    let control: String

    var reads: [(service: String, characteristic: String)] {
        typealias IDs = ProtocolIdentifiers
        return [
            (IDs.SERVICE_BOTA_AUTH, IDs.CHAR_LINK_SECURITY),
            (IDs.SERVICE_DEVICE_INFO, IDs.CHAR_SERIAL_NUMBER),
            (IDs.SERVICE_BOTA_IDENTITY, IDs.CHAR_BOTA_SERIAL_NUMBER),
            (IDs.SERVICE_BOTA_PROVISIONING, IDs.CHAR_PAIRING_STATE),
            (service, discovery),
        ]
    }

    func validate() throws {
        // Online factory challenges and certificate receipts own 0006...0008.
        guard service.uppercased() == Self.rc1.service.uppercased(),
              discovery.uppercased() == Self.rc1.discovery,
              control.uppercased() == Self.rc1.control else { throw LocalBLEFailure.profile }
    }
}

enum LocalBLEFailure: Error {
    case profile, busy, lost, invalidValue
}

protocol LocalBLEDriver: CentralDriver {
    func prepareForLocal() async throws
    func connectionIdentity(peripheralID: String) async -> String?
    func validateLocalProfile(_ profile: LocalBLEProfile, peripheralID: String) async throws
    func retireLocal(peripheralID: String, identity: String?) async
}

// Two callers in the same process must not share a CoreBluetooth connection.
private actor LocalReservations {
    private var peripherals = Set<UUID>()
    func reserve(_ id: UUID) -> Bool { peripherals.insert(id).inserted }
    func release(_ id: UUID) { peripherals.remove(id) }
}

/// One driver per attempt. The Rust transport verifies the protected read,
/// framing, certificate, physical proof and session. Never auto-reconnect.
actor LocalBLELink {
    private static let reservations = LocalReservations()
    private let peripheralID: String
    private let profile: LocalBLEProfile
    private let driver: any LocalBLEDriver
    private var owner: UUID?
    private var identity: String?
    private var started = false
    private var closed = false
    private var retiring: Task<Void, Never>?
    private var inFlight = false
    private var limit = 0
    private var indications: AsyncThrowingStream<Data, Error>?

    init(peripheralID: String, profile: LocalBLEProfile, driver: any LocalBLEDriver = CoreBluetoothDriver()) {
        self.peripheralID = peripheralID
        self.profile = profile
        self.driver = driver
    }

    func open() async throws -> Int {
        try Task.checkCancellation()
        try profile.validate()
        guard !started, !closed, let id = UUID(uuidString: peripheralID) else { throw LocalBLEFailure.busy }
        started = true
        guard await Self.reservations.reserve(id) else { throw LocalBLEFailure.busy }
        if closed {
            await Self.reservations.release(id)
            throw LocalBLEFailure.lost
        }
        owner = id
        do {
            try await driver.prepareForLocal()
            try Task.checkCancellation()
            guard !closed else { throw LocalBLEFailure.lost }
            try await driver.connect(peripheralID: peripheralID)
            identity = await driver.connectionIdentity(peripheralID: peripheralID)
            try await check()
            let services = Array(Set(profile.reads.map(\.service)))
            let found = try await driver.discoverServices(peripheralID: peripheralID, serviceUUIDs: services)
            try await check()
            let selected = services.filter { service in found.contains { $0.uppercased() == service.uppercased() } }
            guard selected.contains(profile.service) else { throw LocalBLEFailure.profile }
            try await driver.discoverCharacteristics(peripheralID: peripheralID, serviceUUIDs: selected)
            try await check()
            try await driver.validateLocalProfile(profile, peripheralID: peripheralID)
            // A write with response may report the long-write limit, not ATT_MTU - 3.
            let single = try await driver.maximumWriteValueLength(peripheralID: peripheralID, withResponse: false)
            let acknowledged = try await driver.maximumWriteValueLength(peripheralID: peripheralID, withResponse: true)
            try await check()
            limit = min(single, acknowledged, 512)
            guard limit >= 20 else { throw LocalBLEFailure.profile }
            return limit
        } catch {
            await close()
            throw error
        }
    }

    func check() async throws {
        guard !closed, let identity,
              await driver.connectionIdentity(peripheralID: peripheralID) == identity,
              !closed else { throw LocalBLEFailure.lost }
        try Task.checkCancellation()
    }

    private func perform<Value: Sendable>(
        _ action: () async throws -> Value
    ) async throws -> Value {
        guard !inFlight, limit > 0 else { throw LocalBLEFailure.busy }
        inFlight = true
        defer { inFlight = false }
        do {
            try await check()
            let value = try await action()
            try await check()
            return value
        } catch {
            await close()
            throw error
        }
    }

    func read(_ field: UInt8) async throws -> Data? {
        guard Int(field) < profile.reads.count else { throw LocalBLEFailure.profile }
        let target = profile.reads[Int(field)]
        return try await perform {
            do {
                return try await driver.read(
                    peripheralID: peripheralID, serviceUUID: target.service, characteristicUUID: target.characteristic
                )
            } catch CentralDriverError.characteristicNotFound where field == 1 || field == 2 {
                return nil
            }
        }
    }

    func subscribe() async throws {
        guard indications == nil else { throw LocalBLEFailure.busy }
        indications = try await perform {
            try await driver.subscribe(
                peripheralID: peripheralID, serviceUUID: profile.service, characteristicUUID: profile.control,
                afterWrite: nil
            )
        }
    }

    func write(_ data: Data) async throws {
        guard indications != nil, data.count >= 5, data.count <= limit else { throw LocalBLEFailure.invalidValue }
        try await perform {
            try await driver.write(
                peripheralID: peripheralID, serviceUUID: profile.service, characteristicUUID: profile.control,
                data: data, withResponse: true
            )
        }
    }

    func indicate() async throws -> Data {
        guard let indications else { throw LocalBLEFailure.lost }
        return try await perform {
            var iterator = indications.makeAsyncIterator()
            guard let frame = try await iterator.next(), frame.count >= 5, frame.count <= limit else {
                throw LocalBLEFailure.invalidValue
            }
            return frame
        }
    }

    func close() async {
        if let retiring { return await retiring.value }
        guard !closed else { return }
        closed = true
        indications = nil
        if let owner {
            let cleanup = Task { [driver, peripheralID, identity] in
                await driver.retireLocal(peripheralID: peripheralID, identity: identity)
                await Self.reservations.release(owner)
            }
            retiring = cleanup
            await cleanup.value
        }
    }
}
#endif
