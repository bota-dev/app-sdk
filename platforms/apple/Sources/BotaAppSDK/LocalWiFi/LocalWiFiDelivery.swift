import CryptoKit
import Foundation

/// Native callbacks for one managed ordinary recording. Derive a stable, unique scope from
/// the authenticated account, project, device, binding and original capture. Never use a token.
/// The server must opt in to offline_delivery_v1 and qualify the firmware's handover clocks.
/// Grant requests containing handover_version go to handover-grant. Other requests go to
/// control-grant. Only route request paths relative to the authorized session collection.
public struct LocalWiFiHandover: Sendable, CustomDebugStringConvertible, CustomStringConvertible {
    public typealias Request = @Sendable (_ method: String, _ path: String, _ json: Data?, _ octets: Data?,
                                         _ headers: [String: String]) async throws -> Data
    public let scope: String
    public let isCurrent: @Sendable () -> Bool
    public let grant: LocalWiFiControlGrantProvider
    public let request: Request
    public let onState: @Sendable (String) -> Void

    public init(scope: String, isCurrent: @escaping @Sendable () -> Bool, grant: @escaping LocalWiFiControlGrantProvider,
                request: @escaping Request, onState: @escaping @Sendable (String) -> Void = { _ in }) {
        self.scope = scope
        self.isCurrent = isCurrent
        self.grant = grant
        self.request = request
        self.onState = onState
    }

    public var description: String { "LocalWiFiHandover(<redacted>)" }
    public var debugDescription: String { description }

    func check() throws {
        try Task.checkCancellation()
        guard (1...1024).contains(scope.utf8.count), isCurrent() else { throw LocalWiFiDelivery.invalid }
    }
}

private actor LocalWiFiWriters {
    static let shared = LocalWiFiWriters()
    private var owned = Set<String>()

    func exclusive(_ scope: String, operation: @Sendable () async throws -> String) async throws -> String {
        guard owned.insert(scope).inserted else {
            throw BotaSDKError(code: .operationInProgress, operation: .transferRecording, retryable: false,
                               detail: "Local Wi-Fi capture already in use")
        }
        defer { owned.remove(scope) }
        return try await operation()
    }
}

struct LocalWiFiDelivery: Sendable {
    static let invalid = BotaSDKError(code: .integrityFailed, operation: .transferRecording, retryable: false,
                                      detail: "Local Wi-Fi owner or delivery evidence could not be verified")
    static let pending = BotaSDKError(code: .uploadOwnershipUnknown, operation: .transferRecording, retryable: false,
                                      detail: "Local Wi-Fi delivery needs reconciliation")
    let handover: LocalWiFiHandover
    let root: URL
    let mapper: CoreModelMapper
    let store = LocalWiFiTransfer.Store()
    var key: String { Data(SHA256.hash(data: Data(handover.scope.utf8))).hexString }
    var directory: URL { root.appendingPathComponent("Offline", isDirectory: true).appendingPathComponent(key, isDirectory: true) }
    var file: URL { directory.appendingPathComponent("ciphertext") }
    var journal: URL { directory.appendingPathComponent("delivery.json") }

    func exclusive(_ operation: @Sendable () async throws -> String) async throws -> String {
        try handover.check()
        return try await LocalWiFiWriters.shared.exclusive(key, operation: operation)
    }

    // Scope is hashed before storage. No grant, BLE/HTTPS key, Wi-Fi credential or cloud token is retained.
    struct Row: Codable, Sendable {
        let scope: String
        let operation: UUID
        let binding: Int64
        let serialDigest: Data
        let recording: String
        let generation: UInt32
        let upload: UUID
        let revision: UInt32
        let length: UInt64
        let hash: Data
        let authorizationHash: Data
        let session: UInt64
        let grantID: Data
        let prepared: Data
        let offer: Data
        var delivery = Data()
        var phase = "registering"
        var confirmationSession: UInt64?

        var context: LocalWiFiTransfer.Context {
            var bytes = upload.uuid
            return .init(serialNumber: "", recordingUUID: recording, recordingGeneration: generation,
                uploadSessionID: upload, uploadSessionBytes: withUnsafeBytes(of: &bytes) { Data($0) },
                ownerRevision: revision, transportSessionID: session, materialID: "", sinkID: "",
                windowPackets: 0, dataPayloadBytes: 0, checkpointIntervalBlocks: 0, maximumDataPayloadBytes: 0,
                maximumWindowPackets: 0, maximumMissingSequences: 0, ciphertextLength: length,
                ciphertextSHA256: hash, authorizationSHA256: authorizationHash)
        }

