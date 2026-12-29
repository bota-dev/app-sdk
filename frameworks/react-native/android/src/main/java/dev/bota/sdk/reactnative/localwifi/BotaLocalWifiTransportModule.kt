package dev.bota.sdk.reactnative.localwifi

import android.Manifest
import android.app.Activity
import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.common.LifecycleState
import dev.bota.sdk.localwifi.LocalWiFiHTTP
import dev.bota.sdk.localwifi.LocalWiFiNetwork
import dev.bota.sdk.reactnative.NativeBotaLocalWifiTransportSpec
import java.io.IOException
import java.net.ProtocolException
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.locks.ReentrantLock
import javax.net.ssl.SSLException
import kotlin.concurrent.withLock
import org.json.JSONObject

internal class PhoneWifiDisabled : IllegalStateException()
internal class WifiTransferInterrupted : IllegalStateException()
internal class WifiLeaseLost : IllegalStateException()

internal fun checkPhoneWifi(state: Int?) {
    // isWifiEnabled also returns false while enabling or when the state is unknown.
    if (state == WifiManager.WIFI_STATE_DISABLED || state == WifiManager.WIFI_STATE_DISABLING) {
        throw PhoneWifiDisabled()
    }
}

internal fun awaitWifiNetwork(ready: CompletableFuture<*>, timeoutNanos: Long, phoneState: () -> Int?) {
    try {
        ready.get(timeoutNanos, TimeUnit.NANOSECONDS)
    } catch (unavailable: ExecutionException) {
        // onUnavailable has several causes. Recheck the switch in case it changed during selection.
        checkPhoneWifi(phoneState())
        throw unavailable
    }
}

