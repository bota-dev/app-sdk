package dev.bota.sdk

/**
 * Opt-in authority for one ordinary encrypted recording. [scope] must identify the verified project,
 * account, binding, device, source and durable operation, and survive process restart.
 *
 * [isCurrent] checks that authority independently of BLE. [grant] receives SDK JSON. Route requests
 * with handover_version to handover-grant and others to control-grant on the same approved device.
 * [request] receives method, path relative to the authorized upload-session collection
 * ("/{sessionUuid}/delivery" etc.), optional JSON, optional ephemeral ciphertext and headers.
 * Consume the slice before returning. Return the successful JSON response or throw. Never log,
 * cache, redirect or pass these arguments through a cross-framework bridge.
 *
 * [onState] reports "pending" before dispatch and "active" only after verified commitment.
 * The SDK releases the original BLE connection automatically. Disable automatic reconnect.
 */
public class LocalWiFiHandover(
    public val scope: String,
    public val isCurrent: () -> Boolean,
    public val grant: suspend (String) -> String,
    public val request: suspend (String, String, String?, ByteArray?, Map<String, String>) -> String,
    public val onState: (String) -> Unit = {},
) {
    init { require(scope.isNotBlank() && scope.encodeToByteArray().size <= 1024) }
    override fun toString(): String = "LocalWiFiHandover(redacted)"
}
