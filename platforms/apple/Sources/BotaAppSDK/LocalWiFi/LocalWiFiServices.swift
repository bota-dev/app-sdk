import CryptoKit
import Foundation

/// Shares the native profile provider, context challenge and signed-blob writer with encrypted BLE.
/// The online transfer reducer cannot finalize an offline capture before publication.
struct LocalWiFiServices: Sendable {
    let root: URL
    let services: EncryptedUploadV2TransferHostServices

    func run(_ device: ConnectedDevice, _ recording: EncryptedUploadV2Recording, _ operationID: UUID,
             _ binding: Int64, _ delivery: LocalWiFiDelivery, _ runtime: DeviceRuntime, _ devices: DeviceManager?,
             _ provider: @escaping EncryptedUploadV2ProfileProvider, confirming: Bool) async throws -> String {
        let owner = delivery.handover
        try owner.check()
        guard !recording.markersRequired, (1...9_007_199_254_740_991).contains(binding),
              let devices else { throw LocalWiFiTransfer.unavailable }
        let prior = try delivery.load()
        if confirming, prior == nil { throw LocalWiFiDelivery.pending }
        if let prior {
            guard prior.phase != "stopped", prior.confirmationSession == nil else { throw LocalWiFiDelivery.pending }
            guard prior.operation == operationID, prior.binding == binding,
                  prior.serialDigest == Data(SHA256.hash(data: Data(device.serialNumber.utf8))),
                  prior.recording == recording.uuid, prior.generation == recording.generation,
                  prior.length == recording.ciphertextLength, prior.hash == recording.ciphertextSHA256
            else { throw LocalWiFiDelivery.invalid }
            if !confirming, ["pending_upload", "pending_confirmation", "stopped"].contains(prior.phase) {
                throw LocalWiFiDelivery.pending
            }
        }
        guard try await runtime.encryptedUploadV2Checkpoint(device.serialNumber, recording.uuid, recording.generation) == nil
        else { throw LocalWiFiTransfer.unavailable }
        let local = try await LocalWiFiTransfer.prepare(device, runtime: runtime, mapper: delivery.mapper,
                                                        binding: binding, grant: owner.grant, handover: true)
        let link = local.link
        let capability = try await runtime.readEncryptedUploadV2Capabilities(device.id)
        try await link.check()
        try owner.check()
        var request = EncryptedUploadV2ProviderContext(recording: recording, capability: capability, checkpoint: nil,
            readAuthNonce: {
                try owner.check()
                let nonce = try await link.read(BotaBluetoothUUIDs.authService, BotaBluetoothUUIDs.authNonce)
                try owner.check()
                guard nonce.count == 16, nonce.contains(where: { $0 != 0 }) else { throw LocalWiFiDelivery.invalid }
                return nonce
            })
        request.localWiFiCapabilities = local.capability
        request.localWiFiHandoverCapability = local.handoverCapability
        var material = try await provider(request)
        material.localWiFi = local
        do {
            try await link.check()
            try owner.check()
            try runtime.validateEncryptedUploadV2Selection(material, recording, capability, nil)
            guard material.authorization.count == 408, material.uploadContext != nil else { throw LocalWiFiTransfer.unavailable }
            try await runtime.registerEncryptedUploadV2Material(material.materialID, material)
        } catch {
            if prior == nil { await material.cancelPreparation() }
            throw error
        }
        do {
            let result = try await execute(local, delivery, device, recording, operationID, material, devices, runtime, prior,
                                           confirming: confirming)
            await runtime.terminateEncryptedUploadV2Material(material.materialID, .completed)
            return result
        } catch {
            // After registration, a cleanup callback must never abandon a recoverable cloud delivery.
            let retained = FileManager.default.fileExists(atPath: delivery.journal.path)
            await runtime.terminateEncryptedUploadV2Material(material.materialID, retained ? .completed : .failed)
            throw error
        }
    }

