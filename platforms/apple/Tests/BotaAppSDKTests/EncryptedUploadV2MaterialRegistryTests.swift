import CryptoKit
import Foundation
import XCTest
@testable import BotaAppSDK

final class EncryptedUploadV2MaterialRegistryTests: XCTestCase {
    func testExtendedGrantBindsFullDigestManifestAndDeviceLimits() async throws {
        // Relay framing fixture only. Device and customer authenticate the opaque payload.
        var auth = Data(repeating: 0, count: 441)
        auth.replaceSubrange(0..<12, with: Array("BOTAAUT2".utf8) + [2, 0, 185, 1])
        let suite: [UInt8] = [16, 0, 1, 0, 3, 0, 1, 0, 2, 0]
        auth.replaceSubrange(20..<30, with: suite)
        auth.replaceSubrange(13..<17, with: [3, 3, 2, 1])
        auth[30] = 17
        for offset in [32, 40, 72, 80] { auth[offset] = 1 }
        var manifest = Data(repeating: 0, count: 613)
        manifest.replaceSubrange(0..<12, with: Array("BOTAMNF2".utf8) + [2, 0, 101, 2])
        manifest.replaceSubrange(18..<28, with: suite)
        manifest.replaceSubrange(228..<260, with: sha256(auth))
        let registry = EncryptedUploadV2MaterialRegistry()
        try await registry.register(id: "extended", provider: makeProvider(authorization: auth))
        let prepared = try await registry.preparedMaterial(id: "extended")
        XCTAssertEqual(prepared.authorizationSHA256, sha256(auth))
        XCTAssertEqual(prepared.manifestLength, 613)
        try await registry.submitManifest(id: "extended", lease: prepared.lease,
            manifest: manifest, evidence: makeEvidence(manifest: manifest))
        manifest[228] ^= 1
        await XCTAssertThrowsErrorAsync(try await registry.shouldUploadCiphertext(id: "extended",
            lease: prepared.lease, evidence: makeEvidence(manifest: manifest), manifest: manifest))
        await XCTAssertThrowsErrorAsync(try await registry.stagingRequest(id: "extended",
            lease: prepared.lease, evidence: makeEvidence(manifest: Data(count: 580))))
        let mapper = try CoreModelMapper()
        func decode(_ maximum: UInt16) throws -> Int {
            try mapper.encryptedUploadV2ManifestLength(auth, capabilities: .init(
                flags: 0xc00, maximumSignedBlobBytes: 441, maximumManifestBytes: maximum,
                maximumDataPayloadBytes: 157, maximumWindowPackets: 18,
                durableCheckpointIntervalBlocks: 4, maximumMissingSequences: 18
            ))
        }
        XCTAssertEqual(try decode(613), 613)
        XCTAssertThrowsError(try decode(612))

        let raw = Data([1, 2, 24, 0, 127, 13, 0, 0, 185, 1, 101, 2, 157, 0, 18, 0, 4, 0, 0, 0, 18, 0, 0, 0])
        let snapshot = EncryptedUploadV2CapabilitySnapshot(rawValue: raw, sha256: sha256(raw),
            capabilities: .init(value: try mapper.decodeEncryptedUploadV2Capabilities(raw)))
        let id = "00000000-0000-0000-0000-000000000000"
        let recording = EncryptedUploadV2Recording(uuid: id, generation: 1, ciphertextLength: 1, ciphertextSHA256: Data(count: 32))
        let material = EncryptedUploadV2Material(materialID: "extended", recordingID: "rec_test",
            uploadSessionID: UUID(uuidString: id)!, ownerRevision: 1, policy: .v2Required, authorization: auth,
            stagingRequest: { _ in throw ProviderFailure.cancelFailed }, submitManifest: { _, _ in },
            finalize: { _ in }, completionReceipt: { _ in Data() })
        try mapper.validateEncryptedUploadV2Selection(material: material, recording: recording, capability: snapshot, checkpoint: nil)
    }

