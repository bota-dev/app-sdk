package dev.bota.sdk.examples

import dev.bota.sdk.BotaDeviceClient
import dev.bota.sdk.model.ConnectedDevice

/**
 * Create one instance per verified BLE connection. Use the authenticated lookup or confirm
 * response for deviceId and generation. Invalidate isCurrent on account or binding changes.
 * post must use HTTPS with no redirects, logging, caching or automatic retries. Forward the
 * example backend's JSON (including authorization errors). Throw on transport failure.
 */
internal class WiFiSetupExample(
    client: BotaDeviceClient,
    device: ConnectedDevice,
    deviceId: String,
    generation: Long,
    post: suspend (path: String, json: String) -> String,
    isCurrent: () -> Boolean,
) : AutoCloseable {
    private val session = client.wifi.setupSession(device, deviceId, generation, post, isCurrent)

    /** Supply the whole confirm reply once, or sync the existing binding on reconnect. */
    suspend fun start(confirmationJson: String?) =
        if (confirmationJson != null) session.onBound(confirmationJson) else session.onReconnect()

    suspend fun heartbeat(responseJson: String) = session.handleHeartbeat(responseJson)
    suspend fun scan() = session.scan()
    suspend fun connect(ssid: String, password: String) = session.connect(ssid, password)
    suspend fun connectSaved(ssid: String) = session.connectSaved(ssid)
    suspend fun disconnectWiFi() = session.disconnect()
    suspend fun status() = session.status()
    override fun close() = session.close()
}
