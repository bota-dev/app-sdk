#if !BOTA_LOCAL_WIFI_STANDALONE
import BotaAppSDK
#endif
import Foundation
import Network
#if canImport(UIKit)
import UIKit
#endif

private enum LocalWiFiReadError: Error { case interrupted }

@MainActor protocol LocalWiFiAssociation: AnyObject {
    func join(ssid: String, password: String) async throws
    func close() throws
}
#if os(iOS)
extension LocalWiFiHotspot: LocalWiFiAssociation {}
#endif

@objc(BotaLocalWifiTransportBridge)
public final class BotaLocalWifiTransportBridge: NSObject, @unchecked Sendable {
    @MainActor private final class Entry {
        let id = UUID().uuidString
        let association: any LocalWiFiAssociation
        var retiring = false
        var joining: Task<Void, any Error>?
        var didJoin = false
        var handover = false
        var suspended = false
        var opened = false
        var readerRetiring = false
        var deadline = DispatchTime.now()
        var http: LocalWiFiHTTP?
        var active: Task<String?, any Error>?
        var closing: Task<Void, any Error>?
        init(_ association: any LocalWiFiAssociation) { self.association = association }
    }
    @MainActor private var current: Entry?
    @MainActor private var destroyed = false
    @MainActor private var observer: (any NSObjectProtocol)?
    private let isForeground: @MainActor @Sendable () -> Bool
    private let makeAssociation: @MainActor @Sendable () throws -> any LocalWiFiAssociation
    private typealias Completion = @Sendable (String?, NSError?) -> Void

