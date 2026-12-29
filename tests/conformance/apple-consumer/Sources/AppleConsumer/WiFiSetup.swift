import BotaAppSDK
import Foundation

/// Use the backend in bota-dev/examples/end-to-end/device-binding. The app authenticates each
/// request, keeps the Bota API key on the server, and owns the sign-in and binding lifecycle.
/// Return JSON bodies even for HTTP errors so the SDK can distinguish a changed binding
/// from a transient network failure. Reject redirects and throw for transport errors.
struct WiFiSetup {
    let session: WiFiSetupSession

    /// Create one session per verified Bluetooth connection. Capture the signed-in user,
    /// project, device and binding in isCurrent. Call close() when any of them changes.
    init(client: BotaDeviceClient, device: ConnectedDevice, deviceID: String, bindingGeneration: Int64,
         post: @escaping @Sendable (String, Data) async throws -> Data,
         isCurrent: @escaping @Sendable () -> Bool) async throws {
        session = try await client.wifi.setupSession(device, deviceID: deviceID, bindingGeneration: bindingGeneration,
                                                     post: post, isCurrent: isCurrent)
    }

    /// Forward the full confirmation after pairing. On a new connection to an existing
    /// binding use onReconnect instead. A failure here leaves the binding intact.
    func connected(confirmation: Data?) async throws {
        if let confirmation {
            try await session.onBound(confirmation)
        } else {
            try await session.onReconnect()
        }
    }

    /// If your app also sends scoped heartbeats, forward the reply to the same session.
    func receivedHeartbeat(_ response: Data) async throws { try await session.handleHeartbeat(response) }

    func scan() async throws -> [WiFiScanNetwork] { try await session.scan().networks }
    func connect(ssid: String, password: String) async throws -> WiFiConfigResult {
        try await session.connect(ssid: ssid, password: password)
    }
    func connectSaved(ssid: String) async throws -> WiFiConfigResult { try await session.connectSaved(ssid: ssid) }
    func listSaved() async throws -> SavedWiFiList {
        guard try await session.savedCapabilities().list else { throw URLError(.unsupportedURL) }
        return try await session.listSaved()
    }

    /// Invoke only after confirmation of the exact entry and discard the snapshot afterward.
    func forget(_ entry: SavedWiFiNetwork, from snapshot: SavedWiFiList) async throws -> WiFiConfigResult {
        guard snapshot.networks.contains(entry), entry.source == "personal", entry.canForget else {
            throw URLError(.userAuthenticationRequired)
        }
        return try await session.forget(snapshotID: snapshot.snapshotID, reference: entry.reference, ssid: entry.ssid)
    }

    func disconnectWiFi() async throws -> WiFiConfigResult { try await session.disconnect() }
    // A successful command receipt and actual network association are separate observations.
    func status() async throws -> WiFiStatusInfo { try await session.status() }
    func close() { session.close() }
}
