package dev.bota.sdk.internal.bluetooth

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.BroadcastReceiver
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.ParcelUuid
import java.util.IdentityHashMap
import java.util.UUID
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.suspendCancellableCoroutine

internal class AndroidDisconnectBuffer(private val capacity: Int = 64) {
    private val lock = Any()
    private val pending = ArrayDeque<ConfirmedBluetoothDisconnect>()
    private val subscribers = linkedSetOf<Channel<ConfirmedBluetoothDisconnect>>()
    private var closed = false

    fun offer(value: ConfirmedBluetoothDisconnect) = synchronized(lock) {
        if (closed) return@synchronized
        val overflow = BluetoothTransportException(507, "confirmed-disconnect buffer overflow")
        if (subscribers.isEmpty()) {
            if (pending.size >= capacity) {
                closed = true
                pending.clear()
            } else pending.addLast(value)
        } else {
            subscribers.filter { it.trySend(value).isFailure }.forEach {
                subscribers.remove(it)
                it.close(overflow)
            }
        }
    }

    fun flow(): Flow<ConfirmedBluetoothDisconnect> = flow {
        val channel = Channel<ConfirmedBluetoothDisconnect>(capacity)
        synchronized(lock) {
            if (closed) channel.close(BluetoothTransportException(507, "confirmed-disconnect buffer overflow"))
            else {
                subscribers += channel
                pending.forEach { channel.trySend(it) }
                pending.clear()
            }
        }
        try { for (value in channel) emit(value) } finally {
            synchronized(lock) { subscribers.remove(channel) }
            channel.cancel()
        }
    }

    fun close() = synchronized(lock) {
        closed = true
        subscribers.forEach { it.close() }
        subscribers.clear()
        pending.clear()
    }
}

internal class AndroidNotificationBuffer(private val generation: Long, private val capacity: Int = 64) {
    private val lock = Any()
    private val pending = ArrayDeque<BluetoothNotification>()
    private val subscribers = linkedSetOf<Channel<BluetoothNotification>>()
    private var closed = false
    private var terminalError: Throwable? = null

    fun offer(value: ByteArray) {
        val overflow = BluetoothTransportException(507, "notification buffer overflow")
        synchronized(lock) {
            if (closed) return
            if (value.size > MaximumNotificationBytes) {
                failLocked(overflow)
            } else if (subscribers.isEmpty()) {
                if (pending.size >= capacity) failLocked(overflow) else pending.addLast(BluetoothNotification(generation, value))
            } else {
                val failed = subscribers.filter { it.trySend(BluetoothNotification(generation, value)).isFailure }
                failed.forEach {
                    subscribers.remove(it)
                    it.close(overflow)
                }
            }
        }
    }

    fun fail(error: Throwable) = synchronized(lock) { if (!closed) failLocked(error) }

    fun close() = synchronized(lock) {
        if (!closed) {
            closed = true
            subscribers.forEach { it.close() }
            subscribers.clear()
            pending.clear()
        }
    }

    fun flow(): Flow<BluetoothNotification> = flow {
        val channel = Channel<BluetoothNotification>(capacity)
        synchronized(lock) {
            val error = terminalError
            if (closed) channel.close(error) else {
                subscribers += channel
                pending.forEach { channel.trySend(it) }
                pending.clear()
            }
        }
        try {
            for (value in channel) emit(value)
        } finally {
            synchronized(lock) { subscribers.remove(channel) }
            channel.cancel()
        }
    }

    private fun failLocked(error: Throwable) {
        closed = true
        terminalError = error
        subscribers.forEach { it.close(error) }
        subscribers.clear()
        pending.clear()
    }

    private companion object {
        const val MaximumNotificationBytes: Int = 512
    }
}

