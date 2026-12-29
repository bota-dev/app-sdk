package dev.bota.sdk.internal.host

import dev.bota.sdk.LocalWiFiHandover
import dev.bota.sdk.hexString
import dev.bota.sdk.internal.core.CoreModelMapper
import dev.bota.sdk.internal.core.Field
import dev.bota.sdk.internal.core.PacketFields
import dev.bota.sdk.internal.core.toNetworkBytes
import dev.bota.sdk.internal.host.EncryptedUploadV2TransferHost.Context
import java.io.RandomAccessFile
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeout
import org.json.JSONObject

/** Only transient request material crosses the authenticated host callback. Durable identity,
 * verified EOF and the delivery registration are kept separately from replaceable file progress. */
internal class LocalWiFiDelivery(
    val owner: LocalWiFiHandover,
    private val codec: CoreModelMapper,
    private val store: JournalStore,
    private val root: Path,
) {
    val key = "offline-" + MessageDigest.getInstance("SHA-256").digest(owner.scope.encodeToByteArray()).hexString()
    private var row = JSONObject()
    private val phase get() = row.optString("phase", "")
    private val session get() = row.getString("session")
    private val revision get() = row.getLong("revision")
    private val length get() = row.getString("length").toULong()
    private val file get() = root.resolve(key + ".part")
    val dispatched get() = phase in setOf("pending", "active", "downloaded", "pending_confirmation", "confirming")
    val grantId get() = row.binary("grant")
    val prepared get() = row.binary("prepared")
    val priorSession get() = row.getString("transport").toULong()
    val confirming get() = phase == "confirming"
    val confirmationSession get() = row.getString("confirmSession").toULong()
    private fun JSONObject.binary(name: String) = Base64.getDecoder().decode(getString(name))
    private fun JSONObject.bytes(name: String, value: ByteArray) = put(name, Base64.getEncoder().encodeToString(value))

    suspend fun guard() {
        currentCoroutineContext().ensureActive()
        if (!owner.isCurrent()) throw EncryptedUploadV2HostException(18u, false, message = "Stale delivery owner")
    }

    private suspend fun load(): Boolean {
        guard()
        val raw = store.read(key) ?: return false
        row = JSONObject(raw.decodeToString())
        guard()
        check(row.getString("key") == key && row.getInt("version") == 1)
        return true
    }

    private suspend fun save() {
        guard()
        val bytes = row.toString().encodeToByteArray()
        store.write(key, bytes)
        val readback = store.read(key)
        guard()
        if (!bytes.contentEquals(readback)) localCleanupUncertain()
    }

    suspend fun select(context: Context, binding: Long, operation: UUID, confirm: Boolean) {
        val exists = load()
        val identity = JSONObject().put("version", 1).put("key", key)
            .put("binding", binding).put("operation", operation.toString())
            .put("serial", context.serialNumber).put("session", context.uploadSessionId.toString())
            .put("revision", context.ownerRevision.toLong()).put("recording", context.recordingUuid)
            .put("generation", context.recordingGeneration.toLong())
            .put("length", context.ciphertextLength.toString())
            .bytes("sha256", context.ciphertextSha256).bytes("authorization", context.authorizationSha256)
        if (exists) {
            for (name in identity.keys()) check(identity.get(name).toString() == row.get(name).toString())
            check(phase != "stopped")
            if (!confirm) check(phase !in setOf("downloaded", "pending_confirmation", "confirming"))
        } else {
            check(!confirm)
            row = identity
        }
    }

    private fun delivery(command: String, vararg options: Field?): PacketFields {
        val id = row.getString("recording").replace("-", "").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        return codec.localWiFi(command,
            Field.bytes(262, row.binary("delivery")), Field.unsigned(128, row.getString("transport").toULong()),
            Field.bytes(132, UUID.fromString(session).toNetworkBytes()), Field.bytes(13, id),
            Field.unsigned(129, row.getLong("generation").toULong()), Field.bytes(161, row.binary("authorization")),
            Field.unsigned(165, revision.toULong()), Field.unsigned(130, length), Field.bytes(144, row.binary("sha256")),
            *options)
    }

    private suspend fun request(
        method: String, path: String, json: String? = null, part: ByteArray? = null,
        headers: Map<String, String> = emptyMap(),
    ): String {
        guard()
        val result = withTimeout(30_000) { owner.request(method, "/" + session + path, json, part, headers) }
        guard()
        require(result.length <= 16384)
        return result
    }

    /** Save the offer before POST. A lost reply can only be resolved by the same session's GET. */
    suspend fun register(context: Context, id: ByteArray, offer: PacketFields, call: LocalCall) {
        val body = offer.requiredBytes(33)
        val previous = if (row.has("delivery")) row.binary("delivery") else null
        val uncertain = phase == "offered"
        if (uncertain) check(row.binary("offer").contentEquals(body))
        row.bytes("offer", body).put("phase", "offered")
        save()
        val accepted = if (uncertain) acceptedOffer() else try { request("POST", "/preaccept-manifest", body.decodeToString()) }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { request("GET", "/preaccept-manifest") }
        val result = call("accepted", arrayOf(
            Field.bytes(30, accepted.encodeToByteArray()), timestamp(),
            previous?.let { Field.bytes(262, it) },
        ))
        row.put("transport", context.transportSessionId.toString()).bytes("grant", id)
            .bytes("prepared", offer.requiredBytes(30)).bytes("delivery", result.requiredBytes(262))
            .put("phase", "registered")
        save()
        call("registered", arrayOf(Field.bytes(262, checkNotNull(store.read(key)).let {
            JSONObject(it.decodeToString()).binary("delivery")
        })))
        guard()
    }

    /** An accepted manifest is evidence of registration only. There is no verified EOF yet. */
    private suspend fun acceptedOffer(): String {
        val expected = JSONObject(row.binary("offer").decodeToString()).getJSONObject("identity")
        val response = request("GET", "/preaccept-manifest")
        val acceptance = JSONObject(response)
        val identity = acceptance.getJSONObject("identity")
        val id = acceptance.getString("delivery_id")
        check(acceptance.getString("state") == "accepted" && id.matches(Regex("[0-9a-f]{32}")) && id.any { it != '0' })
        check(identity.getString("session_id") == session && identity.getLong("owner_revision") == revision)
        check(identity.getString("authorization_sha256") == row.binary("authorization").hexString())
        for (key in listOf("session_id", "owner_revision", "authorization_sha256", "manifest_sha256")) {
            check(expected.get(key) == identity.get(key))
        }
        return response
    }

    suspend fun transition(next: String, completed: PacketFields? = null) {
        if (completed != null) row.bytes("delivery", completed.requiredBytes(262))
        row.put("phase", next)
        save()
        if (next == "pending" || next == "active") owner.onState(next)
        guard()
    }

    suspend fun markConfirming(id: ULong) {
        row.put("confirmSession", id.toString())
        transition("confirming")
    }

    suspend fun clear() {
        guard()
        Files.deleteIfExists(file)
        store.delete(key)
        if (store.read(key) != null) localCleanupUncertain()
    }

    private fun timestamp() = Field.unsigned(68, System.currentTimeMillis().toULong())
    private suspend fun reconcile(status: String): PacketFields {
        val result = delivery("reconcile", Field.bytes(30, status.encodeToByteArray()))
        val action = result.requiredText(98)
        if (phase == "stopped") check(action == "stopped")
        if (phase == "pending_confirmation" || confirming) check(action == "pending_confirmation" || action == "stopped")
        if (action == "stopped" || action == "pending_confirmation" && !confirming) transition(action)
        return result
    }

    suspend fun published(): PacketFields {
        val response = reconcile(request("GET", "/delivery"))
        check(response.requiredText(98) == "pending_confirmation")
        return response
    }

    suspend fun resume(wake: Boolean): String {
        if (!load()) return "needs_reconciliation"
        if (phase == "offered") {
            acceptedOffer()
            return "needs_device"
        }
        if (!row.has("delivery")) return "needs_reconciliation"
        val action = delivery("delivery_action", timestamp(), Field.boolean(266, wake)).requiredText(98)
        if (!wake && phase in setOf("pending_confirmation", "stopped")) return phase
        if (action == "dormant") return action
        val initial = reconcile(request("GET", "/delivery")).requiredText(98)
        if (initial != "verify_file") return initial
        if (!Files.isRegularFile(file) || Files.size(file).toULong() != length) return "needs_device"
        val digest = MessageDigest.getInstance("SHA-256")
        RandomAccessFile(file.toFile(), "r").use { input ->
            val buffer = ByteArray(65536)
            while (true) {
                guard()
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
            val hash = digest.digest()
            if (!MessageDigest.isEqual(hash, row.binary("sha256"))) return "needs_device"
            delivery("delivery_verify", Field.unsigned(39, input.filePointer.toULong()), Field.bytes(143, hash))
            return upload(input)
        }
    }

    private suspend fun upload(input: RandomAccessFile): String {
        val document = JSONObject(row.binary("delivery").decodeToString())
        val accepted = document.getJSONObject("acceptance")
        val start = System.nanoTime()
        val lease = JSONObject(request("POST", "/resume-cloud", accepted.toString()))
        val seconds = lease.getInt("expires_in_seconds")
        check(seconds in 1..900)
        val epoch = lease.getString("writer_epoch")
        require(epoch.toULong().toString() == epoch)
        val deadline = start + seconds * 1_000_000_000L
        val writer = JSONObject().put("writer_epoch", epoch).put("expires_in_seconds", seconds).toString().encodeToByteArray()
        var status = lease.getJSONObject("status").toString()
        var ack: ByteArray? = null
        var highWater = document.get("cloud_bytes").toString().toULong()
        while (true) {
            val current = reconcile(status).requiredText(98)
            if (current != "verify_file") return current
            val plan = delivery("writer", Field.bytes(267, writer), Field.bytes(30, status.encodeToByteArray()),
                ack?.let { Field.bytes(268, it) })
            val offset = plan.requiredULong(39)
            val count = plan.requiredInt(150)
            if (offset > highWater) {
                val progress = delivery("progress", Field.unsigned(39, offset), timestamp())
                row.bytes("delivery", progress.requiredBytes(262))
                save()
                highWater = offset
            }
            check(deadline > System.nanoTime())
            if (count == 0) break
            check(count in 1..1_048_576 && offset + count.toULong() <= length)
            input.seek(offset.toLong())
            val part = ByteArray(count)
            val reply = try {
                input.readFully(part)
                check(deadline > System.nanoTime())
                JSONObject(request("POST", "/delivery/parts", part = part, headers = mapOf(
                    "Content-Type" to "application/octet-stream",
                    "X-Bota-Owner-Revision" to revision.toString(), "X-Bota-Writer-Epoch" to epoch,
                    "X-Bota-Upload-Offset" to offset.toString(),
                )))
            } finally { part.fill(0) }
            check(reply.getString("writer_epoch") == epoch)
            ack = JSONObject().put("writer_epoch", epoch).put("previous_offset", offset.toString()).toString().encodeToByteArray()
            status = reply.getJSONObject("status").toString()
        }
        val eof = document.getJSONArray("eof")
        val raw = ByteArray(eof.length()) { eof.getInt(it).toByte() }
        val submit = accepted.put("writer_epoch", epoch).bytes("eof_base64", raw)
        check(deadline > System.nanoTime())
        request("POST", "/delivery/submit", submit.toString())
        val result = reconcile(request("GET", "/delivery")).requiredText(98)
        return if (result == "verify_file") "pending_upload" else result
    }
}

internal typealias LocalCall = (String, Array<out Field?>) -> PacketFields
