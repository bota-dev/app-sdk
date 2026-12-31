import CryptoKit
import Foundation

// Simulated RC1 board with synthetic identity and credentials.
enum LocalBoardChecks {
    static func run(directory: String) async throws {
        let fixtures = URL(fileURLWithPath: directory, isDirectory: true)
        let root = try Data(contentsOf: fixtures.appendingPathComponent("root.der"))
        let profiles = [("pin", "PIN-C-US"), ("note", "NOTE")]
        for (name, sku, action) in profiles.flatMap({ name, sku in
            [UInt8(1), 2].map { (name, sku, $0) }
        }) {
            let board = LocalBoard(
                ble: .rc1,
                sku: sku, root: root, deniedKeys: [], commands: [2, 3, 4, 5, 6, 7, 17, 18, 19, 48, 112],
                trustedTime: { 1_800_000_000 }
            )
            let leaf = try Data(contentsOf: fixtures.appendingPathComponent(name + ".der"))
            let peer = try BoardPeer(leaf: leaf)
            let keychain = TestSlotKeychain()
            let id = UUID().uuidString
            let home = fixtures.appendingPathComponent("\(name)-\(action)-owner")
            let other = fixtures.appendingPathComponent("\(name)-\(action)-other")
            func record() throws -> Data {
                let slot = hash(transcript("store")).base64EncodedString()
                    .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").dropLast()
                let slots = try LocalSecureSlots(root: home, backend: keychain)
                guard let bytes = try slots.read("local." + slot) else { throw BoardFailure.recovery }
                return bytes
            }
            func perform(_ install: URL, _ request: LocalRequest, on device: BoardPeer? = nil) async throws -> LocalSnapshot {
                let radio = device ?? peer
                let slots = try LocalSecureSlots(root: install, backend: keychain)
                let link = LocalBLELink(peripheralID: id, profile: board.ble, driver: radio)
                let worker = LocalWorker(link: link, slots: slots, prompt: { try await radio.confirm($0) })
                return try await worker.perform(board: board, request: request)
            }
            // A protected device exposes only its public chain. Never open
            // a credential store or prompt the user during this inspection.
            await peer.setProtection(true)
            let diagnosticLink = LocalBLELink(peripheralID: id, profile: board.ble, driver: peer)
            let inspector = LocalWorker(link: diagnosticLink, slots: nil, prompt: { _ in throw BoardFailure.bind })
            let report = try await inspector.perform(board: board, request: .inspectProtection(expectedSerial: nil))
            guard report.serial == testSerial, report.protection == .inconsistent, report.entries.isEmpty,
                  await peer.commands == [2] else { throw BoardFailure.protocolError }
            await peer.setProtection(false)
            let reconnect = LocalRequest.reconnect(serial: testSerial)
            do {
                _ = try await perform(home, .bind(expectedSerial: testSerial))
                throw BoardFailure.lostReply
            } catch LocalHostError.rejected {}
            guard await peer.commands == [2, 3, 4, 5, 6], await peer.occupied, try record()[1] == 0 else {
                throw BoardFailure.bind
            }
            do {
                _ = try await perform(other, reconnect)
                throw BoardFailure.foreign
            } catch LocalHostError.rejected {}
            guard await peer.commands == [2] else { throw BoardFailure.foreign }
            var authenticated: Data?
            for _ in 0..<2 {
                let result = try await perform(home, reconnect)
                authenticated = result.binding
                guard result.serial == testSerial, await peer.commands == [2, 17, 18, 19], try record()[1] == 1 else {
                    throw BoardFailure.recovery
                }
            }
            print("PASS: \(sku) issuer, protected diagnostics, lost confirmation, foreign store refusal and authenticated reconnect")

            guard let binding = authenticated, binding == (try record())[34..<50] else { throw BoardFailure.bind }
            var stale = binding
            stale[0] ^= 1
            let ops = LocalRetirementCommands(submit: 0x54, query: 0x55, capability: 0x10)
            let submit: LocalRequest = action == 2 ? .confirmedReset(serial: testSerial, binding: binding, commands: ops)
                : .confirmedRevoke(serial: testSerial, binding: binding, commands: ops)
            let originalAction: LocalRetirementAction = action == 2 ? .reset : .revoke
            let recover = LocalRequest.recoverRetirement(serial: testSerial, binding: binding,
                                                          action: originalAction, commands: ops)
            func reject(_ request: LocalRequest, _ expected: [UInt8]) async throws {
                do {
                    _ = try await perform(home, request)
                    throw BoardFailure.recovery
                } catch LocalHostError.rejected {}
                guard await peer.commands == expected else { throw BoardFailure.recovery }
            }
            let markerOnly = LocalRetirementCommands(submit: 0x54, query: 0x55, capability: 0x04)
            do {
                _ = try await perform(home, .confirmedReset(serial: testSerial, binding: binding, commands: markerOnly))
                throw BoardFailure.recovery
            } catch LocalHostError.invalidProfile {}
            guard await peer.submissions == 0 else { throw BoardFailure.recovery }
            // Discovery advertises 0x0013 throughout. Only protected state counts.
            for mask: UInt8 in [3, 7, 0x13] {
                await peer.setFeatures(mask)
                let snapshot = try await perform(home, reconnect)
                guard snapshot.canOfferReset(using: ops) == (mask == 0x13),
                      !snapshot.canOfferReset(using: nil),
                      !snapshot.canOfferReset(using: markerOnly),
                      !report.canOfferReset(using: ops) else { throw BoardFailure.recovery }
            }
            let original = try record()
            await peer.setFeatures(3)
            try await reject(submit, [2, 17, 18, 19, 19])
            guard try record() == original, await peer.submissions == 0 else { throw BoardFailure.recovery }
            await peer.setFeatures(0x13)
            try await reject(.confirmedReset(serial: testSerial, binding: stale, commands: ops), [2])
            guard try record() == original, await peer.submissions == 0 else { throw BoardFailure.recovery }
            try await reject(submit, [2, 17, 18, 19, 19, 0x54])
            let pending = try record()
            guard original.count == 82, pending.count == 98, pending[1] == action + 1,
                  pending[2..<82] == original[2..<82] else { throw BoardFailure.recovery }
            // The same factory identity may advertise "clean" after a reboot.
            // Even this must not retire an unresolved owner or bypass revoke-only.
            let rebooted = try BoardPeer(leaf: leaf)
            func attemptClaim() async throws {
                do {
                    _ = try await perform(home, .bind(expectedSerial: testSerial), on: rebooted)
                    throw BoardFailure.bind
                } catch LocalHostError.rejected {} // This peer drops all bind-confirm replies.
            }
            try await attemptClaim()
            guard await rebooted.commands == [2], try record() == pending else { throw BoardFailure.recovery }
            // Stale discovery still claims ownership. The journal must block
            // both normal use and another destructive submission before auth.
            try await reject(.list(serial: testSerial), [2])
            try await reject(submit, [2])
            try await reject(.recoverRetirement(serial: testSerial, binding: stale,
                                                action: originalAction, commands: ops), [2])
            try await reject(.recoverRetirement(serial: testSerial, binding: binding,
                                                action: action == 2 ? .revoke : .reset, commands: ops), [2])
            guard try record() == pending else { throw BoardFailure.recovery }
            try await reject(recover, [2, 0x55]) // Correct signer but stale challenge.
            guard try record() == pending else { throw BoardFailure.recovery }
            for _ in 0..<2 {
                let result = try await perform(home, recover)
                guard !result.canOfferReset(using: ops) else { throw BoardFailure.recovery }
                switch (action, result.retirement) {
                case (1, .protected), (2, .erased): break
                default: throw BoardFailure.recovery
                }
                let terminal = try record()
                guard result.serial == testSerial, await peer.commands == [2, 0x55],
                      terminal.count == 98, terminal[1] == action + 3,
                      terminal[2..<50] == original[2..<50],
                      terminal[50..<82] == hash(original[50..<82]),
                      terminal.suffix(16) == pending.suffix(16) else { throw BoardFailure.recovery }
            }
            try await reject(reconnect, [2])
            try await reject(.list(serial: testSerial), [2])
            guard await peer.submissions == 1 else { throw BoardFailure.recovery }
            let retired = try record()
            try await attemptClaim()
            if action == 1 {
                guard await rebooted.commands == [2], try record() == retired else { throw BoardFailure.recovery }
            } else {
                guard await rebooted.commands == [2, 3, 4, 5, 6], await rebooted.occupied else {
                    throw BoardFailure.bind
                }
                let pendingBinding = try record()
                do {
                    _ = try await perform(home, submit, on: rebooted)
                    throw BoardFailure.recovery
                } catch LocalHostError.rejected {}
                guard await rebooted.commands == [2], try record() == pendingBinding else { throw BoardFailure.recovery }
                _ = try await perform(home, reconnect, on: rebooted)
                let fresh = try record()
                guard fresh.count == 82, fresh[1] == 1, fresh[2..<34] == original[2..<34],
                      fresh[34..<50] != original[34..<50], fresh[50..<82] != original[50..<82]
                else { throw BoardFailure.recovery }
                // A stale confirmation must never target the newly bound owner.
                do {
                    _ = try await perform(home, submit, on: rebooted)
                    throw BoardFailure.recovery
                } catch LocalHostError.rejected {}
                guard await rebooted.commands == [2], await rebooted.submissions == 0,
                      try record() == fresh else { throw BoardFailure.recovery }
                do {
                    _ = try await perform(home, recover, on: rebooted)
                    throw BoardFailure.recovery
                } catch LocalHostError.rejected {}
                guard await rebooted.commands == [2], try record() == fresh else { throw BoardFailure.recovery }
                print("PASS: \(sku) new simulated four-press confirmation and new binding after verified reset")
            }
            print("PASS: \(sku) retirement action \(action), lost reply, challenge check and signed recovery")
        }
    }
}

