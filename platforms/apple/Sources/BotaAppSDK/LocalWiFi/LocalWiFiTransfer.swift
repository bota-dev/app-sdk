import CryptoKit
import Foundation

/// The JSON request includes the binding, transport session and fresh nonce. Keep the
/// opaque response in the native host. Never cache it or send it across a UI bridge.
public typealias LocalWiFiControlGrantProvider = @Sendable (Data) async throws -> Data

/// The shared Rust session owns every device frame, authenticated response, Range and
/// checkpoint decision. The Apple host owns BLE subscriptions, the hotspot and durable IO.
struct LocalWiFiTransfer: Sendable {
    typealias Context = EncryptedUploadV2TransferHost.Context
    typealias Reader = EncryptedUploadV2NotificationReader
    typealias Store = EncryptedUploadV2DurableFileStore
    private typealias GATT = BotaBluetoothUUIDs
    private typealias IDs = ProtocolIdentifiers

    static let unavailable = BotaSDKError(code: .unsupportedCapability, operation: .transferRecording,
        retryable: false, detail: "Local Wi-Fi requires a supported v2 mode, iOS hotspot access and a secure BLE link")
    private static let failed = BotaSDKError(code: .integrityFailed, operation: .transferRecording,
        retryable: false, detail: "Local Wi-Fi transfer could not be verified")
    private static let uncertain = BotaSDKError(code: .uploadOwnershipUnknown, operation: .transferRecording,
        retryable: false, detail: "Local Wi-Fi cleanup incomplete. Disconnect Bluetooth before retrying.")
    let capability: Data
    let binding: Int64
    let link: VerifiedDeviceLink
    let grant: LocalWiFiControlGrantProvider
    var markerCapability: Data?
    var markerContext: Data?
    var handoverCapability: Data?
    var offline: LocalWiFiOffline?

    static func prepare(_ device: ConnectedDevice, runtime: DeviceRuntime, mapper: CoreModelMapper, binding: Int64,
                        grant: @escaping LocalWiFiControlGrantProvider, marked: Bool = false,
                        handover: Bool = false) async throws -> Self {
#if os(iOS)
        let link = try await VerifiedDeviceLink(runtime: runtime, device: device, mapper: mapper,
                                                operation: .transferRecording)
        try await link.requirePaired()
        let status = try await runtime.readStatus(device.id)
        guard !status.flags.syncActive, status.state == .known(.idle) || status.state == .known(.charging)
        else { throw unavailable }
        let bytes = try await link.read(IDs.SERVICE_BOTA_LOCAL_WIFI, IDs.CHAR_LOCAL_WIFI_CAPABILITIES)
        try link.mapper.preflightLocalWiFi(bytes, mtu: link.capacity + 3)
        var local = Self(capability: bytes, binding: binding, link: link, grant: grant)
        if marked { local.markerCapability = try await link.read(IDs.SERVICE_BOTA_LOCAL_WIFI, IDs.CHAR_LOCAL_WIFI_MARKERS) }
        if handover { local.handoverCapability = try await link.read(IDs.SERVICE_BOTA_LOCAL_WIFI, IDs.CHAR_LOCAL_WIFI_HANDOVER) }
        if marked || handover { _ = try mapper.localWiFi("preflight", fields: local.capabilityFields) }
        return local
#else
        throw unavailable
#endif
    }

    private var capabilityFields: [CoreField] {
        var fields: [CoreField] = [.bytes(id: 30, value: capability), .unsigned(id: 57, value: UInt64(link.capacity + 3))]
        if let markerCapability { fields.append(.bytes(id: 256, value: markerCapability)) }
        if let handoverCapability { fields.append(.bytes(id: 258, value: handoverCapability)) }
        return fields
    }

    /// The local extensions require an identity check before the signed receipt goes to firmware.
    func validateReceipt(_ receipt: Data, authorization: Data) throws {
        guard markerCapability != nil || handoverCapability != nil else { return }
        _ = try link.mapper.localWiFi("receipt", fields: [
            .bytes(id: 30, value: receipt), .bytes(id: 58, value: authorization)
        ])
    }

