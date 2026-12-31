package dev.bota.sdk

import dev.bota.sdk.internal.core.CoreModelMapper
import dev.bota.sdk.internal.core.Field
import dev.bota.sdk.internal.host.validateLocalReceipt
import java.io.File
import java.util.Base64
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalWiFiRouteTest {
    private val fixture = generateSequence(File(checkNotNull(System.getProperty("user.dir")))) { it.parentFile }
        .map { it.resolve("protocol/local-wifi-control-v1.vector.json") }
        .first { it.isFile }.let { JSONObject(it.readText()) }
    private val caps = byteArrayOf(2, 2, 16, 0, 31, 0, 0, 0, 3, 0, -71, 0, -74, 0, -74, 0)
    private fun hex(key: String) = fixture.getString(key).chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    @Test
    fun mtuAndProfileMustBeAdmittedBeforeObtainingAGrant() {
        CoreModelMapper().use { codec ->
            fun check(bytes: ByteArray, mtu: ULong) = runCatching {
                codec.localWiFi("preflight", Field.bytes(30, bytes), Field.unsigned(57, mtu))
            }
            check(caps, 185uL).getOrThrow()
            assertTrue(check(caps, 184uL).isFailure)
            assertTrue(check(caps.copyOf(15), 517uL).isFailure)
        }
    }

    @Test
    fun markerAndOfflineCapabilitiesMustBeIndividuallyNegotiatedAndNeverCombined() {
        CoreModelMapper().use { codec ->
            fun probe(vararg flags: Field) = runCatching {
                codec.localWiFi("preflight", Field.bytes(30, caps), Field.unsigned(57, 185uL), *flags)
            }
            val marked = Field.bytes(256, byteArrayOf(1))
            val offline = Field.bytes(258, byteArrayOf(1))
            probe(marked).getOrThrow()
            probe(offline).getOrThrow()
            assertTrue(probe(marked, offline).isFailure)
            assertTrue(probe(Field.bytes(256, byteArrayOf(2))).isFailure)
            assertTrue(probe(Field.bytes(258, byteArrayOf())).isFailure)
            assertTrue(runCatching { codec.localWiFi("marker_context", Field.bytes(30, ByteArray(864))) }.isFailure)
        }
    }

    @Test
    fun localReceiptMustMatchTheGrantedUploadAndTheExactMarkerContext() {
        val cases = generateSequence(File(checkNotNull(System.getProperty("user.dir")))) { it.parentFile }
            .map { it.resolve("protocol/vectors/encrypted-upload-v2.json") }
            .first { it.isFile }.let { JSONObject(it.readText()).getJSONArray("cases") }
        fun vector(name: String) = (0 until cases.length()).map { cases.getJSONObject(it) }
            .single { it.getString("name") == name }.getString("inputHex").chunked(2)
            .map { it.toInt(16).toByte() }.toByteArray()
        // Synthetic shape and identity fixtures only. Signed blob verification remains on device.
        fun header(kind: Short, size: Int) = java.nio.ByteBuffer.allocate(size)
            .order(java.nio.ByteOrder.LITTLE_ENDIAN).put("BOTAMRK1".encodeToByteArray()).putShort(1)
            .putShort(kind).putInt(size).put(ByteArray(16) { 7 }).put(ByteArray(32) { 3 }).array()
        CoreModelMapper().use { codec ->
            val auth = vector("authorization-development").apply { this[16] = 8 }
            val receipt = vector("completion-receipt")
            codec.validateLocalReceipt(auth, receipt)
            val marked = auth + ByteArray(176) + header(0x1003, 280)
            val pair = receipt + header(0x1002, 296)
            assertArrayEquals(ByteArray(32) { 3 }, codec.localWiFi("marker_context", Field.bytes(30, marked))
                .requiredBytes(257))
            codec.validateLocalReceipt(marked, pair)
            assertTrue(runCatching { codec.validateLocalReceipt(marked, receipt) }.isFailure)
            assertTrue(runCatching { codec.validateLocalReceipt(auth, pair) }.isFailure)
            pair[336 + 32] = 2
            assertTrue(runCatching { codec.validateLocalReceipt(marked, pair) }.isFailure)
            receipt[48] = receipt[48].inc()
            assertTrue(runCatching { codec.validateLocalReceipt(auth, receipt) }.isFailure)
        }
    }

    @Test
    fun deviceCompletionRequiresTheOriginalSessionTransportLengthAndProgress() {
        CoreModelMapper().use { codec ->
            fun terminal(phase: Byte = 9, session: Long = 12, bytes: Long = 771,
                         progress: Byte = 100, profile: Byte = 3) = runCatching {
                val status = java.nio.ByteBuffer.allocate(24).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                    .put(2).put(phase).putShort(0).putLong(session).putLong(bytes)
                    .put(progress).put(profile).putShort(0).array()
                codec.localWiFi("terminal", Field.bytes(30, status), Field.unsigned(128, 12uL),
                    Field.unsigned(130, 771uL)).requiredBoolean(98)
            }
            assertTrue(terminal().getOrThrow())
            assertTrue(!terminal(phase = 8).getOrThrow())
            assertTrue(terminal(session = 11).isFailure)
            assertTrue(terminal(bytes = 770).isFailure)
            assertTrue(terminal(progress = 99).isFailure)
            assertTrue(terminal(profile = 2).isFailure)
        }
    }

    @Test
    fun syntheticGrantSealsQueryAcceptsMatchingOffAndCannotBeReplayedAfterCancel() {
        CoreModelMapper().use { codec ->
            val response = fixture.getJSONObject("response")
            fun begin() = codec.localWiFi("begin",
                Field.bytes(30, caps), Field.unsigned(57, 185uL),
                Field.text(58, response.toString()), Field.unsigned(128, 41uL),
                Field.bytes(132, ByteArray(16) { 1 }), Field.bytes(13, ByteArray(16) { 2 }),
                Field.unsigned(129, 1uL), Field.bytes(161, ByteArray(32) { 3 }),
                Field.unsigned(165, 2uL), Field.unsigned(130, 4096uL),
                Field.bytes(144, ByteArray(32) { 4 }), Field.unsigned(168, 580uL),
            )
            val initial = begin()
            assertArrayEquals(Base64.getDecoder().decode(response.getString("envelope_base64")), initial.requiredBytes(33))
            val id = Field.unsigned(232, initial.requiredULong(232))
            assertTrue(runCatching { codec.localWiFi("finish", id) }.isFailure)
            assertArrayEquals(hex("queryWireHex"), codec.localWiFi("query", id).requiredBytes(33))
            codec.localWiFi("off", id, Field.bytes(30, hex("replyWireHex")))
            assertTrue(codec.localWiFi("prepare", id).requiredBytes(33).isNotEmpty())
            codec.localWiFi("cancel", id)
            assertTrue(runCatching { begin() }.isFailure)
        }
    }
}
