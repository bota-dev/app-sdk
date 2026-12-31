import CryptoKit
import Foundation
import Testing
@testable import BotaAppSDK

private typealias GATT = BotaBluetoothUUIDs

private actor WiFiProbe {
    var nonceReads = 0
    var nonceByte: UInt8 = 9
    var savedResponse: Data?
    func prepareSaved(_ nonce: UInt8, reply: Data) {
        nonceByte = nonce
        savedResponse = Data([4,1,3])
        replies = [reply]
    }
    var deviceState: DeviceState = .idle
    var paired = true
    func change(state: DeviceState = .idle, paired: Bool = true) {
        deviceState = state
        self.paired = paired
    }

    func replaceConnection() { transport = "new connection" }

    func status() -> DeviceStatus {
        DeviceStatus(batteryLevel: 90, storageTotalMb: 80, storageUsedMb: 1, state: .known(deviceState),
                     pendingRecordings: 0, lastTimeSyncAt: nil,
                     flags: .init(charging: false, lowBattery: false, storageFull: false, wifiConnected: false,
                                  lteConnected: false, syncActive: false), timestamp: 0, lteStatus: .known(.off))
    }

    var writes: [(String, Data)] = []
    var closed: [String] = []
    var transport = "initial"
    var replies: [Data] = []
    var security = Data([1, 1, 16, 0])
    var version = 2
    var failCleanup = false
    var replaceAfterGrant = false
    var countryStatus: UInt8 = 0
    var securityReads = 0
    var readsAtSubscription: [Int] = []
    var replaceOnCommit = false
    func replaceWhenCommitting() { replaceOnCommit = true }
    var earlyCountryStatus: UInt8?
    func sendBeforeCommit(_ status: UInt8) { earlyCountryStatus = status }

    func prepare(version: Int = 2, replies: [Data] = [], failCleanup: Bool = false,
                 replace: Bool = false, secure: Bool = true, countryStatus: UInt8 = 0) {
        self.version = version
        self.replies = replies
        self.failCleanup = failCleanup
        self.replaceAfterGrant = replace
        self.countryStatus = countryStatus
        if !secure { security = Data([1, 0, 16, 0]) }
    }

    func read(_ characteristic: String) -> Data {
        switch characteristic {
        case ProtocolIdentifiers.CHAR_LINK_SECURITY:
            securityReads += 1
            return security
        case GATT.firmwareRevision: return Data("1.0.17".utf8)
        case GATT.pairingState: return Data([paired ? 2 : 0])
        case GATT.authNonce: nonceReads += 1; return Data(repeating: nonceByte, count: 16)
        case GATT.wifiGrant: return Data([0xb2, UInt8(version), 7, 0, version == 2 ? 0xfd : 0x1d, UInt8(version - 1), 126, 0])
        default: return Data()
        }
    }

    var subscription: BluetoothNotificationSubscription?
    func subscribe(afterWrite: Data?) -> AsyncThrowingStream<Data, Error> {
        let pair = AsyncThrowingStream<Data, Error>.makeStream()
        readsAtSubscription.append(securityReads)
        subscription = BluetoothNotificationSubscription(pair.continuation, afterWrite: afterWrite)
        return pair.stream
    }

    func write(_ characteristic: String, _ data: Data) {
        subscription?.willSubmit(data)
        writes.append((characteristic, data))
        if characteristic == GATT.wifiGrant && replaceAfterGrant { transport = "replaced" }
        if characteristic == GATT.transferSignedBlobV2, data.first == 0x60, let earlyCountryStatus {
            subscription?.yield(Data([0x64, 2, 8, 0]) + data[4..<8] + Data([earlyCountryStatus, 0]))
        }
        if characteristic == GATT.transferSignedBlobV2, data.first == 0x62 {
            if replaceOnCommit { replaceConnection() }
            subscription?.yield(Data([0x64, 2, 1, 0]) + data.suffix(4) + Data([0, 0]))
            subscription?.yield(Data([0x64, 2, 8, 0]) + data.suffix(4) + Data([countryStatus, 0]))
        }
        if characteristic == GATT.wifiScan { subscription?.yield(savedResponse ?? Data([1])) }
        if characteristic == GATT.wifiCredential {
            for reply in replies { subscription?.yield(reply) }
            subscription?.finish()
        }
    }

    func unsubscribe(_ characteristic: String) throws {
        closed.append(characteristic)
        subscription?.finish()
        if failCleanup { throw CancellationError() }
    }

    func attach() async -> (WiFiManager, ConnectedDevice) {
        let manager = WiFiManager()
        var device = secureDevice()
        device.serialNumber = "TEST000001"
        let connection = DeviceConnectionRegistry()
        await connection.set(device)
        await manager.attach(DeviceRuntime(
            engine: SecureWorkflowRunner(), capabilities: [.bluetooth, .timer], connection: connection,
            connectionMtu: { _ in 185 }, disconnect: { _ in }, connectionIdentity: { _ in await self.transport },
            readStatus: { _ in await self.status() },
            directRead: { _, _, characteristic in await self.read(characteristic) },
            directWrite: { _, _, characteristic, data in await self.write(characteristic, data) },
            directSubscribe: { _, _, _, commit in await self.subscribe(afterWrite: commit) },
            directUnsubscribe: { _, _, characteristic in try await self.unsubscribe(characteristic) },
            parseWiFiStatusInfo: { _ in WiFiStatusInfo(status: .connected) },
            parseWiFiScanResult: { _ in .done(DeviceWiFiScanResult(networks: [], currentSSID: nil)) },
            createWiFiScanCommand: { Data([1]) }
        ))
        return (manager, device)
    }
}

private func vector(_ path: String) throws -> [String: Any] {
    var root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
    for _ in 0..<5 { root.deleteLastPathComponent() }
    let data = try Data(contentsOf: root.appendingPathComponent("protocol/" + path))
    return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
}

private func country(firmware: String = "1.0.17") throws -> CountryConfigurationDelivery {
    let raw = try vector("vectors/country-config-v1.json")
    let document = try #require(raw["document"] as? [String: String])
    return CountryConfigurationDelivery(protocolVersion: 1, bindingGeneration: 7, countryAlpha2: "CN",
        countryRevision: "3", expectedFirmwareVersion: firmware,
        document: .init(format: "bota-country-config-v1", encoding: "base64url", data: try #require(document["data"])))
}

private func grant(_ version: Int, expired: Bool = false) throws -> (WiFiConfigGrant, Data, Data) {
    let raw = try vector("wifi-config-v\(version).vector.json")
    let response = try #require(raw["response"] as? [String: Any])
    func bytes(_ key: String) throws -> Data {
        let text = try #require(raw[key] as? String)
        return Data(stride(from: 0, to: text.count, by: 2).map { UInt8(text.dropFirst($0).prefix(2), radix: 16)! })
    }
    let value = WiFiConfigGrant(format: "bota-wifi-config-v\(version)",
        grantBlob: try #require(response["envelope_base64"] as? String),
        keyBase64: try #require(response["key_base64"] as? String), requestId: "41",
        authNonce: String(repeating: "09", count: 16), action: "set", serialNumber: "TEST000001",
        bindingGeneration: 2, expiresAt: expired ? "2000-01-01T00:00:00Z" : "2099-01-01T00:00:00.000Z")
    return try (value, bytes("credentialHex"), bytes("successHex"))
}

@Test func countryUsesOnlyResultsReceivedFromCommitSubmissionOnward() async throws {
    let probe = WiFiProbe()
    let (wifi, device) = await probe.attach()
    await probe.sendBeforeCommit(0)
    await probe.prepare(countryStatus: 19)
    do {
        _ = try await wifi.applyCountryConfiguration(device, delivery: country())
        Issue.record("A premature success must not authorize a rejected country")
    } catch let error as BotaSDKError {
        #expect(error.protocolStatus == 19)
    }
    await probe.sendBeforeCommit(19)
    await probe.prepare(countryStatus: 0)
    let applied = try await wifi.applyCountryConfiguration(device, delivery: country())
    #expect(applied.result == 0)
    #expect(await probe.readsAtSubscription == [1, 2])
    #expect(await probe.closed == [GATT.transferSignedBlobV2, GATT.transferSignedBlobV2])
}

@Test func successOnReplacedConnectionCannotConfirmCountry() async throws {
    let probe = WiFiProbe()
    let (wifi, device) = await probe.attach()
    await probe.replaceWhenCommitting()
    do {
        _ = try await wifi.applyCountryConfiguration(device, delivery: country())
        Issue.record("The receipt belongs to the retired connection")
    } catch let error as BotaSDKError {
        #expect(error.code == .notConnected)
    }
    #expect(await probe.readsAtSubscription == [1])
    #expect(await probe.writes.last?.1.first == 0x62)
    #expect(await probe.closed.isEmpty)
}

@Test func countryRequiresMatchingFirmwareAndSignedBlobResult() async throws {
    let probe = WiFiProbe()
    let (wifi, device) = await probe.attach()
    await #expect(throws: BotaSDKError.self) {
        try await wifi.applyCountryConfiguration(device, delivery: country(firmware: "old"))
    }
    #expect(await probe.writes.isEmpty)
    let applied = try await wifi.applyCountryConfiguration(device, delivery: country())
    #expect(applied.result == 0 && applied.bindingGeneration == 7 && applied.countryRevision == "3")
    #expect(await probe.writes.first?.1.prefix(3) == Data([0x60, 2, 8]))
    await probe.prepare(countryStatus: 255)
    do {
        _ = try await wifi.applyCountryConfiguration(device, delivery: country())
        Issue.record("A rejection must preserve the device status")
    } catch let error as BotaSDKError {
        #expect(error.protocolStatus == 255)
    }
    #expect(await probe.closed == [GATT.transferSignedBlobV2, GATT.transferSignedBlobV2])
}

@Test(arguments: [2, 3]) func secureSetupMatchesSharedVectors(version: Int) async throws {
    let probe = WiFiProbe()
    let (wifi, device) = await probe.attach()
    let (material, expected, success) = try grant(version)
    await probe.prepare(version: version, replies: [Data([2, 87, 0]), success])
    let actual = try await wifi.readProvisioningVersion(device)
    #expect(actual == version)
    let result = try await wifi.configureSecure(device, ssid: "Audit-Network", password: "Audit-Only-123", grant: material)
    #expect(result == .success)
    let writes = await probe.writes
    #expect(writes.last?.1 == expected)
    #expect(writes.dropLast().allSatisfy { $0.0 == GATT.wifiGrant && $0.1.count <= 182 })
    #expect(await probe.closed == [GATT.wifiStatus])
}

@Test func securityAndExpiredOrMismatchedGrantsStopBeforeWrites() async throws {
    let probe = WiFiProbe()
    let (wifi, device) = await probe.attach()
    for material in try [grant(3).0, grant(2, expired: true).0] {
        await #expect(throws: BotaSDKError.self) {
            try await wifi.configureSecure(device, ssid: "Test", password: "", grant: material)
        }
    }
    await probe.prepare(secure: false)
    await #expect(throws: BotaSDKError.self) { try await wifi.applyCountryConfiguration(device, delivery: country()) }
    await #expect(throws: BotaSDKError.self) { try await wifi.readProvisioningVersion(device) }
    #expect(await probe.readsAtSubscription.isEmpty)
    #expect(await probe.writes.isEmpty)
}