        func matches(_ context: LocalWiFiTransfer.Context, binding: Int64, operation: UUID) -> Bool {
            self.binding == binding && self.operation == operation &&
            serialDigest == Data(SHA256.hash(data: Data(context.serialNumber.utf8))) &&
            recording == context.recordingUUID && generation == context.recordingGeneration &&
            upload == context.uploadSessionID && revision == context.ownerRevision &&
            length == context.ciphertextLength && hash == context.ciphertextSHA256 &&
            authorizationHash == context.authorizationSHA256
        }
    }

    func load() throws -> Row? {
        try handover.check()
        guard FileManager.default.fileExists(atPath: journal.path) else { return nil }
        guard let n = try journal.resourceValues(forKeys: [.fileSizeKey]).fileSize, n <= 32_768 else { throw Self.invalid }
        let row = try JSONDecoder().decode(Row.self, from: Data(contentsOf: journal))
        guard row.scope == key, row.delivery.count <= 8192, row.grantID.count == 16, row.prepared.count == 128,
              row.authorizationHash.count == 32, row.hash.count == 32, row.binding > 0,
              row.length > 0, row.revision > 0, row.session > 0 else { throw Self.invalid }
        return row
    }

    @discardableResult func save(_ row: Row) throws -> Row {
        try handover.check()
        let data = try JSONEncoder().encode(row)
        guard row.scope == key, data.count <= 32_768 else { throw Self.invalid }
        try store.replace(data, at: journal)
        guard try Data(contentsOf: journal) == data, let stored = try load() else { throw Self.invalid }
        return stored
    }

    func request(_ row: Row, _ method: String, _ suffix: String, json: Data? = nil, bytes: Data? = nil,
                 headers: [String: String] = [:]) async throws -> Data {
        try handover.check()
        let path = "/" + row.upload.uuidString.lowercased() + "/" + suffix
        let data: Data
        do { data = try await handover.request(method, path, json, bytes, headers) }
        catch { try handover.check(); throw Self.pending }
        try handover.check()
        guard data.count <= 32_768 else { throw Self.invalid }
        return data
    }

    static var timestamp: CoreField {
        .unsigned(id: 68, value: UInt64(max(0, Date().timeIntervalSince1970 * 1000)))
    }

    func run(_ op: String, _ row: Row, _ fields: [CoreField] = []) throws -> PacketFields {
        try handover.check()
        let input = try LocalWiFiTransfer.fields(row.context, length: 580) + [.bytes(id: 262, value: row.delivery)]
        return try mapper.localWiFi(op, fields: input + fields)
    }

    func reconcile(_ row: Row, _ status: Data) throws -> PacketFields {
        let response = try run("reconcile", row, [.bytes(id: 30, value: status)])
        let phase = try response.requiredText(98)
        if row.phase == "stopped", phase != "stopped" { throw Self.invalid }
        if phase == "stopped" || phase == "pending_confirmation" {
            var updated = row
            updated.phase = phase
            try save(updated)
        } else if row.phase == "pending_confirmation" || row.phase == "stopped" { throw Self.invalid }
        return response
    }

    /// Persist before dispatch. A lost CONFIRM response cannot authorize another destructive write.
    func claimConfirmation(_ row: Row, session: UInt64) throws {
        guard session != 0, var saved = try load(), saved.phase == "pending_confirmation",
              saved.operation == row.operation, saved.delivery == row.delivery,
              saved.confirmationSession == nil else { throw Self.pending }
        saved.confirmationSession = session
        try save(saved)
    }

    func verifyFile(_ row: Row) throws -> PacketFields {
        try handover.check()
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        guard try handle.seekToEnd() == row.length else { throw Self.invalid }
        try handle.seek(toOffset: 0)
        var hash = SHA256()
        while let bytes = try handle.read(upToCount: 65536), !bytes.isEmpty {
            try handover.check()
            hash.update(data: bytes)
        }
        return try run("delivery_verify", row, [.unsigned(id: 39, value: handle.offset()),
                                               .bytes(id: 143, value: Data(hash.finalize()))])
    }

    private struct Delivery: Decodable {
        let acceptance: Acceptance
        let eof: [UInt8]?
        let cloud_bytes: UInt64
    }
    private struct Acceptance: Codable {
        let identity: Identity
        let delivery_id: String
        let state: String
    }
    private struct Identity: Codable, Equatable {
        let session_id: String
        let owner_revision: UInt32
        let authorization_sha256: String
        let manifest_sha256: String
    }
    private struct Offer: Decodable { let identity: Identity }
    private struct Status: Decodable { let writer_epoch: String; let expires_in_seconds: Int? }