    private func execute(_ local: LocalWiFiTransfer, _ delivery: LocalWiFiDelivery, _ device: ConnectedDevice,
                         _ recording: EncryptedUploadV2Recording, _ operationID: UUID, _ material: EncryptedUploadV2Material,
                         _ devices: DeviceManager, _ runtime: DeviceRuntime, _ prior: LocalWiFiDelivery.Row?,
                         confirming: Bool) async throws -> String {
        let owner = delivery.handover, link = local.link, id = material.materialID
        let prepared = try await services.materialRegistry.preparedMaterial(id: id)
        guard prepared.manifestLength == 580 else { throw LocalWiFiTransfer.unavailable }
        var uuid = material.uploadSessionID.uuid
        let session = UInt64.random(in: 1...UInt64.max)
        let context = LocalWiFiTransfer.Context(serialNumber: device.serialNumber, recordingUUID: recording.uuid,
            recordingGeneration: recording.generation, uploadSessionID: material.uploadSessionID,
            uploadSessionBytes: withUnsafeBytes(of: &uuid) { Data($0) }, ownerRevision: material.ownerRevision,
            transportSessionID: session, materialID: id, sinkID: delivery.key, windowPackets: 0,
            dataPayloadBytes: 0, checkpointIntervalBlocks: 0, maximumDataPayloadBytes: 0, maximumWindowPackets: 0,
            maximumMissingSequences: 0, ciphertextLength: recording.ciphertextLength, ciphertextSHA256: recording.ciphertextSHA256,
            authorizationSHA256: prepared.authorizationSHA256)
        if let prior, !prior.matches(context, binding: local.binding, operation: operationID) { throw LocalWiFiDelivery.invalid }
        let validate: @Sendable () async throws -> Void = {
            try await services.materialRegistry.validate(id: id, lease: prepared.lease)
            try await link.check()
            try owner.check()
        }
        let provider = try await services.materialRegistry.contextProvider(id: id, lease: prepared.lease)
        try await validate()
        if confirming {
            guard let prior else { throw LocalWiFiDelivery.invalid }
            let status = try await delivery.request(prior, "GET", "delivery")
            let result = try delivery.reconcile(prior, status)
            guard try result.requiredText(98) == "pending_confirmation",
                  let eof = result.bytes(30).first, eof.count == 128 else { throw LocalWiFiDelivery.pending }
            try await validate()
            try await history(prior, local, delivery, expected: eof)
            try await validate()
            let evidence = try LocalWiFiTransfer.evidence(result)
            let receipt = try await material.completionReceipt(evidence)
            guard receipt.count == 336 else { throw LocalWiFiDelivery.invalid }
            try await validate()
            try local.validateReceipt(receipt, authorization: prepared.authorization)
            try await services.refreshUploadContext(provider, validate)
            try await validate()
            try await services.sendSignedDocument(2, services.nextWriteID(), receipt, 336)
            try await validate()
            let frame = try delivery.mapper.createEncryptedUploadV2Confirm(transportSessionID: session,
                uploadSessionID: context.uploadSessionID, recordingUUID: context.recordingUUID,
                recordingGeneration: context.recordingGeneration, ownerRevision: context.ownerRevision,
                receiptSHA256: Data(SHA256.hash(data: receipt)))
            try delivery.claimConfirmation(prior, session: session)
            try await local.confirm(frame, context: context)
            try owner.check()
            try delivery.store.removeIfPresent(delivery.file.appendingPathExtension("checkpoint"))
            try delivery.store.removeIfPresent(delivery.file)
            try delivery.store.removeIfPresent(delivery.journal)
            return "confirmed"
        }
        if let prior, ["pending", "active"].contains(prior.phase) {
            try await history(prior, local, delivery, expected: nil)
        }
        try await validate()
        try await services.refreshUploadContext(provider, validate)
        try await validate()
        try await services.sendSignedDocument(1, services.nextWriteID(), prepared.authorization, 408)
        try await validate()
        let offline = LocalWiFiOffline(delivery: delivery, operationID: operationID) {
            guard await runtime.connection.ownsGeneration(link.generation) else { return }
            try await devices.disconnect()
        }
        var transport = local
        transport.offline = offline
        _ = try await transport.receive(context: context, manifestLength: prepared.manifestLength, services: services,
            lease: prepared.lease, root: root, store: delivery.store)
        guard let saved = try delivery.load(), saved.phase == "pending_upload" else { throw LocalWiFiDelivery.pending }
        _ = try delivery.verifyFile(saved)
        return "pending_upload"
    }

    private func history(_ row: LocalWiFiDelivery.Row, _ local: LocalWiFiTransfer, _ delivery: LocalWiFiDelivery,
                         expected: Data?) async throws {
        let link = local.link, mapper = delivery.mapper
        let session = UInt64.random(in: 1...UInt64.max)
        let nonce = try await link.read(BotaBluetoothUUIDs.authService, BotaBluetoothUUIDs.authNonce)
        guard nonce.count == 16, nonce.contains(where: { $0 != 0 }) else { throw LocalWiFiDelivery.invalid }
        let body = try JSONSerialization.data(withJSONObject: ["binding_generation": local.binding,
            "session_id": String(session), "auth_nonce_base64": nonce.base64EncodedString()] as [String: Any])
        let grant = try await link.boundedGrant {
            try delivery.handover.check()
            return try String(decoding: await local.grant(body), as: UTF8.self)
        }
        try delivery.handover.check()
        let reply = try mapper.localWiFi("history", fields: [.text(id: 58, value: grant),
            .unsigned(id: 128, value: session), .bytes(id: 23, value: row.grantID), .bytes(id: 30, value: row.prepared)])
        let handle = try reply.requiredUInt64(232)
        defer { _ = try? mapper.localWiFi("cancel", handle: handle) }
        let service = ProtocolIdentifiers.SERVICE_BOTA_LOCAL_WIFI, characteristic = ProtocolIdentifiers.CHAR_LOCAL_WIFI_EVENT
        let stream = try await link.subscribe(service, characteristic)
        let reader = LocalWiFiTransfer.Reader(stream, maximumBufferedBytes: 1024, maximumBufferedEvents: 4)
        await reader.start()
        let result: Result<PacketFields, Error>
        do {
            let envelope = try reply.requiredBytes(33)
            try delivery.handover.check()
            try await services.sendSignedDocument(reply.requiredUInt8(151), services.nextWriteID(), envelope, UInt16(envelope.count))
            let channel = LocalWiFiSession(link: link, handle: handle, events: reader, deadline: .now() + 20)
            try await channel.send("query")
            _ = try await channel.read("off", from: reader)
            try await channel.send("history_query")
            result = .success(try await channel.read("history_result", from: reader))
        } catch { result = .failure(error) }
        await reader.cancel()
        do { try await Task.detached { try await link.unsubscribe(service, characteristic) }.value }
        catch { await link.quarantine(); throw LocalWiFiDelivery.pending }
        try Self.validateHistoryAfterIdle(result.get(), expected: expected)
    }

    static func validateHistoryAfterIdle(_ snapshot: PacketFields, expected: Data?) throws {
        // A fresh authenticated QUERY established idle. Expired history cannot prove past
        // success. Published status, retained EOF, a signed receipt and final status still gate cleanup.
        if snapshot.values.isEmpty { return }
        guard snapshot.optionalUInt64(264) == 0 else { throw LocalWiFiDelivery.pending }
        if let expected, snapshot.bytes(30).first != expected { throw LocalWiFiDelivery.invalid }
    }
}