/** All joins require a visible host. Only an already promoted transfer may outlive it. */
internal class BotaLocalWifiTransportModule(private val context: ReactApplicationContext) :
    NativeBotaLocalWifiTransportSpec(context), LifecycleEventListener {
    private val registry = Any()
    private val main = Handler(Looper.getMainLooper())
    private val workers = Executors.newCachedThreadPool()
    private var current: Entry? = null
    // A system callback may finish native cleanup before the next JS read. Keep only
    // the interrupted lease ID, never its network, credentials or an old service.
    private var interruptedId: String? = null
    private var interruptedHandover = false
    @Volatile private var destroyed = false
    @Volatile private var resumed = context.lifecycleState == LifecycleState.RESUMED

    internal class Entry(val id: String, private val release: (Entry) -> Unit = {}) {
        val lock = ReentrantLock()
        val idle = lock.newCondition()
        var retiring = false
        var interrupted = false
            private set
        var readerRetiring = false
        var joined = false
        var joining = false
        var opened = false
        var handover = false
        var readerActive = false
        var deadline = 0L
        var expiresAtRealtime = Long.MAX_VALUE
        var network: LocalWiFiNetwork? = null
        var http: LocalWiFiHTTP? = null
        private val promotion = CompletableFuture<Boolean>()
        val protectedTransfer: Boolean get() = lock.withLock { !retiring && promotion.getNow(false) }

        fun canPromote() = lock.withLock {
            joined && !retiring && !promotion.isDone && System.nanoTime() < deadline
        }
        fun promoted(): Boolean = lock.withLock { canPromote() && promotion.complete(true) }
        fun foregroundOnly() { promotion.complete(false) }
        fun awaitPromotion(maximumNanos: Long): Boolean {
            try {
                return promotion.get(minOf(deadline - System.nanoTime(), maximumNanos), TimeUnit.NANOSECONDS)
            } catch (_: TimeoutException) {
                foregroundOnly()
                return protectedTransfer
            }
        }
        fun expired(elapsedMs: Long) = System.nanoTime() >= deadline || elapsedMs >= expiresAtRealtime

        fun interruptedDuring(error: Exception, elapsedMs: Long): Boolean {
            if (error is SSLException || error is ProtocolException || error is SecurityException ||
                error is IllegalArgumentException || error is PhoneWifiDisabled) return false
            val termination = lock.withLock {
                if (!joined) return false
                if (retiring) return interrupted
                if (expired(elapsedMs)) return true
                network?.termination
            } ?: return false
            // onLost closes sockets before it completes termination. Give an in-flight read
            // a brief chance to observe that explicit signal. An IO error alone is insufficient.
            if (error is IOException && !termination.isDone) {
                try { termination.get(200, TimeUnit.MILLISECONDS) }
                catch (_: TimeoutException) { return false }
                catch (_: ExecutionException) { return false }
                catch (_: InterruptedException) { Thread.currentThread().interrupt(); return false }
            }
            return lock.withLock {
                if (retiring) interrupted else termination.isDone && !termination.isCompletedExceptionally
            }
        }
        fun retire(keepPendingJoin: Boolean = false, keepProtected: Boolean = false,
                   systemInterruption: Boolean = false): Boolean = lock.withLock {
            if (retiring || (keepPendingJoin && joining && !joined) ||
                (keepProtected && protectedTransfer && System.nanoTime() < deadline)) return false
            retiring = true
            interrupted = joined && systemInterruption
            readerRetiring = true
            foregroundOnly()
            idle.signalAll()
            release(this)
            true
        }
        fun completeJoin(isResumed: () -> Boolean, verifyForeground: () -> Unit) = lock.withLock {
            // onAvailable can arrive before the picker has returned the Activity to RESUMED.
            val resumeDeadline = minOf(deadline, System.nanoTime() + TimeUnit.SECONDS.toNanos(30))
            while (!retiring && !isResumed()) {
                val remaining = resumeDeadline - System.nanoTime()
                check(remaining > 0)
                idle.awaitNanos(remaining)
            }
            check(!retiring && System.nanoTime() < deadline)
            verifyForeground()
            joined = true
        }
        fun closeReader() {
            val captured = lock.withLock { readerRetiring = true; http }
            captured?.close()
            lock.withLock {
                while (readerActive) idle.awaitUninterruptibly()
                http = null
                if (handover && !retiring) { opened = false; readerRetiring = false }
            }
        }
        fun close() {
            retire()
            closeReader()
            val captured = lock.withLock { network }
            captured?.close()
            lock.withLock {
                while (joining) idle.awaitUninterruptibly()
                network = null
            }
        }
        fun <T> reading(make: (() -> LocalWiFiHTTP)? = null, body: (LocalWiFiHTTP) -> T): T {
            val reader = lock.withLock {
                check(!retiring && !readerRetiring && !readerActive && joined)
                if (make != null) { check(!opened); opened = true; http = make() }
                val reader = checkNotNull(http)
                readerActive = true
                reader
            }
            try {
                val result = body(reader)
                lock.withLock { check(!retiring && !readerRetiring) }
                return result
            }
            finally { lock.withLock { readerActive = false; idle.signalAll() } }
        }
    }
    private val application = context.applicationContext as Application
    private val activityLifecycle = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityStopped(activity: Activity) {
            if (activity === context.currentActivity) retireCurrent(keepProtected = true, systemInterruption = true)
        }
        override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
        override fun onActivityStarted(activity: Activity) = Unit
        override fun onActivityResumed(activity: Activity) = Unit
        override fun onActivityPaused(activity: Activity) = Unit
        override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
        override fun onActivityDestroyed(activity: Activity) = Unit
    }
    init {
        application.registerActivityLifecycleCallbacks(activityLifecycle)
        context.addLifecycleEventListener(this)
    }
    override fun getName(): String = NAME
    private fun phoneWifiState(): Int? = context.applicationContext.getSystemService(WifiManager::class.java)?.wifiState
    private fun foreground() {
        check(resumed && context.lifecycleState == LifecycleState.RESUMED)
        checkPermissions()
    }
    private fun checkPermissions() {
        check(!destroyed && Build.VERSION.SDK_INT >= 29)
        val permissions = listOf(Manifest.permission.INTERNET, Manifest.permission.ACCESS_NETWORK_STATE,
            Manifest.permission.CHANGE_NETWORK_STATE, Manifest.permission.ACCESS_WIFI_STATE, Manifest.permission.CHANGE_WIFI_STATE,
            if (Build.VERSION.SDK_INT >= 33 && context.applicationInfo.targetSdkVersion >= 33)
                Manifest.permission.NEARBY_WIFI_DEVICES else Manifest.permission.ACCESS_FINE_LOCATION)
        check(permissions.all { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED })
    }
    private fun checkTransfer(owner: Entry) {
        check(!owner.expired(SystemClock.elapsedRealtime()))
        if (owner.protectedTransfer) checkPermissions() else foreground()
        checkPhoneWifi(phoneWifiState())
    }
    private fun protect(owner: Entry): String? {
        // Both Activity callbacks and service starts run on the main looper. Never block it
        // waiting for onStartCommand, or assume a successful start request means promotion.
        if (!main.post {
            BotaWifiTransferService.request(application, owner, verify = {
                foreground()
                check(SystemClock.elapsedRealtime() < owner.expiresAtRealtime)
                val activity = checkNotNull(context.currentActivity)
                check(!activity.isFinishing && !activity.isDestroyed)
            }, lost = { retire(owner, systemInterruption = true) })
        }) owner.foregroundOnly()
        val promoted = owner.awaitPromotion(TimeUnit.SECONDS.toNanos(3))
        if (!promoted) main.post { BotaWifiTransferService.release(application, owner) }
        owner.lock.withLock { check(!owner.retiring); checkTransfer(owner) }
        return if (promoted) "foreground_service" else null
    }
    private fun monitor(owner: Entry) {
        // Also bound a lease when JS is suspended and no read is pending.
        main.postDelayed(object : Runnable {
            override fun run() {
                if (owner.lock.withLock { owner.retiring }) return
                try {
                    checkTransfer(owner)
                    if (owner.protectedTransfer) BotaWifiTransferService.checkNotification(application)
                } catch (_: RuntimeException) {
                    retire(owner, systemInterruption = owner.expired(SystemClock.elapsedRealtime()))
                    return
                }
                main.postDelayed(this, 1000L)
            }
        }, 1000L)
    }
    private fun invoke(promise: Promise, action: () -> Any?) {
        try { workers.execute {
            try { promise.resolve(action()) }
            catch (_: SSLException) { promise.reject("invalid_certificate", "Local WiFi TLS verification failed.") }
            catch (_: WifiLeaseLost) { promise.reject("local_wifi_lease_lost", "Local WiFi association lost.") }
            catch (_: WifiTransferInterrupted) { promise.reject("local_wifi_interrupted", "The connected Wi-Fi transfer was interrupted.") }
            catch (_: PhoneWifiDisabled) { promise.reject("local_wifi_disabled", "Turn on Wi-Fi on your phone and try again.") }
            catch (_: Exception) { promise.reject("local_wifi_unavailable", "Local WiFi operation failed") }
        } } catch (_: Exception) { promise.reject("local_wifi_unavailable", "Local WiFi transport unavailable") }
    }
    private fun entry(id: String): Entry = synchronized(registry) { checkNotNull(current?.takeIf { it.id == id }) }
    private fun connected(handle: String, promise: Promise, action: (Entry) -> Any?) = invoke(promise) {
        val owner = synchronized(registry) {
            if (interruptedId == handle) {
                if (interruptedHandover) throw WifiLeaseLost()
                throw WifiTransferInterrupted()
            }
            checkNotNull(current?.takeIf { it.id == handle })
        }
        try {
            checkTransfer(owner)
            action(owner)
        } catch (error: Exception) {
            val handover = owner.lock.withLock { owner.handover }
            if (!owner.interruptedDuring(error, SystemClock.elapsedRealtime())) {
                if (handover && error is IOException && error !is SSLException && error !is ProtocolException) {
                    throw WifiTransferInterrupted()
                }
                throw error
            }
            retire(owner, systemInterruption = true)
            if (handover) throw WifiLeaseLost()
            throw WifiTransferInterrupted()
        }
    }
    private fun input(json: String): JSONObject { require(json.length <= 4096); return JSONObject(json) }
    override fun preflight(promise: Promise) = invoke(promise) {
        synchronized(registry) { foreground(); check(current == null) }
        checkPhoneWifi(phoneWifiState())
        null
    }
    override fun createLease(promise: Promise) = invoke(promise) {
        foreground()
        synchronized(registry) {
            foreground()
            check(!destroyed && current == null)
            Entry(UUID.randomUUID().toString()) { owner ->
                main.post { BotaWifiTransferService.release(application, owner) }
            }.also { interruptedId = null; current = it }.id
        }
    }
    override fun join(handle: String, inputJSON: String, promise: Promise) = invoke(promise) {
        foreground()
        checkPhoneWifi(phoneWifiState())
        val data = input(inputJSON)
        val requested = data.getDouble("remainingMs")
        require(requested.isFinite() && requested > 0 && requested <= 4_294_967_295_000.0)
        // The host passes the lesser of READY and the remaining control lease. Never
        // keep a service alive beyond one control attempt, even if JS is suspended.
        val remaining = minOf(requested, TimeUnit.SECONDS.toMillis(270).toDouble())
        val owner = entry(handle)
        val network = owner.lock.withLock {
            check(!owner.retiring && !owner.joining && owner.network == null && !owner.joined)
            foreground()
            owner.deadline = System.nanoTime() + (remaining * 1_000_000).toLong()
            // System.nanoTime() pauses in deep sleep. A suspended host cannot extend a lease.
            owner.expiresAtRealtime = SystemClock.elapsedRealtime() + remaining.toLong()
            LocalWiFiNetwork.join(context, data.getString("ssid"), data.getString("password")).also {
                owner.network = it; owner.joining = true
            }
        }
        try {
            awaitWifiNetwork(network.ready, owner.deadline - System.nanoTime(), ::phoneWifiState)
            owner.completeJoin({ resumed && context.lifecycleState == LifecycleState.RESUMED }, ::foreground)
            network.termination.whenComplete { _, failure -> retire(owner, systemInterruption = failure == null) }
            val result = protect(owner)
            monitor(owner)
            result
        } catch (failure: Exception) {
            retire(owner)
            throw failure
        } finally { owner.lock.withLock { owner.joining = false; owner.idle.signalAll() } }
    }
    override fun commitHandover(handle: String, remainingMs: Double, promise: Promise) = connected(handle, promise) { owner ->
        require(remainingMs.isFinite() && remainingMs > 0 && remainingMs <= 7_200_000.0)
        owner.lock.withLock {
            check(owner.joined && !owner.retiring && !owner.readerRetiring && !owner.handover &&
                !owner.opened && !owner.readerActive && !owner.expired(SystemClock.elapsedRealtime()))
            owner.handover = true
            owner.deadline = System.nanoTime() + (remainingMs * 1_000_000).toLong()
            owner.expiresAtRealtime = SystemClock.elapsedRealtime() + remainingMs.toLong()
        }
        null
    }
    override fun post(handle: String, inputJSON: String, promise: Promise) = connected(handle, promise) { owner ->
        val data = input(inputJSON)
        val hex = data.getString("spkiHex")
        val timeout = data.getDouble("timeoutMs")
        require(hex.matches(Regex("[0-9a-f]{64}")) && timeout.isFinite() && timeout > 0 && timeout <= 10_000)
        val pin = hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        val reader = owner.lock.withLock {
            check(owner.joined && !owner.retiring && !owner.readerRetiring && !owner.readerActive && !owner.opened && owner.http == null)
            val deadline = minOf(owner.deadline, System.nanoTime() + (timeout * 1_000_000).toLong())
            checkNotNull(owner.network).reader(data.getString("ipv4"), data.getInt("port"), pin, deadline).also {
                owner.http = it; owner.readerActive = true
            }
        }
        try {
            val (headers, bytes) = reader.post(data.getString("path"), Base64.decode(data.getString("body"), Base64.NO_WRAP))
            owner.lock.withLock { check(!owner.retiring && !owner.readerRetiring) }
            JSONObject().put("status", headers.status).put("contentType", headers.values["content-type"])
                .put("body", Base64.encodeToString(bytes, Base64.NO_WRAP)).toString()
        } finally {
            try { reader.close() } finally {
                owner.lock.withLock { owner.http = null; owner.readerActive = false; owner.idle.signalAll() }
            }
        }
    }
    override fun open(handle: String, inputJSON: String, promise: Promise) = connected(handle, promise) { owner ->
        val data = input(inputJSON)
        val pinHex = data.getString("spkiHex")
        require(pinHex.matches(Regex("[0-9a-f]{64}")))
        val pin = pinHex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        owner.reading(make = {
            checkNotNull(owner.network).reader(data.getString("ipv4"), data.getInt("port"), pin, owner.deadline)
        }) { reader ->
            val response = reader.open(data.getString("path"), data.getString("offset"), data.getString("etag"), data.getString("bearer"))
            val result = JSONObject().put("status", response.status).put("headers", JSONObject(response.values)).toString()
            check(result.length <= 32_768)
            result
        }
    }
    override fun read(handle: String, maximumLength: Double, promise: Promise) = connected(handle, promise) { owner ->
        require(maximumLength.isFinite() && maximumLength == maximumLength.toInt().toDouble() && maximumLength in 1.0..65536.0)
        owner.reading { reader -> reader.read(maximumLength.toInt())?.let { Base64.encodeToString(it, Base64.NO_WRAP) } }
    }
    override fun closeReader(handle: String, promise: Promise) = invoke(promise) {
        synchronized(registry) { current?.takeIf { it.id == handle } }?.closeReader(); null
    }
    private fun close(handle: String) {
        val captured = synchronized(registry) { current?.takeIf { it.id == handle } } ?: return
        captured.close()
        synchronized(registry) { if (current === captured) current = null }
    }
    override fun closeLease(handle: String, promise: Promise) = invoke(promise) {
        close(handle)
        synchronized(registry) { if (interruptedId == handle) interruptedId = null }
        null
    }
    private fun retireCurrent(keepPendingJoin: Boolean = false, keepProtected: Boolean = false,
                              systemInterruption: Boolean = false) {
        val captured = synchronized(registry) { current } ?: return
        retire(captured, keepPendingJoin, keepProtected, systemInterruption)
    }
    private fun retire(captured: Entry, keepPendingJoin: Boolean = false, keepProtected: Boolean = false,
                       systemInterruption: Boolean = false) {
        // Keep retirement and submission atomic with respect to invalidate()/shutdown.
        synchronized(registry) {
            if (current !== captured || !captured.retire(keepPendingJoin, keepProtected, systemInterruption)) return
            if (captured.interrupted) {
                interruptedId = captured.id
                interruptedHandover = captured.handover
            }
            workers.execute {
                try { close(captured.id) } catch (_: Exception) { /* Retain the handle for explicit cleanup retry. */ }
            }
        }
    }
    override fun onHostResume() {
        resumed = true
        val owner = synchronized(registry) { current } ?: return
        owner.lock.withLock { owner.idle.signalAll() }
    }
    override fun onHostPause() {
        resumed = false
        // WifiNetworkSpecifier presents a system picker over the visible host Activity.
        retireCurrent(keepPendingJoin = true, keepProtected = true, systemInterruption = true)
    }
    override fun onHostDestroy() { resumed = false; retireCurrent() }
    override fun invalidate() {
        destroyed = true
        context.removeLifecycleEventListener(this)
        application.unregisterActivityLifecycleCallbacks(activityLifecycle)
        retireCurrent()
        workers.shutdown()
        super.invalidate()
    }
    companion object { const val NAME = "BotaLocalWifiTransport" }
}