    func confirm(_ frame: Data, context: Context) async throws {
        let service = GATT.storageService, status = GATT.transferStatusV2
        let verify = markerCapability != nil || handoverCapability != nil
        var subscribed = false
        do {
            let stream = verify ? try await link.subscribe(service, status) : nil
            subscribed = stream != nil
            try await link.write(service, GATT.transferControlV2, frame)
            guard let stream else { return }
            @Sendable func complete(_ data: Data) throws -> Bool {
                try link.mapper.localWiFi("terminal", fields: [
                    .bytes(id: 30, value: data), .unsigned(id: 128, value: context.transportSessionID),
                    .unsigned(id: 130, value: context.ciphertextLength)]).requiredBool(98)
            }
            let terminal = try await withThrowingTaskGroup(of: Bool.self) { group in
                group.addTask {
                    for try await value in stream {
                        if try complete(value) { return true }
                    }
                    throw Self.failed
                }
                group.addTask { try await Task.sleep(nanoseconds: 2_000_000_000); return false }
                defer { group.cancelAll() }
                return try await group.next() ?? false
            }
            subscribed = false
            try await Task.detached { try await link.unsubscribe(service, status) }.value
            try await link.check()
            if !terminal, try !complete(await link.read(service, status)) { throw Self.failed }
        } catch {
            if subscribed { try? await Task.detached { try await link.unsubscribe(service, status) }.value }
            await link.quarantine()
            // The caller must preserve local evidence on an ambiguous receipt or terminal result.
            throw EncryptedUploadV2ConfirmationFailure(writeSucceeded: false, detail: "Local Wi-Fi CONFIRM is uncertain")
        }
    }

    func receive(context: Context, manifestLength: Int, services: EncryptedUploadV2TransferHostServices,
                 lease: EncryptedUploadV2MaterialLease, root: URL, store: Store) async throws
        -> (EncryptedUploadV2CompletedTransferValue, Reader) {
        try await services.materialRegistry.validate(id: context.materialID, lease: lease)
        let channel = IDs.SERVICE_BOTA_LOCAL_WIFI, event = IDs.CHAR_LOCAL_WIFI_EVENT
        let events = Reader(try await link.subscribe(channel, event), maximumBufferedBytes: 8192, maximumBufferedEvents: 32)
        await events.start()
        var storage: Reader?
        let outcome: Result<EncryptedUploadV2CompletedTransferValue, Error>
        do {
            let source = try await link.subscribe(GATT.storageService, GATT.recordingTransferV2)
            let manifests = Reader(source, maximumBufferedBytes: 65536, maximumBufferedEvents: 32)
            storage = manifests
            await manifests.start()
            outcome = .success(try await exchange(context, manifestLength, services, lease, root, store, events, manifests))
        } catch { outcome = .failure(error) }
        await events.cancel()
        await storage?.cancel()
        if offline?.retiredBLE == true { return try (outcome.get(), events) }
        let hasStorage = storage != nil
        let clean = await Task.detached {
            var succeeded = true
            if hasStorage {
                do { try await link.unsubscribe(GATT.storageService, GATT.recordingTransferV2) }
                catch { succeeded = false }
            }
            do { try await link.unsubscribe(channel, event) }
            catch { succeeded = false }
            return succeeded
        }.value
        guard clean else { await link.quarantine(); throw Self.uncertain }
        try await link.check()
        return try (outcome.get(), events)
    }