    func testRegistryKeepsArtifactsNativeAndReturnsOnlyDigestsToCore() async throws {
        let authorization = Data(repeating: 0xa1, count: 408)
        let receipt = Data(repeating: 0xb2, count: 336)
        let manifest = Data(repeating: 0xc3, count: 580)
        let evidence = makeEvidence(manifest: manifest)
        let calls = MaterialProviderCalls()
        let registry = EncryptedUploadV2MaterialRegistry()
        let provider = EncryptedUploadV2MaterialProvider(
            authorization: authorization,
            stagingRequest: { received in
                await calls.record(.stagingRequest(received))
                var request = URLRequest(url: URL(string: "https://staging.example/upload")!)
                request.httpMethod = "PUT"
                request.setValue("checksum", forHTTPHeaderField: "x-amz-checksum-sha256")
                return request
            },
            submitManifest: { submission in
                await calls.record(.submitManifest(submission))
            },
            finalize: { received in
                await calls.record(.finalize(received))
            },
            completionReceipt: { received in
                await calls.record(.completionReceipt(received))
                return receipt
            },
            cancel: {
                await calls.record(.cancel)
            }
        )

        try await registry.register(id: "v2-material-1", provider: provider)
        let prepared = try await registry.preparedMaterial(id: "v2-material-1")
        let request = try await registry.stagingRequest(
            id: "v2-material-1",
            lease: prepared.lease,
            evidence: evidence
        )
        try await registry.submitManifest(
            id: "v2-material-1",
            lease: prepared.lease,
            manifest: manifest,
            evidence: evidence
        )
        let acceptedReceipt = try await registry.finalizeAndReceiveReceipt(
            id: "v2-material-1",
            lease: prepared.lease,
            evidence: evidence
        )

        XCTAssertEqual(prepared.authorization, authorization)
        XCTAssertEqual(prepared.authorizationSHA256, sha256(authorization))
        XCTAssertEqual(request.url?.absoluteString, "https://staging.example/upload")
        XCTAssertEqual(request.httpMethod, "PUT")
        XCTAssertNil(request.httpBody)
        XCTAssertNil(request.httpBodyStream)
        XCTAssertEqual(acceptedReceipt.receipt, receipt)
        XCTAssertEqual(acceptedReceipt.receiptSHA256, sha256(receipt))
        let recordedCalls = await calls.values
        XCTAssertEqual(recordedCalls, [
            .stagingRequest(evidence),
            .submitManifest(.init(manifest: manifest, evidence: evidence)),
            .finalize(evidence),
            .completionReceipt(evidence),
        ])
    }

    func testRegistrationRejectsInvalidOrDuplicateOpaqueIDs() async throws {
        let registry = EncryptedUploadV2MaterialRegistry()
        let provider = makeProvider()

        await XCTAssertThrowsErrorAsync(
            try await registry.register(id: "contains whitespace", provider: provider)
        ) { error in
            XCTAssertEqual(error as? EncryptedUploadV2MaterialRegistryError, .invalidMaterialID)
        }

        try await registry.register(id: "v2-material-1", provider: provider)
        await XCTAssertThrowsErrorAsync(
            try await registry.register(id: "v2-material-1", provider: provider)
        ) { error in
            XCTAssertEqual(error as? EncryptedUploadV2MaterialRegistryError, .duplicateMaterialID)
        }
    }