    public override init() {
        isForeground = {
            #if canImport(UIKit)
            return UIApplication.shared.applicationState == .active
            #else
            return false
            #endif
        }
        makeAssociation = {
            #if os(iOS)
            return LocalWiFiHotspot()
            #else
            throw LocalWiFiTransportError.unavailable
            #endif
        }
        super.init()
    }
    // Injectable OS association for lifecycle tests; production uses the initializer above.
    init(isForeground: @escaping @MainActor @Sendable () -> Bool,
         makeAssociation: @escaping @MainActor @Sendable () throws -> any LocalWiFiAssociation) {
        self.isForeground = isForeground; self.makeAssociation = makeAssociation
        super.init()
    }
    @MainActor private func foreground() throws {
        guard !destroyed, isForeground() else { throw LocalWiFiTransportError.unavailable }
        #if canImport(UIKit)
        if observer == nil {
            observer = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification,
                object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    guard let owner = self.current, owner.handover, !owner.retiring else {
                        self.retireCurrent()
                        return
                    }
                    owner.suspended = true
                    owner.active?.cancel()
                }
            }
        }
        #endif
    }
    @MainActor private func readerEntry(_ id: String) async throws -> Entry {
        let owner = try entry(id)
        while owner.handover && !owner.retiring && !owner.readerRetiring && !destroyed && !isForeground() {
            guard DispatchTime.now() < owner.deadline else { throw LocalWiFiTransportError.timeout }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        try foreground()
        guard current === owner, !owner.retiring, !owner.readerRetiring else { throw LocalWiFiTransportError.closed }
        if owner.suspended {
            owner.suspended = false
            throw LocalWiFiReadError.interrupted
        }
        return owner
    }
    @MainActor private func entry(_ id: String) throws -> Entry {
        guard let current, current.id == id else { throw LocalWiFiTransportError.closed }
        return current
    }
    @MainActor private func input(_ json: String) throws -> [String: Any] {
        guard json.utf8.count <= 4096,
              let value = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else {
            throw LocalWiFiTransportError.invalidInput
        }
        return value
    }
    private func dispatch(_ completion: @escaping Completion,
        _ action: @escaping @MainActor @Sendable () async throws -> String?) {
        Task { @MainActor in
            do { completion(try await action(), nil) }
            catch {
                let code: Int
                switch error {
                case LocalWiFiTransportError.invalidCertificate, NWError.tls(_): code = 2
                case NWError.posix(.ENETRESET), NWError.posix(.EHOSTUNREACH), NWError.posix(.ENETUNREACH): code = 4
                case LocalWiFiReadError.interrupted, NWError.posix(.ECONNRESET),
                     NWError.posix(.ECONNABORTED), NWError.posix(.ETIMEDOUT): code = 3
                default: code = 1
                }
                completion(nil, NSError(domain: "BotaLocalWiFi", code: code,
                    userInfo: [NSLocalizedDescriptionKey: "Local WiFi operation failed"]))
            }
        }
    }
    @objc(preflight:)
    public func preflight(_ completion: @escaping @Sendable (String?, NSError?) -> Void) {
        dispatch(completion) {
            try self.foreground()
            guard self.current == nil else { throw LocalWiFiTransportError.busy }
            return nil
        }
    }
    @objc(createLease:)
    public func createLease(_ completion: @escaping @Sendable (String?, NSError?) -> Void) {
        dispatch(completion) {
            try self.foreground()
            guard self.current == nil else { throw LocalWiFiTransportError.busy }
            let value = Entry(try self.makeAssociation()); self.current = value; return value.id
        }
    }
    @objc(join:inputJSON:completion:)
    public func join(_ id: String, inputJSON: String, completion: @escaping @Sendable (String?, NSError?) -> Void) {
        dispatch(completion) {
            try self.foreground()
            let owner = try self.entry(id), data = try self.input(inputJSON)
            guard !owner.retiring, owner.joining == nil, !owner.didJoin,
                  let ssid = data["ssid"] as? String, let password = data["password"] as? String,
                  let remaining = data["remainingMs"] as? Double,
                  remaining.isFinite, remaining > 0, remaining <= 4_294_967_295_000 else {
                throw LocalWiFiTransportError.invalidInput
            }
            owner.deadline = .now() + .nanoseconds(Int(remaining * 1_000_000))
            let task = Task { @MainActor in try await owner.association.join(ssid: ssid, password: password) }
            owner.joining = task
            defer { owner.joining = nil }
            try await task.value
            try self.foreground()
            guard !owner.retiring, DispatchTime.now() < owner.deadline else { throw LocalWiFiTransportError.closed }
            owner.didJoin = true
            return nil
        }
    }
    @objc(commitHandover:remainingMs:completion:)
    public func commitHandover(_ id: String, remainingMs: Double, completion: @escaping @Sendable (String?, NSError?) -> Void) {
        dispatch(completion) {
            try self.foreground()
            let owner = try self.entry(id)
            guard !owner.retiring, !owner.readerRetiring, !owner.handover, owner.didJoin, !owner.opened,
                  owner.active == nil, DispatchTime.now() < owner.deadline,
                  remainingMs.isFinite, remainingMs > 0, remainingMs <= 7_200_000 else { throw LocalWiFiTransportError.closed }
            owner.handover = true
            owner.deadline = .now() + .nanoseconds(Int(remainingMs * 1_000_000))
            return nil
        }
    }
    @objc(post:inputJSON:completion:)
    public func post(_ id: String, inputJSON: String, completion: @escaping @Sendable (String?, NSError?) -> Void) {
        dispatch(completion) {
            try self.foreground()
            let owner = try self.entry(id), data = try self.input(inputJSON)
            guard !owner.retiring, !owner.readerRetiring, owner.didJoin, !owner.opened, owner.http == nil, owner.active == nil,
                  let ipv4 = data["ipv4"] as? String, let port = data["port"] as? Int, let portValue = UInt16(exactly: port),
                  let timeout = data["timeoutMs"] as? Double, timeout.isFinite, timeout > 0, timeout <= 10_000,
                  let hex = data["spkiHex"] as? String, hex.count == 64,
                  hex.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
                  let path = data["path"] as? String, let encoded = data["body"] as? String, let body = Data(base64Encoded: encoded)
            else { throw LocalWiFiTransportError.invalidInput }
            let chars = Array(hex)
            let pin = Data(stride(from: 0, to: chars.count, by: 2).map { UInt8(String(chars[$0...($0 + 1)]), radix: 16)! })
            let deadline = min(owner.deadline, .now() + .nanoseconds(Int(timeout * 1_000_000)))
            let http = try LocalWiFiHTTP(ipv4: ipv4, port: portValue, spkiSHA256: pin, deadline: deadline)
            owner.http = http
            let task = Task<String?, any Error> {
                let (response, payload) = try await http.post(path: path, body: body)
                let bytes = try JSONSerialization.data(withJSONObject: ["status": response.status,
                    "contentType": response.headers["content-type"] ?? "", "body": payload.base64EncodedString()])
                return String(decoding: bytes, as: UTF8.self)
            }
            owner.active = task
            let result = await task.result
            await http.close()
            owner.http = nil
            owner.active = nil
            guard !owner.retiring, !owner.readerRetiring else { throw LocalWiFiTransportError.closed }
            return try result.get()
        }
    }
    @objc(open:inputJSON:completion:)
    public func open(_ id: String, inputJSON: String, completion: @escaping @Sendable (String?, NSError?) -> Void) {
        dispatch(completion) {
            let owner = try await self.readerEntry(id), data = try self.input(inputJSON)
            guard !owner.retiring, !owner.readerRetiring, owner.didJoin, !owner.opened, owner.active == nil,
                  let ipv4 = data["ipv4"] as? String, let port = data["port"] as? Int, let portValue = UInt16(exactly: port),
                  let hex = data["spkiHex"] as? String, hex.count == 64,
                  hex.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
                  let bearer = data["bearer"] as? String, let path = data["path"] as? String,
                  let offset = data["offset"] as? String, let etag = data["etag"] as? String else {
                throw LocalWiFiTransportError.invalidInput
            }
            let chars = Array(hex)
            let pin = Data(stride(from: 0, to: chars.count, by: 2).map { UInt8(String(chars[$0...($0 + 1)]), radix: 16)! })
            let http = try LocalWiFiHTTP(ipv4: ipv4, port: portValue, spkiSHA256: pin, deadline: owner.deadline)
            owner.http = http; owner.opened = true
            let task = Task<String?, any Error> {
                let response = try await http.open(path: path, offset: offset, etag: etag, bearer: bearer)
                let bytes = try JSONSerialization.data(withJSONObject: ["status": response.status, "headers": response.headers])
                guard bytes.count <= 32_768 else { throw LocalWiFiTransportError.invalidResponse }
                return String(decoding: bytes, as: UTF8.self)
            }
            owner.active = task
            defer { owner.active = nil }
            let result = await task.result
            guard !owner.retiring, !owner.readerRetiring else { throw LocalWiFiTransportError.closed }
            if owner.suspended { _ = try await self.readerEntry(id) }
            return try result.get()
        }
    }
    @objc(read:maximumLength:completion:)
    public func read(_ id: String, maximumLength: Double, completion: @escaping @Sendable (String?, NSError?) -> Void) {
        dispatch(completion) {
            let owner = try await self.readerEntry(id)
            guard !owner.retiring, !owner.readerRetiring, owner.active == nil, let http = owner.http,
                  maximumLength.isFinite, (1...65_536).contains(maximumLength), maximumLength.rounded(.down) == maximumLength else {
                throw LocalWiFiTransportError.invalidInput
            }
            let task = Task<String?, any Error> { try await http.read(maximumLength: Int(maximumLength))?.base64EncodedString() }
            owner.active = task
            defer { owner.active = nil }
            let result = await task.result
            guard !owner.retiring, !owner.readerRetiring else { throw LocalWiFiTransportError.closed }
            if owner.suspended { _ = try await self.readerEntry(id) }
            return try result.get()
        }
    }
    @MainActor private func closeReader(_ owner: Entry) async {
        owner.readerRetiring = true
        let active = owner.active
        active?.cancel()
        await owner.http?.close()
        _ = await active?.result
        owner.http = nil
        if owner.handover && !owner.retiring { owner.opened = false; owner.readerRetiring = false }
    }
    @objc(closeReader:completion:)
    public func closeReader(_ id: String, completion: @escaping @Sendable (String?, NSError?) -> Void) {
        dispatch(completion) {
            if let owner = self.current, owner.id == id { await self.closeReader(owner) }
            return nil
        }
    }
    @MainActor private func close(_ owner: Entry) async throws {
        owner.retiring = true
        if let closing = owner.closing { try await closing.value; return }
        let closing = Task { @MainActor in
            owner.joining?.cancel()
            await self.closeReader(owner)
            _ = await owner.joining?.result
            try owner.association.close()
        }
        owner.closing = closing
        do {
            try await closing.value
            if self.current === owner { self.current = nil }
        } catch { owner.closing = nil; throw error }
    }
    @objc(closeLease:completion:)
    public func closeLease(_ id: String, completion: @escaping @Sendable (String?, NSError?) -> Void) {
        dispatch(completion) {
            if let owner = self.current, owner.id == id { try await self.close(owner) }
            return nil
        }
    }
    @MainActor private func retireCurrent() {
        guard let owner = current else { return }
        owner.retiring = true
        Task { @MainActor in
            do { try await close(owner) } catch { /* Keep the handle for explicit cleanup retry. */ }
        }
    }
    @objc public func invalidate() {
        Task { @MainActor in
            destroyed = true
            if let observer { NotificationCenter.default.removeObserver(observer); self.observer = nil }
            retireCurrent()
        }
    }
}
