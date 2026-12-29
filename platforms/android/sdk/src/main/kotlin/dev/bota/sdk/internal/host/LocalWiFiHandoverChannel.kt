package dev.bota.sdk.internal.host

import dev.bota.sdk.internal.core.Field
import dev.bota.sdk.internal.core.PacketFields
import java.io.IOException
import java.security.SecureRandom
import javax.net.ssl.SSLException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

internal typealias PinnedPost = suspend (String, ByteArray, Long) -> Pair<Int, ByteArray>

/** In-memory control lifetime. No key, GET token, HTTPS request or POST ID is persisted. */
internal class LocalWiFiHandoverChannel(
    private val call: LocalCall,
    private val issued: Long,
    durationSeconds: Int,
    private val now: () -> Long = System::nanoTime,
) {
    private val random = SecureRandom()
    private var deadline = issued + durationSeconds * 1_000_000_000L
    private var blocked = false
    var dispatched = false
        private set

    private suspend fun attempt(
        action: String, nonce: ByteArray?, until: Long, post: PinnedPost,
    ): PacketFields? {
        val sent = now()
        if (sent >= until) return null
        val request = call("post", arrayOf(Field.text(263, action), nonce?.let { Field.bytes(41, it) }))
        val body = request.requiredBytes(33)
        val response = try {
            post(request.requiredText(247), body, minOf(until, sent + 3_000_000_000L))
        } catch (error: SSLException) { blocked = true; throw error }
        catch (_: IOException) { return null }
        finally { body.fill(0); request.clear() }
        try {
            if (now() >= until || response.first in 500..599) return null
            if (action == "stop" && response.first == 409 && response.second.decodeToString() == "BAD_STATE") return null
            blocked = true
            val result = call("posted", arrayOf(Field.unsigned(60, response.first.toULong()),
                Field.bytes(30, response.second), Field.unsigned(68, System.currentTimeMillis().toULong())))
            if (result.requiredInt(264) == 2 && result.requiredInt(153) in 1..2) {
                deadline = minOf(deadline, sent + result.requiredInt(251) * 1_000_000_000L)
            }
            blocked = false
            return result
        } finally { response.second.fill(0) }
    }

    private fun id() = ByteArray(16).also(random::nextBytes)

    /** One immutable mutation, up to two STATUS probes and at most one identical retry. */
    private suspend fun mutate(action: String, limit: Long, post: PinnedPost): PacketFields {
        val until = minOf(limit, deadline, now() + 10_000_000_000L)
        val nonce = if (action == "takeover") null else id()
        var retried = false
        var snapshot = attempt(action, nonce, until, post)
        for (probe in 0..1) {
            if (snapshot != null || now() >= until) break
            val current = attempt("status", id(), until, post) ?: continue
            val phase = current.requiredInt(153)
            val link = current.requiredInt(264)
            val complete = when (action) {
                "takeover" -> link == 2 && phase == 1
                "finish" -> phase == 2
                "stop" -> phase == 3
                "close" -> phase == 2 && link != 2
                else -> false
            }
            if (complete) return current
            if (action == "stop" && link == 2 && phase == 2) return mutate("close", until, post)
            val prior = when (action) { "takeover" -> 0; "close" -> 2; else -> 1 }
            if (retried || link != 2 || phase != prior) break
            retried = true
            snapshot = attempt(action, nonce, until, post)
        }
        if (snapshot == null) {
            blocked = true
            localCleanupUncertain()
        }
        return snapshot
    }

    suspend fun receive(
        readyDeadline: Long,
        post: PinnedPost,
        pending: suspend () -> Unit,
        active: suspend () -> Unit,
        persist: suspend (PacketFields) -> Unit,
        get: suspend (Long) -> Unit,
    ): PacketFields {
        val admission = minOf(issued + 270_000_000_000L, readyDeadline, deadline)
        require(now() < admission - 30_000_000_000L)
        pending()
        require(now() < admission - 30_000_000_000L)
        dispatched = true
        val result = mutate("takeover", admission, post)
        check(result.requiredInt(264) == 2 && result.requiredInt(153) == 1)
        var finished = false
        var closing = false
        try {
            active()
            get(deadline - 30_000_000_000L)
            val eof = mutate("finish", deadline, post)
            check(eof.requiredInt(153) == 2)
            finished = true
            closing = eof.requiredInt(264) != 2
            persist(eof)
            return eof
        } finally {
            // A 202 only acknowledges CLOSING. A later authenticated BLE history read must prove OFF.
            if (!blocked && !closing) withContext(NonCancellable) {
                val action = if (finished) "close" else "stop"
                val response = mutate(action, deadline, post)
                if (response.requiredInt(264) == 2) localCleanupUncertain()
            }
        }
    }
}