internal interface AndroidBluetoothPlatform : AutoCloseable {
    val apiLevel: Int
    suspend fun connectedAdvertisements(): List<BluetoothAdvertisement>
    fun scan(allowDuplicates: Boolean): Flow<BluetoothAdvertisement>
    suspend fun stopScan()
    suspend fun connect(peripheralId: String, generation: Long): GattResult<Unit>
    suspend fun requestMtu(peripheralId: String, generation: Long, mtu: Int): GattResult<Int>
    suspend fun ensureBond(peripheralId: String, generation: Long)
    suspend fun discoverServices(peripheralId: String, generation: Long): GattResult<GattDiscovery>
    suspend fun read(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
    ): GattResult<ByteArray>
    suspend fun write(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
        value: ByteArray,
        withResponse: Boolean,
        api: GattWriteApi,
        onSubmit: (() -> Unit)? = null,
    ): GattResult<Unit>
    suspend fun setNotification(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
        enabled: Boolean,
    ): GattResult<Unit>
    suspend fun writeCccd(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
        enabled: Boolean,
        api: GattWriteApi,
    ): GattResult<Unit>
    suspend fun notifications(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
    ): Flow<BluetoothNotification>
    suspend fun disconnect(peripheralId: String, generation: Long): GattResult<Unit>
    suspend fun abortConnection(peripheralId: String, generation: Long)
    fun confirmedDisconnects(): Flow<ConfirmedBluetoothDisconnect> = kotlinx.coroutines.flow.emptyFlow()
    override fun close()
}

@SuppressLint("MissingPermission")
internal class FrameworkAndroidBluetoothPlatform(context: Context) : AndroidBluetoothPlatform {
    private data class OperationKey(val peripheralId: String, val generation: Long)
    private data class CharacteristicKey(
        val peripheralId: String,
        val generation: Long,
        val serviceUuid: UUID,
        val characteristicUuid: UUID,
    )

