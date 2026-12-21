package dev.bota.sdk.reactnative.localwifi

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.content.Intent
import android.os.Handler
import android.os.PowerManager
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import android.os.Looper
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

internal class BotaBleSessionModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName() = NAME
    private val main = Handler(Looper.getMainLooper())
    private val delays = mutableMapOf<String, Runnable>()
    private val activation = mutableListOf<Promise>()
    private var started = false
    private var starting = false
    private var wanted = false

    // BLE PLX lists clients owned by this instance. Android can retain the
    // physical link after process death. Never expose the system device list.
    @SuppressLint("MissingPermission") // Host owns Bluetooth permissions. Revocation is a lookup miss.
    @ReactMethod
    fun isGattConnected(peripheralId: String, promise: Promise) {
        val match = try {
            context.getSystemService(BluetoothManager::class.java)
                ?.getConnectedDevices(BluetoothProfile.GATT)
                ?.any { it.address.equals(peripheralId, ignoreCase = true) &&
                    it.bondState == BluetoothDevice.BOND_BONDED } == true
        } catch (_: RuntimeException) {
            false
        }
        Log.i(NAME, if (match) "Retained GATT link found" else "No retained GATT match")
        promise.resolve(match)
    }

    private fun release(token: String) {
        delays[token]?.let { main.removeCallbacks(it); it.run() }
    }

    @ReactMethod
    fun waitToRetryFor(token: String, ms: Double, promise: Promise) {
        main.post {
            if (!started || token in delays || !ms.isFinite() || ms !in 0.0..30000.0) {
                promise.reject("ble_retry_unavailable", "No active Bluetooth session for retry")
            } else {
                val finish = Runnable { delays.remove(token); promise.resolve(null) }
                delays[token] = finish
                main.postDelayed(finish, ms.toLong())
            }
        }
    }

    @ReactMethod
    fun cancelRetry(token: String, promise: Promise) {
        main.post { release(token); promise.resolve(null) }
    }

    // A promoted connectedDevice service is required. Do not try to start
    // another service from a background callback. The task shares the live
    // React instance and its GATT client. It never starts a second transfer.
    private var transfer: String? = null
    private var lock: PowerManager.WakeLock? = null
    private var observer: Promise? = null
    private val expire = Runnable { finishTransfer() }

    private fun finishTransfer() {
        if (transfer == null) return
        main.removeCallbacks(expire)
        transfer = null
        BotaBleSessionService.onLoss = null
        lock?.let { if (it.isHeld) runCatching { it.release() } }
        lock = null
        observer?.resolve(null)
        observer = null
    }

    @ReactMethod
    fun beginTransfer(token: String, promise: Promise) {
        main.post {
            if (!started || !BotaBleSessionService.promoted || transfer != null ||
                !context.hasActiveReactInstance()) {
                promise.resolve(false)
                return@post
            }
            transfer = token
            val limit = 15 * 60 * 1000L
            try {
                lock = context.getSystemService(PowerManager::class.java)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Bota:BluetoothTransfer")
                lock!!.acquire(limit)
                BotaBleSessionService.onLoss = { finishTransfer() }
                main.postDelayed(expire, limit)
                val args = Arguments.createMap().apply { putString("token", token) }
                HeadlessJsTaskContext.getInstance(context).startTask(
                    HeadlessJsTaskConfig("BotaBluetoothTransfer", args, limit + 5000L, true)
                )
                promise.resolve(true)
            } catch (_: RuntimeException) {
                finishTransfer()
                promise.resolve(false)
            }
        }
    }

    @ReactMethod
    fun watchTransfer(token: String, promise: Promise) {
        main.post {
            if (transfer != token || observer != null) promise.resolve(null)
            else observer = promise
        }
    }

    @ReactMethod
    fun endTransfer(token: String, promise: Promise) {
        main.post {
            if (transfer == token) finishTransfer()
            promise.resolve(null)
        }
    }

    @ReactMethod
    fun traceTransfer(token: String, stage: String, promise: Promise) {
        main.post {
            if (token == transfer && stage in setOf("policy", "catalog", "sdk_start", "first_positive_progress",
                    "awaiting_device_confirmation", "file_confirmed", "deferred", "failed", "finished")) {
                val interactive = context.getSystemService(PowerManager::class.java).isInteractive
                Log.i("BotaSync", "stage=$stage interactive=$interactive awake=${lock?.isHeld == true}")
            }
            promise.resolve(null)
        }
    }

    private fun stop() {
        finishTransfer()
        wanted = false
        delays.keys.toList().forEach(::release)
        activation.forEach { it.reject("ble_session_cancelled", "Bluetooth session stopped") }
        activation.clear()
        if (started) context.stopService(Intent(context, BotaBleSessionService::class.java))
        started = false
    }

    @ReactMethod
    fun setActive(active: Boolean, promise: Promise) {
        main.post {
            if (!active) { stop(); promise.resolve(null); return@post }
            wanted = true
            if (started) { promise.resolve(null); return@post }
            activation.add(promise)
            if (starting) return@post
            starting = true
            val confirmed: (RuntimeException?) -> Unit = { failure ->
                starting = false
                started = failure == null
                if (!wanted) stop()
                activation.forEach {
                    if (failure == null) it.resolve(null)
                    else it.reject("ble_session_service_unavailable", failure)
                }
                activation.clear()
            }
            BotaBleSessionService.onPromotion = confirmed
            try { context.startForegroundService(Intent(context, BotaBleSessionService::class.java)) }
            catch (error: RuntimeException) {
                BotaBleSessionService.onPromotion = null
                confirmed(error)
            }
        }
    }

    override fun invalidate() {
        main.post { stop() }
        super.invalidate()
    }

    companion object { const val NAME = "BotaBleSession" }
}