@Test func replacementDuringGrantStopsBeforeCredentials() async throws {
    let probe = WiFiProbe()
    let (wifi, device) = await probe.attach()
    await probe.prepare(replace: true)
    await #expect(throws: BotaSDKError.self) {
        try await wifi.configureSecure(device, ssid: "Test", password: "", grant: grant(2).0, useSaved: true)
    }
    #expect(await probe.writes.count == 1)
}

@Test func uncertainCleanupBlocksReplacementWork() async throws {
    let probe = WiFiProbe()
    let (wifi, device) = await probe.attach()
    let (material, _, success) = try grant(2)
    await probe.prepare(replies: [success], failCleanup: true)
    await #expect(throws: BotaSDKError.self) {
        try await wifi.configureSecure(device, ssid: "Test", password: "", grant: material)
    }
    await #expect(throws: BotaSDKError.self) { try await wifi.readProvisioningVersion(device) }
    #expect(await probe.closed == [GATT.wifiStatus])
}

@Test func copiesOfAGrantCannotReplayAWriteAfterReceiptLoss() async throws {
    let probe = WiFiProbe()
    let (wifi, device) = await probe.attach()
    let material = try grant(2).0
    let copy = material
    await #expect(throws: BotaSDKError.self) {
        try await wifi.configureSecure(device, ssid: "Test", password: "", grant: material)
    }
    let count = await probe.writes.count
    #expect(count > 1)
    await #expect(throws: BotaSDKError.self) {
        try await wifi.configureSecure(device, ssid: "Test", password: "", grant: copy)
    }
    // Reconstructing the same backend response must not reset the Rust operation history.
    let redecoded = try grant(2).0
    await #expect(throws: BotaSDKError.self) {
        try await wifi.configureSecure(device, ssid: "Test", password: "", grant: redecoded)
    }
    #expect(await probe.writes.count == count)
}

@Test func tamperedReceiptDoesNotCompleteSavedNetworkJoin() async throws {
    let probe = WiFiProbe()
    let (wifi, device) = await probe.attach()
    let (material, _, success) = try grant(3)
    var damaged = success
    damaged[damaged.count - 1] ^= 1
    await probe.prepare(version: 3, replies: [damaged, success])
    await #expect(throws: BotaSDKError.self) {
        try await wifi.configureSecure(device, ssid: "Test", password: "", grant: material, useSaved: true)
    }
    #expect(await probe.writes.last?.0 == GATT.wifiCredential)
    #expect(await probe.closed == [GATT.wifiStatus])
}

@Test func statusSubscriptionCannotBeReplacedByCredentialWrite() async throws {
    let probe = WiFiProbe()
    let (wifi, device) = await probe.attach()
    let updates = try await wifi.statusUpdates(device)
    do {
        _ = try await wifi.configureSecure(device, ssid: "Test", password: "", grant: grant(2).0)
        Issue.record("A live status subscription owns this characteristic")
    } catch let error as BotaSDKError {
        #expect(error.code == .operationInProgress)
    }
    #expect(await probe.writes.isEmpty)
    await wifi.detach()
    withExtendedLifetime(updates) {}
    #expect(await probe.closed == [GATT.wifiStatus])
}

@Test func countryDescriptionsKeepSignedDocumentPrivate() throws {
    let delivery = try country()
    for value: Any in [delivery, delivery.document] {
        var text = String(describing: value) + String(reflecting: value)
        dump(value, to: &text)
        let leaked = text.contains(delivery.document.data)
        #expect(!leaked)
    }
}

