import BotaAppSDK
import SwiftUI

/// The macOS preview only contacts the authenticated example backend on this Mac.
/// Production apps supply their own HTTPS client, sign-in and account-change observer.
private final class LocalBackend: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var active = true
    private let token: String

    init(token: String) { self.token = token }

    func invalidate() { lock.withLock { active = false } }
    func isCurrent() -> Bool { lock.withLock { active } }

    struct Ownership: Decodable {
        let state: String
        let device_id: String
        let binding_generation: Int64
    }

    func lookup(_ serial: String) async throws -> Ownership {
        var query = URLComponents()
        query.queryItems = [URLQueryItem(name: "serial_number", value: serial)]
        let data = try await send("/api/devices?" + (query.percentEncodedQuery ?? ""), body: nil)
        let owner = try JSONDecoder().decode(Ownership.self, from: data)
        guard owner.state == "yours" else { throw URLError(.userAuthenticationRequired) }
        return owner
    }

    func post(_ path: String, _ json: Data) async throws -> Data { try await send(path, body: json) }

    private func send(_ path: String, body: Data?) async throws -> Data {
        guard isCurrent(), let url = URL(string: "http://127.0.0.1:8788" + path) else { throw CancellationError() }
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = body == nil ? "GET" : "POST"
        request.httpBody = body
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        let client = URLSession(configuration: configuration)
        defer { client.invalidateAndCancel() }
        let (bytes, response) = try await client.bytes(for: request, delegate: self)
        guard let http = response as? HTTPURLResponse, !(300...399).contains(http.statusCode)
        else { throw URLError(.badServerResponse) }
        var data = Data()
        for try await byte in bytes {
            guard data.count < 64 * 1024 else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        guard isCurrent() else { throw CancellationError() }
        if (200...299).contains(http.statusCode) { return data }
        // Preserve the authoritative refusal even if the proxy does not send an error document.
        if [401, 403, 404, 409].contains(http.statusCode) {
            invalidate()
            return Data(#"{"error":{"code":"stale_binding"}}"#.utf8)
        }
        throw URLError(.badServerResponse)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
final class WiFiPreview: ObservableObject {
    @Published var token = ""
    @Published var ssid = ""
    @Published var password = ""
    @Published var message = ""
    @Published var pending: SavedWiFiNetwork?
    @Published var saved: SavedWiFiList?
    @Published var session: WiFiSetupSession?
    private var backend: LocalBackend?

    func close() {
        backend?.invalidate()
        session?.close()
        backend = nil
        session = nil
        pending = nil
        saved = nil
        token = ""
        ssid = ""
        password = ""
        message = ""
    }

    func open(_ device: ConnectedDevice, client: BotaDeviceClient) async {
        let proxy = LocalBackend(token: token)
        token = ""
        backend = proxy
        do {
            let owner = try await proxy.lookup(device.serialNumber)
            let current = try await client.wifi.setupSession(
                device, deviceID: owner.device_id, bindingGeneration: owner.binding_generation,
                post: proxy.post, isCurrent: proxy.isCurrent
            )
            guard backend === proxy else { current.close(); return }
            session = current
            let country = try await current.onReconnect()
            guard session === current else { return }
            message = "Device applied \(country.countryAlpha2), revision \(country.countryRevision)."
        } catch {
            guard backend === proxy else { return }
            message = session == nil
                ? "Check the local backend, app token and existing pairing."
                : "Country synchronization pending. Joining will request a fresh country."
        }
    }

    func perform(_ action: @MainActor (WiFiSetupSession) async throws -> String) async {
        guard let current = session else { return }
        pending = nil
        saved = nil
        do {
            let summary = try await action(current)
            if session === current { message = summary }
        } catch {
            guard session === current else { return }
            message = "Wi-Fi operation failed. Verify the pairing and read status before retrying."
        }
    }
}

struct WiFiPreviewPanel: View {
    @ObservedObject var preview: WiFiPreview
    @ObservedObject var model: ConnectModel
    let client: BotaDeviceClient
    let device: ConnectedDevice

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Device Wi-Fi · Local SDK preview").font(.headline)
            if preview.session == nil {
                Text("Use the device-binding backend on this Mac with an existing pairing.")
                SecureField("App access token", text: $preview.token)
                Button("Open Wi-Fi setup") {
                    model.run { await preview.open(device, client: client) }
                }.disabled(preview.token.isEmpty)
            } else {
                HStack {
                    Button("Scan Wi-Fi") {
                        run { session in
                            let result = try await session.scan()
                            return result.networks.isEmpty ? "No networks found." : result.networks.map(\.ssid).joined(separator: ", ")
                        }
                    }
                    Button("Read Wi-Fi status") {
                        run { session in
                            let status = try await session.status()
                            return "Wi-Fi: \(status.status) \(status.ssid ?? "")"
                        }
                    }
                }
                Button("List saved networks") {
                    run { session in
                        guard try await session.savedCapabilities().list else { return "Saved networks unavailable." }
                        let snapshot = try await session.listSaved()
                        if preview.session === session { preview.saved = snapshot }
                        return "Saved networks: \(snapshot.networks.count)"
                    }
                }
                if let snapshot = preview.saved {
                    ForEach(snapshot.networks, id: \.reference) { entry in
                        HStack {
                            Text(entry.ssid)
                            Text(entry.source).foregroundStyle(.secondary)
                            if entry.source == "personal", entry.canForget {
                                Button("Forget…") { preview.pending = entry }
                            }
                        }
                    }
                    .confirmationDialog("Forget this saved Wi-Fi network?",
                        isPresented: Binding(get: { preview.pending != nil }, set: { if !$0 { preview.pending = nil } }),
                        presenting: preview.pending) { entry in
                        Button("Forget \(entry.ssid)", role: .destructive) {
                            run { session in
                                try await result(session.forget(snapshotID: snapshot.snapshotID,
                                                                reference: entry.reference, ssid: entry.ssid))
                            }
                        }
                    }
                }
                TextField("Exact network name", text: $preview.ssid)
                SecureField("Network password, blank for open Wi-Fi", text: $preview.password)
                HStack {
                    Button("Join Wi-Fi") {
                        run { session in
                            let password = preview.password
                            preview.password = ""
                            return try await result(session.connect(ssid: preview.ssid, password: password))
                        }
                    }
                    Button("Join saved") {
                        preview.password = ""
                        run { try await result($0.connectSaved(ssid: preview.ssid)) }
                    }
                }.disabled(preview.ssid.isEmpty)
                HStack {
                    Button("Disconnect Wi-Fi") { run { try await result($0.disconnect()) } }
                    Button("Close setup") { preview.close() }
                }
            }
            Text(preview.message).textSelection(.enabled)
        }.disabled(model.busy || !model.ready)
    }

    private func run(_ action: @escaping @MainActor (WiFiSetupSession) async throws -> String) {
        model.run { await preview.perform(action) }
    }

    private func result(_ response: WiFiConfigResult) -> String {
        response == .success ? "Command accepted. Read Wi-Fi status to verify." : "Device refused the Wi-Fi command."
    }
}