/** Main-looper ownership. Delayed callbacks can only affect the lease that requested the service. */
internal class WifiServiceSlot {
    class Request(val owner: BotaLocalWifiTransportModule.Entry, val verify: () -> Unit, val lost: () -> Unit)
    var current: Request? = null
        private set
    fun claim(candidate: Request): Boolean {
        if (current != null || !candidate.owner.canPromote()) return false
        current = candidate
        return true
    }
    fun clear(owner: BotaLocalWifiTransportModule.Entry): Boolean {
        if (current?.owner !== owner) return false
        current = null
        return true
    }
}

/**
 * Optional, same-process connectedDevice service. A host opts in by declaring this service
 * non-exported with the foreground type and permissions. All registrations and lifecycle
 * callbacks are serialized on Android's main looper. Only the opaque lease ID crosses IPC.
 */
class BotaWifiTransferService : Service() {
    private var serving: WifiServiceSlot.Request? = null
    private var servingStartId = 0

    internal companion object {
        private const val CHANNEL = "bota_wifi_transfer"
        private const val NOTIFICATION = 62713
        private const val LEASE = "dev.bota.sdk.localwifi.LEASE"
        private val slot = WifiServiceSlot()

        fun checkNotification(application: Application) {
            // A visible notification is part of this opt-in. A denied or muted channel
            // keeps a new transfer foreground-only, without requesting runtime permissions.
            if (Build.VERSION.SDK_INT >= 33) {
                check(application.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED)
            }
            val manager = checkNotNull(application.getSystemService(NotificationManager::class.java))
            check(manager.areNotificationsEnabled())
            check(manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)
        }

        @Suppress("DEPRECATION")
        fun request(application: Application, owner: BotaLocalWifiTransportModule.Entry,
                    verify: () -> Unit, lost: () -> Unit) {
            val request = WifiServiceSlot.Request(owner, verify, lost)
            if (Build.VERSION.SDK_INT < 29 || !slot.claim(request)) {
                owner.foregroundOnly()
                return
            }
            try {
                val intent = Intent(application, BotaWifiTransferService::class.java).putExtra(LEASE, owner.id)
                val info = application.packageManager.getServiceInfo(checkNotNull(intent.component), 0)
                check(info.enabled && !info.exported && info.processName == Application.getProcessName())
                check(info.foregroundServiceType and ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE != 0)
                check(application.checkSelfPermission(Manifest.permission.FOREGROUND_SERVICE) == PackageManager.PERMISSION_GRANTED)
                if (Build.VERSION.SDK_INT >= 34) {
                    check(application.checkSelfPermission(Manifest.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE)
                        == PackageManager.PERMISSION_GRANTED)
                }
                checkNotification(application)
                verify()
                check(owner.canPromote())
                // While the Activity is visible, start normally and promote in onStartCommand.
                // A cancellation before promotion must not strand a mandatory foreground start.
                checkNotNull(application.startService(intent))
            } catch (_: Exception) {
                // Missing declaration, permission or platform refusal: leave the foreground path intact.
                slot.clear(owner)
                owner.foregroundOnly()
            }
        }

        fun release(application: Application, owner: BotaLocalWifiTransportModule.Entry) {
            if (!slot.clear(owner)) return
            try { application.stopService(Intent(application, BotaWifiTransferService::class.java)) }
            catch (_: RuntimeException) { /* This request is already fenced against late promotion. */ }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val candidate = slot.current
        if (candidate == null || candidate.owner.id != intent?.getStringExtra(LEASE) || Build.VERSION.SDK_INT < 29) {
            if (candidate == null) stopSelf(startId)
            return START_NOT_STICKY
        }
        if (serving === candidate) return START_NOT_STICKY
        try {
            candidate.verify()
            check(candidate.owner.canPromote())
            val manager = checkNotNull(getSystemService(NotificationManager::class.java))
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Wi-Fi transfers", NotificationManager.IMPORTANCE_LOW))
            checkNotification(application)
            val notification = Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setContentTitle("Wi-Fi transfer in progress")
                .setContentText("Transferring data from your connected device")
                .setOngoing(true)
                .setOnlyAlertOnce(true)
            if (Build.VERSION.SDK_INT >= 31) {
                notification.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            }
            startForeground(NOTIFICATION, notification.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
            check(candidate.owner.promoted())
            serving = candidate
            servingStartId = startId
        } catch (_: RuntimeException) {
            slot.clear(candidate.owner)
            candidate.owner.foregroundOnly()
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    private fun finishTransfer() {
        val request = serving ?: return
        serving = null
        if (slot.clear(request.owner)) request.lost()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (serving != null) {
            finishTransfer()
            stopSelf(servingStartId)
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        if (servingStartId == startId) finishTransfer()
        stopSelf(startId)
    }

    override fun onDestroy() {
        finishTransfer()
        super.onDestroy()
    }
}