private actor SetupBackend {
    var requests: [(String, Data)] = []
    var offline = false
    var reportFailure: String?
    var pause = false
    var suspended: CheckedContinuation<Void, Never>?
    func set(offline: Bool = false, reportFailure: String? = nil, pause: Bool = false) {
        self.offline = offline
        self.reportFailure = reportFailure
        self.pause = pause
    }
    func resume() { suspended?.resume(); suspended = nil }
    func post(_ path: String, _ data: Data) async throws -> Data {
        requests.append((path, data))
        if pause { await withCheckedContinuation { suspended = $0 } }
        let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect((body["binding_generation"] as? Int) == 7)
        switch path {
        case "/api/devices/dev_synthetic/country-sync":
            if offline { throw URLError(.notConnectedToInternet) }
            if body["force"] as? Bool == true { return try countryReply() }
            if reportFailure == "offline" { throw URLError(.timedOut) }
            if let reportFailure { return Data(#"{"error":{"code":"\#(reportFailure)"}}"#.utf8) }
            return Data(#"{"country_sync_result":"accepted"}"#.utf8)
        case "/api/devices/dev_synthetic/wifi-config/grant":
            #expect(Set(body.keys) == ["binding_generation", "action", "auth_nonce", "protocol_version"])
            var response = try #require(vector("wifi-config-v2.vector.json")["response"] as? [String: Any])
            // Align test proxy metadata with the synthetic country fixture. No device signature is simulated.
            response["binding_generation"] = 7
            response["expires_at"] = "2099-01-01T00:00:00Z"
            return try JSONSerialization.data(withJSONObject: response)
        default:
            Issue.record("Unexpected backend path")
            throw URLError(.badURL)
        }
    }
}

private func countryReply(confirmation: Bool = false) throws -> Data {
    let document = try vector("vectors/country-config-v1.json")["document"]
    var body: [String: Any] = confirmation
        ? ["state": "paired", "device_id": "dev_synthetic", "binding_generation": 7]
        : ["country_sync_result": "accepted"]
    body["country_config"] = ["document": document as Any, "protocol_version": 1, "binding_generation": 7,
                              "expected_firmware_version": "1.0.17", "country_alpha2": "CN", "country_revision": "3"]
    return try JSONSerialization.data(withJSONObject: body)
}

private func setup() async throws -> (WiFiProbe, SetupBackend, WiFiSetupSession) {
    let probe = WiFiProbe()
    let (manager, device) = await probe.attach()
    let backend = SetupBackend()
    let session = try await manager.setupSession(device, deviceID: "dev_synthetic", bindingGeneration: 7,
                                                 post: backend.post, isCurrent: { true })
    return (probe, backend, session)
}

@Test func setupConfirmationAndHeartbeatReuseSignedPackages() async throws {
    let (probe, backend, session) = try await setup()
    let applied = try await session.onBound(countryReply(confirmation: true))
    #expect(applied.countryRevision == "3")
    let result = try await session.handleHeartbeat(countryReply())
    #expect(result == applied)
    let requests = await backend.requests
    #expect(requests.count == 2)
    for (_, body) in requests {
        let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(json["force"] as? Bool == false)
        #expect((json["state"] as? [String: String])?["status"] == "applied")
    }
    #expect(await probe.nonceReads == 0)
    #expect(try await session.status().status == .connected)
    session.close()
    await #expect(throws: BotaSDKError.self) { try await session.onReconnect() }
}

@Test func setupRequiresRealCountryResultBeforeGrantAndKeepsCredentialsLocal() async throws {
    let (probe, backend, session) = try await setup()
    let (_, expected, success) = try grant(2)
    await probe.prepare(replies: [success])
    await backend.set(reportFailure: "offline")
    let result = try await session.connect(ssid: "Audit-Network", password: "Audit-Only-123")
    #expect(result == .success)
    let requests = await backend.requests
    #expect(requests.map { String($0.0.split(separator: "/").last!) } == ["country-sync", "country-sync", "grant"])
    #expect(requests.allSatisfy { !String(decoding: $0.1, as: UTF8.self).contains("Audit-") })
    #expect(await probe.writes.last?.1 == expected)
    await backend.set()
    #expect(try await session.handleHeartbeat(Data(#"{"country_sync_result":"accepted"}"#.utf8)) == nil)
    #expect(await backend.requests.count == 4)
    let count = await probe.writes.filter { $0.0 == GATT.wifiGrant }.count
    await #expect(throws: BotaSDKError.self) { try await session.connectSaved(ssid: "Audit-Network") }
    #expect(await probe.writes.filter { $0.0 == GATT.wifiGrant }.count == count)
}

@Test func countryRejectionReportsStatusAndBlocksFreshAndSavedNetworks() async throws {
    let (probe, backend, session) = try await setup()
    await probe.prepare(countryStatus: 255)
    await #expect(throws: BotaSDKError.self) { try await session.connect(ssid: "test", password: "test") }
    await #expect(throws: BotaSDKError.self) { try await session.connectSaved(ssid: "test") }
    #expect(await probe.nonceReads == 0)
    let requests = await backend.requests
    #expect(requests.count == 4)
    let payload = try #require(JSONSerialization.jsonObject(with: requests[1].1) as? [String: Any])
    let state = try #require(payload["state"] as? [String: Any])
    #expect(state["status"] as? String == "failed")
    #expect(state["result"] as? Int == 255)
    #expect(state["attempted_revision"] as? String == "3")
}

@Test func offlineScanAndDisconnectBypassCountryFailureButNeverPairingOrBusyChecks() async throws {
    let (probe, backend, session) = try await setup()
    await backend.set(offline: true)
    _ = try await session.scan()
    #expect(await probe.closed == [GATT.wifiScan])
    await #expect(throws: BotaSDKError.self) { try await session.connectSaved(ssid: "test") }
    #expect(await probe.nonceReads == 0)
    // Fixture returns a SET grant. Disconnect must reject it before writing anything.
    await #expect(throws: BotaSDKError.self) { try await session.disconnect() }
    let requests = await backend.requests
    #expect(requests.count == 3)
    #expect(requests.last?.0.hasSuffix("/wifi-config/grant") == true)
    #expect(await probe.nonceReads == 1)
    await probe.change(state: .ota)
    await #expect(throws: BotaSDKError.self) { try await session.scan() }
    await probe.change(paired: false)
    await #expect(throws: BotaSDKError.self) { try await session.onReconnect() }
    #expect(await backend.requests.count == 3)
}

@Test func staleReportSessionAndConnectionReplacementBlockAllLaterWrites() async throws {
    let (probe, backend, session) = try await setup()
    await backend.set(reportFailure: "stale_binding")
    await #expect(throws: BotaSDKError.self) { try await session.connectSaved(ssid: "test") }
    #expect(await probe.nonceReads == 0)
    await probe.replaceConnection()
    await #expect(throws: BotaSDKError.self) { try await session.scan() }
    #expect(await backend.requests.count == 2)
}

@Test func closingWhileProxyIsSuspendedReleasesOwnershipAndIgnoresLateResult() async throws {
    let (probe, backend, session) = try await setup()
    await backend.set(pause: true)
    let task = Task { try await session.onReconnect() }
    while await backend.suspended == nil { await Task.yield() }
    await #expect(throws: BotaSDKError.self) { try await session.scan() }
    session.close()
    await #expect(throws: BotaSDKError.self) { try await task.value }
    await backend.resume()
    #expect(await probe.writes.isEmpty)
}

@Test func wrongSignedDeviceAndUnsafeBackendPathsAreRefusedBeforeWrites() async throws {
    let probe = WiFiProbe()
    let (manager, device) = await probe.attach()
    let backend = SetupBackend()
    for id in ["../other", "dev_other?alias=dev_synthetic", "dev_invalid\n"] {
        await #expect(throws: BotaSDKError.self) {
            try await manager.setupSession(device, deviceID: id, bindingGeneration: 7,
                                           post: backend.post, isCurrent: { true })
        }
    }
    let session = try await manager.setupSession(device, deviceID: "dev_other", bindingGeneration: 7,
                                                 post: backend.post, isCurrent: { true })
    await #expect(throws: BotaSDKError.self) { try await session.handleHeartbeat(countryReply()) }
    #expect(await probe.writes.isEmpty)
    #expect(await backend.requests.isEmpty)
}

@Test func confirmationReplayWithoutPackageForcesScopedRecovery() async throws {
    let (_, backend, session) = try await setup()
    let reply = Data(#"{"state":"paired","device_id":"dev_synthetic","binding_generation":7}"#.utf8)
    let applied = try await session.onBound(reply)
    #expect(applied.countryAlpha2 == "CN")
    let requests = await backend.requests
    #expect(requests.count == 2)
    let payload = try #require(JSONSerialization.jsonObject(with: requests[0].1) as? [String: Any])
    #expect(payload["force"] as? Bool == true)
}

@Test func aNewSetupRetiresThePriorSessionAndIgnoresOrdinaryHeartbeats() async throws {
    let probe = WiFiProbe()
    let (manager, device) = await probe.attach()
    let backend = SetupBackend()
    let previous = try await manager.setupSession(device, deviceID: "dev_synthetic", bindingGeneration: 7,
                                                   post: backend.post, isCurrent: { true })
    let next = try await manager.setupSession(device, deviceID: "dev_synthetic", bindingGeneration: 7,
                                               post: backend.post, isCurrent: { true })
    await #expect(throws: BotaSDKError.self) { try await previous.onReconnect() }
    #expect(try await next.handleHeartbeat(Data("{}".utf8)) == nil)
    #expect(await probe.writes.isEmpty)
    #expect(await backend.requests.isEmpty)
}

@Test func grantDescriptionsAndDumpsExcludeKeys() throws {
    let material = try grant(2).0
    var text = String(reflecting: material) + String(describing: material)
    dump(material, to: &text)
    let leaked = text.contains(material.keyBase64) || text.contains(material.grantBlob)
    #expect(!leaked)
}

@Test func savedProfilesRequireAnAuthorizedSnapshotBeforeRequestingADeletionGrant() async throws {
    let (probe, backend, session) = try await setup()
    await #expect(throws: BotaSDKError.self) {
        try await session.forget(snapshotID: "7", reference: 1, ssid: "Home")
    }
    #expect(await backend.requests.isEmpty)
    #expect(await probe.nonceReads == 0)
}

@Test func recordingActivityUsesCorePhaseAndStrictReceipts() throws {
    let mapper = try CoreModelMapper()
    var bytes = Data(repeating: 0, count: 23)
    bytes[0] = 1
    bytes[17] = 0xab
    bytes[18] = 9
    bytes[22] = 1
    let activity = try #require(try mapper.recordingActivity(before: bytes, capability: Data([1, 1]), capacity: 182))
    #expect(activity.state == "paused")
    #expect(activity.recordingUUID == "000000000000000000000000000000ab")
    #expect(activity.mediaDurationMs == 9)
    #expect(activity.pauseSupported)
    #expect(try mapper.createRecordingControlCommand(.pause) == Data([0x12]))
    #expect(try mapper.createRecordingControlCommand(.resume) == Data([0x13]))
    #expect(try mapper.recordingReceipt(bytes, command: .pause) == nil)
    #expect(try mapper.recordingReceipt(Data([1,0,0,0,0,0]), command: .pause)?.success == true)
    #expect(try mapper.recordingReceipt(Data([1,0,0,0,0,4]), command: .resume)?.success == false)
    #expect(throws: BotaSDKError.self) { try mapper.validateDeviceGrant(Data(repeating: 0, count: 171), capacity: 170) }
}

@Test func authorizedFirmwareRejectsWrongSizeOrSHA() throws {
    let data = Data("abc".utf8)
    let sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    try FirmwareAuthorization.verify(data, size: 3, sha256: sha)
    #expect(throws: BotaSDKError.self) { try FirmwareAuthorization.verify(data, size: 4, sha256: sha) }
    #expect(throws: BotaSDKError.self) { try FirmwareAuthorization.verify(data, size: 3, sha256: String(repeating: "0", count: 64)) }
}

@Test func savedProfilesUseBothEncryptedProtocolVersionsAndConsumeDeletionReferences() async throws {
    let versions = try #require(vector("wifi-saved.vector.json")["versions"] as? [String: Any])
    for version in [2,3] {
        let fixture = try #require(versions[String(version)] as? [String: Any])
        let cases = try #require(fixture["cases"] as? [[String: Any]])
        func response(_ i: Int) throws -> Data {
            var raw = try #require(cases[i]["response"] as? [String: Any])
            raw["expires_at"] = "2099-01-01T00:00:00Z"
            return try JSONSerialization.data(withJSONObject: raw)
        }
        func decoded(_ i: Int, _ field: String) throws -> Data {
            let hex = try #require(cases[i][field] as? String)
            return Data(stride(from: 0, to: hex.count, by: 2).map { UInt8(hex.dropFirst($0).prefix(2), radix: 16)! })
        }
        let list = try response(0), forget = try response(1)
        let probe = WiFiProbe()
        await probe.prepare(version: version)
        let (manager, device) = await probe.attach()
        let session = try await manager.setupSession(device, deviceID: "dev_synthetic", bindingGeneration: 2,
            post: { path, body in
                #expect(path == "/api/devices/dev_synthetic/wifi-config/grant")
                let fields = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
                #expect(Set(fields.keys) == ["action","auth_nonce","binding_generation","protocol_version"])
                return fields["action"] as? String == "list_saved" ? list : forget
            }, isCurrent: { true })
        try await probe.prepareSaved(11, reply: decoded(0, "resultHex"))
        #expect(try await session.savedCapabilities().forget)
        let snapshot = try await session.listSaved()
        #expect(snapshot.networks.map(\.ssid) == ["Home","Office"])
        #expect(snapshot.networks.last?.reference == 2)
        #expect(snapshot.networks.last?.canForget == true)
        #expect(try await probe.writes.last?.1 == decoded(0, "credentialHex"))
        try await probe.prepareSaved(12, reply: decoded(1, "resultHex"))
        #expect(try await session.forget(snapshotID: snapshot.snapshotID, reference: 2, ssid: "Office") == .success)
        #expect(try await probe.writes.last?.1 == decoded(1, "credentialHex"))
        await #expect(throws: BotaSDKError.self) {
            try await session.forget(snapshotID: snapshot.snapshotID, reference: 2, ssid: "Office")
        }
        #expect(await probe.nonceReads == 4)
    }
}

@Test func localTransferRequiresTheFullCapabilityAndMTU() throws {
    let capability = Data([2,2,16,0,31,0,0,0,1,0,185,0,182,0,182,0])
    let mapper = try CoreModelMapper()
    try mapper.preflightLocalWiFi(capability, mtu: 185)
    #expect(throws: BotaSDKError.self) { try mapper.preflightLocalWiFi(capability, mtu: 184) }
    #expect(throws: BotaSDKError.self) { try mapper.preflightLocalWiFi(Data(), mtu: 185) }
}

private func localControlGrantFields() throws -> [CoreField] {
    let raw = try vector("local-wifi-control-v1.vector.json")
    let response = try #require(raw["response"] as? [String: Any])
    let json = try JSONSerialization.data(withJSONObject: response)
    return [
        .text(id: 58, value: String(decoding: json, as: UTF8.self)),
        .unsigned(id: 128, value: 41), .bytes(id: 132, value: Data(repeating: 1, count: 16)),
        .bytes(id: 13, value: Data(repeating: 2, count: 16)), .unsigned(id: 129, value: 2),
        .bytes(id: 161, value: Data(repeating: 3, count: 32)), .unsigned(id: 165, value: 1),
        .unsigned(id: 130, value: 2097152), .bytes(id: 144, value: Data(repeating: 4, count: 32)),
        .unsigned(id: 168, value: 580), .unsigned(id: 57, value: 185),
        .bytes(id: 30, value: Data([2,2,16,0,31,0,0,0,1,0,185,0,182,0,182,0])),
    ]
}

@Test func localControlUsesTheSignedEnvelopeAndAuthenticatedQueryOnOneEngine() throws {
    let raw = try vector("local-wifi-control-v1.vector.json")
    let response = try #require(raw["response"] as? [String: Any])
    let mapper = try CoreModelMapper(), fields = try localControlGrantFields()
    let reply = try mapper.localWiFi("begin", fields: fields)
    #expect(try reply.requiredUInt8(151) == 7)
    #expect(try reply.requiredBytes(33).base64EncodedString() == response["envelope_base64"] as? String)
    let handle = try reply.requiredUInt64(232)
    #expect(try mapper.localWiFi("query", handle: handle).requiredBytes(33).hexString == raw["queryWireHex"] as? String)
    let wire = try #require(raw["replyWireHex"] as? String)
    let off = Data(stride(from: 0, to: wire.count, by: 2).map { UInt8(wire.dropFirst($0).prefix(2), radix: 16)! })
    _ = try mapper.localWiFi("off", handle: handle, fields: [.bytes(id: 30, value: off)])
    #expect(try !mapper.localWiFi("prepare", handle: handle).requiredBytes(33).isEmpty)
    _ = try mapper.localWiFi("cancel", handle: handle)
    #expect(throws: BotaSDKError.self) { try mapper.localWiFi("query", handle: handle) }
    #expect(throws: BotaSDKError.self) { try mapper.localWiFi("begin", fields: fields) }
}

private actor TransitionProbe {
    var writes: [(String, Data)] = []
    var negotiated = false
    var paused = false
    var idle = false
    var readWithReceiptSubscription = false
    var mismatch = false
    var stale = false
    var observer: AsyncThrowingStream<Data, Error>.Continuation?

    func read(_ characteristic: String) -> Data {
        switch characteristic {
        case ProtocolIdentifiers.CHAR_LINK_SECURITY: return Data([1,1,16,0])
        case GATT.pairingState: return Data([2])
        case GATT.authNonce: return Data(repeating: 9, count: 16)
        case GATT.deviceSettings:
            var bytes = Data(repeating: 0, count: 12)
            bytes[0] = 2
            bytes[11] = negotiated ? 3 : 1
            return bytes
        case ProtocolIdentifiers.CHAR_RECORDING_CAPABILITIES: return Data([1,1])
        case GATT.recordingStatus:
            var bytes = Data(repeating: 0, count: 23)
            if observer != nil { readWithReceiptSubscription = true }
            if idle { return bytes }
            bytes[0] = 1
            bytes[17] = stale ? 0xcd : 0xab
            bytes[18] = 4
            bytes[22] = paused ? 1 : 0
            return bytes
        default: return Data()
        }
    }
    func subscribe() -> AsyncThrowingStream<Data, Error> {
        let pair = AsyncThrowingStream<Data, Error>.makeStream()
        observer = pair.continuation
        return pair.stream
    }
    func close() { observer?.finish(); observer = nil }
    func setIdle() { idle = true }
    func changeSelection() { stale = true }
    func refuseTransition(idle: Bool = false) { mismatch = true; self.idle = idle }
    func write(_ characteristic: String, _ data: Data) {
        writes.append((characteristic, data))
        if characteristic == GATT.deviceSettings { negotiated = data == Data([3,1]) }
        if characteristic == GATT.recordingControl {
            if !mismatch {
                paused = data == Data([0x12])
                idle = data == Data([0x11])
            }
            observer?.yield(Data([data == Data([0x11]) ? 0 : 1,0,0,0,0,0]))
        }
    }

    func runtime(device: ConnectedDevice) async -> DeviceRuntime {
        let conn = DeviceConnectionRegistry()
        await conn.set(device)
        return DeviceRuntime(engine: SecureWorkflowRunner(), capabilities: [.bluetooth], connection: conn,
            connectionMtu: { _ in 251 }, disconnect: { _ in }, connectionIdentity: { _ in "one" },
            directRead: { _, _, id in await self.read(id) },
            directWrite: { _, _, id, data in
                await self.write(id, data)
                if id == ProtocolIdentifiers.CHAR_LOCAL_WIFI_CONTROL { throw LocalWiFiTransportError.closed }
            },
            directSubscribe: { _, _, _, _ in await self.subscribe() },
            directUnsubscribe: { _, _, _ in await self.close() })
    }
}

@Test func transitionsNegotiateOneAtomicFormatAndVerifyTheSameRecording() async throws {
    let command = DeviceControlManager(), probe = TransitionProbe(), device = secureDevice()
    await command.attach(probe.runtime(device: device))
    let id = "000000000000000000000000000000ab"
    let provider: DeviceGrantProvider = { nonce in
        #expect(nonce == String(repeating: "09", count: 16))
        return Data(repeating: 1, count: 171).base64EncodedString()
    }
    #expect(try await command.requestPauseRecording(device, recordingUUID: id, grant: provider).success)
    #expect(try await command.requestResumeRecording(device, recordingUUID: id, grant: provider).success)
    #expect(await probe.writes.map(\.0) == [GATT.deviceSettings, GATT.deviceCommand, GATT.recordingControl,
                                           GATT.deviceCommand, GATT.recordingControl])
    await #expect(throws: BotaSDKError.self) {
        try await command.requestPauseRecording(device, recordingUUID: id) { nonce in
            await probe.changeSelection()
            return try await provider(nonce)
        }
    }
    #expect(await probe.writes.count == 5)
}

