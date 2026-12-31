import Foundation

/// The signed wrapper returned in country_config. Forward data without re-encoding it.
public struct CountryConfigurationDocument: Sendable, Decodable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public let format: String
    public let encoding: String
    public let data: String

    public var description: String { "CountryConfigurationDocument(redacted)" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: [:], displayStyle: .struct) }

    public init(format: String, encoding: String, data: String) {
        self.format = format
        self.encoding = encoding
        self.data = data
    }
}

/// Decode country_config from binding confirmation or a scoped heartbeat.
public struct CountryConfigurationDelivery: Sendable, Decodable {
    public let protocolVersion: Int
    public let bindingGeneration: Int64
    public let countryAlpha2: String
    public let countryRevision: String
    public let expectedFirmwareVersion: String
    public let document: CountryConfigurationDocument

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version", bindingGeneration = "binding_generation"
        case countryAlpha2 = "country_alpha2", countryRevision = "country_revision"
        case expectedFirmwareVersion = "expected_firmware_version", document
    }

    public init(protocolVersion: Int, bindingGeneration: Int64, countryAlpha2: String, countryRevision: String,
                expectedFirmwareVersion: String, document: CountryConfigurationDocument) {
        self.protocolVersion = protocolVersion
        self.bindingGeneration = bindingGeneration
        self.countryAlpha2 = countryAlpha2
        self.countryRevision = countryRevision
        self.expectedFirmwareVersion = expectedFirmwareVersion
        self.document = document
    }
}

/// Returned after a matching device result. This observation cannot authorize a Wi-Fi write.
public struct CountryConfigurationResult: Sendable, Equatable {
    public let result = 0
    public let bindingGeneration: Int64
    public let countryAlpha2: String
    public let countryRevision: String

    public init(bindingGeneration: Int64, countryAlpha2: String, countryRevision: String) {
        self.bindingGeneration = bindingGeneration
        self.countryAlpha2 = countryAlpha2
        self.countryRevision = countryRevision
    }
}

/// One-use response from your authenticated backend. Never log, cache or persist it.
public struct WiFiConfigGrant: Sendable, Decodable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public let format: String
    public let grantBlob: String
    public let keyBase64: String
    public let requestId: String
    public let authNonce: String
    public let action: String
    public let serialNumber: String
    public let bindingGeneration: Int64
    public let expiresAt: String

    // Copies must share a one-shot claim, including when two tasks submit the same grant.
    private final class Claim: @unchecked Sendable {
        private let lock = NSLock()
        private var used = false

        func take() throws {
            try lock.withLock {
                guard !used else {
                    throw BotaSDKError(code: .invalidInput, operation: .provision, retryable: false,
                                       detail: "a new Wi-Fi grant is required")
                }
                used = true
            }
        }
    }

    private let claim = Claim()
    func consume() throws { try claim.take() }

    public var description: String { "WiFiConfigGrant(redacted)" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: [:], displayStyle: .struct) }

    enum CodingKeys: String, CodingKey {
        case format, grantBlob = "envelope_base64", keyBase64 = "key_base64", requestId = "request_id"
        case authNonce = "auth_nonce", action, serialNumber = "serial_number"
        case bindingGeneration = "binding_generation", expiresAt = "expires_at"
    }

    public init(format: String, grantBlob: String, keyBase64: String, requestId: String, authNonce: String,
                action: String, serialNumber: String, bindingGeneration: Int64, expiresAt: String) {
        self.format = format
        self.grantBlob = grantBlob
        self.keyBase64 = keyBase64
        self.requestId = requestId
        self.authNonce = authNonce
        self.action = action
        self.serialNumber = serialNumber
        self.bindingGeneration = bindingGeneration
        self.expiresAt = expiresAt
    }

    func expiration() throws -> Date {
        let parser = ISO8601DateFormatter()
        if expiresAt.contains(".") { parser.formatOptions.insert(.withFractionalSeconds) }
        guard expiresAt.utf8.count <= 64, expiresAt.hasSuffix("Z"),
              let date = parser.date(from: expiresAt), date > Date() else {
            throw BotaSDKError(code: .invalidInput, operation: .provision, retryable: false,
                               detail: "Wi-Fi grant expiration is missing, invalid or expired")
        }
        return date
    }
}

public struct SavedWiFiCapabilities: Equatable, Sendable {
    public let list, forget: Bool
    public let maxForgetSsidBytes: Int

    public init(list: Bool, forget: Bool, maxForgetSsidBytes: Int) {
        self.list = list
        self.forget = forget
        self.maxForgetSsidBytes = maxForgetSsidBytes
    }
}

public struct SavedWiFiNetwork: Equatable, Sendable {
    public let reference: Int
    public let source: String
    public let isCurrent, canForget: Bool
    public let ssid: String

    public init(reference: Int, source: String, isCurrent: Bool, canForget: Bool, ssid: String) {
        self.reference = reference
        self.source = source
        self.isCurrent = isCurrent
        self.canForget = canForget
        self.ssid = ssid
    }
}

public struct SavedWiFiList: Equatable, Sendable {
    public let snapshotID: String
    public let networks: [SavedWiFiNetwork]

    public init(snapshotID: String, networks: [SavedWiFiNetwork]) {
        self.snapshotID = snapshotID
        self.networks = networks
    }

    func allows(_ target: SavedWiFiTarget) -> Bool {
        snapshotID == target.snapshotID && networks.contains {
            $0.reference == target.reference && $0.ssid.utf8.elementsEqual(target.ssid.utf8) &&
            $0.source == "personal" && $0.canForget
        }
    }
}

struct SavedWiFiTarget: Sendable {
    let snapshotID: String
    let reference: Int
    let ssid: String
}

struct SecureWiFiReceipt: Sendable {
    let result: WiFiConfigResult
    let list: SavedWiFiList?
}