    func testRegistryValidatesOpaqueDocumentLengthsAndEvidence() async throws {
        let registry = EncryptedUploadV2MaterialRegistry()
        let invalidAuthorization = makeProvider(authorization: Data(repeating: 1, count: 407))
        await XCTAssertThrowsErrorAsync(
            try await registry.register(id: "invalid-authorization", provider: invalidAuthorization)
        ) { error in
            XCTAssertEqual(error as? EncryptedUploadV2MaterialRegistryError, .invalidAuthorization)
        }

        let manifest = Data(repeating: 2, count: 580)
        let evidence = makeEvidence(manifest: manifest)
        try await registry.register(id: "valid-material", provider: makeProvider())
        let prepared = try await registry.preparedMaterial(id: "valid-material")
        await XCTAssertThrowsErrorAsync(
            try await registry.submitManifest(
                id: "valid-material",
                lease: prepared.lease,
                manifest: Data(repeating: 2, count: 579),
                evidence: evidence
            )
        ) { error in
            XCTAssertEqual(error as? EncryptedUploadV2MaterialRegistryError, .invalidManifest)
        }

        let invalidEvidence = EncryptedUploadV2TransferEvidence(
            ciphertextLength: evidence.ciphertextLength,
            ciphertextSHA256: Data(repeating: 3, count: 31),
            manifestLength: evidence.manifestLength,
            manifestSHA256: evidence.manifestSHA256,
            blockCount: evidence.blockCount
        )
        await XCTAssertThrowsErrorAsync(
            try await registry.stagingRequest(
                id: "valid-material",
                lease: prepared.lease,
                evidence: invalidEvidence
            )
        ) { error in
            XCTAssertEqual(error as? EncryptedUploadV2MaterialRegistryError, .invalidEvidence)
        }
    }

    func testStagingRequestMustBeBodylessHTTPSPut() async throws {
        let registry = EncryptedUploadV2MaterialRegistry()
        let provider = EncryptedUploadV2MaterialProvider(
            authorization: Data(repeating: 1, count: 408),
            stagingRequest: { _ in
                var request = URLRequest(url: URL(string: "http://staging.example/upload")!)
                request.httpMethod = "POST"
                request.httpBody = Data([1])
                return request
            },
            submitManifest: { _ in },
            finalize: { _ in },
            completionReceipt: { _ in Data(repeating: 2, count: 336) },
            cancel: {}
        )
        try await registry.register(id: "v2-material-1", provider: provider)
        let prepared = try await registry.preparedMaterial(id: "v2-material-1")

        await XCTAssertThrowsErrorAsync(
            try await registry.stagingRequest(
                id: "v2-material-1",
                lease: prepared.lease,
                evidence: makeEvidence(manifest: Data(repeating: 3, count: 580))
            )
        ) { error in
            XCTAssertEqual(error as? EncryptedUploadV2MaterialRegistryError, .invalidStagingRequest)
        }
    }

    func testReceiptMustBeExactOpaqueReceiptSize() async throws {
        let registry = EncryptedUploadV2MaterialRegistry()
        try await registry.register(
            id: "v2-material-1",
            provider: makeProvider(receipt: Data(repeating: 4, count: 335))
        )
        let prepared = try await registry.preparedMaterial(id: "v2-material-1")

        await XCTAssertThrowsErrorAsync(
            try await registry.finalizeAndReceiveReceipt(
                id: "v2-material-1",
                lease: prepared.lease,
                evidence: makeEvidence(manifest: Data(repeating: 5, count: 580))
            )
        ) { error in
            XCTAssertEqual(error as? EncryptedUploadV2MaterialRegistryError, .invalidReceipt)
        }
    }

    func testEveryTerminalOutcomeUnregistersAndOnlyNonCompletionCancelsBackendSession() async throws {
        for outcome in EncryptedUploadV2TerminalOutcome.allCases {
            let calls = MaterialProviderCalls()
            let registry = EncryptedUploadV2MaterialRegistry()
            try await registry.register(id: "v2-material-1", provider: makeProvider(calls: calls))

            try await registry.terminate(id: "v2-material-1", outcome: outcome)

            let remainsRegistered = await registry.contains(id: "v2-material-1")
            let recordedCalls = await calls.values
            XCTAssertFalse(remainsRegistered)
            XCTAssertEqual(recordedCalls, outcome == .completed ? [] : [.cancel])
            try await registry.terminate(id: "v2-material-1", outcome: outcome)
        }
    }