@Test func recordingMismatchAfterReceiptRequiresReconnect() async throws {
    let command = DeviceControlManager(), probe = TransitionProbe(), device = secureDevice()
    await command.attach(probe.runtime(device: device))
    await probe.refuseTransition()
    for _ in 0..<2 {
        await #expect(throws: BotaSDKError.self) {
            try await command.requestPauseRecording(device, recordingUUID: "000000000000000000000000000000ab") { _ in
                Data(repeating: 1, count: 171).base64EncodedString()
            }
        }
    }
    #expect(await probe.writes.filter { $0.0 == GATT.recordingControl }.count == 1)
}

@Test func authorizedOTARequestsGrantOnlyAfterChecksumAndBindsToCurrentConnection() async throws {
    let probe = TransitionProbe(), device = secureDevice()
    let runtime = await probe.runtime(device: device)
    let link = try await VerifiedDeviceLink(runtime: runtime, device: device, mapper: CoreModelMapper())
    let request = URLRequest(url: URL(string: "https://example.invalid/firmware")!)
    let image = FirmwareImage(version: "1.0.18", sizeBytes: 3, crc32: 123, downloadID: 1, request: request)
    let sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    let grant = Data([4]) + Data(repeating: 1, count: 206)
    let authorization = FirmwareAuthorization(image: image, sha256: sha, grant: { grant.base64EncodedString() })
    await #expect(throws: BotaSDKError.self) { try await authorization.admit(Data("abc".utf8), crc: 12, on: link) }
    #expect(await probe.writes.isEmpty)
    try await authorization.admit(Data("abc".utf8), crc: 123, on: link)
    #expect(await probe.writes.first?.1 == grant)
    let changed = FirmwareAuthorization(image: image, sha256: sha, grant: {
        await runtime.connection.set(device)
        return grant.base64EncodedString()
    })
    await #expect(throws: BotaSDKError.self) { try await changed.admit(Data("abc".utf8), crc: 123, on: link) }
    #expect(await probe.writes.count == 1)
}

