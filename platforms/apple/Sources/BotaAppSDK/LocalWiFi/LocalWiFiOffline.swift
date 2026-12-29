import CryptoKit
import Foundation

/// One transfer task owns this state. Cleanup runs only after that task joins its HTTP reader.
/// All control frame parsing, delivery reconciliation and checkpoint admission stay in Rust.
final class LocalWiFiOffline: @unchecked Sendable {
    typealias Client = @Sendable (DispatchTime) throws -> LocalWiFiHTTP
    typealias Post = @Sendable (String, Data, DispatchTime) async throws -> (Int, Data)
    let delivery: LocalWiFiDelivery
    let operationID: UUID
    let releaseBLE: @Sendable () async throws -> Void
    private(set) var dispatched = false
    private(set) var retiredBLE = false
    private(set) var active = false
    private(set) var finished = false
    private(set) var deadline = DispatchTime.now()
    private var row: LocalWiFiDelivery.Row?
    private var control: Post?
    private var blocked = false

    init(delivery: LocalWiFiDelivery, operationID: UUID, releaseBLE: @escaping @Sendable () async throws -> Void) {
        self.delivery = delivery
        self.operationID = operationID
        self.releaseBLE = releaseBLE
    }

    func register(_ session: LocalWiFiSession, begin: PacketFields, context: LocalWiFiTransfer.Context,
                  binding: Int64, started: DispatchTime) async throws {
        try delivery.handover.check()
        deadline = try started + .seconds(begin.requiredInt(251))
        let registration = try session.call("register")
        let previous = try delivery.load()
        var record = LocalWiFiDelivery.Row(scope: delivery.key, operation: operationID, binding: binding,
            serialDigest: Data(SHA256.hash(data: Data(context.serialNumber.utf8))), recording: context.recordingUUID,
            generation: context.recordingGeneration, upload: context.uploadSessionID, revision: context.ownerRevision,
            length: context.ciphertextLength, hash: context.ciphertextSHA256, authorizationHash: context.authorizationSHA256,
            session: context.transportSessionID, grantID: try begin.requiredBytes(23), prepared: try registration.requiredBytes(30),
            offer: try registration.requiredBytes(33))
        if let previous {
            guard previous.matches(context, binding: binding, operation: operationID), previous.offer == record.offer
            else { throw LocalWiFiDelivery.invalid }
        } else { try delivery.save(record) }
        let acceptance: Data
        do { acceptance = try await delivery.request(record, "POST", "preaccept-manifest", json: record.offer) }
        catch {
            try delivery.handover.check()
            acceptance = try await delivery.request(record, "GET", "preaccept-manifest")
        }
        try await session.link.check()
        var fields: [CoreField] = [.bytes(id: 30, value: acceptance), LocalWiFiDelivery.timestamp]
        if let previous, !previous.delivery.isEmpty { fields.append(.bytes(id: 262, value: previous.delivery)) }
        record.delivery = try session.call("accepted", fields).requiredBytes(262)
        record.phase = "registered"
        let saved = try delivery.save(record)
        _ = try session.call("registered", [.bytes(id: 262, value: saved.delivery)])
        row = saved
    }

    private func persist(_ phase: String, evidence: Data? = nil) throws {
        guard var current = row else { throw LocalWiFiDelivery.invalid }
        current.phase = phase
        if let evidence { current.delivery = evidence }
        row = try delivery.save(current)
    }

    func takeover(_ session: LocalWiFiSession, client: @escaping Client, admission: DispatchTime) async throws {
        try await takeover(session, admission: admission) { path, body, end in
            let channel = try client(end)
            do {
                let reply = try await channel.post(path: path, body: body)
                await channel.close()
                return (reply.0.status, reply.1)
            } catch { await channel.close(); throw error }
        }
    }

    func takeover(_ session: LocalWiFiSession, admission: DispatchTime, post: @escaping Post) async throws {
        control = post
        try await session.link.check()
        guard DispatchTime.now() + 30 < admission else { throw LocalWiFiTransportError.timeout }
        try persist("pending")
        try await session.link.check()
        _ = try await mutate("takeover", session: session, until: admission)
        active = true
        try persist("active")
        try delivery.handover.check()
        // A stale physical connection must not prevent authenticated HTTPS control.
        retiredBLE = true
        try await releaseBLE()
        try delivery.handover.check()
        delivery.handover.onState("active")
    }

