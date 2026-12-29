package dev.bota.sdk.internal.host

import dev.bota.sdk.BotaErrorCode
import dev.bota.sdk.EncryptedUploadV2Material
import dev.bota.sdk.EncryptedUploadV2SecurityPolicy
import dev.bota.sdk.LocalWiFiHandover
import dev.bota.sdk.EncryptedUploadV2TransferEvidence
import dev.bota.sdk.hexString
import dev.bota.sdk.randomTransportSessionId
import dev.bota.sdk.internal.AuthorizedLink
import dev.bota.sdk.internal.bluetooth.BotaBluetoothUUIDs as Gatt
import dev.bota.sdk.internal.bluetooth.EncryptedUploadV2CompletedTransferValue
import dev.bota.sdk.internal.core.CoreModelMapper
import dev.bota.sdk.internal.core.Field
import dev.bota.sdk.internal.core.PacketFields
import dev.bota.sdk.internal.host.EncryptedUploadV2TransferHost.Context
import java.io.RandomAccessFile
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.firstOrNull
import org.json.JSONObject

/** A single transfer keeps BLE in charge unless a protected HTTPS takeover is committed.
 * All protocol phases and checkpoint validation belong to the Rust receiver. */
internal class LocalWiFiRoute private constructor(
    val link: AuthorizedLink,
    private val binding: Long,
    private val grant: suspend (String) -> String,
    private val port: LocalWiFiPlatform,
    private val capabilities: ByteArray,
    val marked: Boolean,
    private val extension: ByteArray?,
    private val delivery: LocalWiFiDelivery?,
) {
    companion object {
        suspend fun admit(link: AuthorizedLink, binding: Long, grant: suspend (String) -> String,
                          port: LocalWiFiPlatform, marked: Boolean, handover: LocalWiFiHandover?,
                          confirm: Boolean): LocalWiFiRoute {
            if ((!confirm && !port.available()) || (handover != null && marked)) link.fail(BotaErrorCode.UnsupportedCapability)
            val delivery = handover?.let { LocalWiFiDelivery(it, link.codec, port.secrets, port.root) }
            delivery?.guard()
            link.requireSecurity()
            val caps = link.read(Gatt.LocalWiFiService, Gatt.LocalWiFiCapabilities)
            val extension = when {
                marked -> link.read(Gatt.LocalWiFiService, Gatt.LocalWiFiMarkers)
                handover != null -> link.read(Gatt.LocalWiFiService, Gatt.LocalWiFiHandover)
                else -> null
            }
            val route = LocalWiFiRoute(link, binding, grant, port, caps, marked, extension, delivery)
            link.codec.localWiFi("preflight", Field.bytes(30, caps), Field.unsigned(57, (link.capacity + 3).toULong()),
                route.extension())
            return route
        }
    }

    private fun extension() = extension?.let { Field.bytes(if (marked) 256 else 258, it) }
    private var markerContext: ByteArray? = null
    private var channel: LocalWiFiHandoverChannel? = null
    @Volatile private var receivingMarkers = false
    private var issued = 0L
    private val documents = mutableListOf<ByteArray>()
    private var offlineEof: PacketFields? = null
    private var currentSession = 0uL
    private val events = Channel<ByteArray>(16)
    private var handle: Field? = null
    private val deviceId get() = link.device.id

    private fun key(context: Context): String {
        delivery?.let { return it.key }
        val scope = listOf(context.serialNumber, binding, context.uploadSessionId, context.ownerRevision,
            context.recordingUuid, context.recordingGeneration).joinToString("\u0000")
        return "wifi-" + MessageDigest.getInstance("SHA-256").digest(scope.encodeToByteArray()).hexString()
    }

    suspend fun deleteCheckpoint(context: Context) {
        val name = key(context)
        port.journals.delete(name)
        if (marked) documents.indices.forEach { port.journals.delete(name + "-marker-" + it) }
    }

    fun validateMaterial(material: EncryptedUploadV2Material) {
        if (marked) {
            check(material.submitMarkers != null)
            markerContext = link.codec.localWiFi("marker_context",
                Field.bytes(30, material.authorization)).requiredBytes(257)
        }
        if (delivery != null) {
            check(material.authorization.size == 408 && material.policy == EncryptedUploadV2SecurityPolicy.V2Required)
        }
    }

    suspend fun send(kind: UByte, body: ByteArray) {
        link.check()
        link.runtime.sendBoundDocument(deviceId, kind, body, link::ownsConnection, link::ownsConnection)
        link.check()
    }

    private suspend fun obtainGrant(context: Context, handover: Boolean): String {
        delivery?.guard()
        link.requireSecurity()
        issued = System.nanoTime()
        val nonce = link.nonce()
        return try {
            val body = JSONObject().put("binding_generation", binding)
                .put("session_id", context.transportSessionId.toString())
                .put("auth_nonce_base64", Base64.getEncoder().encodeToString(nonce))
            if (handover) body.put("handover_version", 1).put("upload_session_uuid", context.uploadSessionId.toString())
                .put("recording_uuid", context.recordingUuid).put("recording_generation", context.recordingGeneration.toLong())
                .put("owner_revision", context.ownerRevision.toLong()).put("authorization_sha256", context.authorizationSha256.hexString())
            link.obtain { grant(body.toString()) }.also {
                delivery?.guard()
                link.requireSecurity()
                val current = link.nonce()
                try {
                    if (!nonce.contentEquals(current)) link.fail(BotaErrorCode.IdentityMismatch)
                } finally { current.fill(0) }
            }
        } finally { nonce.fill(0) }
    }

    private suspend fun begin(context: Context, manifestLength: Int): PacketFields {
        val response = obtainGrant(context, delivery != null)
        val uuid = context.recordingUuid.replace("-", "").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        return link.codec.localWiFi("begin", Field.text(58, response),
            Field.unsigned(128, context.transportSessionId), Field.bytes(132, context.uploadSessionBytes),
            Field.bytes(13, uuid), Field.unsigned(129, context.recordingGeneration.toULong()),
            Field.bytes(161, context.authorizationSha256), Field.unsigned(165, context.ownerRevision.toULong()),
            Field.unsigned(130, context.ciphertextLength), Field.bytes(144, context.ciphertextSha256),
            Field.unsigned(168, manifestLength.toULong()), Field.bytes(30, capabilities),
            extension(), markerContext?.let { Field.bytes(257, it) },
            Field.unsigned(57, (link.capacity + 3).toULong()),
        ).also { handle = Field.unsigned(232, it.requiredULong(232)) }
    }

    private fun call(command: String, vararg fields: Field?) =
        link.codec.localWiFi(command, checkNotNull(handle), *fields)
    private val sessionCall: LocalCall = { command, fields -> call(command, *fields) }

    private suspend fun receiveMarkers(key: String, next: suspend () -> ByteArray) {
        receivingMarkers = true
        try {
            while (true) {
                val frame = withTimeout(20_000) { next() }
                link.check()
                val marker = call("marker", Field.bytes(30, frame))
                if (marker.optionalULong(259) == null) continue
                val index = marker.requiredInt(259)
                check(index == documents.size && index in 0..4096)
                val path = key + "-marker-" + index
                port.journals.write(path, marker.requiredBytes(33))
                val verified = checkNotNull(port.journals.read(path))
                val result = call("marker_saved", Field.unsigned(259, index.toULong()), Field.bytes(30, verified))
                documents += verified
                if (result.requiredBoolean(98)) return
            }
        } finally { receivingMarkers = false }
    }

    /** A committed takeover releases only the GATT generation captured at admission.
     * Network control and cloud recovery never acquire a replacement connection. */
    private suspend fun releaseAfterCommit() {
        withContext(NonCancellable) {
            // A peripheral may already have closed the verified GATT session.
            val cleanup = runCatching { port.control.release(currentSession) }
            if (link.ownsConnection()) link.runtime.disconnect(deviceId)
            if (cleanup.isFailure && link.ownsConnection()) localCleanupUncertain()
        }
    }

    private suspend fun history(context: Context, record: LocalWiFiDelivery, expected: ByteArray?) {
        // History consumes a control grant of its own. Never reuse it for a new PREPARE.
        val session = generateSequence(::randomTransportSessionId).first {
            it != context.transportSessionId && it != record.priorSession
        }
        val response = obtainGrant(context.copy(transportSessionId = session), false)
        val initial = link.codec.localWiFi("history", Field.text(58, response),
            Field.unsigned(128, session), Field.bytes(23, record.grantId),
            Field.bytes(30, record.prepared))
        handle = Field.unsigned(232, initial.requiredULong(232))
        var subscribed = false
        try {
            val replies = link.runtime.directSubscribe(deviceId, Gatt.LocalWiFiService, Gatt.LocalWiFiEvent)
            subscribed = true
            send(initial.requiredUByte(151), initial.requiredBytes(33))
            suspend fun read(request: String, response: String): PacketFields {
                link.write(Gatt.LocalWiFiService, Gatt.LocalWiFiControl, call(request).requiredBytes(33))
                val raw = withTimeoutOrNull(20_000) { replies.first() } ?: localCleanupUncertain()
                link.check()
                return call(response, Field.bytes(30, raw))
            }
            read("query", "off")
            val result = read("history_query", "history_result")
            checkLocalHistoryAfterIdle(result, expected)
            record.guard()
        } finally {
            initial.clear()
            try { call("cancel") } finally {
                handle = null
                if (subscribed && link.ownsConnection()) withContext(NonCancellable) {
                    withTimeout(5_000) {
                        link.runtime.directUnsubscribe(deviceId, Gatt.LocalWiFiService, Gatt.LocalWiFiEvent)
                    }
                }
            }
        }
    }

    /** Native ownership is explicit because an offline capture ends before the cloud
     * stage. It must never synthesize a completed BLE workflow or device deletion. */
    suspend fun offline(context: Context, material: EncryptedUploadV2Material, operation: UUID, confirm: Boolean) {
        val record = checkNotNull(delivery)
        record.select(context, binding, operation, confirm)
        if (confirm) {
            val result = record.published()
            if (record.confirming) {
                requireTerminal(context, record.confirmationSession)
            } else {
                history(context, record, result.requiredBytes(30))
                record.guard()
                val receipt = material.completionReceipt(result.evidence()).copyOf()
                record.guard()
                link.codec.validateLocalReceipt(material.authorization, receipt)
                link.requireSecurity()
                port.refresh(checkNotNull(material.uploadContext))
                record.guard()
                link.requireSecurity()
                val session = context.transportSessionId
                port.control.openLocal(deviceId, session)
                try {
                    val digest = MessageDigest.getInstance("SHA-256").digest(receipt)
                    send(2u, receipt)
                    val frame = link.codec.createEncryptedUploadV2Confirm(session, context.uploadSessionId,
                        context.recordingUuid, context.recordingGeneration, context.ownerRevision, digest)
                    confirmAndVerify(context) {
                        // Durable intent immediately before the destructive write. On an ambiguous
                        // outcome only matching terminal readback may complete this operation.
                        record.markConfirming(session)
                        link.check()
                        record.guard()
                        port.control.confirm(session, frame) {}
                    }
                } finally { withContext(NonCancellable) { port.control.release(session) } }
            }
            record.guard()
            deleteCheckpoint(context)
            record.clear()
            return
        }
        if (record.dispatched) history(context, record, null)
        record.guard()
        link.requireSecurity()
        port.refresh(checkNotNull(material.uploadContext))
        record.guard()
        link.requireSecurity()
        send(1u, material.authorization)
        try {
            transfer(port.root, context, 580)
        } finally { withContext(NonCancellable) { port.control.release(context.transportSessionId) } }
    }

    private fun terminal(context: Context, id: ULong, raw: ByteArray): Boolean =
        link.codec.localWiFi("terminal", Field.bytes(30, raw), Field.unsigned(128, id),
            Field.unsigned(130, context.ciphertextLength)).requiredBoolean(98)

    private suspend fun requireTerminal(context: Context, id: ULong) {
        if (!terminal(context, id, link.read(Gatt.StorageService, Gatt.TransferStatusV2))) localCleanupUncertain()
    }

    suspend fun confirmAndVerify(context: Context, confirm: suspend () -> Unit) {
        link.check()
        val status = link.runtime.directSubscribe(deviceId, Gatt.StorageService, Gatt.TransferStatusV2)
        try {
            link.check()
            confirm()
            val observed = withTimeoutOrNull(5_000) {
                status.firstOrNull { terminal(context, context.transportSessionId, it) }
            }
            link.check()
            if (observed == null) requireTerminal(context, context.transportSessionId)
        } finally {
            if (link.ownsConnection()) withContext(NonCancellable) {
                withTimeout(5_000) { link.runtime.directUnsubscribe(deviceId, Gatt.StorageService, Gatt.TransferStatusV2) }
            }
        }
    }

    private fun PacketFields.evidence() = EncryptedUploadV2TransferEvidence(
        requiredULong(130), requiredBytes(144), requiredUShort(168), requiredBytes(142), requiredUInt(145),
    )

    private suspend fun exchange(command: String, reply: String): PacketFields = withTimeout(20_000) {
        link.write(Gatt.LocalWiFiService, Gatt.LocalWiFiControl, call(command).requiredBytes(33))
        var result: PacketFields
        do {
            val event = events.receive()
            link.check()
            result = call(reply, Field.bytes(30, event))
        } while (result.boolean(98) == false)
        result
    }

    suspend fun transfer(root: Path, context: Context, manifestLength: Int): EncryptedUploadV2CompletedTransferValue {
        var subscribed = false
        var shouldClose = false
        var collector: kotlinx.coroutines.Job? = null
        try {
            currentSession = context.transportSessionId
            return withTimeout(if (delivery == null) 270_000L else 7_200_000L) {
                val initial = begin(context, manifestLength)
                try {
                    link.check()
                    val stream = link.runtime.directSubscribe(deviceId, Gatt.LocalWiFiService, Gatt.LocalWiFiEvent)
                    subscribed = true
                    // Keep reading OFF during bounded cancellation cleanup.
                    collector = CoroutineScope(Dispatchers.IO).launch(start = CoroutineStart.UNDISPATCHED) {
                        try {
                            stream.collect {
                                link.check()
                                check(it.size in 1..512 && events.trySend(it.copyOf()).isSuccess)
                            }
                        } catch (error: Throwable) { events.close(error) }
                        finally { events.close() }
                    }
                    link.check()
                    val frame = port.control.openLocal(deviceId, context.transportSessionId) { receivingMarkers }
                    link.requireSecurity()
                    if (delivery != null) check(System.nanoTime() - issued < 30_000_000_000L)
                    val envelope = initial.requiredBytes(33)
                    try { send(initial.requiredUByte(151), envelope) }
                    finally { envelope.fill(0) }
                    shouldClose = true
                    exchange("query", "off")
                    exchange("prepare", "prepared")
                    withTimeout(20_000) {
                        do {
                            val value = frame()
                            link.check()
                        } while (!call("manifest", Field.bytes(30, value)).requiredBoolean(98))
                    }
                    if (marked) receiveMarkers(key(context), frame)
                    if (delivery != null) {
                        channel = LocalWiFiHandoverChannel(sessionCall, issued, initial.requiredInt(251))
                        delivery.register(context, initial.requiredBytes(23), call("register"), sessionCall)
                        link.check()
                    }
                } finally { initial.clear() }
                val file = download(root, key(context))
                val eof = if (delivery == null) exchange("finish", "eof") else checkNotNull(offlineEof)
                EncryptedUploadV2CompletedTransferValue(file, eof.requiredBytes(33), eof.evidence(), documents)
            }
        } catch (_: TimeoutCancellationException) {
            throw EncryptedUploadV2HostException(15u, false, message = "Local Wi-Fi transfer timed out")
        } catch (error: CancellationException) { throw error }
        catch (error: EncryptedUploadV2HostException) { throw error }
        catch (_: Exception) {
            throw EncryptedUploadV2HostException(17u, false, message = "Local Wi-Fi transfer failed")
        } finally {
            withContext(NonCancellable) {
                var clean = true
                if (shouldClose && channel?.dispatched != true) clean = runCatching { exchange("close", "closed") }.isSuccess
                if (handle != null) clean = runCatching { call("cancel") }.isSuccess && clean
                clean = runCatching { withTimeout(5_000) { collector?.cancelAndJoin() } }.isSuccess && clean
                if (subscribed && link.ownsConnection()) {
                    clean = runCatching {
                        withTimeout(5_000) {
                            link.runtime.directUnsubscribe(deviceId, Gatt.LocalWiFiService, Gatt.LocalWiFiEvent)
                        }
                    }.isSuccess && clean
                }
                if (!clean) localCleanupUncertain()
            }
        }
    }

    private suspend fun download(root: Path, key: String): Path {
        Files.createDirectories(root)
        val file = root.resolve(key + ".part")
        val journal = port.journals.read(key)?.also { require(it.size in 1..2048) }
        val prefix = call("prefix", journal?.let { Field.bytes(28, it) }).requiredULong(39)
        RandomAccessFile(file.toFile(), "rw").use { output ->
            require(output.length().toULong() >= prefix)
            val hash = digestPrefix(output, prefix.toLong())
            val plan = call("plan", journal?.let { Field.bytes(28, it) }, Field.unsigned(39, output.length().toULong()),
                Field.bytes(143, snapshot(hash, output)))
            require(plan.requiredULong(39) == prefix)
            output.setLength(prefix.toLong())
            output.fd.sync()
            FileChannel.open(root, StandardOpenOption.READ).use { it.force(true) }
            if (plan.requiredBoolean(98) || delivery != null) {
                val ready = exchange("open", "ready")
                try {
                    offlineEof = port.receive(plan, ready, { fields -> call("response", *fields) },
                        { call("reader_closed") }, { bytes ->
                        if (delivery == null) link.check() else delivery.guard()
                        val offset = call("chunk", Field.unsigned(150, bytes.size.toULong())).requiredULong(39)
                        require(offset == output.filePointer.toULong())
                        output.write(bytes)
                        output.fd.sync()
                        hash.update(bytes)
                        val proof = call("flushed", Field.unsigned(39, output.filePointer.toULong()),
                            Field.bytes(143, snapshot(hash, output)))
                        port.journals.write(key, proof.requiredBytes(28))
                        call("saved", Field.bytes(28, checkNotNull(port.journals.read(key))))
                    }, channel, {
                        link.check()
                        checkNotNull(delivery).transition("pending")
                        link.check()
                    }, {
                        try { checkNotNull(delivery).transition("active") }
                        finally { releaseAfterCommit() }
                    }, { eof -> checkNotNull(delivery).transition("downloaded", eof) })
                } finally { ready.clear() }
            }
        }
        return file
    }

    // Some Android providers do not implement clone(). Rehash the durable prefix in that case.
    private suspend fun snapshot(hash: MessageDigest, output: RandomAccessFile): ByteArray =
        try { (hash.clone() as MessageDigest).digest() }
        catch (_: CloneNotSupportedException) { digestPrefix(output, output.filePointer).digest() }

    private suspend fun digestPrefix(output: RandomAccessFile, length: Long): MessageDigest {
        val digest = MessageDigest.getInstance("SHA-256")
        output.seek(0)
        val buffer = ByteArray(65536)
        while (output.filePointer < length) {
            if (delivery == null) link.check() else delivery.guard()
            val count = minOf(buffer.size.toLong(), length - output.filePointer).toInt()
            output.readFully(buffer, 0, count)
            digest.update(buffer, 0, count)
        }
        return digest
    }
}

/** Validate ordinary receipt identity and, for a pair, the matching marker context before BLE.
 * The signed document must still be installed and verified by firmware. */
internal fun CoreModelMapper.validateLocalReceipt(authorization: ByteArray, receipt: ByteArray) {
    localWiFi("receipt", Field.bytes(58, authorization), Field.bytes(30, receipt))
}

/** Only after a fresh authenticated QUERY/OFF. Expired history is not evidence of past success.
 * Confirmation separately requires local EOF, publication, signed receipt and terminal STATUS_V2. */
internal fun checkLocalHistoryAfterIdle(result: PacketFields, expected: ByteArray?) {
    val link = result.optionalULong(264) ?: return
    if (link != 0uL) localCleanupUncertain()
    if (expected != null && (result.requiredInt(153) != 2 ||
            !MessageDigest.isEqual(expected, result.requiredBytes(30)))) localCleanupUncertain()
}

internal fun localCleanupUncertain(): Nothing =
    throw EncryptedUploadV2HostException(19u, false, message = "Local Wi-Fi cleanup is uncertain")
