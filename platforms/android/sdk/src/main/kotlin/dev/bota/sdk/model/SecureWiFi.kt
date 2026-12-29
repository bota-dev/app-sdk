package dev.bota.sdk.model

import java.util.concurrent.atomic.AtomicBoolean

public data class SavedWiFiCapabilities(
    public val list: Boolean,
    public val forget: Boolean,
    public val maxForgetSsidBytes: Int,
)

public class SavedWiFiNetwork internal constructor(
    public val reference: Int,
    public val source: String,
    public val isCurrent: Boolean,
    public val canForget: Boolean,
    public val ssid: String,
)

/** An authenticated snapshot from this connection. References expire at the next change or query. */
public class SavedWiFiList internal constructor(
    public val snapshotId: String,
    public val networks: List<SavedWiFiNetwork>,
)

internal class SavedWiFiTarget(val snapshotId: String, val reference: Int, val ssid: String)
internal class SecureWiFiReply(val result: WiFiConfigResult, val list: SavedWiFiList? = null)

/** The signed document from country_config.document. Forward the original unpadded base64url. */
public data class CountryConfigurationDocument(
    public val format: String,
    public val encoding: String,
    public val data: String,
) {
    override fun toString(): String = "CountryConfigurationDocument(redacted)"
}

/** The signed country_config from binding confirmation or a scoped heartbeat. */
public data class CountryConfigurationDelivery(
    public val protocolVersion: Int,
    public val bindingGeneration: Long,
    public val countryAlpha2: String,
    public val countryRevision: String,
    public val expectedFirmwareVersion: String,
    public val document: CountryConfigurationDocument,
)

/** A matching device success. Rejections throw with the firmware status when available. */
public data class CountryConfigurationResult(
    public val bindingGeneration: Long,
    public val countryAlpha2: String,
    public val countryRevision: String,
    public val result: Int,
)

/**
 * One-use authority from your authenticated backend. Pass envelope_base64 as [grantBlob].
 * Check the binding against the current user before passing this to the SDK. Never log or store it.
 */
public class WiFiConfigGrant(
    public val format: String,
    public val grantBlob: String,
    public val keyBase64: String,
    public val requestId: String,
    public val authNonce: String,
    public val action: String,
    public val serialNumber: String,
    public val bindingGeneration: Long,
    public val expiresAt: String,
) {
    private val consumed = AtomicBoolean()
    internal fun consume(): Boolean = consumed.compareAndSet(false, true)
    override fun toString(): String = "WiFiConfigGrant(redacted)"
}