    private func exchange(_ context: Context, _ manifestLength: Int, _ services: EncryptedUploadV2TransferHostServices,
                          _ lease: EncryptedUploadV2MaterialLease, _ root: URL, _ store: Store,
                          _ events: Reader, _ manifests: Reader) async throws -> EncryptedUploadV2CompletedTransferValue {
        let started = DispatchTime.now()
        let deadline = started + .seconds(270)
        try await link.requirePaired()
        let nonce = try await link.read(GATT.authService, GATT.authNonce)
        guard nonce.count == 16, nonce.contains(where: { $0 != 0 }) else { throw Self.failed }
        var parameters: [String: Any] = ["session_id": String(context.transportSessionID), "binding_generation": binding,
                                         "auth_nonce_base64": nonce.base64EncodedString()]
        if let offline {
            try offline.delivery.handover.check()
            parameters["handover_version"] = 1
            parameters["upload_session_uuid"] = context.uploadSessionID.uuidString.lowercased()
            parameters["recording_uuid"] = context.recordingUUID
            parameters["recording_generation"] = context.recordingGeneration
            parameters["owner_revision"] = context.ownerRevision
            parameters["authorization_sha256"] = context.authorizationSHA256.hexString
        }
        let body = try JSONSerialization.data(withJSONObject: parameters)
        let response = try await link.boundedGrant {
            let bytes = try await grant(body)
            guard bytes.count <= (offline == nil ? 2048 : 4096), let text = String(data: bytes, encoding: .utf8) else { throw Self.failed }
            return text
        }
        try offline?.delivery.handover.check()
        try await services.materialRegistry.validate(id: context.materialID, lease: lease)
        var args = try Self.fields(context, length: manifestLength) + capabilityFields
        if let markerContext { args.append(.bytes(id: 257, value: markerContext)) }
        let begin = try link.mapper.localWiFi("begin", fields: args + [.text(id: 58, value: response)])
        let handle = try begin.requiredUInt64(232)
        defer { _ = try? link.mapper.localWiFi("cancel", handle: handle) }
        let envelope = try begin.requiredBytes(33)
        try await link.check()
        try await services.sendSignedDocument(begin.requiredUInt8(151), services.nextWriteID(), envelope, UInt16(envelope.count))
        let session = LocalWiFiSession(link: link, handle: handle, events: events, deadline: deadline, offline: offline)
        let result: Result<EncryptedUploadV2CompletedTransferValue, Error>
        do {
            try await session.send("query")
            _ = try await session.read("off", from: events)
            try await session.send("prepare")
            _ = try await session.read("prepared", from: events)
            while try await !session.read("manifest", from: manifests).requiredBool(98) {}
            let file = offline?.delivery.file ?? Self.fileURL(context: context, binding: binding, root: root)
            var documents: [Data] = []
            if markerCapability != nil {
                documents = try await session.markers(manifests, file: file, store: store)
            }
            try await manifests.pause()
            try await offline?.register(session, begin: begin, context: context, binding: binding, started: started)
            var completed = try await session.transfer(file, store: store)
            completed.markerDocuments = documents
            result = .success(completed)
        } catch { result = .failure(error) }
        if offline?.dispatched == true { return try result.get() }
        // Never let task cancellation suppress CLOSE/OFF, including a failed OPEN.
        do { try await Task.detached { try await session.close() }.value }
        catch { await link.quarantine(); throw Self.uncertain }
        try await manifests.checkOpen()
        try await events.checkOpen()
        return try result.get()
    }

    static func evidence(_ result: PacketFields) throws -> EncryptedUploadV2TransferEvidence {
        try .init(ciphertextLength: result.requiredUInt64(130), ciphertextSHA256: result.requiredBytes(144),
                  manifestLength: result.requiredUInt16(168), manifestSHA256: result.requiredBytes(142),
                  blockCount: result.requiredUInt32(145))
    }

    static func fileURL(context: Context, binding: Int64, root: URL) -> URL {
        let identity = [context.serialNumber, String(binding), context.recordingUUID, String(context.recordingGeneration),
                        context.uploadSessionID.uuidString, String(context.ownerRevision)].joined(separator: "/")
        return root.appendingPathComponent(Data(SHA256.hash(data: Data(identity.utf8))).hexString + ".local-v2")
    }

    static func fields(_ c: Context, length: Int) throws -> [CoreField] {
        let hex = c.recordingUUID.replacingOccurrences(of: "-", with: "")
        guard hex.count == 32, hex.utf8.count == 32 else { throw failed }
        let bytes = try stride(from: 0, to: 32, by: 2).map { index in
            guard let byte = UInt8(hex.dropFirst(index).prefix(2), radix: 16) else { throw failed }
            return byte
        }
        return [.unsigned(id: 128, value: c.transportSessionID), .bytes(id: 132, value: c.uploadSessionBytes),
                .bytes(id: 13, value: Data(bytes)), .unsigned(id: 129, value: UInt64(c.recordingGeneration)),
                .bytes(id: 161, value: c.authorizationSHA256), .unsigned(id: 165, value: UInt64(c.ownerRevision)),
                .unsigned(id: 130, value: c.ciphertextLength), .bytes(id: 144, value: c.ciphertextSHA256),
                .unsigned(id: 168, value: UInt64(length))]
    }
}

struct LocalWiFiSession: Sendable {
    let link: VerifiedDeviceLink
    let handle: UInt64
    let events: LocalWiFiTransfer.Reader
    let deadline: DispatchTime
    var offline: LocalWiFiOffline?

    func call(_ command: String, _ fields: [CoreField] = []) throws -> PacketFields {
        try link.mapper.localWiFi(command, handle: handle, fields: fields)
    }

