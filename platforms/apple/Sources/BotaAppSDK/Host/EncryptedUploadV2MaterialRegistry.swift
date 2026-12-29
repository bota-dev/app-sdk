import CryptoKit
@preconcurrency import Foundation

public struct EncryptedUploadV2TransferEvidence: Equatable, Sendable {
    public let ciphertextLength: UInt64
    public let ciphertextSHA256: Data
    public let manifestLength: UInt16
    public let manifestSHA256: Data
    public let blockCount: UInt32

    public init(
        ciphertextLength: UInt64,
        ciphertextSHA256: Data,
        manifestLength: UInt16,
        manifestSHA256: Data,
        blockCount: UInt32
    ) {
        self.ciphertextLength = ciphertextLength
        self.ciphertextSHA256 = ciphertextSHA256
        self.manifestLength = manifestLength
        self.manifestSHA256 = manifestSHA256
        self.blockCount = blockCount
    }
}

struct EncryptedUploadV2ManifestSubmission:
    CustomDebugStringConvertible, CustomStringConvertible, Equatable, Sendable
{
    let manifest: Data
    let evidence: EncryptedUploadV2TransferEvidence

    init(manifest: Data, evidence: EncryptedUploadV2TransferEvidence) {
        self.manifest = manifest
        self.evidence = evidence
    }

    var description: String { "EncryptedUploadV2ManifestSubmission(<redacted>)" }
    var debugDescription: String { description }
}

struct EncryptedUploadV2MaterialProvider:
    CustomDebugStringConvertible, CustomStringConvertible, Sendable
{
    typealias StagingRequestProvider = @Sendable (EncryptedUploadV2TransferEvidence) async throws -> URLRequest
    typealias ManifestSubmitter = @Sendable (EncryptedUploadV2ManifestSubmission) async throws -> Void
    typealias Finalizer = @Sendable (EncryptedUploadV2TransferEvidence) async throws -> Void
    typealias ReceiptProvider = @Sendable (EncryptedUploadV2TransferEvidence) async throws -> Data
    typealias CancellationHandler = @Sendable () async throws -> Void

    let authorization: Data
    let uploadContext: EncryptedUploadV2ContextProvider?
    let shouldUploadCiphertext: EncryptedUploadV2Material.CiphertextUploadDecision
    let reconcileStaging: EncryptedUploadV2Material.StagingReconciler?
    var localWiFi: LocalWiFiTransfer?
    var validateConnection: @Sendable () async throws -> Void = {}
    var onResumeAuthorizationExpired: (@Sendable () async throws -> Void)?
    private let stagingRequestProvider: StagingRequestProvider
    let submitMarkers: EncryptedUploadV2Material.MarkerSubmitter?
    private let manifestSubmitter: ManifestSubmitter
    private let finalizer: Finalizer
    private let receiptProvider: ReceiptProvider
    private let cancellationHandler: CancellationHandler

    init(
        authorization: Data,
        stagingRequest: @escaping @Sendable (EncryptedUploadV2TransferEvidence) async throws -> URLRequest,
        submitManifest: @escaping @Sendable (EncryptedUploadV2ManifestSubmission) async throws -> Void,
        finalize: @escaping @Sendable (EncryptedUploadV2TransferEvidence) async throws -> Void,
        completionReceipt: @escaping @Sendable (EncryptedUploadV2TransferEvidence) async throws -> Data,
        cancel: @escaping @Sendable () async throws -> Void,
        uploadContext: EncryptedUploadV2ContextProvider? = nil,
        shouldUploadCiphertext: @escaping EncryptedUploadV2Material.CiphertextUploadDecision = { _ in true },
        reconcileStaging: EncryptedUploadV2Material.StagingReconciler? = nil,
        submitMarkers: EncryptedUploadV2Material.MarkerSubmitter? = nil
    ) {
        self.authorization = authorization
        stagingRequestProvider = stagingRequest
        manifestSubmitter = submitManifest
        finalizer = finalize
        receiptProvider = completionReceipt
        cancellationHandler = cancel
        self.uploadContext = uploadContext
        self.shouldUploadCiphertext = shouldUploadCiphertext
        self.reconcileStaging = reconcileStaging
        self.submitMarkers = submitMarkers
    }

    var description: String { "EncryptedUploadV2MaterialProvider(<redacted>)" }
    var debugDescription: String { description }

    func stagingRequest(for evidence: EncryptedUploadV2TransferEvidence) async throws -> URLRequest {
        try await stagingRequestProvider(evidence)
    }

    func submit(_ submission: EncryptedUploadV2ManifestSubmission) async throws {
        try await manifestSubmitter(submission)
    }

    func finalize(_ evidence: EncryptedUploadV2TransferEvidence) async throws {
        try await finalizer(evidence)
    }

    func completionReceipt(_ evidence: EncryptedUploadV2TransferEvidence) async throws -> Data {
        try await receiptProvider(evidence)
    }

    func cancel() async throws {
        try await cancellationHandler()
    }
}