@Test func authorizedOTAUsesMeasuredCRCWhenTheReleaseOnlyProvidesSHA() async throws {
    let probe = TransitionProbe(), device = secureDevice()
    let link = try await VerifiedDeviceLink(runtime: probe.runtime(device: device), device: device, mapper: CoreModelMapper())
    let request = URLRequest(url: URL(string: "https://example.invalid/firmware")!)
    let image = FirmwareImage(version: "1.0.18", sizeBytes: 3, crc32: 0, downloadID: 4, request: request)
    let sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    let authorization = FirmwareAuthorization(image: image, sha256: sha) {
        (Data([4]) + Data(repeating: 1, count: 206)).base64EncodedString()
    }
    try await authorization.admit(Data("abc".utf8), crc: 0x352441c2, on: link)
    #expect(await probe.writes.count == 1)
}

@Test func uncertainTransferCleanupBlocksOperationsUntilTheConnectionChanges() async throws {
    let probe = TransitionProbe(), device = secureDevice()
    let runtime = await probe.runtime(device: device)
    let link = try await VerifiedDeviceLink(runtime: runtime, device: device, mapper: CoreModelMapper())
    await link.quarantine()
    await #expect(throws: BotaSDKError.self) { try await runtime.operations.begin(UUID(), operation: .transferRecording) }
    await runtime.connection.clear()
    try await runtime.operations.begin(UUID(), operation: .transferRecording)
}

@Test func startAndStopReleaseTheReceiptSubscriptionBeforeReadingStatus() async throws {
    let command = DeviceControlManager(), probe = TransitionProbe(), device = secureDevice()
    await command.attach(probe.runtime(device: device))
    await probe.setIdle()
    let provider: DeviceGrantProvider = { _ in Data(repeating: 1, count: 171).base64EncodedString() }
    #expect(try await command.requestStartRecordingWhenIdle(device, grant: provider).success)
    #expect(try await command.requestStopRecording(device, recordingUUID: "000000000000000000000000000000ab",
                                                    grant: provider).success)
    #expect(await !probe.readWithReceiptSubscription)
}

@Test(arguments: [true, false])
func startAndStopRequireTheActivityToChangeDespiteSuccessNotification(start: Bool) async throws {
    let command = DeviceControlManager(), probe = TransitionProbe(), device = secureDevice()
    await command.attach(probe.runtime(device: device))
    await probe.refuseTransition(idle: start)
    let provider: DeviceGrantProvider = { _ in Data(repeating: 1, count: 171).base64EncodedString() }
    await #expect(throws: BotaSDKError.self) {
        if start { return try await command.requestStartRecordingWhenIdle(device, grant: provider) }
        return try await command.requestStopRecording(device, recordingUUID: "000000000000000000000000000000ab",
                                                      grant: provider)
    }
    #expect(await probe.writes.filter { $0.0 == GATT.recordingControl }.count == 1)
}

@Test func localAuthorizationRequiresChannelFourBitRatherThanChannelNumber() async throws {
    let probe = TransitionProbe(), device = secureDevice(), mapper = try CoreModelMapper()
    let link = try await VerifiedDeviceLink(runtime: probe.runtime(device: device), device: device, mapper: mapper)
    let raw = Data([1, 2, 24, 0, 127, 13, 0, 0, 185, 1, 101, 2, 157, 0, 18, 0, 4, 0, 0, 0, 18, 0, 0, 0])
    let snapshot = EncryptedUploadV2CapabilitySnapshot(rawValue: raw, sha256: Data(count: 32),
        capabilities: .init(value: try mapper.decodeEncryptedUploadV2Capabilities(raw)))
    let id = "00000000-0000-0000-0000-000000000000"
    let recording = EncryptedUploadV2Recording(uuid: id, generation: 1, ciphertextLength: 1, ciphertextSHA256: Data(count: 32))
    func validate(_ mask: UInt8) throws {
        var auth = Data(repeating: 0, count: 441)
        auth.replaceSubrange(0..<12, with: Array("BOTAAUT2".utf8) + [2, 0, 185, 1])
        auth.replaceSubrange(20..<30, with: [16, 0, 1, 0, 3, 0, 1, 0, 2, 0])
        auth.replaceSubrange(13..<17, with: [3, 3, 2, mask])
        auth[30] = 17
        for offset in [32, 40, 72, 80] { auth[offset] = 1 }
        var material = EncryptedUploadV2Material(materialID: "local", recordingID: "rec_test",
            uploadSessionID: UUID(uuidString: id)!, ownerRevision: 1, policy: .v2Required, authorization: auth,
            stagingRequest: { _ in throw CancellationError() }, submitManifest: { _, _ in },
            finalize: { _ in }, completionReceipt: { _ in Data() })
        material.localWiFi = LocalWiFiTransfer(capability: Data(), binding: 1, link: link, grant: { _ in Data() })
        try mapper.validateEncryptedUploadV2Selection(material: material, recording: recording, capability: snapshot, checkpoint: nil)
    }
    #expect(throws: BotaSDKError.self) { try validate(4) }
    #expect(throws: BotaSDKError.self) { try validate(9) }
    try validate(8)
}

@Test func failedLocalQueryAttemptsCloseAndBlocksOnUncertainCleanup() async throws {
    let probe = TransitionProbe(), device = secureDevice()
    let runtime = await probe.runtime(device: device)
    let link = try await VerifiedDeviceLink(runtime: runtime, device: device, mapper: CoreModelMapper())
    let raw = try vector("local-wifi-control-v1.vector.json")
    let json = try JSONSerialization.data(withJSONObject: #require(raw["response"] as? [String: Any]))
    let transfer = LocalWiFiTransfer(capability: Data([2,2,16,0,31,0,0,0,1,0,185,0,182,0,182,0]),
                                    binding: 1, link: link, grant: { _ in json })
    let context = LocalWiFiTransfer.Context(serialNumber: "TEST000001", recordingUUID: String(repeating: "02", count: 16),
        recordingGeneration: 2, uploadSessionID: UUID(), uploadSessionBytes: Data(repeating: 1, count: 16), ownerRevision: 1,
        transportSessionID: 41, materialID: "local", sinkID: "sink", windowPackets: 18, dataPayloadBytes: 157,
        checkpointIntervalBlocks: 4, maximumDataPayloadBytes: 157, maximumWindowPackets: 18, maximumMissingSequences: 18,
        ciphertextLength: 2097152, ciphertextSHA256: Data(repeating: 4, count: 32), authorizationSHA256: Data(repeating: 3, count: 32))
    let registry = EncryptedUploadV2MaterialRegistry()
    try await registry.register(id: "local", provider: .init(authorization: Data(count: 408),
        stagingRequest: { _ in throw CancellationError() }, submitManifest: { _ in }, finalize: { _ in },
        completionReceipt: { _ in Data() }, cancel: {}))
    let services = EncryptedUploadV2TransferHostServices(materialRegistry: registry, sendSignedDocument: { _, _, _, _ in },
        uploadCiphertext: { _, _ in }, confirmTransfer: { _, _ in }, nextWriteID: { 1 })
    let lease = try await registry.preparedMaterial(id: "local").lease
    await #expect(throws: BotaSDKError.self) {
        try await transfer.receive(context: context, manifestLength: 580, services: services, lease: lease,
                                   root: FileManager.default.temporaryDirectory, store: .init())
    }
    #expect(await probe.writes.filter { $0.0 == ProtocolIdentifiers.CHAR_LOCAL_WIFI_CONTROL }.count == 2)
    await #expect(throws: BotaSDKError.self) { try await runtime.operations.begin(UUID(), operation: .transferRecording) }
}

