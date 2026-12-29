package dev.bota.sdk.internal.host

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import dev.bota.sdk.internal.bluetooth.EncryptedUploadV2TransferControl
import dev.bota.sdk.internal.core.Field
import dev.bota.sdk.internal.core.PacketFields
import dev.bota.sdk.localwifi.LocalWiFiNetwork
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import dev.bota.sdk.localwifi.LocalWiFiHTTP

/** Only pinned device traffic uses the OS network lease. Cloud requests stay on the default route. */
internal class LocalWiFiPlatform(
    private val context: Context,
    val journals: JournalStore,
    val control: EncryptedUploadV2TransferControl,
    val secrets: JournalStore,
    val root: java.nio.file.Path,
    val refresh: suspend (dev.bota.sdk.EncryptedUploadV2ContextProvider) -> Unit,
) {
    fun available(): Boolean = Build.VERSION.SDK_INT >= 29 && listOf(
        Manifest.permission.INTERNET, Manifest.permission.ACCESS_NETWORK_STATE, Manifest.permission.CHANGE_NETWORK_STATE,
        Manifest.permission.ACCESS_WIFI_STATE, Manifest.permission.CHANGE_WIFI_STATE,
        if (Build.VERSION.SDK_INT >= 33 && context.applicationInfo.targetSdkVersion >= 33)
            Manifest.permission.NEARBY_WIFI_DEVICES else Manifest.permission.ACCESS_FINE_LOCATION,
    ).all { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    suspend fun receive(
        plan: PacketFields, ready: PacketFields,
        validate: (Array<Field?>) -> Unit,
        readerClosed: () -> Unit,
        persist: suspend (ByteArray) -> Unit,
        handover: LocalWiFiHandoverChannel?,
        pending: suspend () -> Unit,
        active: suspend () -> Unit,
        complete: suspend (PacketFields) -> Unit,
    ): PacketFields? {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(ready.requiredInt(251).toLong())
        val password = ready.requiredBytes(119)
        val lease = try { LocalWiFiNetwork.join(context, ready.requiredText(114), password.decodeToString()) }
        finally { password.fill(0) }
        try {
            runInterruptible { lease.ready.get(30, TimeUnit.SECONDS) }
            require(deadline - System.nanoTime() > 0)
            val ipv4 = ready.requiredBytes(249).joinToString(".") { it.toUByte().toString() }
            val token = ready.requiredBytes(253)
            val bearer = try { Base64.getUrlEncoder().withoutPadding().encodeToString(token) }
            finally { token.fill(0) }
            suspend fun <T> exchange(end: Long, work: suspend (LocalWiFiHTTP) -> T): T = coroutineScope {
                check(end > System.nanoTime())
                val reader = lease.reader(ipv4, ready.requiredInt(250), ready.requiredBytes(252), end)
                val task = async(Dispatchers.IO) { work(reader) }
                try { task.await() }
                finally {
                    withContext(NonCancellable) {
                        // Cancels a stalled GET before STOP opens a separate pinned socket.
                        reader.close()
                        task.join()
                    }
                }
            }
            suspend fun read(end: Long) = exchange(end) { reader ->
                val response = reader.open(plan.requiredText(247), plan.requiredULong(39).toString(),
                    plan.requiredText(248), bearer)
                val headers = response.values
                validate(arrayOf(
                    Field.unsigned(60, response.status.toULong()),
                    Field.unsigned(150, headers.getValue("content-length").toULong()),
                    Field.text(248, headers.getValue("etag")),
                    headers["content-range"]?.let { Field.text(254, it) },
                    headers["content-encoding"]?.let { Field.text(255, it) },
                ))
                while (true) {
                    val bytes = reader.read(65536) ?: break
                    try { persist(bytes) }
                    finally { bytes.fill(0) }
                }
            }
            if (handover == null) {
                read(deadline)
                readerClosed()
                return null
            }
            return handover.receive(deadline, { path, bytes, end ->
                exchange(end) { reader ->
                    val (headers, body) = reader.post(path, bytes)
                    headers.status to body
                }
            }, pending, active, complete) { end ->
                if (plan.requiredBoolean(98)) {
                    read(end)
                    readerClosed()
                }
            }
        } finally {
            try { lease.close() }
            catch (_: Exception) { localCleanupUncertain() }
        }
    }
}