enum EncryptedUploadV2MaterialRegistryError: Error, Equatable, Sendable {
    case invalidMaterialID
    case duplicateMaterialID
    case missingMaterial
    case invalidAuthorization
    case invalidEvidence
    case invalidStagingRequest
    case invalidManifest
    case invalidReceipt
}

enum EncryptedUploadV2TerminalOutcome: CaseIterable, Equatable, Sendable {
    case completed
    case cancelled
    case failed
}

struct EncryptedUploadV2PreparedMaterial: Equatable, Sendable {
    let authorization: Data
    let authorizationSHA256: Data
    let lease: EncryptedUploadV2MaterialLease
    let manifestLength: Int
}

struct EncryptedUploadV2MaterialLease: Equatable, Sendable {
    fileprivate let registrationID: UUID
}

struct EncryptedUploadV2AcceptedReceipt: Equatable, Sendable {
    let receipt: Data
    let receiptSHA256: Data
}

actor EncryptedUploadV2MaterialRegistry {
    private struct Entry: Sendable {
        let registrationID: UUID
        let provider: EncryptedUploadV2MaterialProvider
        let manifestLength: Int
    }

    private static let authorizationByteCount = 408
    private static let manifestByteCount = 580
    private static let receiptByteCount = 336
    private static let digestByteCount = 32
    private static let maximumMaterialIDByteCount = 128

    private var providers: [String: Entry] = [:]

    private let profileLength: @Sendable (Data, Data?) throws -> Int

    init(profileLength: @escaping @Sendable (Data, Data?) throws -> Int = {
        try CoreModelMapper().encryptedUploadV2ManifestLength($0, manifest: $1)
    }) {
        self.profileLength = profileLength
    }

    func register(id: String, provider: EncryptedUploadV2MaterialProvider) throws {
        guard Self.isValidMaterialID(id) else {
            throw EncryptedUploadV2MaterialRegistryError.invalidMaterialID
        }
        let length: Int
        switch provider.authorization.count {
        case Self.authorizationByteCount:
            length = Self.manifestByteCount
        case 864:
            guard provider.submitMarkers != nil else { throw EncryptedUploadV2MaterialRegistryError.invalidAuthorization }
            length = Self.manifestByteCount
        default:
            guard let expected = try? profileLength(provider.authorization, nil) else {
                throw EncryptedUploadV2MaterialRegistryError.invalidAuthorization
            }
            length = expected
        }
        guard providers[id] == nil else {
            throw EncryptedUploadV2MaterialRegistryError.duplicateMaterialID
        }
        providers[id] = Entry(registrationID: UUID(), provider: provider, manifestLength: length)
    }

    func localWiFi(id: String, lease: EncryptedUploadV2MaterialLease) throws -> LocalWiFiTransfer? {
        try requiredEntry(id, lease: lease).provider.localWiFi
    }

    func preparedMaterial(id: String) throws -> EncryptedUploadV2PreparedMaterial {
        let entry = try requiredEntry(id)
        let provider = entry.provider
        return EncryptedUploadV2PreparedMaterial(
            authorization: provider.authorization,
            authorizationSHA256: Self.sha256(provider.authorization.count == 864
                ? provider.authorization.prefix(Self.authorizationByteCount) : provider.authorization),
            lease: .init(registrationID: entry.registrationID), manifestLength: entry.manifestLength
        )
    }

    func stagingRequest(
        id: String,
        lease: EncryptedUploadV2MaterialLease,
        evidence: EncryptedUploadV2TransferEvidence
    ) async throws -> URLRequest {
        let entry = try requiredEntry(id, lease: lease)
        try Self.validate(evidence, entry: entry)
        let request = try await entry.provider.stagingRequest(for: evidence)
        try requireCurrent(id: id, registrationID: entry.registrationID)
        guard request.url?.scheme?.lowercased() == "https",
              request.httpMethod == "PUT" || (entry.provider.authorization[entry.provider.authorization.startIndex + 30] & 0x10 != 0 && request.httpMethod == "POST"),
              request.httpBody == nil,
              request.httpBodyStream == nil
        else {
            throw EncryptedUploadV2MaterialRegistryError.invalidStagingRequest
        }
        return request
    }

    func shouldUploadCiphertext(
        id: String, lease: EncryptedUploadV2MaterialLease, evidence: EncryptedUploadV2TransferEvidence,
        manifest: Data? = nil
    ) async throws -> Bool {
        let entry = try requiredEntry(id, lease: lease)
        try Self.validate(evidence, entry: entry)
        let result: Bool
        if entry.provider.reconcileStaging != nil || entry.manifestLength != Self.manifestByteCount {
            guard let manifest else { throw EncryptedUploadV2MaterialRegistryError.invalidManifest }
            try validateManifest(manifest, evidence: evidence, entry: entry)
        }
        if let reconcile = entry.provider.reconcileStaging, let manifest {
            result = try await reconcile(manifest, evidence)
        } else {
            result = try await entry.provider.shouldUploadCiphertext(evidence)
        }
        try requireCurrent(id: id, registrationID: entry.registrationID)
        return result
    }

    func resumeAuthorizationExpired(id: String, lease: EncryptedUploadV2MaterialLease) async throws {
        try await validate(id: id, lease: lease)
        let handler = try requiredEntry(id, lease: lease).provider.onResumeAuthorizationExpired
        try await handler?()
    }

    func contextProvider(id: String, lease: EncryptedUploadV2MaterialLease) throws -> EncryptedUploadV2ContextProvider {
        guard let provider = try requiredEntry(id, lease: lease).provider.uploadContext else {
            throw EncryptedUploadV2MaterialRegistryError.missingMaterial
        }
        return { nonce in
            try await self.validate(id: id, lease: lease)
            let exchange = try await provider(nonce)
            try await self.validate(id: id, lease: lease)
            return .init(challenge: exchange.challenge, exchangeProof: { proof in
                try await self.validate(id: id, lease: lease)
                let result = try await exchange.exchangeProof(proof)
                try await self.validate(id: id, lease: lease)
                return result
            })
        }
    }

    func submitManifest(
        id: String,
        lease: EncryptedUploadV2MaterialLease,
        manifest: Data,
        evidence: EncryptedUploadV2TransferEvidence
    ) async throws {
        let entry = try requiredEntry(id, lease: lease)
        try Self.validate(evidence, entry: entry)
        try validateManifest(manifest, evidence: evidence, entry: entry)
        try await entry.provider.submit(.init(manifest: manifest, evidence: evidence))
        try requireCurrent(id: id, registrationID: entry.registrationID)
    }

    func submitMarkers(
        id: String, lease: EncryptedUploadV2MaterialLease,
        documents: [Data], evidence: EncryptedUploadV2TransferEvidence
    ) async throws {
        let entry = try requiredEntry(id, lease: lease)
        try Self.validate(evidence, entry: entry)
        if entry.provider.authorization.count == 864 {
            guard (2...4097).contains(documents.count), documents.first?.count == 200,
                  documents.allSatisfy({ (200...402).contains($0.count) }),
                  let submit = entry.provider.submitMarkers else {
                throw EncryptedUploadV2MaterialRegistryError.invalidManifest
            }
            try await submit(documents, evidence)
            try requireCurrent(id: id, registrationID: entry.registrationID)
        } else if !documents.isEmpty {
            throw EncryptedUploadV2MaterialRegistryError.invalidManifest
        }
    }

    func finalizeAndReceiveReceipt(
        id: String,
        lease: EncryptedUploadV2MaterialLease,
        evidence: EncryptedUploadV2TransferEvidence
    ) async throws -> EncryptedUploadV2AcceptedReceipt {
        let entry = try requiredEntry(id, lease: lease)
        try Self.validate(evidence, entry: entry)
        try await entry.provider.finalize(evidence)
        try requireCurrent(id: id, registrationID: entry.registrationID)
        let receipt = try await entry.provider.completionReceipt(evidence)
        try requireCurrent(id: id, registrationID: entry.registrationID)
        guard receipt.count == (entry.provider.authorization.count == 864 ? 632 : Self.receiptByteCount) else {
            throw EncryptedUploadV2MaterialRegistryError.invalidReceipt
        }
        try entry.provider.localWiFi?.validateReceipt(receipt, authorization: entry.provider.authorization)
        return EncryptedUploadV2AcceptedReceipt(
            receipt: receipt,
            receiptSHA256: Self.sha256(receipt.prefix(Self.receiptByteCount))
        )
    }

    func terminate(id: String, outcome: EncryptedUploadV2TerminalOutcome) async throws {
        guard let entry = providers.removeValue(forKey: id) else { return }
        if outcome != .completed {
            try await entry.provider.cancel()
        }
    }

    func terminate(
        id: String,
        lease: EncryptedUploadV2MaterialLease,
        outcome: EncryptedUploadV2TerminalOutcome
    ) async throws {
        let entry = try requiredEntry(id, lease: lease)
        providers[id] = nil
        if outcome != .completed {
            try await entry.provider.cancel()
        }
    }

    func validate(id: String, lease: EncryptedUploadV2MaterialLease) async throws {
        let entry = try requiredEntry(id, lease: lease)
        try await entry.provider.validateConnection()
        try requireCurrent(id: id, registrationID: entry.registrationID)
    }

    func completeIfCurrent(id: String, lease: EncryptedUploadV2MaterialLease) {
        guard providers[id]?.registrationID == lease.registrationID else { return }
        providers[id] = nil
    }

    func contains(id: String) -> Bool {
        providers[id] != nil
    }

    private func requiredEntry(_ id: String) throws -> Entry {
        guard let entry = providers[id] else {
            throw EncryptedUploadV2MaterialRegistryError.missingMaterial
        }
        return entry
    }

    private func requiredEntry(_ id: String, lease: EncryptedUploadV2MaterialLease) throws -> Entry {
        let entry = try requiredEntry(id)
        guard entry.registrationID == lease.registrationID else {
            throw EncryptedUploadV2MaterialRegistryError.missingMaterial
        }
        return entry
    }

    private func requireCurrent(id: String, registrationID: UUID) throws {
        guard providers[id]?.registrationID == registrationID else {
            throw EncryptedUploadV2MaterialRegistryError.missingMaterial
        }
    }

    private func validateManifest(
        _ manifest: Data, evidence: EncryptedUploadV2TransferEvidence, entry: Entry
    ) throws {
        guard manifest.count == entry.manifestLength, Self.sha256(manifest) == evidence.manifestSHA256,
              entry.manifestLength == Self.manifestByteCount ||
                (try? profileLength(entry.provider.authorization, manifest)) == entry.manifestLength else {
            throw EncryptedUploadV2MaterialRegistryError.invalidManifest
        }
    }

    private static func validate(_ evidence: EncryptedUploadV2TransferEvidence, entry: Entry) throws {
        guard evidence.ciphertextLength > 0,
              evidence.ciphertextSHA256.count == digestByteCount,
              evidence.manifestLength == entry.manifestLength,
              evidence.manifestSHA256.count == digestByteCount,
              evidence.blockCount > 0
        else {
            throw EncryptedUploadV2MaterialRegistryError.invalidEvidence
        }
    }

    private static func isValidMaterialID(_ value: String) -> Bool {
        !value.isEmpty
            && value.utf8.count <= maximumMaterialIDByteCount
            && !value.contains(where: \Character.isWhitespace)
    }

    private static func sha256(_ data: Data) -> Data {
        Data(SHA256.hash(data: data))
    }
}