private let testSerial = "TEST000001"
private enum BoardFailure: Error { case bind, lostReply, foreign, recovery, protocolError }

// Independently construct both transcripts from the actual Swift/Rust requests.
private actor BoardPeer: LocalBLEDriver {
    private let leaf: Data
    private let signing: P256.Signing.PrivateKey
    private let agreement = P256.KeyAgreement.PrivateKey()
    private var key = SymmetricKey(size: .bits256)
    private let binding = random16()
    private var connection: String?
    private var discovery = ""
    private var stream = AsyncThrowingStream<Data, Error>.makeStream()
    private var challenge = Data()
    private var commitment = Data()
    private var digest = Data()
    private var offer = Data()
    private var pressed = false
    private var sequence: UInt8 = 0
    private var journal: (action: UInt8, commitment: Data)?
    private var lastChallenge = Data()
    private var replay = true
    private(set) var submissions = 0
    private var protectedState = false
    private var features: UInt8 = 0x13
    func setFeatures(_ value: UInt8) { features = value }
    func setProtection(_ value: Bool) { protectedState = value }
    private(set) var occupied = false
    private(set) var commands: [UInt8] = []

    init(leaf: Data) throws {
        self.leaf = leaf
        // Same synthetic key as tools/test-factory-cert.mjs.
        signing = try P256.Signing.PrivateKey(rawRepresentation: hash(Data("workflow test only factory".utf8)))
    }

    func confirm(_ presses: [Bool]) throws {
        guard !pressed, digest.count == 32,
              presses == (0..<4).map({ digest[0] & (128 >> $0) != 0 }) else { throw BoardFailure.bind }
        pressed = true
    }

    private func proof(_ reveal: Data) throws -> Data {
        guard reveal.count == 80, hash(reveal) == commitment else { throw BoardFailure.bind }
        let message = transcript("bind") + hash(leaf) + reveal + challenge
        digest = hash(message)
        let point = try P256.KeyAgreement.PublicKey(x963Representation: Data([4]) + reveal.suffix(64))
        let shared = try agreement.sharedSecretFromKeyAgreement(with: point)
        let wrap = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: digest,
            sharedInfo: Data("bota/local/offer/v1".utf8), outputByteCount: 32)
        offer = try ChaChaPoly.seal(binding + key.withUnsafeBytes { Data($0) },
                                   using: wrap, authenticating: digest).combined
        return try sign(message)
    }

    private func sign(_ message: Data) throws -> Data {
        // CryptoKit may choose either S. Request a fresh randomized signature
        // until it is unequivocally in the lower half of the P-256 order.
        for _ in 0..<64 {
            let signature = try signing.signature(for: message).rawRepresentation
            if signature[32] < 0x7f { return signature }
        }
        throw BoardFailure.bind
    }

    private func mac(_ label: String, _ tail: Data = Data()) -> Data {
        Data(HMAC<SHA256>.authenticationCode(for: Data(label.utf8) + digest + tail, using: key))
    }

    private func trafficKey(_ direction: String) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: key, salt: digest,
                               info: Data("bota/local/v1/\(direction)".utf8), outputByteCount: 32)
    }

    private func seal(_ op: UInt8, _ seq: UInt8, _ body: Data) throws -> Data {
        let header = Data([1, op, seq]) + Data(count: 7) + Data([UInt8(body.count), 0, 0, 0])
        var nonce = Data(count: 12)
        nonce[4] = seq
        let box = try ChaChaPoly.seal(body, using: trafficKey("d2c"),
            nonce: ChaChaPoly.Nonce(data: nonce), authenticating: digest + header)
        return header + box.ciphertext + box.tag
    }

    private func open(_ request: Data, op: UInt8, length: UInt8) throws -> Data {
        let header = Data([1, op, sequence]) + Data(count: 7) + Data([length, 0, 0, 0])
        guard request.prefix(14) == header, request.count == 30 + Int(length) else {
            throw BoardFailure.protocolError
        }
        var nonce = Data(count: 12)
        nonce[4] = sequence
        let box = try ChaChaPoly.SealedBox(combined: nonce + request.dropFirst(14))
        let body = try ChaChaPoly.open(box, using: trafficKey("c2d"), authenticating: digest + header)
        sequence += 1
        return body
    }

    private func reply(_ request: Data) throws -> Data? {
        let op = request[0] == 1 ? request[1] : request[0]
        commands.append(op)
        let body = Data(request.dropFirst())
        let ok = Data([op, 0])
        switch op {
        case 2: return ok + Data([1]) + le16(leaf.count) + leaf
        case 3 where !occupied && journal == nil && body.first == 1:
            commitment = Data(body.dropFirst())
            challenge = random16() + agreement.publicKey.x963Representation.dropFirst()
            return ok + challenge
        case 4: return try ok + proof(body)
        case 5 where pressed: return ok + offer
        case 6 where pressed && !occupied:
            guard body == binding + mac("bind-confirm", binding) else { throw BoardFailure.bind }
            occupied = true
            return nil // Device committed. Simulate losing the reply on disconnect.
        case 17 where occupied && body.prefix(16) == binding:
            let nonce = random16()
            digest = hash(transcript("auth") + body + nonce)
            return ok + nonce + mac("device")
        case 18 where body == mac("client"):
            sequence = 0
            return try seal(op, 0, Data([0, 2]) + binding)
        case 19:
            _ = try open(request, op: op, length: 0)
            return try seal(op, sequence, Data([0, 1, 2, 2, 0, features, 0]))
        case 0x54:
            submissions += 1
            guard occupied, sequence == 2, journal == nil else { throw BoardFailure.protocolError }
            let payload = try open(request, op: op, length: 49)
            let action = payload[0]
            guard (1...2).contains(action), payload[1..<17] == binding else { throw BoardFailure.protocolError }
            let operation = payload[17..<33]
            lastChallenge = Data(payload.suffix(16))
            let context = transcript("retirement") + hash(leaf) + binding + operation + Data([action])
            journal = (action, hash(context))
            occupied = false
            key = SymmetricKey(size: .bits256)
            return nil // Terminal on device. Lose the reply before the host can verify it.
        case 0x55:
            guard let journal, body.count == 48, body.prefix(32) == journal.commitment,
                  body.suffix(16) != lastChallenge else { throw BoardFailure.protocolError }
            let challenge = replay ? lastChallenge : Data(body.suffix(16))
            lastChallenge = Data(body.suffix(16))
            replay = false
            let outcome = journal.action
            let message = Data("bota/local/retirement-result/v1".utf8) + journal.commitment
                + Data([op, journal.action, outcome]) + challenge
            return try ok + Data([outcome]) + sign(message)
        default: throw BoardFailure.protocolError
        }
    }

    func connect(peripheralID: String) {
        connection = UUID().uuidString
        commands.removeAll()
        digest.removeAll()
        stream = AsyncThrowingStream<Data, Error>.makeStream()
    }
    func prepareForLocal() {}
    func connectionIdentity(peripheralID: String) -> String? { connection }
    func validateLocalProfile(_ profile: LocalBLEProfile, peripheralID: String) { discovery = profile.discovery }
    func retireLocal(peripheralID: String, identity: String?) { disconnect(peripheralID: peripheralID, ifCurrent: identity) }
    func connectedPeripherals(serviceUUIDs: [String]) -> [CentralAdvertisement] { [] }
    func startScan(allowDuplicates: Bool) throws -> AsyncThrowingStream<CentralAdvertisement, Error> {
        throw BoardFailure.protocolError
    }
    func stopScan() {}
    func discoverServices(peripheralID: String, serviceUUIDs: [String]) -> [String] { serviceUUIDs }
    func discoverCharacteristics(peripheralID: String, serviceUUIDs: [String]) {}
    func disconnect(peripheralID: String, ifCurrent transport: String?) {
        if let transport, transport != connection { return }
        connection = nil
        stream.continuation.finish()
    }
    func read(peripheralID: String, serviceUUID: String, characteristicUUID: String) throws -> Data {
        if protectedState {
            if characteristicUUID == discovery { return Data([1, 0, 3, 4, 3, 0]) }
            if characteristicUUID == ProtocolIdentifiers.CHAR_PAIRING_STATE { return Data([3]) }
        }
        // Deliberately simulate cached discovery after retirement.
        let state: UInt8 = occupied || journal != nil ? 2 : 0
        if characteristicUUID == discovery { return Data([1, state, state, 0, 0x13, 0]) }
        switch characteristicUUID {
        case ProtocolIdentifiers.CHAR_PAIRING_STATE: return Data([state])
        case ProtocolIdentifiers.CHAR_LINK_SECURITY: return Data([1, 1, 16, 0])
        case ProtocolIdentifiers.CHAR_SERIAL_NUMBER: return Data(testSerial.utf8)
        default: throw CentralDriverError.characteristicNotFound(characteristicUUID)
        }
    }
    func maximumWriteValueLength(peripheralID: String, withResponse: Bool) -> Int { 182 }
    func write(peripheralID: String, serviceUUID: String, characteristicUUID: String,
               data: Data, withResponse: Bool) throws {
        guard withResponse, data.count > 4, data.prefix(4) == le16(0) + le16(data.count - 4) else {
            throw BoardFailure.protocolError
        }
        guard let response = try reply(Data(data.dropFirst(4))) else {
            disconnect(peripheralID: peripheralID, ifCurrent: connection)
            return
        }
        for offset in stride(from: 0, to: response.count, by: 178) {
            let header = le16(offset) + le16(response.count)
            stream.continuation.yield(header + response.dropFirst(offset).prefix(178))
        }
    }
    func subscribe(peripheralID: String, serviceUUID: String, characteristicUUID: String, afterWrite: Data?) -> AsyncThrowingStream<Data, Error> {
        stream.stream
    }
    func unsubscribe(peripheralID: String, serviceUUID: String, characteristicUUID: String) {
        stream.continuation.finish()
    }
}

private func transcript(_ purpose: String) -> Data {
    Data("bota/local/\(purpose)/v1".utf8) + Data([UInt8(testSerial.utf8.count)]) + Data(testSerial.utf8)
}
private func le16(_ n: Int) -> Data { withUnsafeBytes(of: UInt16(n).littleEndian) { Data($0) } }
private func random16() -> Data { SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) } }
private func hash(_ data: Data) -> Data { Data(SHA256.hash(data: data)) }
