package dev.bota.sdk.internal.host

import dev.bota.sdk.EncryptedUploadV2Material
import dev.bota.sdk.EncryptedUploadV2TransferEvidence
import java.security.MessageDigest
import java.util.UUID
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.Request

internal enum class EncryptedUploadV2TerminalOutcome {
    Completed,
    Cancelled,
    Failed,
}

internal class EncryptedUploadV2MaterialRegistryException(
    message: String,
    errorCode: UInt = 1u,
) : EncryptedUploadV2HostException(errorCode, false, message = message)

internal data class EncryptedUploadV2MaterialLease(internal val registrationId: UUID)

internal class EncryptedUploadV2PreparedMaterial(
    authorization: ByteArray,
    authorizationSha256: ByteArray,
    val lease: EncryptedUploadV2MaterialLease,
    val manifestLength: Int,
    val local: LocalWiFiRoute? = null,
) {
    val authorization: ByteArray = authorization.copyOf()
    val authorizationSha256: ByteArray = authorizationSha256.copyOf()
}

internal class EncryptedUploadV2AcceptedReceipt(receipt: ByteArray, receiptSha256: ByteArray) {
    val receipt: ByteArray = receipt.copyOf()
    val receiptSha256: ByteArray = receiptSha256.copyOf()
}

internal class EncryptedUploadV2MaterialRegistry(
    private val profileLength: (ByteArray, ByteArray?) -> Int = { _, _ ->
        throw EncryptedUploadV2MaterialRegistryException("recipient profile validation unavailable")
    },
) {
    private class Entry(val registrationId: UUID, val material: EncryptedUploadV2Material,
        val manifestLength: Int, val local: LocalWiFiRoute?)

    private val mutex = Mutex()
    private val entries = mutableMapOf<String, Entry>()

    suspend fun register(id: String, material: EncryptedUploadV2Material, local: LocalWiFiRoute? = null) {
        requireMaterialId(id)
        val length = when (material.authorization.size) {
            AuthorizationBytes -> ManifestBytes
            864 -> if (material.submitMarkers != null) ManifestBytes else invalidAuthorization()
            else -> try { profileLength(material.authorization, null) } catch (_: Exception) { invalidAuthorization() }
        }
        mutex.withLock {
            if (id in entries) throw EncryptedUploadV2MaterialRegistryException("material ID is already registered")
            entries[id] = Entry(UUID.randomUUID(), material, length, local)
        }
    }

    suspend fun preparedMaterial(id: String): EncryptedUploadV2PreparedMaterial {
        val entry = requiredEntry(id)
        return EncryptedUploadV2PreparedMaterial(
            entry.material.authorization,
            sha256(entry.material.authorization.let { if (it.size == 864) it.copyOf(AuthorizationBytes) else it }),
            EncryptedUploadV2MaterialLease(entry.registrationId), entry.manifestLength, entry.local,
        )
    }

    suspend fun resumeAuthorizationExpired(id: String, lease: EncryptedUploadV2MaterialLease) {
        requiredEntry(id, lease).material.onResumeAuthorizationExpired?.invoke()
    }

    suspend fun stagingRequest(
        id: String,
        lease: EncryptedUploadV2MaterialLease,
        evidence: EncryptedUploadV2TransferEvidence,
    ): Request {
        val entry = requiredEntry(id, lease)
        validateEvidence(evidence, entry)
        val request = entry.material.stagingRequest(evidence)
        requireCurrent(id, entry.registrationId)
        val contentLength = request.body?.contentLength() ?: 0
        val genericTarget = entry.material.authorization[30].toInt() and 0x10 != 0
        val supportedMethod = request.method == "PUT" || (genericTarget && request.method == "POST")
        if (request.url.scheme.lowercase() != "https" || !supportedMethod || contentLength != 0L) {
            throw EncryptedUploadV2MaterialRegistryException(
                "staging request must be an HTTPS PUT or POST with an empty template body",
            )
        }
        return request
    }

    suspend fun shouldUploadCiphertext(
        id: String,
        lease: EncryptedUploadV2MaterialLease,
        evidence: EncryptedUploadV2TransferEvidence,
        manifest: ByteArray? = null,
    ): Boolean {
        val entry = requiredEntry(id, lease)
        validateEvidence(evidence, entry)
        val reconcile = entry.material.reconcileStaging
        if (reconcile != null || entry.manifestLength != ManifestBytes) validateManifest(entry, evidence, manifest)
        val result = if (reconcile != null) {
            reconcile(requireNotNull(manifest).copyOf(), evidence)
        } else entry.material.shouldUploadCiphertext(evidence)
        requireCurrent(id, entry.registrationId)
        return result
    }

    suspend fun refreshUploadContext(
        id: String,
        lease: EncryptedUploadV2MaterialLease,
        exchange: suspend (dev.bota.sdk.EncryptedUploadV2ContextProvider) -> Unit,
    ) {
        val entry = requiredEntry(id, lease)
        val provider = entry.material.uploadContext
            ?: throw EncryptedUploadV2MaterialRegistryException("upload context provider is missing")
        exchange { nonce ->
            requireCurrent(id, entry.registrationId)
            val result = provider(nonce)
            requireCurrent(id, entry.registrationId)
            dev.bota.sdk.EncryptedUploadV2ContextExchange(result.challenge) { proof ->
                requireCurrent(id, entry.registrationId)
                val response = result.exchangeProof(proof)
                requireCurrent(id, entry.registrationId)
                response
            }
        }
        requireCurrent(id, entry.registrationId)
    }

    suspend fun submitManifest(
        id: String,
        lease: EncryptedUploadV2MaterialLease,
        manifest: ByteArray,
        evidence: EncryptedUploadV2TransferEvidence,
    ) {
        val entry = requiredEntry(id, lease)
        validateEvidence(evidence, entry)
        validateManifest(entry, evidence, manifest)
        entry.material.submitManifest(manifest.copyOf(), evidence)
        requireCurrent(id, entry.registrationId)
    }

    suspend fun submitMarkers(id: String, lease: EncryptedUploadV2MaterialLease,
        documents: List<ByteArray>, evidence: EncryptedUploadV2TransferEvidence) {
        val entry = requiredEntry(id, lease)
        validateEvidence(evidence, entry)
        if (entry.material.authorization.size == 864) {
            if (documents.size !in 2..4097 || documents[0].size != 200 || documents.any { it.size !in 200..402 })
                throw EncryptedUploadV2MaterialRegistryException("incomplete marker documents", 18u)
            val submit = entry.material.submitMarkers ?: throw EncryptedUploadV2MaterialRegistryException("missing marker provider", 18u)
            submit(documents.map { it.copyOf() }, evidence)
            requireCurrent(id, entry.registrationId)
        } else if (documents.isNotEmpty()) throw EncryptedUploadV2MaterialRegistryException("unexpected marker documents", 18u)
    }

    suspend fun finalizeAndReceiveReceipt(
        id: String,
        lease: EncryptedUploadV2MaterialLease,
        evidence: EncryptedUploadV2TransferEvidence,
    ): EncryptedUploadV2AcceptedReceipt {
        val entry = requiredEntry(id, lease)
        validateEvidence(evidence, entry)
        entry.material.finalize(evidence)
        requireCurrent(id, entry.registrationId)
        val receipt = entry.material.completionReceipt(evidence).copyOf()
        requireCurrent(id, entry.registrationId)
        val expectedLength = if (entry.material.authorization.size == 864) 632 else ReceiptBytes
        if (receipt.size != expectedLength) {
            throw EncryptedUploadV2MaterialRegistryException("receipt must be exactly $expectedLength bytes", 18u)
        }
        if (entry.local?.marked == true) {
            entry.local.link.codec.validateLocalReceipt(entry.material.authorization, receipt)
        }
        return EncryptedUploadV2AcceptedReceipt(receipt, sha256(receipt.copyOfRange(0, ReceiptBytes)))
    }

    suspend fun terminate(id: String, outcome: EncryptedUploadV2TerminalOutcome) {
        val entry = mutex.withLock { entries.remove(id) } ?: return
        if (outcome != EncryptedUploadV2TerminalOutcome.Completed) entry.material.cancelOnce()
    }

    suspend fun terminate(
        id: String,
        lease: EncryptedUploadV2MaterialLease,
        outcome: EncryptedUploadV2TerminalOutcome,
    ) {
        val entry = mutex.withLock {
            val value = entries[id]
                ?.takeIf { it.registrationId == lease.registrationId }
                ?: throw EncryptedUploadV2MaterialRegistryException("material lease is missing or stale")
            entries.remove(id)
            value
        }
        if (outcome != EncryptedUploadV2TerminalOutcome.Completed) entry.material.cancelOnce()
    }

    suspend fun contains(id: String): Boolean = mutex.withLock { id in entries }

    private suspend fun requiredEntry(id: String): Entry = mutex.withLock {
        entries[id] ?: throw EncryptedUploadV2MaterialRegistryException("material is not registered")
    }

    private suspend fun requiredEntry(id: String, lease: EncryptedUploadV2MaterialLease): Entry = mutex.withLock {
        entries[id]
            ?.takeIf { it.registrationId == lease.registrationId }
            ?: throw EncryptedUploadV2MaterialRegistryException("material lease is missing or stale")
    }

    private suspend fun requireCurrent(id: String, registrationId: UUID) {
        if (mutex.withLock { entries[id]?.registrationId } != registrationId) {
            throw EncryptedUploadV2MaterialRegistryException("material callback completed after terminal cleanup")
        }
    }

    private fun invalidAuthorization(): Nothing =
        throw EncryptedUploadV2MaterialRegistryException("invalid upload authorization")

    private fun validateManifest(entry: Entry, evidence: EncryptedUploadV2TransferEvidence, manifest: ByteArray?) {
        if (manifest == null || manifest.size != entry.manifestLength ||
            !sha256(manifest).contentEquals(evidence.manifestSha256) ||
            (entry.manifestLength != ManifestBytes && runCatching {
                profileLength(entry.material.authorization, manifest)
            }.getOrNull() != entry.manifestLength)
        ) throw EncryptedUploadV2MaterialRegistryException("manifest evidence is invalid", 18u)
    }

    private fun validateEvidence(value: EncryptedUploadV2TransferEvidence, entry: Entry) {
        if (value.ciphertextLength == 0uL ||
            value.ciphertextSha256.size != DigestBytes ||
            value.manifestLength.toInt() != entry.manifestLength ||
            value.manifestSha256.size != DigestBytes ||
            value.blockCount == 0u
        ) {
            throw EncryptedUploadV2MaterialRegistryException("transfer evidence is invalid", 18u)
        }
    }

    private fun requireMaterialId(value: String) {
        if (value.isEmpty() || value.encodeToByteArray().size > 128 || value.any(Char::isWhitespace)) {
            throw EncryptedUploadV2MaterialRegistryException("material ID is invalid")
        }
    }

    private fun sha256(value: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(value)

    private companion object {
        const val AuthorizationBytes = 408
        const val ManifestBytes = 580
        const val ReceiptBytes = 336
        const val DigestBytes = 32
    }
}