    func testTerminalCleanupRemovesProviderBeforeCancelFailureEscapes() async throws {
        let registry = EncryptedUploadV2MaterialRegistry()
        try await registry.register(
            id: "v2-material-1",
            provider: EncryptedUploadV2MaterialProvider(
                authorization: Data(repeating: 1, count: 408),
                stagingRequest: { _ in fatalError("unused") },
                submitManifest: { _ in },
                finalize: { _ in },
                completionReceipt: { _ in fatalError("unused") },
                cancel: { throw ProviderFailure.cancelFailed }
            )
        )

        await XCTAssertThrowsErrorAsync(
            try await registry.terminate(id: "v2-material-1", outcome: .failed)
        ) { error in
            XCTAssertEqual(error as? ProviderFailure, .cancelFailed)
        }
        let remainsRegistered = await registry.contains(id: "v2-material-1")
        XCTAssertFalse(remainsRegistered)
    }

    func testSensitiveProviderAndManifestDescriptionsAreRedacted() {
        let provider = makeProvider(authorization: Data(repeating: 0xab, count: 408))
        let submission = EncryptedUploadV2ManifestSubmission(
            manifest: Data(repeating: 0xcd, count: 580),
            evidence: makeEvidence(manifest: Data(repeating: 0xcd, count: 580))
        )

        XCTAssertEqual(String(describing: provider), "EncryptedUploadV2MaterialProvider(<redacted>)")
        XCTAssertEqual(String(reflecting: provider), "EncryptedUploadV2MaterialProvider(<redacted>)")
        XCTAssertEqual(String(describing: submission), "EncryptedUploadV2ManifestSubmission(<redacted>)")
        XCTAssertEqual(String(reflecting: submission), "EncryptedUploadV2ManifestSubmission(<redacted>)")
    }

    func testCallbackCompletionAfterTerminalRemovalIsRejectedAsStale() async throws {
        let started = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        let registry = EncryptedUploadV2MaterialRegistry()
        let provider = EncryptedUploadV2MaterialProvider(
            authorization: Data(repeating: 1, count: 408),
            stagingRequest: { _ in
                started.continuation.yield()
                for await _ in release.stream.prefix(1) {}
                var request = URLRequest(url: URL(string: "https://staging.example/upload")!)
                request.httpMethod = "PUT"
                return request
            },
            submitManifest: { _ in },
            finalize: { _ in },
            completionReceipt: { _ in Data(repeating: 2, count: 336) },
            cancel: {}
        )
        try await registry.register(id: "v2-material-1", provider: provider)
        let prepared = try await registry.preparedMaterial(id: "v2-material-1")
        let evidence = makeEvidence(manifest: Data(repeating: 3, count: 580))
        let requestTask = Task {
            try await registry.stagingRequest(
                id: "v2-material-1",
                lease: prepared.lease,
                evidence: evidence
            )
        }

        for await _ in started.stream.prefix(1) {}
        try await registry.terminate(id: "v2-material-1", outcome: .completed)
        try await registry.register(id: "v2-material-1", provider: makeProvider())
        release.continuation.yield()

        do {
            _ = try await requestTask.value
            XCTFail("Expected stale provider callback to be rejected")
        } catch {
            XCTAssertEqual(error as? EncryptedUploadV2MaterialRegistryError, .missingMaterial)
        }
    }

    func testPreparedLeaseCannotResolveAReplacementProviderWithTheSameMaterialID() async throws {
        let registry = EncryptedUploadV2MaterialRegistry()
        try await registry.register(id: "v2-material-1", provider: makeProvider())
        let prepared = try await registry.preparedMaterial(id: "v2-material-1")
        try await registry.terminate(id: "v2-material-1", outcome: .completed)
        try await registry.register(id: "v2-material-1", provider: makeProvider())

        await XCTAssertThrowsErrorAsync(
            try await registry.stagingRequest(
                id: "v2-material-1",
                lease: prepared.lease,
                evidence: makeEvidence(manifest: Data(repeating: 3, count: 580))
            )
        ) { error in
            XCTAssertEqual(error as? EncryptedUploadV2MaterialRegistryError, .missingMaterial)
        }
    }