    private func status(_ response: Data) throws -> Data {
        guard let object = try JSONSerialization.jsonObject(with: response) as? [String: Any],
              let status = object["status"] as? [String: Any] else { throw Self.invalid }
        return try JSONSerialization.data(withJSONObject: status)
    }

    func resume(wake: Bool) async throws -> String {
        guard var row = try load() else { return "needs_reconciliation" }
        let decoder = JSONDecoder()
        if row.delivery.isEmpty {
            // A crash after POST may have lost the registration reply. Never infer EOF from acceptance.
            let offer = try decoder.decode(Offer.self, from: row.offer)
            let acceptance = try decoder.decode(Acceptance.self, from: await request(row, "GET", "preaccept-manifest"))
            guard offer.identity == acceptance.identity, acceptance.identity.session_id == row.upload.uuidString.lowercased(),
                  acceptance.identity.owner_revision == row.revision, acceptance.identity.authorization_sha256 == row.authorizationHash.hexString
            else { throw Self.invalid }
            return "needs_device"
        }
        let action = try run("delivery_action", row, [Self.timestamp, .bool(id: 266, value: wake)]).requiredText(98)
        if !wake, ["stopped", "pending_confirmation"].contains(row.phase) { return row.phase }
        if action == "dormant" { return action }
        let first = try reconcile(row, await request(row, "GET", "delivery")).requiredText(98)
        guard first == "verify_file" else { return first }
        _ = try verifyFile(row)
        let delivery = try decoder.decode(Delivery.self, from: row.delivery)
        guard let eof = delivery.eof, eof.count == 128 else { throw Self.invalid }
        let acceptance = try JSONEncoder().encode(delivery.acceptance)
        let start = DispatchTime.now()
        let lease = try await request(row, "POST", "resume-cloud", json: acceptance)
        let writer = try decoder.decode(Status.self, from: lease)
        guard let ttl = writer.expires_in_seconds, (1...900).contains(ttl) else { throw Self.invalid }
        let deadline = start + .seconds(ttl)
        let limits = try JSONSerialization.data(withJSONObject: ["writer_epoch": writer.writer_epoch,
                                                                  "expires_in_seconds": ttl] as [String: Any])
        var state = try status(lease)
        var ack: [CoreField] = []
        var committed = delivery.cloud_bytes
        let input = try FileHandle(forReadingFrom: file)
        defer { try? input.close() }
        while true {
            let next = try reconcile(row, state).requiredText(98)
            guard next == "verify_file" else { return next }
            let plan = try run("writer", row, [.bytes(id: 30, value: state), .bytes(id: 267, value: limits)] + ack)
            let offset = try plan.requiredUInt64(39), count = try plan.requiredInt(150)
            if offset > committed {
                row.delivery = try run("progress", row, [.unsigned(id: 39, value: offset), Self.timestamp]).requiredBytes(262)
                try save(row)
                committed = offset
            }
            guard DispatchTime.now() < deadline else { throw Self.pending }
            if count == 0 { break }
            try input.seek(toOffset: offset)
            guard count <= 1_048_576, let bytes = try input.read(upToCount: count), bytes.count == count else { throw Self.invalid }
            let response = try await request(row, "POST", "delivery/parts", bytes: bytes, headers: [
                "Content-Type": "application/octet-stream", "X-Bota-Writer-Epoch": writer.writer_epoch,
                "X-Bota-Owner-Revision": String(row.revision), "X-Bota-Upload-Offset": String(offset)])
            guard try decoder.decode(Status.self, from: response).writer_epoch == writer.writer_epoch else { throw Self.invalid }
            state = try status(response)
            let prior = ["writer_epoch": writer.writer_epoch, "previous_offset": String(offset)]
            ack = [.bytes(id: 268, value: try JSONSerialization.data(withJSONObject: prior))]
        }
        guard var body = try JSONSerialization.jsonObject(with: acceptance) as? [String: Any] else { throw Self.invalid }
        body["writer_epoch"] = writer.writer_epoch
        body["eof_base64"] = Data(eof).base64EncodedString()
        _ = try await request(row, "POST", "delivery/submit", json: JSONSerialization.data(withJSONObject: body))
        let final = try reconcile(row, await request(row, "GET", "delivery")).requiredText(98)
        return final == "verify_file" ? "pending_upload" : final
    }
}