    private val applicationContext = context.applicationContext
    private val thread = HandlerThread("bota-bluetooth").apply { start() }
    private val handler = Handler(thread.looper)
    private val manager = applicationContext.getSystemService(BluetoothManager::class.java)
    private val devices = mutableMapOf<String, BluetoothDevice>()
    private val gatts = mutableMapOf<String, BluetoothGatt>()
    private val gattGenerations = IdentityHashMap<BluetoothGatt, Long>()
    private val connects = mutableMapOf<OperationKey, CancellableContinuation<GattResult<Unit>>>()
    private val mtus = mutableMapOf<OperationKey, CancellableContinuation<GattResult<Int>>>()
    private val bonds = mutableMapOf<OperationKey, CancellableContinuation<Unit>>()
    private val discoveries = mutableMapOf<OperationKey, CancellableContinuation<GattResult<GattDiscovery>>>()
    private val reads = mutableMapOf<CharacteristicKey, CancellableContinuation<GattResult<ByteArray>>>()
    private val writes = mutableMapOf<CharacteristicKey, CancellableContinuation<GattResult<Unit>>>()
    private val descriptors = mutableMapOf<CharacteristicKey, CancellableContinuation<GattResult<Unit>>>()
    private val disconnects = mutableMapOf<OperationKey, CancellableContinuation<GattResult<Unit>>>()
    private val confirmedDisconnects = AndroidDisconnectBuffer()
    private val notificationStreams = mutableMapOf<CharacteristicKey, AndroidNotificationBuffer>()
    private var scanCallback: ScanCallback? = null
    private var closeScan: (() -> Unit)? = null
    private var gattCallback: BluetoothGattCallback? = null
    private var closed = false
    private val adapterReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (closed) return
            if (intent.action == BluetoothDevice.ACTION_BOND_STATE_CHANGED) {
                @Suppress("DEPRECATION")
                val device = intent.getParcelableExtra<BluetoothDevice>(BluetoothDevice.EXTRA_DEVICE) ?: return
                val gatt = gatts[device.address] ?: return
                val key = OperationKey(device.address, gattGenerations[gatt] ?: return)
                val waiting = bonds[key] ?: return
                when (intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.ERROR)) {
                    BluetoothDevice.BOND_BONDED -> {
                        bonds.remove(key)
                        waiting.resume(Unit)
                    }
                    BluetoothDevice.BOND_NONE -> {
                        bonds.remove(key)
                        waiting.resumeWithException(BluetoothTransportException(403, "BLE pairing rejected"))
                    }
                }
                return
            }
            if (intent.action != BluetoothAdapter.ACTION_STATE_CHANGED) return
            val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
            if (state != BluetoothAdapter.STATE_TURNING_OFF && state != BluetoothAdapter.STATE_OFF) return
            // A delayed OFF broadcast must not retire a session created after Bluetooth was restored.
            if (manager.adapter?.isEnabled == true) return
            stopScanOnHandler()
            gatts.values.toList().forEach { completeDisconnection(it, BluetoothGatt.GATT_SUCCESS) }
        }
    }

    init {
        val filter = IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED).apply {
            addAction(BluetoothDevice.ACTION_BOND_STATE_CHANGED)
        }
        // Protected system actions sent by the privileged Bluetooth process.
        if (Build.VERSION.SDK_INT >= 33) {
            applicationContext.registerReceiver(adapterReceiver, filter, null, handler, Context.RECEIVER_EXPORTED)
        } else {
            applicationContext.registerReceiver(adapterReceiver, filter, null, handler)
        }
    }

    override val apiLevel: Int = Build.VERSION.SDK_INT

    override suspend fun connectedAdvertisements(): List<BluetoothAdvertisement> = onHandler {
        manager.getConnectedDevices(BluetoothProfile.GATT).map { device ->
            devices[device.address] = device
            BluetoothAdvertisement(device.address, device.name, 0, null)
        }
    }

    override fun scan(allowDuplicates: Boolean): Flow<BluetoothAdvertisement> = callbackFlow {
        handler.post {
            try {
                stopScanOnHandler()
                val callback = object : ScanCallback() {
                    override fun onScanResult(callbackType: Int, result: ScanResult) {
                        handler.post {
                            devices[result.device.address] = result.device
                            trySend(result.advertisement())
                        }
                    }

                    override fun onBatchScanResults(results: MutableList<ScanResult>) {
                        results.forEach { onScanResult(ScanSettings.CALLBACK_TYPE_ALL_MATCHES, it) }
                    }

                    override fun onScanFailed(errorCode: Int) {
                        handler.post { close(BluetoothTransportException(errorCode, "BLE scan failed")) }
                    }
                }
                scanCallback = callback
                closeScan = { close() }
                val filters = BotaBluetoothUUIDs.BotaServices.map { service ->
                    ScanFilter.Builder().setServiceUuid(ParcelUuid(service)).build()
                } + ScanFilter.Builder().setManufacturerData(BotaBluetoothUUIDs.ManufacturerId, byteArrayOf()).build()
                val settings = ScanSettings.Builder()
                    .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                    .setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES)
                    .build()
                manager.adapter.bluetoothLeScanner.startScan(filters, settings, callback)
            } catch (error: Throwable) {
                close(error)
            }
        }
        awaitClose { handler.post { stopScanOnHandler() } }
    }

    override suspend fun stopScan() = onHandler { stopScanOnHandler() }

    override suspend fun connect(peripheralId: String, generation: Long): GattResult<Unit> =
        suspendCancellableCoroutine { continuation ->
            handler.post {
                try {
                    if (closed) throw BluetoothTransportException(499, "closed")
                    if (manager.adapter?.isEnabled != true) throw BluetoothTransportException(503, "Bluetooth adapter is not on")
                    val device = devices[peripheralId] ?: manager.adapter.getRemoteDevice(peripheralId).also {
                        devices[peripheralId] = it
                    }
                    val key = OperationKey(peripheralId, generation)
                    connects.remove(key)?.cancel()
                    connects[key] = continuation
                    val gatt = device.connectGatt(
                        applicationContext,
                        false,
                        callbackOnHandler(),
                        BluetoothDevice.TRANSPORT_LE,
                        BluetoothDevice.PHY_LE_1M_MASK,
                        handler,
                    )
                    gatts.put(peripheralId, gatt)?.let { oldGatt ->
                        oldGatt.disconnect()
                        completeDisconnection(oldGatt, ImmediateFailure)
                    }
                    gattGenerations[gatt] = generation
                    continuation.invokeOnCancellation {
                        handler.post {
                            if (gattGenerations[gatt] == generation) {
                                gatt.disconnect()
                                completeDisconnection(gatt, ImmediateFailure)
                            }
                        }
                    }
                } catch (error: Throwable) {
                    connects.remove(OperationKey(peripheralId, generation))
                    continuation.resumeWithException(error)
                }
            }
        }

    override suspend fun requestMtu(peripheralId: String, generation: Long, mtu: Int): GattResult<Int> =
        pending(peripheralId, generation, mtus) { gatt -> gatt.requestMtu(mtu) }

    override suspend fun ensureBond(peripheralId: String, generation: Long): Unit =
        suspendCancellableCoroutine { continuation ->
            handler.post {
                if (!continuation.isActive) return@post
                val key = OperationKey(peripheralId, generation)
                try {
                    val device = requireGatt(peripheralId, generation).device
                    check(key !in bonds)
                    bonds[key] = continuation
                    continuation.invokeOnCancellation { handler.post { bonds.remove(key, continuation) } }
                    when (device.bondState) {
                        BluetoothDevice.BOND_BONDED -> {
                            bonds.remove(key)
                            continuation.resume(Unit)
                        }
                        BluetoothDevice.BOND_BONDING -> Unit
                        BluetoothDevice.BOND_NONE -> if (!device.createBond()) {
                            throw BluetoothTransportException(403, "BLE pairing did not start")
                        }
                        else -> throw BluetoothTransportException(403, "BLE pairing state unavailable")
                    }
                } catch (error: Throwable) {
                    bonds.remove(key, continuation)
                    continuation.resumeWithException(error)
                }
            }
        }

    override suspend fun discoverServices(peripheralId: String, generation: Long): GattResult<GattDiscovery> =
        pending(peripheralId, generation, discoveries, BluetoothGatt::discoverServices)

    override suspend fun read(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
    ): GattResult<ByteArray> {
        val key = CharacteristicKey(peripheralId, generation, serviceUuid, characteristicUuid)
        return pending(key, reads) { gatt, characteristic -> gatt.readCharacteristic(characteristic) }
    }

    override suspend fun write(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
        value: ByteArray,
        withResponse: Boolean,
        api: GattWriteApi,
        onSubmit: (() -> Unit)?,
    ): GattResult<Unit> {
        val key = CharacteristicKey(peripheralId, generation, serviceUuid, characteristicUuid)
        return suspendCancellableCoroutine { continuation ->
            handler.post {
                if (!continuation.isActive) return@post
                try {
                    val (gatt, characteristic) = characteristic(key)
                    writes.remove(key)?.cancel()
                    writes[key] = continuation
                    continuation.invokeOnCancellation {
                        handler.post {
                            if (writes[key] === continuation) {
                                writes.remove(key)
                                // Android cannot cancel an issued write. Retire this session before retry.
                                gatt.disconnect()
                                completeDisconnection(gatt, ImmediateFailure)
                            }
                        }
                    }
                    // NO_RESPONSE still has a local Android completion callback; initiation is not completion.
                    onSubmit?.invoke()
                    val status = writeCharacteristic(gatt, characteristic, value, withResponse, api)
                    if (status != BluetoothGatt.GATT_SUCCESS) {
                        writes.remove(key)?.resume(GattResult(generation, status, Unit))
                    }
                } catch (error: Throwable) {
                    writes.remove(key)
                    continuation.resumeWithException(error)
                }
            }
        }
    }

    override suspend fun setNotification(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
        enabled: Boolean,
    ): GattResult<Unit> = onHandler {
        val key = CharacteristicKey(peripheralId, generation, serviceUuid, characteristicUuid)
        val (gatt, characteristic) = characteristic(key)
        if (enabled) {
            if (key !in notificationStreams) notificationStreams[key] = AndroidNotificationBuffer(generation, NotificationBufferCapacity)
        } else {
            notificationStreams.remove(key)?.close()
        }
        val status = if (gatt.setCharacteristicNotification(characteristic, enabled)) 0 else ImmediateFailure
        GattResult(generation, status, Unit)
    }

    override suspend fun writeCccd(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
        enabled: Boolean,
        api: GattWriteApi,
    ): GattResult<Unit> {
        val key = CharacteristicKey(peripheralId, generation, serviceUuid, characteristicUuid)
        return suspendCancellableCoroutine { continuation ->
            handler.post {
                try {
                    val (gatt, characteristic) = characteristic(key)
                    val descriptor = characteristic.getDescriptor(BotaBluetoothUUIDs.Cccd)
                        ?: throw BluetoothTransportException(404, "CCCD was not discovered")
                    descriptors.remove(key)?.cancel()
                    descriptors[key] = continuation
                    continuation.invokeOnCancellation { handler.post { descriptors.remove(key) } }
                    val value = if (enabled) BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                        else BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE
                    val started = if (api == GattWriteApi.Api33 && Build.VERSION.SDK_INT >= 33) {
                        gatt.writeDescriptor(descriptor, value) == BluetoothStatusCodes.SUCCESS
                    } else {
                        @Suppress("DEPRECATION")
                        descriptor.value = value
                        @Suppress("DEPRECATION")
                        gatt.writeDescriptor(descriptor)
                    }
                    if (!started) descriptors.remove(key)?.resume(GattResult(generation, ImmediateFailure, Unit))
                } catch (error: Throwable) {
                    descriptors.remove(key)
                    continuation.resumeWithException(error)
                }
            }
        }
    }

    override suspend fun notifications(
        peripheralId: String,
        generation: Long,
        serviceUuid: UUID,
        characteristicUuid: UUID,
    ): Flow<BluetoothNotification> {
        val key = CharacteristicKey(peripheralId, generation, serviceUuid, characteristicUuid)
        val stream = onHandler { notificationStreams[key] }
            ?: throw BluetoothTransportException(404, "notification stream was not enabled")
        return stream.flow()
    }

    override suspend fun disconnect(peripheralId: String, generation: Long): GattResult<Unit> =
        suspendCancellableCoroutine { continuation ->
            handler.post {
                val key = OperationKey(peripheralId, generation)
                val gatt = gatts[peripheralId]
                if (gatt == null || gattGenerations[gatt] != generation) {
                    continuation.resume(GattResult(generation, 0, Unit))
                    return@post
                }
                disconnects.remove(key)?.cancel()
                disconnects[key] = continuation
                continuation.invokeOnCancellation {
                    handler.post {
                        if (disconnects[key] === continuation) disconnects.remove(key)
                        // Timeout/cancellation must release this client even if Android never calls back.
                        if (gattGenerations[gatt] == generation) completeDisconnection(gatt, ImmediateFailure)
                    }
                }
                gatt.disconnect()
            }
        }

    override suspend fun abortConnection(peripheralId: String, generation: Long) = onHandler {
        val gatt = gatts[peripheralId]
        if (gatt != null && gattGenerations[gatt] == generation) {
            try {
                gatt.disconnect()
            } finally {
                completeDisconnection(gatt, ImmediateFailure)
            }
        }
    }

    override fun confirmedDisconnects(): Flow<ConfirmedBluetoothDisconnect> = confirmedDisconnects.flow()

    override fun close() {
        handler.post {
            if (closed) return@post
            closed = true
            applicationContext.unregisterReceiver(adapterReceiver)
            stopScanOnHandler()
            confirmedDisconnects.close()
            gatts.values.toList().forEach {
                it.disconnect()
                completeDisconnection(it, 499)
            }
            notificationStreams.values.forEach { it.fail(BluetoothTransportException(499, "closed")) }
            notificationStreams.clear()
            thread.quitSafely()
        }
    }

    private fun callbackOnHandler(): BluetoothGattCallback = gattCallback ?: object : BluetoothGattCallback() {
        override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
            handler.post {
                val generation = gattGenerations[gatt] ?: return@post
                val key = OperationKey(gatt.device.address, generation)
                if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    connects.remove(key)?.resume(GattResult(generation, status, Unit))
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    completeDisconnection(gatt, status)
                }
            }
        }

        override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
            val generation = gattGenerations[gatt] ?: return
            mtus.remove(OperationKey(gatt.device.address, generation))?.resume(GattResult(generation, status, mtu))
        }

        override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
            val generation = gattGenerations[gatt] ?: return
            val services = gatt.services.map { it.uuid }.toSet()
            val characteristics = gatt.services.flatMap { service ->
                service.characteristics.map { GattCharacteristic(service.uuid, it.uuid) }
            }.toSet()
            discoveries.remove(OperationKey(gatt.device.address, generation))
                ?.resume(GattResult(generation, status, GattDiscovery(services, characteristics)))
        }

        @Deprecated("Legacy callback for Android 12 and below")
        @Suppress("DEPRECATION")
        override fun onCharacteristicRead(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            status: Int,
        ) = completeRead(gatt, characteristic, characteristic.value ?: byteArrayOf(), status)

        override fun onCharacteristicRead(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray,
            status: Int,
        ) = completeRead(gatt, characteristic, value, status)

        override fun onCharacteristicWrite(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            status: Int,
        ) {
            characteristicKey(gatt, characteristic)?.let { key ->
                writes.remove(key)?.resume(GattResult(key.generation, status, Unit))
            }
        }

        override fun onDescriptorWrite(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
            characteristicKey(gatt, descriptor.characteristic)?.let { key ->
                descriptors.remove(key)?.resume(GattResult(key.generation, status, Unit))
            }
        }

        @Deprecated("Legacy callback for Android 12 and below")
        @Suppress("DEPRECATION")
        override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic) =
            completeNotification(gatt, characteristic, characteristic.value ?: byteArrayOf())

        override fun onCharacteristicChanged(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray,
        ) = completeNotification(gatt, characteristic, value)
    }.also { gattCallback = it }

    private fun completeRead(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
        value: ByteArray,
        status: Int,
    ) {
        characteristicKey(gatt, characteristic)?.let { key ->
            reads.remove(key)?.resume(GattResult(key.generation, status, value.copyOf()))
        }
    }

    private fun completeNotification(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
        value: ByteArray,
    ) {
        characteristicKey(gatt, characteristic)?.let { key ->
            notificationStreams[key]?.offer(value)
        }
    }

    private fun characteristicKey(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
    ): CharacteristicKey? {
        val generation = gattGenerations[gatt] ?: return null
        return CharacteristicKey(gatt.device.address, generation, characteristic.service.uuid, characteristic.uuid)
    }

    private fun completeDisconnection(gatt: BluetoothGatt, status: Int) {
        val generation = gattGenerations.remove(gatt) ?: return
        val peripheralId = gatt.device.address
        if (gatts[peripheralId] === gatt) gatts.remove(peripheralId)
        gatt.close()
        val key = OperationKey(peripheralId, generation)
        val error = BluetoothTransportException(status, "device disconnected")
        connects.remove(key)?.resume(GattResult(generation, status.takeIf { it != 0 } ?: ImmediateFailure, Unit))
        disconnects.remove(key)?.resume(GattResult(generation, status, Unit))
        bonds.remove(key)?.resumeWithException(error)
        mtus.remove(key)?.resumeWithException(error)
        discoveries.remove(key)?.resumeWithException(error)
        failPending(reads, peripheralId, generation, error)
        failPending(writes, peripheralId, generation, error)
        failPending(descriptors, peripheralId, generation, error)
        notificationStreams.keys.filter { it.peripheralId == peripheralId && it.generation == generation }
            .forEach { notificationStreams.remove(it)?.fail(error) }
        confirmedDisconnects.offer(ConfirmedBluetoothDisconnect(peripheralId, generation))
    }

    private fun <T> failPending(
        pending: MutableMap<CharacteristicKey, CancellableContinuation<GattResult<T>>>,
        peripheralId: String,
        generation: Long,
        error: Throwable,
    ) {
        pending.keys.filter { it.peripheralId == peripheralId && it.generation == generation }
            .forEach { pending.remove(it)?.resumeWithException(error) }
    }

    private suspend fun <T> pending(
        peripheralId: String,
        generation: Long,
        pending: MutableMap<OperationKey, CancellableContinuation<GattResult<T>>>,
        start: (BluetoothGatt) -> Boolean,
    ): GattResult<T> = suspendCancellableCoroutine { continuation ->
        handler.post {
            try {
                val key = OperationKey(peripheralId, generation)
                val gatt = requireGatt(peripheralId, generation)
                pending.remove(key)?.cancel()
                pending[key] = continuation
                continuation.invokeOnCancellation { handler.post { pending.remove(key) } }
                if (!start(gatt)) {
                    pending.remove(key)
                    continuation.resumeWithException(
                        BluetoothTransportException(ImmediateFailure, "GATT operation did not start"),
                    )
                }
            } catch (error: Throwable) {
                pending.remove(OperationKey(peripheralId, generation))
                continuation.resumeWithException(error)
            }
        }
    }

    private suspend fun <T> pending(
        key: CharacteristicKey,
        pending: MutableMap<CharacteristicKey, CancellableContinuation<GattResult<T>>>,
        start: (BluetoothGatt, BluetoothGattCharacteristic) -> Boolean,
    ): GattResult<T> = suspendCancellableCoroutine { continuation ->
        handler.post {
            try {
                val (gatt, characteristic) = characteristic(key)
                pending.remove(key)?.cancel()
                pending[key] = continuation
                continuation.invokeOnCancellation { handler.post { pending.remove(key) } }
                if (!start(gatt, characteristic)) {
                    pending.remove(key)
                    continuation.resumeWithException(
                        BluetoothTransportException(ImmediateFailure, "GATT operation did not start"),
                    )
                }
            } catch (error: Throwable) {
                pending.remove(key)
                continuation.resumeWithException(error)
            }
        }
    }

    private fun requireGatt(peripheralId: String, generation: Long): BluetoothGatt {
        val gatt = gatts[peripheralId] ?: throw BluetoothTransportException(404, "device is not connected")
        if (gattGenerations[gatt] != generation) throw BluetoothTransportException(409, "stale GATT generation")
        return gatt
    }

    private fun characteristic(key: CharacteristicKey): Pair<BluetoothGatt, BluetoothGattCharacteristic> {
        val gatt = requireGatt(key.peripheralId, key.generation)
        val characteristic = gatt.getService(key.serviceUuid)?.getCharacteristic(key.characteristicUuid)
            ?: throw BluetoothCharacteristicNotFoundException()
        return gatt to characteristic
    }

    private fun writeCharacteristic(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
        value: ByteArray,
        withResponse: Boolean,
        api: GattWriteApi,
    ): Int {
        val writeType = if (withResponse) BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
            else BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
        return if (api == GattWriteApi.Api33 && Build.VERSION.SDK_INT >= 33) {
            gatt.writeCharacteristic(characteristic, value, writeType)
        } else {
            @Suppress("DEPRECATION")
            characteristic.writeType = writeType
            @Suppress("DEPRECATION")
            characteristic.value = value
            @Suppress("DEPRECATION")
            if (gatt.writeCharacteristic(characteristic)) BluetoothGatt.GATT_SUCCESS else ImmediateFailure
        }
    }

    private fun stopScanOnHandler() {
        scanCallback?.let { callback -> manager.adapter.bluetoothLeScanner?.stopScan(callback) }
        scanCallback = null
        closeScan?.invoke()
        closeScan = null
    }

    private fun ScanResult.advertisement(): BluetoothAdvertisement {
        val address = scanRecord?.getManufacturerSpecificData(BotaBluetoothUUIDs.ManufacturerId)
            ?.takeIf { it.size >= 6 }
            ?.take(6)
            ?.joinToString("") { "%02x".format(it) }
        return BluetoothAdvertisement(device.address, scanRecord?.deviceName ?: device.name, rssi, address)
    }

    private suspend fun <T> onHandler(block: () -> T): T = suspendCancellableCoroutine { continuation ->
        handler.post {
            runCatching(block).fold(continuation::resume, continuation::resumeWithException)
        }
    }

    private companion object {
        const val ImmediateFailure: Int = -1
        const val NotificationBufferCapacity: Int = 64
    }
}