    func send(_ command: String) async throws {
        guard command == "close" || DispatchTime.now() < deadline else { throw LocalWiFiTransportError.timeout }
        let bytes = try call(command).requiredBytes(33)
        try await link.write(ProtocolIdentifiers.SERVICE_BOTA_LOCAL_WIFI, ProtocolIdentifiers.CHAR_LOCAL_WIFI_CONTROL, bytes)
    }

    func read(_ command: String, from reader: LocalWiFiTransfer.Reader) async throws -> PacketFields {
        try await link.check()
        let data = try await withThrowingTaskGroup(of: Data.self) { group in
            group.addTask {
                guard let data = try await reader.next(keepingSourceOnCancel: true) else { throw LocalWiFiTransportError.closed }
                return data
            }
            group.addTask {
                try await Task.sleep(nanoseconds: 10_000_000_000)
                throw LocalWiFiTransportError.timeout
            }
            defer { group.cancelAll() }
            guard let data = try await group.next() else { throw LocalWiFiTransportError.closed }
            return data
        }
        try await link.check()
        return try call(command, [.bytes(id: 30, value: data)])
    }

    func markers(_ reader: LocalWiFiTransfer.Reader, file: URL, store: LocalWiFiTransfer.Store) async throws -> [Data] {
        try await reader.allowMarkerBurst()
        var documents: [Data] = []
        let directory = file.appendingPathExtension("markers")
        while true {
            let document = try await read("marker", from: reader)
            guard let index = document.optionalUInt64(259) else { continue }
            guard index == UInt64(documents.count) else { throw LocalWiFiTransportError.invalidResponse }
            let url = directory.appendingPathComponent(String(index))
            try store.replace(document.requiredBytes(33), at: url)
            let persisted = try Data(contentsOf: url)
            let ack = try call("marker_saved", [.unsigned(id: 259, value: index), .bytes(id: 30, value: persisted)])
            documents.append(persisted)
            if try ack.requiredBool(98) { return documents }
        }
    }

    func close() async throws {
        try await send("close")
        for _ in 0..<8 {
            if try await read("closed", from: events).requiredBool(98) { return }
        }
        throw LocalWiFiTransportError.timeout
    }

    func transfer(_ url: URL, store: LocalWiFiTransfer.Store) async throws -> EncryptedUploadV2CompletedTransferValue {
        let journal = url.appendingPathExtension("checkpoint")
        if !FileManager.default.fileExists(atPath: url.path) { try store.replace(Data(), at: url) }
        let file = try FileHandle(forUpdating: url)
        defer { try? file.close() }
        let size = try file.seekToEnd()
        var resume: [CoreField] = []
        if FileManager.default.fileExists(atPath: journal.path) {
            guard let n = try journal.resourceValues(forKeys: [.fileSizeKey]).fileSize, n <= 2048 else {
                throw LocalWiFiTransportError.invalidInput
            }
            resume = [.bytes(id: 28, value: try Data(contentsOf: journal))]
        }
        let prefix = try call("prefix", resume).requiredUInt64(39)
        guard prefix <= size else { throw LocalWiFiTransportError.invalidInput }
        var hash = SHA256()
        try file.seek(toOffset: 0)
        var remaining = prefix
        while remaining > 0 {
            try Task.checkCancellation()
            guard let bytes = try file.read(upToCount: Int(min(remaining, 65536))), !bytes.isEmpty else {
                throw LocalWiFiTransportError.invalidInput
            }
            hash.update(data: bytes)
            remaining -= UInt64(bytes.count)
        }
        let plan = try call("plan", resume + [.unsigned(id: 39, value: size), .bytes(id: 143, value: Data(hash.finalize()))])
        let offset = try plan.requiredUInt64(39)
        guard offset == prefix else { throw LocalWiFiTransportError.invalidInput }
        try file.truncate(atOffset: offset)
        try file.seek(toOffset: offset)
        try file.synchronize()
        if try plan.requiredBool(98) || offline != nil {
            try await send("open")
            var ready = try await read("ready", from: events)
            while try !ready.requiredBool(98) {
                guard DispatchTime.now() < deadline else { throw LocalWiFiTransportError.timeout }
                ready = try await read("ready", from: events)
            }
            if let result = try await download(plan: plan, ready: ready, file: file, hash: hash, journal: journal, store: store) {
                return try .init(fileURL: url, manifest: result.requiredBytes(33), evidence: LocalWiFiTransfer.evidence(result))
            }
        }
        try await send("finish")
        let result = try await read("eof", from: events)
        return try .init(fileURL: url, manifest: result.requiredBytes(33), evidence: LocalWiFiTransfer.evidence(result))
    }