@Test func cancelledWaitKeepsTheLocalEventSubscriptionForClose() async throws {
    let pair = AsyncThrowingStream<Data, Error>.makeStream()
    let reader = LocalWiFiTransfer.Reader(pair.stream, maximumBufferedBytes: 512, maximumBufferedEvents: 2)
    await reader.start()
    let pending = Task { try await reader.next(keepingSourceOnCancel: true) }
    try await Task.sleep(nanoseconds: 20_000_000)
    pending.cancel()
    await #expect(throws: CancellationError.self) { try await pending.value }
    pair.continuation.yield(Data([1]))
    pair.continuation.finish()
    #expect(try await reader.next() == Data([1]))
    await reader.cancel()
}

@Test func handoverRejectsMarkedRecordingsBeforeBluetoothOrGrantRequests() async throws {
    let manager = RecordingManager(), probe = TransitionProbe(), device = secureDevice()
    await manager.attach(probe.runtime(device: device))
    let recording = EncryptedUploadV2Recording(uuid: UUID().uuidString, generation: 1, ciphertextLength: 1,
        ciphertextSHA256: Data(count: 32), markersRequired: true)
    let handover = LocalWiFiHandover(scope: "scope", isCurrent: { true }, grant: { _ in
        Issue.record("unexpected grant"); throw CancellationError()
    }, request: { _, _, _, _, _ in
        Issue.record("unexpected backend request"); throw CancellationError()
    })
    await #expect(throws: BotaSDKError.self) {
        try await manager.syncLocalWiFiHandoverV2(device, recording: recording, operationID: UUID(),
            bindingGeneration: 1, handover: handover, provider: { _ in
                Issue.record("unexpected profile provider"); throw CancellationError()
            })
    }
    #expect(await probe.writes.isEmpty)
}

@Test func optionalLocalModesAreNegotiatedIndividually() throws {
    let mapper = try CoreModelMapper()
    let base: [CoreField] = [
        .bytes(id: 30, value: Data([2,2,16,0,31,0,0,0,1,0,185,0,182,0,182,0])), .unsigned(id: 57, value: 185)
    ]
    for id in [UInt32(256), 258] {
        _ = try mapper.localWiFi("preflight", fields: base + [.bytes(id: id, value: Data([1]))])
        #expect(throws: BotaSDKError.self) {
            try mapper.localWiFi("preflight", fields: base + [.bytes(id: id, value: Data([2]))])
        }
    }
    #expect(throws: BotaSDKError.self) {
        try mapper.localWiFi("preflight", fields: base + [.bytes(id: 256, value: Data([1])), .bytes(id: 258, value: Data([1]))])
    }
}

@Test func localTerminalIsBoundToTheTransferAndExactDurableLength() throws {
    let mapper = try CoreModelMapper()
    func terminal(_ session: UInt8, phase: UInt8, bytes: UInt8) throws -> Bool {
        var status = Data(count: 24)
        status[0] = 2; status[1] = phase; status[4] = session; status[12] = bytes; status[20] = 100; status[21] = 3
        return try mapper.localWiFi("terminal", fields: [
            .bytes(id: 30, value: status), .unsigned(id: 128, value: 7), .unsigned(id: 130, value: 123)
        ]).requiredBool(98)
    }
    #expect(try terminal(7, phase: 9, bytes: 123))
    #expect(try !terminal(7, phase: 8, bytes: 123))
    #expect(throws: BotaSDKError.self) { try terminal(8, phase: 9, bytes: 123) }
    #expect(throws: BotaSDKError.self) { try terminal(7, phase: 9, bytes: 122) }
}