    func testReconciliationRequiresExactManifestAndCurrentLease() async throws {
        let registry = EncryptedUploadV2MaterialRegistry()
        let manifest = Data(repeating: 4, count: 580)
        let evidence = makeEvidence(manifest: manifest)
        try await registry.register(id: "v2-material-1", provider: makeProvider(reconcile: { received, _ in
            XCTAssertEqual(received, manifest)
            return false
        }))
        let prepared = try await registry.preparedMaterial(id: "v2-material-1")
        await XCTAssertThrowsErrorAsync(try await registry.shouldUploadCiphertext(
            id: "v2-material-1", lease: prepared.lease, evidence: evidence, manifest: Data(repeating: 0, count: 580)
        )) { XCTAssertEqual($0 as? EncryptedUploadV2MaterialRegistryError, .invalidManifest) }
        let upload = try await registry.shouldUploadCiphertext(
            id: "v2-material-1", lease: prepared.lease, evidence: evidence, manifest: manifest
        )
        XCTAssertFalse(upload)
        try await registry.terminate(id: "v2-material-1", outcome: .completed)
        try await registry.register(id: "v2-material-1", provider: makeProvider())
        await XCTAssertThrowsErrorAsync(try await registry.shouldUploadCiphertext(
            id: "v2-material-1", lease: prepared.lease, evidence: evidence, manifest: manifest
        )) { XCTAssertEqual($0 as? EncryptedUploadV2MaterialRegistryError, .missingMaterial) }
    }

    private func makeProvider(
        authorization: Data = Data(repeating: 1, count: 408),
        receipt: Data = Data(repeating: 2, count: 336),
        calls: MaterialProviderCalls? = nil,
        reconcile: EncryptedUploadV2Material.StagingReconciler? = nil
    ) -> EncryptedUploadV2MaterialProvider {
        EncryptedUploadV2MaterialProvider(
            authorization: authorization,
            stagingRequest: { _ in
                var request = URLRequest(url: URL(string: "https://staging.example/upload")!)
                request.httpMethod = "PUT"
                return request
            },
            submitManifest: { _ in },
            finalize: { _ in },
            completionReceipt: { _ in receipt },
            cancel: { await calls?.record(.cancel) },
            reconcileStaging: reconcile
        )
    }

    private func makeEvidence(manifest: Data) -> EncryptedUploadV2TransferEvidence {
        EncryptedUploadV2TransferEvidence(
            ciphertextLength: 16_384,
            ciphertextSHA256: Data(repeating: 0xab, count: 32),
            manifestLength: UInt16(manifest.count),
            manifestSHA256: sha256(manifest),
            blockCount: 4
        )
    }

    private func sha256(_ data: Data) -> Data { Data(SHA256.hash(data: data)) }
}

private enum ProviderFailure: Error, Equatable { case cancelFailed }

private enum MaterialProviderCall: Equatable {
    case stagingRequest(EncryptedUploadV2TransferEvidence)
    case submitManifest(EncryptedUploadV2ManifestSubmission)
    case finalize(EncryptedUploadV2TransferEvidence)
    case completionReceipt(EncryptedUploadV2TransferEvidence)
    case cancel
}

private actor MaterialProviderCalls {
    private(set) var values: [MaterialProviderCall] = []
    func record(_ value: MaterialProviderCall) { values.append(value) }
}

private func XCTAssertThrowsErrorAsync<T>(
    _ expression: @autoclosure () async throws -> T,
    _ errorHandler: (Error) -> Void = { _ in },
    file: StaticString = #filePath,
    line: UInt = #line
) async {
    do {
        _ = try await expression()
        XCTFail("Expected expression to throw", file: file, line: line)
    } catch {
        errorHandler(error)
    }
}