    func download(plan: PacketFields, ready: PacketFields, file: FileHandle, hash: SHA256,
                  journal: URL, store: LocalWiFiTransfer.Store) async throws -> PacketFields? {
        let expiry = min(deadline, try DispatchTime.now() + .seconds(ready.requiredInt(251)))
        let ip = try ready.requiredBytes(249).map(String.init).joined(separator: ".")
        let port = try ready.requiredUInt16(250), pin = try ready.requiredBytes(252)
        let client: LocalWiFiOffline.Client = { end in try LocalWiFiHTTP(ipv4: ip, port: port, spkiSHA256: pin, deadline: end) }
        let token = try ready.requiredBytes(253).base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        guard let password = String(data: try ready.requiredBytes(119), encoding: .ascii) else {
            throw LocalWiFiTransportError.invalidInput
        }
        let hotspot = await MainActor.run { LocalWiFiAssociation() }
        let outcome: Result<PacketFields?, Error>
        do {
            try offline?.delivery.handover.check()
            try await hotspot.join(ssid: ready.requiredText(114), password: password)
            try await link.check()
            try await offline?.takeover(self, client: client, admission: expiry)
            if try plan.requiredBool(98) {
                let bound = offline.map { $0.deadline - .seconds(30) } ?? expiry
                guard DispatchTime.now() < bound else { throw LocalWiFiTransportError.timeout }
                try await get(client: client(bound), token: token, plan: plan, file: file, hash: hash, journal: journal, store: store)
                _ = try call("reader_closed")
            }
            outcome = .success(try await offline?.finish(self))
        } catch { outcome = .failure(error) }
        // The GET is closed and joined before STOP. Retain the network for HTTPS cleanup only.
        if let offline, offline.active {
            do { try await Task.detached { try await offline.release(self) }.value }
            catch {
                try await hotspot.close()
                throw LocalWiFiDelivery.pending
            }
        }
        do { try await hotspot.close() }
        catch { await link.quarantine(); throw LocalWiFiTransportError.busy }
        return try outcome.get()
    }

    private func get(client: LocalWiFiHTTP, token: String, plan: PacketFields, file: FileHandle,
                     hash: SHA256, journal: URL, store: LocalWiFiTransfer.Store) async throws {
        do {
            let response = try await client.open(path: plan.requiredText(247), offset: String(plan.requiredUInt64(39)),
                                                 etag: plan.requiredText(248), bearer: token)
            guard let length = UInt64(response.headers["content-length"] ?? ""), let etag = response.headers["etag"] else {
                throw LocalWiFiTransportError.invalidResponse
            }
            var fields: [CoreField] = [.unsigned(id: 60, value: UInt64(response.status)), .unsigned(id: 150, value: length),
                                       .text(id: 248, value: etag)]
            if let range = response.headers["content-range"] { fields.append(.text(id: 254, value: range)) }
            if let encoding = response.headers["content-encoding"] { fields.append(.text(id: 255, value: encoding)) }
            _ = try call("response", fields)
            var digest = hash
            while let chunk = try await client.read(maximumLength: 65536) {
                if let offline { try offline.delivery.handover.check() }
                else { try await link.check() }
                let offset = try call("chunk", [.unsigned(id: 150, value: UInt64(chunk.count))]).requiredUInt64(39)
                guard try file.offset() == offset else { throw LocalWiFiTransportError.invalidResponse }
                try file.write(contentsOf: chunk)
                try file.synchronize()
                digest.update(data: chunk)
                let state = try call("flushed", [.unsigned(id: 39, value: file.offset()),
                                                .bytes(id: 143, value: Data(digest.finalize()))]).requiredBytes(28)
                try store.replace(state, at: journal)
                _ = try call("saved", [.bytes(id: 28, value: Data(contentsOf: journal))])
            }
        } catch {
            await client.close()
            throw error
        }
        await client.close()
    }
}

#if os(iOS)
private typealias LocalWiFiAssociation = LocalWiFiHotspot
#else
/// Unsupported hosts are rejected at preflight, before acquiring a grant.
@MainActor private final class LocalWiFiAssociation {
    func join(ssid: String, password: String) async throws { throw LocalWiFiTransfer.unavailable }
    func close() throws {}
}
#endif