private actor OfflineCloud {
    let failAck: Bool
    var paths: [String] = []
    var submitted = false
    init(failAck: Bool) { self.failAck = failAck }
    func respond(_ method: String, _ path: String, _ json: Data?, _ bytes: Data?, _ headers: [String: String],
                 identity: String, id: String) throws -> Data {
        paths.append(path)
        let status = { (state: String, count: Int) in
            #"{"identity":\#(identity),"delivery_id":"\#(id)","state":"\#(state)","committed_bytes":"\#(count)"}"#
        }
        if path.hasSuffix("/delivery") {
            #expect(method == "GET")
            return Data((submitted ? status("published", 4096) : status("accepted", 0)).utf8)
        }
        #expect(method == "POST")
        if path.hasSuffix("/resume-cloud") {
            return Data(#"{"writer_epoch":"17","expires_in_seconds":60,"status":\#(status("accepted", 0))}"#.utf8)
        }
        if path.hasSuffix("/delivery/parts") {
            #expect(headers["X-Bota-Writer-Epoch"] == "17" && headers["X-Bota-Upload-Offset"] == "0")
            #expect(headers["X-Bota-Owner-Revision"] == "1")
            #expect(bytes == Data(repeating: 9, count: 4096))
            return Data(#"{"writer_epoch":"\#(failAck ? 18 : 17)","status":\#(status("accepted", 4096))}"#.utf8)
        }
        guard path.hasSuffix("/delivery/submit"), let json else { throw CancellationError() }
        let body = try #require(JSONSerialization.jsonObject(with: json) as? [String: Any])
        #expect(body["writer_epoch"] as? String == "17")
        #expect(body["delivery_id"] as? String == id)
        submitted = true
        return Data()
    }
}

@Test(arguments: [true, false])
func offlineCloudRecoveryRequiresAValidWriterAndRestoresPublicationAfterRestart(failAck: Bool) async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let cloud = OfflineCloud(failAck: failAck)
    let ciphertext = Data(repeating: 9, count: 4096), manifest = Data(repeating: 8, count: 580)
    let hash = Data(SHA256.hash(data: ciphertext)), manifestHash = Data(SHA256.hash(data: manifest))
    let authorization = Data(repeating: 3, count: 32)
    let upload = UUID(uuidString: "01010101-0101-0101-0101-010101010101")!
    let id = String(repeating: "a", count: 32)
    let identity = #"{"session_id":"\#(upload.uuidString)","owner_revision":1,"authorization_sha256":"\#(authorization.hexString)","manifest_sha256":"\#(manifestHash.hexString)"}"#
    let owner = LocalWiFiHandover(scope: "one-capture", isCurrent: { true }, grant: { _ in
        Issue.record("Offline recovery must not request a BLE grant"); throw CancellationError()
    }, request: { try await cloud.respond($0, $1, $2, $3, $4, identity: identity, id: id) })
    let d = LocalWiFiDelivery(handover: owner, root: root, mapper: try CoreModelMapper())
    #expect(try await d.resume(wake: true) == "needs_reconciliation")
    let session = Data(repeating: 1, count: 16), recording = Data(repeating: 2, count: 16)
    var eof = Data(count: 128)
    eof[0] = 0xb1; eof[1] = 2; eof[4] = 7
    eof.replaceSubrange(12..<28, with: session)
    eof.replaceSubrange(28..<44, with: recording)
    eof[44] = 1; eof[48] = 1; eof[53] = 16; eof[124] = 1
    eof.replaceSubrange(60..<92, with: hash)
    eof.replaceSubrange(92..<124, with: manifestHash)
    // The opaque delivery journal is generated by Rust in production. This synthetic fixture
    // intentionally follows its canonical field order and uses no device keys.
    func bytes(_ value: Data) -> String { "[" + value.map(String.init).joined(separator: ",") + "]" }
    let config = #"{"prepare":{"transport_session_id":7,"upload_session_uuid":\#(bytes(session)),"recording_uuid":\#(bytes(recording)),"recording_generation":1,"authorization_sha256":\#(bytes(authorization)),"owner_revision":1},"ciphertext_length":4096,"ciphertext_sha256":\#(bytes(hash))}"#
    let accepted = #"{"identity":\#(identity),"delivery_id":"\#(id)","state":"accepted"}"#
    let journal = #"{"version":1,"config":\#(config),"acceptance":\#(accepted),"manifest_base64":"\#(manifest.base64EncodedString())","manifest_sha256":\#(bytes(manifestHash)),"block_count":1,"eof":\#(bytes(eof)),"last_progress_ms":1,"local_bytes":4096,"cloud_bytes":0}"#
    let row = LocalWiFiDelivery.Row(scope: d.key, operation: UUID(), binding: 1, serialDigest: Data(count: 32),
        recording: recording.hexString, generation: 1, upload: upload, revision: 1, length: 4096, hash: hash,
        authorizationHash: authorization, session: 7, grantID: Data(count: 16), prepared: Data(count: 128),
        offer: Data(), delivery: Data(journal.utf8), phase: "pending_upload")
    try d.save(row)
    try d.store.replace(ciphertext, at: d.file)
    #expect(try await d.resume(wake: false) == "dormant")
    #expect(await cloud.paths.isEmpty)
    if failAck {
        await #expect(throws: BotaSDKError.self) { try await d.resume(wake: true) }
        #expect(await !cloud.submitted)
        #expect(try d.load()?.phase == "pending_upload")
    } else {
        #expect(try await d.resume(wake: true) == "pending_confirmation")
        #expect(await cloud.submitted)
        try d.store.removeIfPresent(d.file)
        let restarted = LocalWiFiDelivery(handover: owner, root: root, mapper: try CoreModelMapper())
        #expect(try await restarted.resume(wake: true) == "pending_confirmation")
        #expect(await cloud.paths.filter { $0.hasSuffix("/delivery/parts") }.count == 1)
        let publishing = try #require(try restarted.load())
        try restarted.claimConfirmation(publishing, session: 42)
        #expect(throws: BotaSDKError.self) { try d.claimConfirmation(publishing, session: 43) }
        var stopped = publishing
        stopped.phase = "stopped"
        try d.save(stopped)
        let late = try await d.request(stopped, "GET", "delivery")
        #expect(throws: BotaSDKError.self) { try d.reconcile(stopped, late) }
        #expect(try d.load()?.phase == "stopped")
    }
}

@Test func markedLocalRequiresDurableSealAndPagesBeforePlanningTheHotspot() async throws {
    let mapper = try CoreModelMapper(), probe = TransitionProbe(), device = secureDevice()
    let link = try await VerifiedDeviceLink(runtime: probe.runtime(device: device), device: device, mapper: mapper)
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    func document(kind: UInt16, length: Int) -> Data {
        var data = Data(repeating: 7, count: length)
        data.replaceSubrange(0..<16, with: Array("BOTAMRK1".utf8) + [1, 0, UInt8(truncatingIfNeeded: kind),
            UInt8(kind >> 8), UInt8(length & 255), UInt8(length >> 8), 0, 0])
        return data
    }
    var blob = Data(count: 864)
    blob.replaceSubrange(0..<12, with: Array("BOTAAUT2".utf8) + [2, 0, 152, 1])
    blob.replaceSubrange(13..<17, with: [3, 3, 2, 8])
    blob.replaceSubrange(20..<30, with: [32, 0, 1, 0, 3, 0, 1, 0, 1, 0])
    blob[30] = 1
    blob.replaceSubrange(584..<864, with: document(kind: 0x1003, length: 280))
    let context = try mapper.localWiFi("marker_context", fields: [.bytes(id: 30, value: blob)]).requiredBytes(257)
    let reply = try mapper.localWiFi("begin", fields: localControlGrantFields() + [
        .bytes(id: 256, value: Data([1])), .bytes(id: 257, value: context)])
    let handle = try reply.requiredUInt64(232)
    defer { _ = try? mapper.localWiFi("cancel", handle: handle) }
    let pair = AsyncThrowingStream<Data, Error>.makeStream()
    let reader = LocalWiFiTransfer.Reader(pair.stream, maximumBufferedBytes: 65536, maximumBufferedEvents: 32)
    await reader.start()
    let transfer = LocalWiFiSession(link: link, handle: handle, events: reader, deadline: .now() + 10)
    func receive(_ command: String, hex: String) throws {
        let data = Data(stride(from: 0, to: hex.count, by: 2).map { UInt8(hex.dropFirst($0).prefix(2), radix: 16)! })
        _ = try transfer.call(command, [.bytes(id: 30, value: data)])
    }
    _ = try transfer.call("query")
    try receive("off", hex: #require(vector("local-wifi-control-v1.vector.json")["replyWireHex"] as? String))
    _ = try transfer.call("prepare")
    // Sealed by the Rust LocalWifiControl synthetic peer for the same public session, counter 1.
    try receive("prepared", hex: "b0020000290000000000000001000000d05bdb861f2c335a7467261ffa63c167e6a3a975a740e9c50edaee37e249b601dc4fda3506c6835259dc5eb8c9063c4dbc6f9449cb1aa5f18a255f6393711a3c5d12039f56dcb0f2c199c3405826325b411792d275b3700e52af4710a07d207a957c0363877c6f3a4e141bf73bc35cb0f559371ba364aeb21ea84a625059a29551c33395")
    func chunks(_ bytes: Data, marker: Int?) -> [Data] {
        let size = marker == nil ? 130 : 122
        return stride(from: 0, to: bytes.count, by: size).map { offset in
            let end = min(offset + size, bytes.count)
            var frame = Data(count: marker == nil ? 20 : 28)
            frame[0] = marker == nil ? 0x43 : 0x4a; frame[1] = 2; frame[4] = 41
            if let marker { frame[12] = UInt8(marker); frame[16] = 2 }
            for (start, value) in [(marker == nil ? 12 : 22, bytes.count), (marker == nil ? 14 : 20, offset),
                                   (marker == nil ? 16 : 24, end - offset)] {
                frame[start] = UInt8(value & 255); frame[start + 1] = UInt8(value >> 8)
            }
            return frame + Data(SHA256.hash(data: bytes)) + bytes[offset..<end]
        }
    }
    for frame in chunks(Data(repeating: 6, count: 580), marker: nil) {
        _ = try transfer.call("manifest", [.bytes(id: 30, value: frame)])
    }
    #expect(throws: BotaSDKError.self) { try transfer.call("prefix") }
    let docs = [document(kind: 2, length: 200), document(kind: 3, length: 402)]
    for (index, doc) in docs.enumerated() {
        for frame in chunks(doc, marker: index) { pair.continuation.yield(frame) }
    }
    let file = root.appendingPathComponent("audio")
    #expect(try await transfer.markers(reader, file: file, store: .init()) == docs)
    #expect(try Data(contentsOf: file.appendingPathExtension("markers").appendingPathComponent("1")) == docs.last)
    #expect(try transfer.call("prefix").requiredUInt64(39) == 0)
    await reader.cancel()
}

@Test func recoveredOfflineFinishSkipsCloseWhenTheDeviceAlreadyShutDown() {
    for state in [0, 2, 3, 4] {
        let result = PacketFields([.unsigned(id: 153, value: 2), .unsigned(id: 264, value: UInt64(state))])
        #expect(LocalWiFiOffline.requiresClose(result) == (state == 2))
    }
}

@Test func protectedIdleAllowsUnknownHistoryButRejectsFailedOrConflictingEvidence() throws {
    let eof = Data(repeating: 9, count: 128)
    func history(_ link: UInt64, _ evidence: Data) -> PacketFields {
        .init([.unsigned(id: 264, value: link), .bytes(id: 30, value: evidence)])
    }
    try LocalWiFiServices.validateHistoryAfterIdle(PacketFields([]), expected: eof)
    try LocalWiFiServices.validateHistoryAfterIdle(history(0, eof), expected: eof)
    #expect(throws: BotaSDKError.self) {
        try LocalWiFiServices.validateHistoryAfterIdle(history(0, Data(count: 128)), expected: eof)
    }
    #expect(throws: BotaSDKError.self) {
        try LocalWiFiServices.validateHistoryAfterIdle(history(4, eof), expected: eof)
    }
}