    func finish(_ session: LocalWiFiSession) async throws -> PacketFields {
        let value = try await mutate("finish", session: session, until: deadline)
        finished = true
        active = Self.requiresClose(value)
        try persist("pending_upload", evidence: value.requiredBytes(262))
        return value
    }

    static func requiresClose(_ result: PacketFields) -> Bool {
        // A status reply can prove EOF after the device has already begun releasing its AP.
        result.optionalUInt64(153) == 2 && result.optionalUInt64(264) == 2
    }

    func release(_ session: LocalWiFiSession) async throws {
        guard active, !blocked else { return }
        _ = try await mutate(finished ? "close" : "stop", session: session, until: deadline)
    }

    private func send(_ name: String, nonce: Data?, session: LocalWiFiSession, end: DispatchTime,
                      cleanup: Bool) async throws -> PacketFields? {
        // STOP/CLOSE and their bounded STATUS recovery retain only this lease. Revoking an
        // account cannot authorize more data access, but must still allow radio shutdown.
        func check() throws {
            try Task.checkCancellation()
            if !cleanup { try delivery.handover.check() }
        }
        try check()
        let start = DispatchTime.now()
        guard start < end, let control else { throw LocalWiFiTransportError.timeout }
        var fields: [CoreField] = [.text(id: 263, value: name)]
        if let nonce { fields.append(.bytes(id: 41, value: nonce)) }
        let message = try session.call("post", fields)
        let path = try message.requiredText(247), body = try message.requiredBytes(33)
        if name == "takeover", !dispatched {
            dispatched = true
            delivery.handover.onState("pending")
        }
        let response: (Int, Data)
        do { response = try await control(path, body, min(end, start + 3)) }
        catch LocalWiFiTransportError.invalidCertificate { throw LocalWiFiDelivery.invalid }
        catch LocalWiFiTransportError.invalidInput { throw LocalWiFiDelivery.invalid }
        catch { try check(); return nil }
        try check()
        if DispatchTime.now() >= end || (500...599).contains(response.0) { return nil }
        if name == "stop", response.0 == 409, response.1 == Data("BAD_STATE".utf8) { return nil }
        guard response.0 == 200 || response.0 == 202 else { throw LocalWiFiDelivery.invalid }
        let value = try session.call("posted", [.unsigned(id: 60, value: UInt64(response.0)),
                                                .bytes(id: 30, value: response.1), LocalWiFiDelivery.timestamp])
        if value.optionalUInt64(264) == 2, let phase = value.optionalUInt64(153), phase == 1 || phase == 2 {
            deadline = min(deadline, try start + .seconds(value.requiredInt(251)))
        }
        return value
    }

    static func nonce() -> Data {
        var id = UUID().uuid
        return withUnsafeBytes(of: &id) { Data($0) }
    }

    private func mutate(_ action: String, session: LocalWiFiSession, until: DispatchTime) async throws -> PacketFields {
        let cleanup = action == "stop" || action == "close"
        let nonce = action == "takeover" ? nil : Self.nonce()
        let end = min(until, deadline, .now() + 10)
        func accepted(_ value: PacketFields) -> Bool {
            let link = value.optionalUInt64(264), phase = value.optionalUInt64(153)
            switch action {
            case "takeover": return link == 2 && phase == 1
            case "finish": return phase == 2
            case "stop": return phase == 3
            default: return phase == 2 && link != 2
            }
        }
        do {
            if let result = try await send(action, nonce: nonce, session: session, end: end, cleanup: cleanup) {
                guard accepted(result) else { throw LocalWiFiDelivery.invalid }
                return result
            }
            var retried = false
            for _ in 0..<2 where DispatchTime.now() < end {
                guard let state = try await send("status", nonce: Self.nonce(), session: session, end: end, cleanup: cleanup) else { continue }
                if accepted(state) { return state }
                let expected: UInt64 = action == "takeover" ? 0 : (action == "close" ? 2 : 1)
                if action == "stop", state.optionalUInt64(153) == 2, state.optionalUInt64(264) == 2 {
                    return try await mutate("close", session: session, until: end)
                }
                guard state.optionalUInt64(264) == 2, state.optionalUInt64(153) == expected, !retried else { break }
                retried = true
                if let result = try await send(action, nonce: nonce, session: session, end: end, cleanup: cleanup) {
                    guard accepted(result) else { throw LocalWiFiDelivery.invalid }
                    return result
                }
            }
            throw LocalWiFiDelivery.pending
        } catch is CancellationError { throw CancellationError() }
        catch { blocked = true; throw error }
    }
}
