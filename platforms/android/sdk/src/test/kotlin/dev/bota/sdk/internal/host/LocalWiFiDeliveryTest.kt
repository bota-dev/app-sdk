package dev.bota.sdk.internal.host

import dev.bota.sdk.LocalWiFiHandover
import dev.bota.sdk.hexString
import dev.bota.sdk.internal.core.CoreField
import dev.bota.sdk.internal.core.CoreModelMapper
import dev.bota.sdk.internal.core.PacketFields
import dev.bota.sdk.internal.core.toNativePacket
import dev.bota.sdk.internal.host.EncryptedUploadV2TransferHost.Context
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.test.runTest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class LocalWiFiDeliveryTest {
    private fun packet(vararg fields: CoreField) = PacketFields(fields.toList().toNativePacket(0x0539))

    @Test
    fun uncertainTakeoverNeedsAuthenticatedStatusAndNeverStartsEarlyOrReplaysAMutation() = runTest {
        val events = mutableListOf<String>()
        val requests = mutableListOf<String>()
        val channel = LocalWiFiHandoverChannel({ command, fields ->
            if (command == "post") {
                requests += (fields[0]!!.dataValue as ByteArray).decodeToString()
                packet(CoreField.Text(247, requests.last()), CoreField.Bytes(33, byteArrayOf(1)))
            } else {
                assertEquals("posted", command)
                val phase = if (requests.last() == "status") 1uL else 2uL
                packet(CoreField.Unsigned(153, phase),
                    CoreField.Unsigned(264, if (requests.last() == "close") 3uL else 2uL),
                    CoreField.Unsigned(251, 120uL))
            }
        }, 0L, 300, { 0L })
        channel.receive(300_000_000_000L, { path, _, _ ->
            events += path
            if (path == "takeover") throw IOException("lost response")
            200 to byteArrayOf(1)
        }, { events += "pending" }, { events += "active" }, { events += "saved" }) { events += "get" }
        assertEquals(listOf("pending", "takeover", "status", "active", "get", "finish", "saved", "close"), events)
    }

    @Test
    fun stopLostAfterCommitUsesOneAuthenticatedProbeAndReusesTheOriginalId() = runTest {
        val stops = mutableListOf<ByteArray>()
        val paths = mutableListOf<String>()
        val channel = LocalWiFiHandoverChannel({ command, fields ->
            if (command == "post") {
                val action = (fields[0]!!.dataValue as ByteArray).decodeToString()
                if (action == "stop") stops += (fields[1]!!.dataValue as ByteArray).copyOf()
                packet(CoreField.Text(247, action), CoreField.Bytes(33, byteArrayOf(1)))
            } else {
                val stop = paths.last() == "stop"
                packet(CoreField.Unsigned(153, if (stop) 3uL else 1uL),
                    CoreField.Unsigned(264, if (stop) 3uL else 2uL), CoreField.Unsigned(251, 100uL))
            }
        }, 0L, 300, { 0L })
        val error = runCatching {
            channel.receive(300_000_000_000L, { path, _, _ ->
                paths += path
                if (path == "stop" && stops.size == 1) throw IOException("lost reply")
                200 to byteArrayOf(3)
            }, {}, {}, {}) { throw IOException("interrupted GET") }
        }.exceptionOrNull()
        assertTrue(error is IOException)
        assertEquals(listOf("takeover", "stop", "status", "stop"), paths)
        assertArrayEquals(stops.first(), stops.last())
        assertEquals(16, stops.first().size)
    }

    @Test
    fun unknownTakeoverNeverGetsOrSendsAStopAndCancellationJoinsTheReaderBeforeStop() = runTest {
        for (committed in listOf(false, true)) {
            val events = mutableListOf<String>()
            val channel = LocalWiFiHandoverChannel({ command, fields ->
                if (command == "post") {
                    val name = (fields[0]!!.dataValue as ByteArray).decodeToString()
                    packet(CoreField.Text(247, name), CoreField.Bytes(33, byteArrayOf(4)))
                } else {
                    val stopping = events.last() == "stop"
                    packet(CoreField.Unsigned(153, if (stopping) 3uL else 1uL),
                        CoreField.Unsigned(264, if (stopping) 3uL else 2uL), CoreField.Unsigned(251, 80uL))
                }
            }, 0L, 300, { 0L })
            assertTrue(runCatching {
                channel.receive(300_000_000_000L, { path, _, _ ->
                    events += path
                    if (!committed) throw IOException("unknown")
                    200 to byteArrayOf(2)
                }, {}, {}, {}) { events += "reader closed"; throw kotlinx.coroutines.CancellationException() }
            }.isFailure)
            assertEquals(if (committed) listOf("takeover", "reader closed", "stop")
                else listOf("takeover", "status", "status"), events)
        }
    }

    private class Store : JournalStore {
        val data = mutableMapOf<String, ByteArray>()
        override suspend fun read(name: String) = data[name]?.copyOf()
        override suspend fun write(name: String, value: ByteArray) { data[name] = value.copyOf() }
        override suspend fun delete(name: String) { data.remove(name) }
    }

    // Same synthetic identity and EOF as core/device-sdk-core/tests/local_wifi_transfer.rs.
    private val root = Files.createTempDirectory("offline-recovery")
    private val store = Store()
    private val ciphertext = ByteArray(330) { 9 }
    private val manifest = ByteArray(580) { 6 }
    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
    private val session = UUID.fromString("01010101-0101-0101-0101-010101010101")
    private val operation = UUID.randomUUID()
    private val context = Context("SYNTHETIC", "02020202-0202-0202-0202-020202020202", 3u, session,
        ByteArray(16) { 1 }, 5u, 7uL, "material", "sink", 1u, 140u, 1u, 1u, 330uL,
        sha(ciphertext), ByteArray(32) { 4 })
    private val eof = ByteBuffer.allocate(128).order(ByteOrder.LITTLE_ENDIAN)
        .put(0xb1.toByte()).put(2).putShort(0).putLong(7L).put(ByteArray(16) { 1 }).put(ByteArray(16) { 2 })
        .putInt(3).putInt(5).putLong(330L).put(sha(ciphertext)).put(sha(manifest)).putInt(1).array()
    private val identity = JSONObject().put("session_id", session.toString()).put("owner_revision", 5)
        .put("authorization_sha256", context.authorizationSha256.hexString()).put("manifest_sha256", sha(manifest).hexString())
    private fun status(state: String, size: Int) = JSONObject().put("identity", identity)
        .put("delivery_id", "a".repeat(32)).put("state", state).put("committed_bytes", size.toString())
    private fun document(): ByteArray {
        fun ByteArray.array() = JSONArray(map { it.toUByte().toInt() })
        // Preserve Rust's canonical field order. A map serializer can silently reorder keys.
        val plain = """
            {"version":1,"config":{"prepare":{"transport_session_id":7,
            "upload_session_uuid":${context.uploadSessionBytes.array()},"recording_uuid":${ByteArray(16) { 2 }.array()},
            "recording_generation":3,"authorization_sha256":${context.authorizationSha256.array()},"owner_revision":5},
            "ciphertext_length":330,"ciphertext_sha256":${sha(ciphertext).array()}},
            "acceptance":{"identity":{"session_id":"$session","owner_revision":5,
            "authorization_sha256":"${context.authorizationSha256.hexString()}","manifest_sha256":"${sha(manifest).hexString()}"},
            "delivery_id":"${"a".repeat(32)}","state":"accepted"},
            "manifest_base64":"${Base64.getEncoder().encodeToString(manifest)}",
            "manifest_sha256":${sha(manifest).array()},"block_count":1,"eof":${eof.array()},
            "last_progress_ms":1,"local_bytes":330,"cloud_bytes":0}
        """.trimIndent().replace("\n", "")
        return plain.encodeToByteArray()
    }

    private suspend fun seed(delivery: LocalWiFiDelivery) {
        delivery.select(context, 1, operation, false)
        val offer = packet(CoreField.Bytes(33, byteArrayOf(1)), CoreField.Bytes(30, ByteArray(128)))
        delivery.register(context, ByteArray(16) { 3 }, offer) { _, _ ->
            packet(CoreField.Bytes(262, document()))
        }
        delivery.transition("downloaded", packet(CoreField.Bytes(262, document())))
        Files.write(root.resolve(delivery.key + ".part"), ciphertext)
    }

    @Test
    fun freshIdleLinkAndUnknownHistoryRequireIndependentPublicationOrNewPreparation() {
        val done = ByteArray(128) { 3 }
        fun past(link: ULong, value: ByteArray = done) = packet(CoreField.Unsigned(264, link),
            CoreField.Unsigned(153, 2uL), CoreField.Bytes(30, value))
        checkLocalHistoryAfterIdle(packet(), done)
        checkLocalHistoryAfterIdle(packet(), null)
        checkLocalHistoryAfterIdle(past(0uL), done)
        assertTrue(runCatching { checkLocalHistoryAfterIdle(past(4uL), null) }.isFailure)
        assertTrue(runCatching { checkLocalHistoryAfterIdle(past(2uL), done) }.isFailure)
        assertTrue(runCatching { checkLocalHistoryAfterIdle(past(0uL, ByteArray(128)), done) }.isFailure)
    }

    @Test
    fun crashAfterPreacceptanceLooksUpTheOriginalOfferWithoutReplayingThePost() = runTest {
        CoreModelMapper().use { codec ->
            val actions = mutableListOf<String>()
            val owner = LocalWiFiHandover("capture", { true }, { error("No BLE") }, { method, path, _, _, _ ->
                check(path == "/" + session + "/preaccept-manifest")
                actions += method
                if (method == "POST") throw kotlinx.coroutines.CancellationException("simulated exit")
                JSONObject().put("identity", identity).put("delivery_id", "a".repeat(32)).put("state", "accepted").toString()
            })
            val delivery = LocalWiFiDelivery(owner, codec, store, root)
            delivery.select(context, 1, operation, false)
            val json = JSONObject().put("identity", identity)
                .put("manifest_base64", Base64.getEncoder().encodeToString(manifest)).toString()
            val offer = packet(CoreField.Bytes(33, json.encodeToByteArray()), CoreField.Bytes(30, ByteArray(128)))
            assertTrue(runCatching {
                delivery.register(context, ByteArray(16), offer) { _, _ -> error("no acceptance") }
            }.isFailure)
            val restarted = LocalWiFiDelivery(owner, codec, store, root)
            assertEquals("needs_device", restarted.resume(true))
            identity.put("owner_revision", 6)
            assertTrue(runCatching { restarted.resume(true) }.isFailure)
            assertEquals(listOf("POST", "GET", "GET"), actions)
        }
    }

    @Test
    fun restartedManagerUsesCloudOffsetFencesEpochAndVerifiesPublicationWithoutBluetooth() = runTest {
        CoreModelMapper().use { codec ->
            val actions = mutableListOf<String>()
            var submitted = false
            var active = true
            val owner = LocalWiFiHandover("capture", { active }, { error("BLE forbidden") }, { _, path, body, bytes, headers ->
                assertTrue(path.startsWith("/" + session + "/"))
                val method = path.substringAfter(session.toString())
                actions += method
                when (method) {
                    "/preaccept-manifest" -> "{}"
                    "/delivery" -> if (submitted) status("published", 330).toString() else status("accepted", 0).toString()
                    "/resume-cloud" -> JSONObject().put("status", status("accepted", 100))
                        .put("writer_epoch", "8").put("expires_in_seconds", 120).toString()
                    "/delivery/parts" -> {
                        assertEquals("100", headers["X-Bota-Upload-Offset"])
                        assertEquals("8", headers["X-Bota-Writer-Epoch"])
                        assertArrayEquals(ciphertext.copyOfRange(100, 330), bytes)
                        JSONObject().put("status", status("accepted", 330)).put("writer_epoch", "8").toString()
                    }
                    "/delivery/submit" -> {
                        assertEquals(Base64.getEncoder().encodeToString(eof), JSONObject(body!!).getString("eof_base64"))
                        submitted = true
                        "{}"
                    }
                    else -> error("unexpected route")
                }
            })
            val original = LocalWiFiDelivery(owner, codec, store, root)
            seed(original)
            val restarted = LocalWiFiDelivery(owner, codec, store, root)
            assertEquals("dormant", restarted.resume(false))
            assertEquals("pending_confirmation", restarted.resume(true))
            assertEquals(listOf("/preaccept-manifest", "/delivery", "/resume-cloud", "/delivery/parts",
                "/delivery/submit", "/delivery"), actions)
            Files.delete(root.resolve(original.key + ".part"))
            assertArrayEquals(eof, restarted.published().requiredBytes(30))
            assertTrue(runCatching { restarted.select(context, 2, operation, true) }.isFailure)
            active = false
            assertTrue(runCatching { restarted.resume(true) }.isFailure)
            assertEquals(7, actions.size)
        }
    }

    @Test
    fun corruptFileAndRevokedScopeNeverIssueAWriter() = runTest {
        CoreModelMapper().use { codec ->
            var state = "accepted"
            val owner = LocalWiFiHandover("capture", { true }, { error("BLE forbidden") }, { _, path, _, _, _ ->
                check(path.endsWith("/delivery") || path.endsWith("/preaccept-manifest"))
                status(state, 0).toString()
            })
            val recovery = LocalWiFiDelivery(owner, codec, store, root)
            seed(recovery)
            Files.write(root.resolve(recovery.key + ".part"), ByteArray(330))
            assertEquals("needs_device", recovery.resume(true))
            state = "revoked"
            assertEquals("stopped", recovery.resume(true))
            state = "accepted"
            assertTrue(runCatching { recovery.resume(true) }.isFailure)
        }
    }
}