private actor HandoverPeer {
    var issued: [String] = []
    var released = false
    var takeover: Data?
    var stop: Data?
    func release() {
        #expect(issued == ["takeover", "status", "takeover", "status"])
        released = true
    }
    func post(_ path: String, _ bytes: Data, prepared: Data) throws -> (Int, Data) {
        let op = String(path.split(separator: "/").last!)
        issued.append(op)
        if op == "takeover" {
            #expect(!released)
            if let takeover { #expect(bytes == takeover) }
            takeover = bytes
            throw LocalWiFiTransportError.timeout
        }
        var reply = Data(bytes.prefix(48))
        if op == "stop" {
            #expect(released)
            guard let stop else { self.stop = bytes; throw LocalWiFiTransportError.timeout }
            #expect(bytes == stop)
            reply.append(contentsOf: [3, 3, 1, 0, 0, 0, 0, 0])
            return (202, reply + prepared)
        }
        #expect(op == "status")
        reply.append(contentsOf: [2, issued.count == 2 ? 0 : 1, 0, 0, 90, 0, 0, 0])
        return (200, reply + prepared)
    }
}

@Test func takeoverAfterTwoLostRepliesRequiresActiveAndPersistsBeforeBluetoothRelease() async throws {
    let raw = try vector("../core/device-sdk-core/tests/fixtures/local-wifi-handover.json")
    let grant = try JSONSerialization.data(withJSONObject: #require(raw["grant_response"] as? [String: Any]))
    let mapper = try CoreModelMapper(), probe = TransitionProbe(), device = secureDevice()
    let link = try await VerifiedDeviceLink(runtime: probe.runtime(device: device), device: device, mapper: mapper)
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let context = LocalWiFiTransfer.Context(serialNumber: "TEST000001", recordingUUID: String(repeating: "02", count: 16),
        recordingGeneration: 1, uploadSessionID: UUID(uuidString: "01010101-0101-0101-0101-010101010101")!,
        uploadSessionBytes: Data(repeating: 1, count: 16), ownerRevision: 2, transportSessionID: 7, materialID: "m",
        sinkID: "sink", windowPackets: 18, dataPayloadBytes: 157, checkpointIntervalBlocks: 4,
        maximumDataPayloadBytes: 157, maximumWindowPackets: 18, maximumMissingSequences: 18, ciphertextLength: 330,
        ciphertextSHA256: Data(SHA256.hash(data: Data(repeating: 9, count: 330))), authorizationSHA256: Data(repeating: 3, count: 32))
    let fields = try LocalWiFiTransfer.fields(context, length: 580) + [
        .text(id: 58, value: String(decoding: grant, as: UTF8.self)), .bytes(id: 258, value: Data([1])),
        .unsigned(id: 57, value: 185), .bytes(id: 30, value: Data([2,2,16,0,31,0,0,0,1,0,185,0,182,0,182,0]))]
    let reply = try mapper.localWiFi("begin", fields: fields)
    let handle = try reply.requiredUInt64(232)
    defer { _ = try? mapper.localWiFi("cancel", handle: handle) }
    let pair = AsyncThrowingStream<Data, Error>.makeStream()
    let reader = LocalWiFiTransfer.Reader(pair.stream, maximumBufferedBytes: 512, maximumBufferedEvents: 2)
    let session = LocalWiFiSession(link: link, handle: handle, events: reader, deadline: .now() + 270)
    func receive(_ command: String, _ hex: String) throws {
        let data = Data(stride(from: 0, to: hex.count, by: 2).map { UInt8(hex.dropFirst($0).prefix(2), radix: 16)! })
        _ = try session.call(command, [.bytes(id: 30, value: data)])
    }
    // Synthetic device replies sealed by Rust LocalWifiControl for the paired fixture.
    _ = try session.call("query")
    try receive("off", "900200000700000000000000000000008818115477dc767f770f6c15e18f7c6fcf6b84e8")
    _ = try session.call("prepare")
    try receive("prepared", "b0020000070000000000000001000000a63d03eef6e7e354d91df89cb4af66ac80fa9dbe65acc0be980c5c7d88e30c6fd773d7a5670f9820af68f33f230cf8f31e93091e380776e302f8ce1c2dd5f71236fa668da581e1a2b5c1e30d453edbafdcd23e90d64d40f28671005c3b93bfcb2a441c82d61245a893df0ac43863159292e2a0f82fee4006269b7f069157d74a554b93c0")
    let manifest = Data(repeating: 6, count: 580)
    for offset in stride(from: 0, to: 580, by: 130) {
        let n = min(130, 580 - offset)
        var frame = Data(count: 20)
        frame[0] = 0x43; frame[1] = 2; frame[4] = 7; frame[12] = 68; frame[13] = 2
        frame[14] = UInt8(offset & 255); frame[15] = UInt8(offset >> 8); frame[16] = UInt8(n)
        frame.append(Data(SHA256.hash(data: manifest)))
        frame.append(manifest[offset..<(offset + n)])
        _ = try session.call("manifest", [.bytes(id: 30, value: frame)])
    }
    let peer = HandoverPeer()
    let auth = LocalWiFiHandover(scope: "account-scope", isCurrent: { true }, grant: { _ in grant },
        request: { method, path, json, _, _ in
            #expect(method == "POST" && path.hasSuffix("/preaccept-manifest"))
            let body = try #require(json)
            let offer = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
            return try JSONSerialization.data(withJSONObject: ["identity": #require(offer["identity"]),
                "delivery_id": String(repeating: "b", count: 32), "state": "accepted"])
        })
    let delivery = LocalWiFiDelivery(handover: auth, root: root, mapper: mapper)
    let offline = LocalWiFiOffline(delivery: delivery, operationID: UUID()) {
        let persisted = try delivery.load()
        #expect(persisted?.phase == "active")
        await peer.release()
    }
    try await offline.register(session, begin: reply, context: context, binding: 1, started: .now())
    let registered = try #require(try delivery.load())
    _ = try session.call("prefix")
    _ = try session.call("plan", [.unsigned(id: 39, value: 0), .bytes(id: 143, value: Data(SHA256.hash(data: Data())))])
    _ = try session.call("open")
    try receive("ready", "90020000070000000000000002000000da5d60b2e969e71468052e3dce5fc0ed3b462bc4bcff9c381a2cb451d249f2c00036f14d5ffae6845a6671df942e9b891bde08358d9e51ecaea19f6f07caffc293a3d3d6dffc74d2311b2f49a0524979a3ee0218194a733ffe2a5e2cd4b452268863c089785570554b1440d03606ea39302173596946548844870b89f37c78aebc411d51e43ee5")
    try await offline.takeover(session, admission: .now() + 120) { path, body, _ in
        if path.hasSuffix("/takeover") { let saved = try delivery.load(); #expect(saved?.phase == "pending") }
        return try await peer.post(path, body, prepared: registered.prepared)
    }
    #expect(await peer.released)
    try await offline.release(session)
    #expect(await Array(peer.issued.suffix(3)) == ["stop", "status", "stop"])
    #expect(throws: BotaSDKError.self) { try session.call("close") }
}

@Test func offlineDeliveryCannotHaveTwoWritersAcrossClientInstances() async throws {
    let owner = LocalWiFiHandover(scope: UUID().uuidString, isCurrent: { true }, grant: { _ in Data() },
                                  request: { _, _, _, _, _ in Data() })
    let first = LocalWiFiDelivery(handover: owner, root: FileManager.default.temporaryDirectory, mapper: try CoreModelMapper())
    let second = LocalWiFiDelivery(handover: owner, root: first.root, mapper: try CoreModelMapper())
    let result = try await first.exclusive {
        await #expect(throws: BotaSDKError.self) { try await second.exclusive { "unexpected" } }
        return "complete"
    }
    #expect(result == "complete")
    #expect(try await second.exclusive { "released" } == "released")
}

/// Public fixtures test host-visible identity. Firmware still verifies the signed documents.
private func localReceiptPair(marked: Bool) throws -> (Data, Data) {
    let cases = try #require(vector("vectors/encrypted-upload-v2.json")["cases"] as? [[String: Any]])
    func document(_ name: String) throws -> Data {
        let hex = try #require(cases.first(where: { $0["name"] as? String == name })?["inputHex"] as? String)
        return Data(stride(from: 0, to: hex.count, by: 2).map { UInt8(hex.dropFirst($0).prefix(2), radix: 16)! })
    }
    var auth = try document("authorization-production")
    var receipt = try document("completion-receipt")
    auth[16] = 8 // Synthetic local-only authorization for the fixture identity.
    if marked {
        func marker(_ kind: UInt8, _ length: Int) -> Data {
            var bytes = Data(repeating: 7, count: length)
            bytes.replaceSubrange(0..<16, with: Array("BOTAMRK1".utf8) + [1, 0, kind, 16, UInt8(length & 255), 1, 0, 0])
            return bytes
        }
        auth.append(Data(repeating: 6, count: 176))
        auth.append(marker(3, 280))
        receipt.append(marker(2, 296))
    }
    return (auth, receipt)
}

@Test func markedLocalRejectsForeignReceiptBeforeAcceptingItsDigest() async throws {
    let (auth, receipt) = try localReceiptPair(marked: true)
    let device = secureDevice(), probe = TransitionProbe()
    let link = try await VerifiedDeviceLink(runtime: probe.runtime(device: device), device: device, mapper: CoreModelMapper())
    let transfer = LocalWiFiTransfer(capability: Data(), binding: 1, link: link, grant: { _ in Data() },
                                     markerCapability: Data([1]), markerContext: Data(repeating: 7, count: 32))
    func accept(_ bytes: Data) async throws -> Data {
        let registry = EncryptedUploadV2MaterialRegistry()
        var provider = EncryptedUploadV2MaterialProvider(authorization: auth, stagingRequest: { _ in throw CancellationError() },
            submitManifest: { _ in }, finalize: { _ in }, completionReceipt: { _ in bytes }, cancel: {},
            submitMarkers: { _, _ in })
        provider.localWiFi = transfer
        try await registry.register(id: "marked", provider: provider)
        let lease = try await registry.preparedMaterial(id: "marked").lease
        let evidence = EncryptedUploadV2TransferEvidence(ciphertextLength: 330, ciphertextSHA256: Data(auth[312..<344]),
            manifestLength: 580, manifestSHA256: Data(count: 32), blockCount: 1)
        return try await registry.finalizeAndReceiveReceipt(id: "marked", lease: lease, evidence: evidence).receiptSHA256
    }
    for offset in [48, 64, 144, 336 + 32] {
        var changed = receipt
        changed[offset] ^= 1
        let stale = changed
        await #expect(throws: BotaSDKError.self) { try await accept(stale) }
    }
    #expect(try await accept(receipt) == Data(SHA256.hash(data: receipt.prefix(336))))
    #expect(await probe.writes.isEmpty)
}

@Test func offlineReceiptChecksOwnerWithoutChangingOrdinaryLocalProfiles() async throws {
    let (auth, receipt) = try localReceiptPair(marked: false)
    let device = secureDevice(), probe = TransitionProbe()
    let link = try await VerifiedDeviceLink(runtime: probe.runtime(device: device), device: device, mapper: CoreModelMapper())
    var local = LocalWiFiTransfer(capability: Data(), binding: 1, link: link, grant: { _ in Data() })
    var stale = receipt
    stale[16] ^= 1
    try local.validateReceipt(stale, authorization: auth)
    local.handoverCapability = Data([1])
    try local.validateReceipt(receipt, authorization: auth)
    #expect(throws: BotaSDKError.self) { try local.validateReceipt(stale, authorization: auth) }
    #expect(await probe.writes.isEmpty)
}
