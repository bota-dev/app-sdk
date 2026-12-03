package dev.bota.sdk.internal.core

import dev.bota.sdk.EncryptedUploadV2Capabilities
import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EncryptedUploadV2RecipientNativeTest {
    @Test
    fun rustChecksAdvertisedLimitsAndAuthorizationBinding() {
        // Relay framing fixture only. The device and customer authenticate the opaque payload.
        val auth = ByteArray(441)
        "BOTAAUT2".encodeToByteArray().copyInto(auth)
        byteArrayOf(2, 0, 0xb9.toByte(), 1).copyInto(auth, 8)
        val suite = byteArrayOf(16, 0, 1, 0, 3, 0, 1, 0, 2, 0)
        suite.copyInto(auth, 20)
        auth[30] = 17
        val manifest = ByteArray(613)
        "BOTAMNF2".encodeToByteArray().copyInto(manifest)
        byteArrayOf(2, 0, 101, 2).copyInto(manifest, 8)
        suite.copyInto(manifest, 18)
        MessageDigest.getInstance("SHA-256").digest(auth).copyInto(manifest, 228)
        CoreModelMapper().use { mapper ->
            fun decode(maximum: UShort) = mapper.decodeEncryptedUploadV2Authorization(
                auth, EncryptedUploadV2Capabilities(0xc00u, 441u, maximum, 157u, 18u, 4u, 18u),
            )
            decode(613u)
            assertTrue(runCatching { decode(612u) }.isFailure)
            assertEquals(613, mapper.encryptedUploadV2ManifestLength(auth, manifest))
            manifest[228]++
            assertTrue(runCatching { mapper.encryptedUploadV2ManifestLength(auth, manifest) }.isFailure)
        }
    }
}
