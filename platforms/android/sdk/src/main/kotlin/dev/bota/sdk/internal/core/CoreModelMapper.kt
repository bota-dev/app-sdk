package dev.bota.sdk.internal.core

import dev.bota.sdk.model.DeviceDiagnosticsBatch
import dev.bota.sdk.model.DeviceDiagnosticEvent
import dev.bota.sdk.model.DeviceDiagnosticReport
import dev.bota.sdk.model.DeviceDiagnosticFault
import dev.bota.sdk.model.DeviceDiagnosticExecution
import dev.bota.sdk.model.DeviceDiagnosticRuntime
import dev.bota.sdk.model.DeviceDiagnosticBreadcrumb

import dev.bota.sdk.BotaErrorCode
import dev.bota.sdk.BotaOperation
import dev.bota.sdk.BotaSDKError
import dev.bota.sdk.internal.jni.NativeCore
import dev.bota.sdk.internal.jni.NativeCoreBridge
import dev.bota.sdk.internal.jni.NativeCoreException
import dev.bota.sdk.internal.jni.NativePacket
import dev.bota.sdk.internal.toPublicError
import dev.bota.sdk.model.AckType
import dev.bota.sdk.model.AudioCodec
import dev.bota.sdk.model.DeviceConnectionSettings
import dev.bota.sdk.model.DeviceFlags
import dev.bota.sdk.model.DeviceLogLine
import dev.bota.sdk.model.DeviceRecording
import dev.bota.sdk.model.DeviceState
import dev.bota.sdk.model.DeviceStatus
import dev.bota.sdk.model.DeviceType
import dev.bota.sdk.model.FactoryResetResult
import dev.bota.sdk.model.FirmwareStatus
import dev.bota.sdk.model.LteStatus
import dev.bota.sdk.model.ModemInfo
import dev.bota.sdk.model.ParsedConnectionSettings
import dev.bota.sdk.model.RecordingControlError
import dev.bota.sdk.model.RecordingControlResult
import dev.bota.sdk.model.RecordingActivity
import dev.bota.sdk.model.SavedWiFiCapabilities
import dev.bota.sdk.model.SavedWiFiNetwork
import dev.bota.sdk.model.SavedWiFiList
import dev.bota.sdk.model.SavedWiFiTarget
import dev.bota.sdk.model.SecureWiFiReply
import dev.bota.sdk.model.RecordingInitiator
import dev.bota.sdk.model.RecordingState
import dev.bota.sdk.model.TransferCommand
import dev.bota.sdk.model.TransferPacket
import dev.bota.sdk.model.TransferPacketType
import dev.bota.sdk.model.TriggerDeviceUploadResponse
import dev.bota.sdk.model.WiFiConfigResult
import dev.bota.sdk.model.CountryConfigurationDelivery
import dev.bota.sdk.model.WiFiConfigGrant
import dev.bota.sdk.model.WiFiConnectionStatus
import dev.bota.sdk.model.WiFiScanNetwork
import dev.bota.sdk.model.WiFiScanUpdate
import dev.bota.sdk.model.WiFiStatusInfo
import dev.bota.sdk.model.DeviceWiFiScanResult
import dev.bota.sdk.model.WifiRadioStatus
import dev.bota.sdk.model.WireValue
import java.time.Instant
import java.nio.ByteBuffer
import java.util.UUID

internal class SecureWiFiPackets(val handle: ULong, val chunks: List<ByteArray>, val credentials: ByteArray)

internal class CoreModelMapper(
    private val core: NativeCore = NativeCoreBridge(),
) : AutoCloseable {
    fun consumeEncryptedUploadV2Catalog(sessionId: ULong, data: ByteArray): List<dev.bota.sdk.EncryptedUploadV2Recording>? = nativeCall {
        val packet = core.decode(packet(0x0527, listOf(Field.unsigned(128, sessionId), Field.bytes(30, data))))
        if (packet.fieldIds.isEmpty()) return@nativeCall null
        val fields = PacketFields(packet)
        if (fields.requiredULong(128) != sessionId) throw invalid("catalog session mismatch")
        val count = fields.requiredInt(85)
        val ids = fields.texts(13)
        val generations = fields.unsigneds(129)
        val storage = fields.unsigneds(147)
        val completion = fields.unsigneds(146)
        val started = fields.unsigneds(68)
        val duration = fields.unsigneds(149)
        val plaintext = fields.unsigneds(131)
        val ciphertext = fields.unsigneds(130)
        val hashes = packet.byteArrays(144)
        if (listOf(ids.size, generations.size, storage.size, completion.size, started.size, duration.size,
                plaintext.size, ciphertext.size, hashes.size).any { it != count }) {
            throw invalid("catalog fields have inconsistent counts")
        }
        List(count) { index ->
            if (started[index] > ULong.MAX_VALUE / 1_000u || duration[index] > ULong.MAX_VALUE / 1_000u) {
                throw invalid("catalog time exceeds milliseconds range")
            }
            dev.bota.sdk.EncryptedUploadV2Recording(
                ids[index], generations[index].toUIntExact("generation"), ciphertext[index], hashes[index],
                started[index] * 1_000u, duration[index] * 1_000u, plaintext[index],
                storage[index].toUByteExact("storage format"), completion[index] == 2uL,
            )
        }
    }

    fun createEncryptedUploadV2List(sessionId: ULong, includeMarkers: Boolean = false): ByteArray = encode(0x0524, listOf(
        Field.unsigned(127, 0x25u), Field.unsigned(128, sessionId),
    ) + if (includeMarkers) listOf(Field.unsigned(157, 1u)) else emptyList())

    fun createEncryptedUploadV2ContextBegin(attemptId: UInt): ByteArray =
        encode(0x0528, listOf(Field.unsigned(199, attemptId.toULong())))

    fun decodeEncryptedUploadV2ContextSnapshot(data: ByteArray): EncryptedUploadV2ContextSnapshot {
        val fields = decode(0x0529, data)
        return EncryptedUploadV2ContextSnapshot(
            fields.requiredUInt(199), fields.requiredUByte(200), fields.requiredUShort(24), fields.requiredBytes(33),
        )
    }

    fun validateEncryptedUploadV2ContextDocument(kind: UByte, data: ByteArray): Unit = nativeCall {
        core.decode(packet(0x052a, listOf(Field.unsigned(151, kind.toULong()), Field.bytes(30, data))))
        Unit
    }

    fun validateEncryptedUploadV2Admission(data: ByteArray, replacement: Boolean = false): Unit = nativeCall {
        core.decode(packet(0x052c, listOf(Field.bytes(30, data), Field.boolean(204, replacement))))
        Unit
    }

    private fun authorizationFields(
        data: ByteArray, capabilities: dev.bota.sdk.EncryptedUploadV2Capabilities? = null, manifest: ByteArray? = null,
    ): PacketFields = nativeCall {
        val fields = mutableListOf(Field.bytes(Protocol.Field.Value, data))
        capabilities?.let {
            fields += Field.unsigned(137, it.flags.toULong())
            fields += Field.unsigned(138, it.maximumSignedBlobBytes.toULong())
            fields += Field.unsigned(139, it.maximumManifestBytes.toULong())
        }
        manifest?.let { fields += Field.bytes(33, it) }
        PacketFields(core.decode(packet(0x052b, fields)))
    }

    fun encryptedUploadV2ManifestLength(data: ByteArray, manifest: ByteArray? = null): Int =
        authorizationFields(data, manifest = manifest).requiredUShort(168).toInt()

    fun decodeEncryptedUploadV2Authorization(
        data: ByteArray, capabilities: dev.bota.sdk.EncryptedUploadV2Capabilities,
    ): EncryptedUploadV2AuthorizationIdentity {
        val fields = authorizationFields(data, capabilities)
        return EncryptedUploadV2AuthorizationIdentity(
            fields.requiredUByte(154), fields.requiredUByte(147), fields.requiredUByte(167),
            fields.requiredUByte(201), fields.requiredUInt(69), fields.requiredUInt(165), fields.requiredUInt(129),
            fields.requiredULong(202), fields.requiredULong(203), uuid(fields.requiredBytes(132)),
            fields.requiredText(13), fields.requiredBytes(144),
        )
    }

    fun decodeDiagnosticEvents(data: ByteArray): DeviceDiagnosticsBatch? = nativeCall {
        mapDiagnosticFields(core.decode(packet(0x0525, listOf(Field.bytes(Protocol.Field.Value, data)))))
    }

    fun createDiagnosticCommand(acceptedEventId: String?): ByteArray {
        val fields = mutableListOf(Field.unsigned(Protocol.Field.Command, if (acceptedEventId == null) 0x10u else 0x11u))
        acceptedEventId?.let { fields += Field.text(173, it) }
        return encode(0x0526, fields)
    }

    fun parseDeviceStatus(data: ByteArray): DeviceStatus {
        val fields = decode(Protocol.Kind.DecodeDeviceStatus, data)
        val timestamp = fields.requiredUInt(Protocol.Field.Timestamp)
        val flagBits = fields.requiredUByte(Protocol.Field.Flags).toInt()
        val modem = ModemInfo(
            imei = fields.text(Protocol.Field.ModemImei),
            iccid = fields.text(Protocol.Field.ModemIccid),
            operator = fields.text(Protocol.Field.ModemOperator),
            rat = fields.text(Protocol.Field.ModemRat),
            band = fields.text(Protocol.Field.ModemBand),
            apn = fields.text(Protocol.Field.ModemApn),
            simStatus = fields.text(Protocol.Field.ModemSimStatus),
            csq = fields.optionalInt(Protocol.Field.ModemCsq),
            ipAddress = fields.text(Protocol.Field.ModemIpAddress),
            modemVoltage = fields.optionalInt(Protocol.Field.ModemVoltageMv),
            modemFirmware = fields.text(Protocol.Field.ModemFirmware),
            roaming = fields.boolean(Protocol.Field.ModemRoaming),
        )
        val hasModem = listOf(
            modem.imei,
            modem.iccid,
            modem.operator,
            modem.rat,
            modem.band,
            modem.apn,
            modem.simStatus,
            modem.csq,
            modem.ipAddress,
            modem.modemVoltage,
            modem.modemFirmware,
            modem.roaming,
        ).any { it != null }
        return DeviceStatus(
            batteryLevel = fields.requiredInt(Protocol.Field.BatteryPercent),
            batteryMv = fields.optionalInt(Protocol.Field.BatteryMv),
            storageTotalMb = fields.requiredInt(Protocol.Field.StorageTotalMb),
            storageUsedMb = fields.requiredInt(Protocol.Field.StorageUsedMb),
            state = deviceState(fields.requiredUByte(Protocol.Field.DeviceState)),
            pendingRecordings = fields.requiredInt(Protocol.Field.PendingRecordings),
            lastTimeSyncAt = timestamp.takeIf { it != 0u }?.let { Instant.ofEpochSecond(it.toLong()) },
            flags = DeviceFlags(
                charging = flagBits and 0x01 != 0,
                lowBattery = flagBits and 0x02 != 0,
                storageFull = flagBits and 0x04 != 0,
                wifiConnected = flagBits and 0x08 != 0,
                lteConnected = flagBits and 0x10 != 0,
                syncActive = flagBits and 0x20 != 0,
                wifiNoInternet = flagBits and 0x40 != 0,
            ),
            timestamp = timestamp,
            lteStatus = lteStatus(fields.requiredUByte(Protocol.Field.LteStatusRaw)),
            lteSignalQuality = fields.optionalInt(Protocol.Field.LteSignalQuality),
            wifiStatus = fields.optionalUByte(Protocol.Field.WifiStatusRaw)?.let(::wifiStatus),
            modemInfo = modem.takeIf { hasModem },
        )
    }

    fun parseRecordingList(data: ByteArray): List<DeviceRecording> {
        val fields = decode(Protocol.Kind.DecodeRecordingList, data)
        val count = fields.requiredInt(Protocol.Field.RecordingCount)
        val uuids = fields.texts(Protocol.Field.RecordingUuid)
        val started = fields.unsigneds(Protocol.Field.StartedAt)
        val durations = fields.unsigneds(Protocol.Field.DurationMs)
        val sizes = fields.unsigneds(Protocol.Field.FileSizeBytes)
        val codecs = fields.unsigneds(Protocol.Field.AudioCodec)
        val encrypted = fields.booleans(Protocol.Field.Encrypted)
        if (listOf(uuids.size, started.size, durations.size, sizes.size, codecs.size, encrypted.size)
                .any { it != count }
        ) {
            throw invalid("recording-list fields have inconsistent counts")
        }
        return List(count) { index ->
            DeviceRecording(
                uuid = uuids[index],
                startedAt = Instant.ofEpochSecond(started[index].toUIntExact("recording timestamp").toLong()),
                durationMs = durations[index],
                fileSizeBytes = sizes[index],
                codec = audioCodec(codecs[index].toUByteExact("audio codec")),
                isEncrypted = encrypted[index],
            )
        }
    }

    fun parseRecordingState(data: ByteArray): RecordingState {
        val fields = decode(Protocol.Kind.DecodeRecordingState, data)
        return RecordingState(
            active = fields.requiredBoolean(Protocol.Field.RecordingActive),
            recordingId = fields.text(Protocol.Field.RecordingUuid),
            initiatedBy = if (fields.requiredBoolean(Protocol.Field.RecordingInitiatedRemotely)) {
                RecordingInitiator.Remote
            } else {
                RecordingInitiator.Local
            },
        )
    }

    fun parseRecordingControlResult(data: ByteArray): RecordingControlResult {
        val fields = decode(Protocol.Kind.DecodeRecordingControlResult, data)
        val success = fields.requiredBoolean(Protocol.Field.RecordingSuccess)
        return RecordingControlResult(
            success = success,
            error = if (success) null else recordingControlError(fields.text(Protocol.Field.ErrorDetail)),
        )
    }

    fun parseTransferPacket(data: ByteArray): TransferPacket {
        val fields = decode(Protocol.Kind.DecodeTransferPacket, data)
        val variant = fields.requiredUByte(Protocol.Field.ProtocolVariant).toInt()
        val sequence = fields.optionalUShort(Protocol.Field.Sequence) ?: 0u
        return when (variant) {
            1 -> TransferPacket(
                type = TransferPacketType.Data,
                sequenceNumber = sequence,
                data = fields.requiredBytes(Protocol.Field.Value),
            )
            2 -> TransferPacket(
                type = TransferPacketType.Eof,
                sequenceNumber = sequence,
                checksum = fields.requiredUInt(Protocol.Field.Checksum),
            )
            3 -> TransferPacket(
                type = TransferPacketType.Paused,
                sequenceNumber = sequence,
                bytesSent = fields.optionalUInt(Protocol.Field.BytesSent),
            )
            4 -> TransferPacket(type = TransferPacketType.Sha256, sha256 = fields.requiredBytes(Protocol.Field.Value))
            5 -> TransferPacket(
                type = TransferPacketType.E2eStart,
                e2eEphemeralPublicKey = fields.requiredBytes(Protocol.Field.EphemeralPublicKey),
                e2eSalt = fields.requiredBytes(Protocol.Field.Salt),
            )
            6 -> TransferPacket(
                type = TransferPacketType.EncryptedData,
                sequenceNumber = sequence,
                e2eChunk = fields.requiredBytes(Protocol.Field.Value),
            )
            7 -> TransferPacket(type = TransferPacketType.EncryptedEof, sequenceNumber = sequence)
            8 -> TransferPacket(
                type = TransferPacketType.Error,
                sequenceNumber = sequence,
                errorCode = fields.requiredUByte(Protocol.Field.ErrorCode),
            )
            else -> throw invalid("unknown transfer packet variant $variant")
        }
    }

    fun parseTriggerDeviceUploadResponse(data: ByteArray): TriggerDeviceUploadResponse? {
        val fields = decode(Protocol.Kind.DecodeTriggerUploadResponse, data)
        if (fields.requiredUByte(Protocol.Field.ProtocolVariant) == 0.toUByte()) return null
        return TriggerDeviceUploadResponse(
            accepted = fields.requiredBoolean(Protocol.Field.Accepted),
            errorCode = fields.optionalUByte(Protocol.Field.ErrorCode),
        )
    }

    fun parseFirmwareStatus(data: ByteArray): FirmwareStatus {
        val fields = decode(Protocol.Kind.DecodeFirmwareStatus, data)
        return FirmwareStatus(
            command = fields.requiredUByte(Protocol.Field.Command),
            result = fields.requiredUByte(Protocol.Field.Result),
            sequenceNumber = fields.optionalUShort(Protocol.Field.Sequence),
        )
    }

    fun parseWiFiConfigResult(data: ByteArray): WiFiConfigResult {
        val fields = decode(Protocol.Kind.DecodeWifiConfigResult, data)
        return wifiResult(fields.requiredUByte(Protocol.Field.WifiResult))
    }

    private fun wifiResult(result: UByte): WiFiConfigResult =
        when (result) {
            0.toUByte() -> WiFiConfigResult.Success
            1.toUByte() -> WiFiConfigResult.InvalidGrant
            2.toUByte() -> WiFiConfigResult.GrantExpired
            3.toUByte() -> WiFiConfigResult.DecryptionError
            4.toUByte() -> WiFiConfigResult.StorageError
            5.toUByte() -> WiFiConfigResult.AuthFailed
            else -> WiFiConfigResult.Unknown(result)
        }

    fun recordingAccessField(command: ULong, value: ByteArray): ByteArray = nativeCall {
        PacketFields(core.encode(packet(0x053a, listOf(
            Field.unsigned(Protocol.Field.Command, command), Field.bytes(Protocol.Field.Value, value),
        )))).requiredBytes(Protocol.Field.Value)
    }

    fun validateLinkSecurity(value: ByteArray): Unit = nativeCall {
        core.encode(packet(0x0536, listOf(Field.bytes(Protocol.Field.Value, value))))
        Unit
    }

    fun countryDocument(
        delivery: CountryConfigurationDelivery,
        document: ByteArray,
        firmware: String,
        capacity: Int,
        deviceId: String? = null,
    ): Pair<UByte, ByteArray> = nativeCall {
        val fields = PacketFields(core.encode(packet(0x0531, listOfNotNull(
            Field.bytes(Protocol.Field.Payload, document),
            deviceId?.let { Field.text(233, it) },
            Field.text(224, delivery.countryAlpha2), Field.text(225, delivery.countryRevision),
            Field.unsigned(226, delivery.bindingGeneration.toULong()),
            Field.text(18, firmware), Field.text(227, delivery.expectedFirmwareVersion),
            Field.unsigned(Protocol.Field.Capacity, capacity.toULongChecked("capacity")),
        ))))
        fields.requiredUByte(EncryptedUploadV2Protocol.Field.BlobKind) to fields.requiredBytes(Protocol.Field.Value)
    }

    fun wifiProvisioningVersion(value: ByteArray): Int = nativeCall {
        PacketFields(core.encode(packet(0x0532, listOf(Field.bytes(Protocol.Field.Value, value))))).requiredInt(100)
    }

    fun savedProbe(): ByteArray = nativeCall {
        PacketFields(core.encode(packet(0x0537, emptyList()))).requiredBytes(Protocol.Field.Payload)
    }

    fun localWiFi(command: String, vararg fields: Field?): PacketFields = nativeCall {
        val input = packet(0x0539, listOf(Field.text(97, command)) + fields.filterNotNull())
        try { PacketFields(core.encode(input)) }
        finally { input.dataValues.forEach { (it as? ByteArray)?.fill(0) } }
    }

    fun savedCapabilities(bytes: ByteArray, capacity: Int): SavedWiFiCapabilities? = nativeCall {
        val reply = PacketFields(core.encode(packet(0x0537, listOf(
            Field.bytes(30, bytes), Field.unsigned(112, capacity.toULongChecked("capacity")),
        ))))
        reply.boolean(234)?.let { SavedWiFiCapabilities(it, reply.requiredBoolean(235), reply.requiredInt(236)) }
    }

    fun beginSecureWiFi(
        grant: WiFiConfigGrant, version: Int, envelope: ByteArray, key: ByteArray, nonce: ByteArray,
        serial: String, ssid: String, password: String, useSaved: Boolean, capacity: Int, target: SavedWiFiTarget? = null,
    ): SecureWiFiPackets = nativeCall {
        val request = packet(0x0533, listOfNotNull(
            Field.bytes(58, envelope), Field.bytes(29, key), Field.text(228, grant.requestId),
            Field.unsigned(100, version.toULong()), Field.text(97, grant.action),
            Field.bytes(41, nonce), Field.text(229, grant.authNonce),
            Field.text(3, serial), Field.text(230, grant.serialNumber), Field.unsigned(226, grant.bindingGeneration.toULong()),
            Field.text(Protocol.Field.WifiSsid, ssid), Field.text(Protocol.Field.WifiPassword, password),
            Field.boolean(231, useSaved), Field.unsigned(Protocol.Field.Capacity, capacity.toULongChecked("capacity")),
            target?.let { Field.text(237, it.snapshotId) }, target?.let { Field.unsigned(238, it.reference.toULong()) },
        ))
        val reply = try { core.encode(request) } finally {
            request.dataValues.forEach { (it as? ByteArray)?.fill(0) }
        }
        val fields = PacketFields(reply)
        val handle = fields.requiredULong(232)
        try {
            val chunks = reply.byteArrays(Protocol.Field.Chunk)
            if (chunks.isEmpty()) throw invalid("missing Wi-Fi grant chunks")
            SecureWiFiPackets(handle, chunks, fields.requiredBytes(Protocol.Field.Payload))
        } catch (error: Throwable) {
            cancelSecureWiFi(handle)
            throw error
        }
    }

    fun finishSecureWiFi(handle: ULong, value: ByteArray): SecureWiFiReply? = nativeCall {
        val reply = core.encode(packet(0x0534, listOf(
            Field.unsigned(232, handle), Field.bytes(Protocol.Field.Value, value),
        )))
        val fields = PacketFields(reply)
        val result = fields.optionalUByte(Protocol.Field.WifiResult)?.let(::wifiResult) ?: return@nativeCall null
        val list = fields.text(237)?.let { snapshot ->
            val refs = fields.unsigneds(238)
            val sources = fields.texts(239)
            val current = fields.booleans(117)
            val canForget = fields.booleans(240)
            val ssids = fields.texts(114)
            if (listOf(sources, current, canForget, ssids).any { it.size != refs.size }) throw invalid("invalid saved Wi-Fi list")
            SavedWiFiList(snapshot, refs.indices.map { i ->
                SavedWiFiNetwork(refs[i].toIntExact("reference"), sources[i], current[i], canForget[i], ssids[i])
            })
        }
        SecureWiFiReply(result, list)
    }

    fun cancelSecureWiFi(handle: ULong): Unit = nativeCall {
        core.encode(packet(0x0535, listOf(Field.unsigned(232, handle))))
        Unit
    }

    fun parseWiFiStatusInfo(data: ByteArray): WiFiStatusInfo {
        val fields = decode(Protocol.Kind.DecodeWifiStatus, data)
        return WiFiStatusInfo(
            status = wifiConnectionStatus(fields.requiredUByte(Protocol.Field.StatusCode)),
            signalStrength = fields.optionalUByte(Protocol.Field.WifiSignalStrength),
            ssid = fields.text(Protocol.Field.WifiSsid),
            lastError = fields.text(Protocol.Field.ErrorDetail),
        )
    }

    fun parseWiFiScanResult(data: ByteArray): WiFiScanUpdate {
        val fields = decode(Protocol.Kind.DecodeWifiScan, data)
        val status = fields.requiredUByte(Protocol.Field.StatusCode)
        if (status != 2.toUByte()) return WiFiScanUpdate.Pending(status)
        val ssids = fields.texts(Protocol.Field.WifiSsid)
        val qualities = fields.unsigneds(Protocol.Field.WifiQuality)
        val current = fields.booleans(Protocol.Field.WifiIsCurrent)
        val open = fields.booleans(Protocol.Field.WifiIsOpen)
        if (listOf(qualities.size, current.size, open.size).any { it != ssids.size }) {
            throw invalid("WiFi scan fields have inconsistent counts")
        }
        val networks = ssids.indices.map { index ->
            WiFiScanNetwork(
                ssid = ssids[index],
                quality = qualities[index].toUByteExact("WiFi quality"),
                isCurrent = current[index],
                isOpen = open[index],
            )
        }
        return WiFiScanUpdate.Done(
            DeviceWiFiScanResult(networks, networks.firstOrNull { it.isCurrent }?.ssid),
        )
    }

    fun parseFactoryResetResult(data: ByteArray): FactoryResetResult {
        val fields = decode(Protocol.Kind.DecodeFactoryResetResult, data)
        return FactoryResetResult(
            resultCode = fields.requiredUByte(Protocol.Field.ResultCode),
            deletedRecordingCount = fields.requiredUShort(Protocol.Field.DeletedRecordingCount),
        )
    }

    fun parseConnectionSettings(data: ByteArray): ParsedConnectionSettings {
        val fields = decode(Protocol.Kind.DecodeConnectionSettings, data)
        return ParsedConnectionSettings(
            settings = DeviceConnectionSettings(
                enabledConnections = DeviceConnectionSettings.EnabledConnections(
                    wifi = fields.requiredBoolean(Protocol.Field.EnabledWifi),
                    cellular = fields.requiredBoolean(Protocol.Field.EnabledCellular),
                ),
                heartbeatEnabledConnections = DeviceConnectionSettings.EnabledConnections(
                    wifi = fields.requiredBoolean(Protocol.Field.HeartbeatWifi),
                    cellular = fields.requiredBoolean(Protocol.Field.HeartbeatCellular),
                ),
                heartbeatUnknownMask = fields.requiredUByte(Protocol.Field.HeartbeatUnknownMask),
                uploadNetworkPreference = fields.unsigneds(Protocol.Field.ConnectionType).map {
                    connectionType(it.toUByteExact("connection type"))
                },
                powerManagement = DeviceConnectionSettings.PowerManagement(
                    wifiIdleTimeoutSeconds = fields.requiredSignedInt(Protocol.Field.WifiIdleTimeout),
                    cellularIdleTimeoutSeconds = fields.requiredSignedInt(Protocol.Field.CellularIdleTimeout),
                ),
                streamingEnabled = fields.requiredBoolean(Protocol.Field.StreamingEnabled),
                streamingFlushIntervalSeconds = fields.requiredInt(Protocol.Field.StreamingFlushInterval),
            ),
            supportedVersion = fields.requiredBoolean(Protocol.Field.SupportedVersion),
        )
    }

    fun decodeDeviceLogs(data: ByteArray): List<DeviceLogLine> {
        val fields = decode(Protocol.Kind.DecodeDeviceLogs, data)
        val messages = fields.texts(Protocol.Field.LogMessage)
        val backlog = fields.booleans(Protocol.Field.IsBacklog)
        if (messages.size != backlog.size) throw invalid("device-log fields have inconsistent counts")
        return messages.indices.map { DeviceLogLine(messages[it], backlog[it]) }
    }

    fun createAckPacket(type: AckType, sequenceNumber: UShort): ByteArray = encode(
        Protocol.Kind.EncodeAck,
        listOf(
            Field.unsigned(Protocol.Field.AckType, ackCode(type)),
            Field.unsigned(Protocol.Field.Sequence, sequenceNumber.toULong()),
        ),
    )

    fun createTransferCommand(command: TransferCommand): ByteArray {
        val fields = when (command) {
            TransferCommand.List -> listOf(Field.unsigned(Protocol.Field.Command, 1u))
            is TransferCommand.Start -> listOf(
                Field.unsigned(Protocol.Field.Command, 2u),
                Field.text(Protocol.Field.RecordingUuid, command.recordingUuid),
            )
            TransferCommand.TriggerDeviceUpload -> listOf(Field.unsigned(Protocol.Field.Command, 3u))
            is TransferCommand.Confirm -> listOf(
                Field.unsigned(Protocol.Field.Command, 4u),
                Field.text(Protocol.Field.RecordingUuid, command.recordingUuid),
            )
        }
        return encode(Protocol.Kind.EncodeTransferCommand, fields)
    }

    fun recordingFormat(settings: ByteArray? = null): Triple<Int, ByteArray, String?> = nativeCall {
        val fields = PacketFields(core.encode(packet(0x0538, listOfNotNull(
            Field.unsigned(97, 5u), settings?.let { Field.bytes(30, it) },
        ))))
        Triple(fields.requiredInt(112), fields.requiredBytes(33), fields.text(244))
    }

    fun recordingActivity(
        before: ByteArray, capabilities: ByteArray, capacity: Int,
        status: ByteArray? = null, after: ByteArray? = null,
    ): RecordingActivity? = nativeCall {
        val fields = PacketFields(core.encode(packet(0x0538, listOfNotNull(
            Field.bytes(30, before), Field.bytes(241, capabilities), Field.unsigned(112, capacity.toULongChecked("capacity")),
            status?.let { Field.bytes(242, it) }, after?.let { Field.bytes(243, it) },
        ))))
        fields.text(244)?.let { RecordingActivity(it, fields.text(13), fields.optionalUInt(87)?.toLong(), fields.requiredBoolean(245)) }
    }

    fun recordingGrantLength(): Int = nativeCall {
        PacketFields(core.encode(packet(0x0538, emptyList()))).requiredInt(112)
    }

    fun verifyRecordingGrant(grant: ByteArray, capacity: Int): Unit = nativeCall {
        val request = packet(0x0538, listOf(Field.bytes(58, grant), Field.unsigned(112, capacity.toULongChecked("capacity"))))
        try { core.encode(request) } finally { request.dataValues.forEach { (it as? ByteArray)?.fill(0) } }
        Unit
    }

    fun verifyFirmwareGrant(grant: ByteArray, capacity: Int): Unit = nativeCall {
        val request = packet(0x0538, listOf(Field.unsigned(97, 6u), Field.bytes(58, grant),
            Field.unsigned(112, capacity.toULongChecked("capacity"))))
        try { core.encode(request) } finally { request.dataValues.forEach { (it as? ByteArray)?.fill(0) } }
        Unit
    }

    fun recordingReceipt(command: dev.bota.sdk.RecordingControlCommand, value: ByteArray): RecordingControlResult? = nativeCall {
        val fields = PacketFields(core.encode(packet(0x0538, listOf(Field.unsigned(97, command.code), Field.bytes(30, value)))))
        fields.boolean(122)?.let { RecordingControlResult(it, if (it) null else recordingControlError(fields.text(50))) }
    }

    fun createRecordingControlCommand(command: dev.bota.sdk.RecordingControlCommand): ByteArray = encode(
        Protocol.Kind.EncodeRecordingControlCommand,
        listOf(
            Field.unsigned(
                Protocol.Field.Command,
                command.code,
            ),
        ),
    )

    fun encodeDeviceCommand(command: UByte): ByteArray = encode(
        Protocol.Kind.EncodeDeviceCommand,
        listOf(Field.unsigned(Protocol.Field.Command, command.toULong())),
    )

    fun firmwareUploadStart(size: UInt): ByteArray = encode(
        Protocol.Kind.EncodeFirmwareUploadStart,
        listOf(Field.unsigned(Protocol.Field.FirmwareSizeBytes, size.toULong())),
    )

    fun firmwareDataPacket(sequenceNumber: UShort, payload: ByteArray): ByteArray = encode(
        Protocol.Kind.EncodeFirmwareData,
        listOf(
            Field.unsigned(Protocol.Field.Sequence, sequenceNumber.toULong()),
            Field.bytes(Protocol.Field.Payload, payload),
        ),
    )

    fun firmwareWindowAck(sequenceNumber: UShort): ByteArray = encode(
        Protocol.Kind.EncodeFirmwareWindowAck,
        listOf(Field.unsigned(Protocol.Field.Sequence, sequenceNumber.toULong())),
    )

    fun firmwareUploadVerify(crc32: UInt): ByteArray = encode(
        Protocol.Kind.EncodeFirmwareUploadVerify,
        listOf(Field.unsigned(Protocol.Field.FirmwareCrc32, crc32.toULong())),
    )

    fun encodeFirmwareStatus(status: FirmwareStatus): ByteArray {
        val fields = mutableListOf(
            Field.unsigned(Protocol.Field.Command, status.command.toULong()),
            Field.unsigned(Protocol.Field.Result, status.result.toULong()),
        )
        status.sequenceNumber?.let { fields += Field.unsigned(Protocol.Field.Sequence, it.toULong()) }
        return encode(Protocol.Kind.EncodeFirmwareStatus, fields)
    }

    fun serializeConnectionSettings(settings: DeviceConnectionSettings, model: DeviceType): ByteArray {
        val normalized = settings.normalized(model)
        return encode(
            Protocol.Kind.EncodeConnectionSettings,
            listOf(
                Field.boolean(Protocol.Field.EnabledWifi, normalized.enabledConnections.wifi),
                Field.boolean(Protocol.Field.EnabledCellular, normalized.enabledConnections.cellular),
                Field.bytes(
                    Protocol.Field.ConnectionType,
                    normalized.uploadNetworkPreference.map(::connectionCode).toByteArray(),
                ),
                Field.signed(
                    Protocol.Field.CellularIdleTimeout,
                    normalized.powerManagement.cellularIdleTimeoutSeconds.toLong(),
                ),
                Field.signed(
                    Protocol.Field.WifiIdleTimeout,
                    normalized.powerManagement.wifiIdleTimeoutSeconds.toLong(),
                ),
                Field.boolean(Protocol.Field.StreamingEnabled, normalized.streamingEnabled),
                Field.unsigned(
                    Protocol.Field.StreamingFlushInterval,
                    normalized.streamingFlushIntervalSeconds.toULongChecked("streaming flush interval"),
                ),
                Field.boolean(Protocol.Field.HeartbeatWifi, normalized.heartbeatEnabledConnections.wifi),
                Field.boolean(Protocol.Field.HeartbeatCellular, normalized.heartbeatEnabledConnections.cellular),
                Field.unsigned(Protocol.Field.HeartbeatUnknownMask, normalized.heartbeatUnknownMask.toULong()),
                Field.unsigned(Protocol.Field.DeviceModel, deviceTypeCode(model).toULong()),
            ),
        )
    }

    fun encodeBoundedPayload(data: ByteArray, capacity: Int = Int.MAX_VALUE): ByteArray = encode(
        Protocol.Kind.EncodeBoundedPayload,
        listOf(
            Field.bytes(Protocol.Field.Payload, data),
            Field.unsigned(Protocol.Field.Capacity, capacity.toULongChecked("capacity")),
        ),
    )

    fun createWiFiGrantPacket(grant: String, capacity: Int = Int.MAX_VALUE): ByteArray = encode(
        Protocol.Kind.EncodeWifiGrant,
        listOf(
            Field.text(Protocol.Field.Grant, grant),
            Field.unsigned(Protocol.Field.Capacity, capacity.toULongChecked("capacity")),
        ),
    )

    fun createWiFiScanCommand(): ByteArray = encode(Protocol.Kind.EncodeWifiScan, emptyList())

    fun createProvisioningChunks(data: ByteArray, mtu: Int): List<ByteArray> =
        nativeCall {
            core.encode(packet(
                Protocol.Kind.EncodeProvisioningChunks,
                listOf(
                    Field.bytes(Protocol.Field.Payload, data),
                    Field.unsigned(Protocol.Field.Mtu, mtu.toULongChecked("MTU")),
                ),
            )).byteArrays(Protocol.Field.Chunk)
        }

    fun createTimeSyncData(epochMilliseconds: ULong, timezoneOffsetMinutes: Short): ByteArray = encode(
        Protocol.Kind.EncodeTimeSync,
        listOf(
            Field.unsigned(Protocol.Field.Timestamp, epochMilliseconds),
            Field.signed(Protocol.Field.Offset, timezoneOffsetMinutes.toLong()),
        ),
    )

    fun createWiFiCredentialPacket(ssid: String, password: String): ByteArray = encode(
        Protocol.Kind.EncodeWifiCredentials,
        listOf(
            Field.text(Protocol.Field.WifiSsid, ssid),
            Field.text(Protocol.Field.WifiPassword, password),
        ),
    )

    fun inspectEncryptedUploadV2(operation: String, data: ByteArray): EncryptedUploadV2ContractValue {
        val packetKind = when (operation) {
            "decodeCapabilities" -> EncryptedUploadV2Protocol.Kind.DecodeCapability
            "decodeSignedBlob" -> EncryptedUploadV2Protocol.Kind.DecodeSignedBlob
            "decodeTransfer" -> EncryptedUploadV2Protocol.Kind.DecodeTransferOrStatus
            else -> throw invalid("unknown encrypted-upload-v2 operation $operation")
        }
        val fields = decode(packetKind, data)
        return EncryptedUploadV2ContractValue(
            kind = fields.requiredUByte(EncryptedUploadV2Protocol.Field.ProtocolVariant),
            messageType = fields.optionalUByte(EncryptedUploadV2Protocol.Field.MessageType),
            flags = fields.optionalUInt(EncryptedUploadV2Protocol.Field.CapabilityFlags)
                ?: fields.optionalUInt(EncryptedUploadV2Protocol.Field.Flags),
            transportSessionId = fields.optionalULong(EncryptedUploadV2Protocol.Field.TransportSessionId),
            recordingUuid = fields.text(EncryptedUploadV2Protocol.Field.RecordingUuid),
            recordingGeneration = fields.optionalUInt(EncryptedUploadV2Protocol.Field.RecordingGeneration),
            sequence = fields.optionalUInt(EncryptedUploadV2Protocol.Field.Sequence),
            offset = fields.optionalULong(EncryptedUploadV2Protocol.Field.Offset),
            length = fields.optionalULong(EncryptedUploadV2Protocol.Field.BodyLength)
                ?: fields.optionalULong(EncryptedUploadV2Protocol.Field.CiphertextLength)
                ?: fields.optionalULong(EncryptedUploadV2Protocol.Field.PlaintextLength),
            result = fields.optionalUShort(EncryptedUploadV2Protocol.Field.DetailCode),
            authorizationSha256 = fields.optionalBytes(EncryptedUploadV2Protocol.Field.AuthorizationSha256),
            ciphertextSha256 = fields.optionalBytes(EncryptedUploadV2Protocol.Field.CiphertextSha256),
            prefixSha256 = fields.optionalBytes(EncryptedUploadV2Protocol.Field.PrefixSha256),
            manifestSha256 = fields.optionalBytes(EncryptedUploadV2Protocol.Field.ManifestSha256),
            receiptSha256 = fields.optionalBytes(EncryptedUploadV2Protocol.Field.ReceiptSha256),
        )
    }

    fun decodeEncryptedUploadV2Capabilities(data: ByteArray): EncryptedUploadV2CapabilitiesValue {
        val fields = decode(EncryptedUploadV2Protocol.Kind.DecodeCapability, data)
        return EncryptedUploadV2CapabilitiesValue(
            flags = fields.requiredUInt(EncryptedUploadV2Protocol.Field.CapabilityFlags),
            maximumSignedBlobBytes = fields.requiredUShort(EncryptedUploadV2Protocol.Field.MaximumSignedBlobBytes),
            maximumManifestBytes = fields.requiredUShort(EncryptedUploadV2Protocol.Field.MaximumManifestBytes),
            maximumDataPayloadBytes = fields.requiredUShort(EncryptedUploadV2Protocol.Field.DataPayloadBytes),
            maximumWindowPackets = fields.requiredUShort(EncryptedUploadV2Protocol.Field.WindowPackets),
            durableCheckpointIntervalBlocks = fields.requiredUInt(EncryptedUploadV2Protocol.Field.CheckpointInterval),
            maximumMissingSequences = fields.requiredUShort(EncryptedUploadV2Protocol.Field.MaximumMissingSequences),
        )
    }

    fun createEncryptedUploadV2SignedBlobBegin(
        kind: UByte,
        writeId: UInt,
        totalLength: UShort,
        sha256: ByteArray,
    ): ByteArray = encode(
        EncryptedUploadV2Protocol.Kind.EncodeSignedBlob,
        listOf(
            Field.unsigned(EncryptedUploadV2Protocol.Field.MessageType, 0x60u),
            Field.unsigned(EncryptedUploadV2Protocol.Field.BlobKind, kind.toULong()),
            Field.unsigned(EncryptedUploadV2Protocol.Field.WriteId, writeId.toULong()),
            Field.unsigned(EncryptedUploadV2Protocol.Field.BodyLength, totalLength.toULong()),
            Field.bytes(123, sha256),
        ),
    )

    fun createEncryptedUploadV2SignedBlobData(
        kind: UByte,
        writeId: UInt,
        offset: UShort,
        data: ByteArray,
    ): ByteArray = encode(
        EncryptedUploadV2Protocol.Kind.EncodeSignedBlob,
        listOf(
            Field.unsigned(EncryptedUploadV2Protocol.Field.MessageType, 0x61u),
            Field.unsigned(EncryptedUploadV2Protocol.Field.BlobKind, kind.toULong()),
            Field.unsigned(EncryptedUploadV2Protocol.Field.WriteId, writeId.toULong()),
            Field.unsigned(EncryptedUploadV2Protocol.Field.Offset, offset.toULong()),
            Field.bytes(EncryptedUploadV2Protocol.Field.Value, data),
        ),
    )

    fun createEncryptedUploadV2SignedBlobCommit(kind: UByte, writeId: UInt): ByteArray =
        signedBlobTerminal(0x62u, kind, writeId)

    fun createEncryptedUploadV2SignedBlobAbort(kind: UByte, writeId: UInt): ByteArray =
        signedBlobTerminal(0x63u, kind, writeId)

    fun decodeEncryptedUploadV2SignedBlobResult(data: ByteArray): EncryptedUploadV2SignedBlobResult {
        val fields = decode(EncryptedUploadV2Protocol.Kind.DecodeSignedBlob, data)
        if (fields.requiredUByte(EncryptedUploadV2Protocol.Field.MessageType) != 0x64.toUByte()) {
            throw invalid("encrypted-upload-v2 signed-blob notification is not a result")
        }
        return EncryptedUploadV2SignedBlobResult(
            fields.requiredUByte(EncryptedUploadV2Protocol.Field.BlobKind),
            fields.requiredUInt(EncryptedUploadV2Protocol.Field.WriteId),
            fields.requiredUShort(EncryptedUploadV2Protocol.Field.DetailCode),
        )
    }

    fun createEncryptedUploadV2Start(
        transportSessionId: ULong,
        uploadSessionId: UUID,
        recordingUuid: String,
        recordingGeneration: UInt,
        authorizationSha256: ByteArray,
        checkpointRevision: UInt,
        nextCiphertextOffset: ULong,
        prefixSha256: ByteArray,
        windowPackets: UShort,
        dataPayloadBytes: UShort,
    ): ByteArray = encode(
        EncryptedUploadV2Protocol.Kind.EncodeTransfer,
        transferIdentityFields(
            0x20u,
            transportSessionId,
            uploadSessionId,
            recordingUuid,
            recordingGeneration,
        ) + listOf(
            Field.bytes(EncryptedUploadV2Protocol.Field.AuthorizationSha256, authorizationSha256),
            Field.unsigned(EncryptedUploadV2Protocol.Field.CheckpointRevision, checkpointRevision.toULong()),
            Field.unsigned(EncryptedUploadV2Protocol.Field.Offset, nextCiphertextOffset),
            Field.bytes(EncryptedUploadV2Protocol.Field.PrefixSha256, prefixSha256),
            Field.unsigned(EncryptedUploadV2Protocol.Field.WindowPackets, windowPackets.toULong()),
            Field.unsigned(EncryptedUploadV2Protocol.Field.DataPayloadBytes, dataPayloadBytes.toULong()),
        ),
    )

    fun createEncryptedUploadV2ResumeRequest(request: EncryptedUploadV2ResumeRequest): ByteArray = encode(
        EncryptedUploadV2Protocol.Kind.EncodeTransfer,
        transferIdentityFields(
            0x22u,
            request.transportSessionId,
            request.uploadSessionId,
            request.recordingUuid,
            request.recordingGeneration,
        ) + listOf(
            Field.unsigned(EncryptedUploadV2Protocol.Field.CheckpointRevision, request.checkpointRevision.toULong()),
            Field.unsigned(EncryptedUploadV2Protocol.Field.Offset, request.nextCiphertextOffset),
            Field.bytes(EncryptedUploadV2Protocol.Field.PrefixSha256, request.prefixSha256),
            Field.unsigned(EncryptedUploadV2Protocol.Field.WindowPackets, request.windowPackets.toULong()),
            Field.unsigned(EncryptedUploadV2Protocol.Field.DataPayloadBytes, request.dataPayloadBytes.toULong()),
        ),
    )

    fun createEncryptedUploadV2WindowAcknowledgement(
        transportSessionId: ULong,
        windowIndex: UInt,
        highestContiguousSequence: UInt,
        nextCiphertextOffset: ULong,
        prefixSha256: ByteArray,
        checkpointRevision: UInt,
        missingSequences: List<UInt>,
    ): ByteArray = encode(
        EncryptedUploadV2Protocol.Kind.EncodeTransfer,
        listOf(
            Field.unsigned(EncryptedUploadV2Protocol.Field.MessageType, 0x21u),
            Field.unsigned(EncryptedUploadV2Protocol.Field.TransportSessionId, transportSessionId),
            Field.unsigned(EncryptedUploadV2Protocol.Field.WindowIndex, windowIndex.toULong()),
            Field.unsigned(EncryptedUploadV2Protocol.Field.Sequence, highestContiguousSequence.toULong()),
            Field.unsigned(EncryptedUploadV2Protocol.Field.Offset, nextCiphertextOffset),
            Field.bytes(EncryptedUploadV2Protocol.Field.PrefixSha256, prefixSha256),
            Field.unsigned(EncryptedUploadV2Protocol.Field.CheckpointRevision, checkpointRevision.toULong()),
            Field.bytes(EncryptedUploadV2Protocol.Field.MissingSequence, packUInts(missingSequences)),
        ),
    )

    fun createEncryptedUploadV2Confirm(
        transportSessionId: ULong,
        uploadSessionId: UUID,
        recordingUuid: String,
        recordingGeneration: UInt,
        ownerRevision: UInt,
        receiptSha256: ByteArray,
    ): ByteArray = encode(
        EncryptedUploadV2Protocol.Kind.EncodeTransfer,
        transferIdentityFields(
            0x23u,
            transportSessionId,
            uploadSessionId,
            recordingUuid,
            recordingGeneration,
        ) + listOf(
            Field.unsigned(EncryptedUploadV2Protocol.Field.OwnerRevision, ownerRevision.toULong()),
            Field.bytes(EncryptedUploadV2Protocol.Field.ReceiptSha256, receiptSha256),
        ),
    )

    fun createEncryptedUploadV2Abort(transportSessionId: ULong, reason: UShort): ByteArray = encode(
        EncryptedUploadV2Protocol.Kind.EncodeTransfer,
        listOf(
            Field.unsigned(EncryptedUploadV2Protocol.Field.MessageType, 0x24u),
            Field.unsigned(EncryptedUploadV2Protocol.Field.TransportSessionId, transportSessionId),
            Field.unsigned(EncryptedUploadV2Protocol.Field.DetailCode, reason.toULong()),
        ),
    )

    fun decodeEncryptedUploadV2TransferControl(data: ByteArray): EncryptedUploadV2TransferControlValue {
        val fields = transferFields(data)
        val sessionId = fields.requiredULong(EncryptedUploadV2Protocol.Field.TransportSessionId)
        return when (fields.requiredUByte(EncryptedUploadV2Protocol.Field.MessageType).toInt()) {
            0x40 -> EncryptedUploadV2TransferControlValue.StartAccepted(
                EncryptedUploadV2StartAcknowledgement(
                    sessionId,
                    uuid(fields.requiredBytes(EncryptedUploadV2Protocol.Field.UploadSessionUuid)),
                    fields.requiredText(EncryptedUploadV2Protocol.Field.RecordingUuid),
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.RecordingGeneration),
                    fields.requiredULong(EncryptedUploadV2Protocol.Field.CiphertextLength),
                    fields.requiredBytes(EncryptedUploadV2Protocol.Field.CiphertextSha256),
                    fields.requiredUShort(EncryptedUploadV2Protocol.Field.WindowPackets),
                    fields.requiredUShort(EncryptedUploadV2Protocol.Field.DataPayloadBytes),
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.CheckpointInterval),
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.CheckpointRevision),
                    fields.requiredULong(EncryptedUploadV2Protocol.Field.Offset),
                    fields.requiredBytes(EncryptedUploadV2Protocol.Field.PrefixSha256),
                ),
            )
            0x45 -> EncryptedUploadV2TransferControlValue.ResumeAccepted(
                EncryptedUploadV2ResumeValue(
                    sessionId,
                    uuid(fields.requiredBytes(EncryptedUploadV2Protocol.Field.UploadSessionUuid)),
                    fields.requiredText(EncryptedUploadV2Protocol.Field.RecordingUuid),
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.RecordingGeneration),
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.CheckpointRevision),
                    fields.requiredULong(EncryptedUploadV2Protocol.Field.Offset),
                    fields.requiredBytes(EncryptedUploadV2Protocol.Field.PrefixSha256),
                    fields.requiredUShort(EncryptedUploadV2Protocol.Field.WindowPackets),
                    fields.requiredUShort(EncryptedUploadV2Protocol.Field.DataPayloadBytes),
                ),
            )
            0x46 -> EncryptedUploadV2TransferControlValue.ResumeRejected(
                EncryptedUploadV2ResumeRejection(
                    sessionId,
                    fields.requiredUShort(EncryptedUploadV2Protocol.Field.DetailCode),
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.CheckpointRevision),
                    fields.requiredULong(EncryptedUploadV2Protocol.Field.Offset),
                    fields.requiredBytes(EncryptedUploadV2Protocol.Field.PrefixSha256),
                ),
            )
            0x4f -> EncryptedUploadV2TransferControlValue.Error(transferError(fields, sessionId))
            else -> throw invalid("encrypted-upload-v2 notification is not a control reply")
        }
    }

    fun decodeEncryptedUploadV2TransferPayload(data: ByteArray): EncryptedUploadV2TransferPayload {
        val fields = transferFields(data)
        val sessionId = fields.requiredULong(EncryptedUploadV2Protocol.Field.TransportSessionId)
        return when (fields.requiredUByte(EncryptedUploadV2Protocol.Field.MessageType).toInt()) {
            0x41 -> {
                val bytes = fields.requiredBytes(EncryptedUploadV2Protocol.Field.Value)
                if (fields.requiredULong(EncryptedUploadV2Protocol.Field.BodyLength) != bytes.size.toULong()) {
                    throw invalid("encrypted-upload-v2 DATA length does not match its payload")
                }
                EncryptedUploadV2TransferPayload.Data(
                    EncryptedUploadV2DataValue(
                        sessionId,
                        fields.requiredUInt(EncryptedUploadV2Protocol.Field.Sequence),
                        fields.requiredULong(EncryptedUploadV2Protocol.Field.Offset),
                        bytes,
                    ),
                )
            }
            0x42 -> EncryptedUploadV2TransferPayload.WindowEnd(
                EncryptedUploadV2WindowEndValue(
                    sessionId,
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.WindowIndex),
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.FirstSequence),
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.LastSequence),
                    fields.requiredULong(EncryptedUploadV2Protocol.Field.Offset),
                    fields.requiredBytes(EncryptedUploadV2Protocol.Field.PrefixSha256),
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.CheckpointRevision),
                ),
            )
            0x43 -> {
                val bytes = fields.requiredBytes(EncryptedUploadV2Protocol.Field.Value)
                if (fields.requiredULong(EncryptedUploadV2Protocol.Field.BodyLength) != bytes.size.toULong()) {
                    throw invalid("encrypted-upload-v2 manifest chunk length does not match its payload")
                }
                EncryptedUploadV2TransferPayload.ManifestChunk(
                    EncryptedUploadV2ManifestChunkValue(
                        sessionId,
                        fields.requiredUShort(EncryptedUploadV2Protocol.Field.MaximumManifestBytes),
                        fields.requiredUShort(EncryptedUploadV2Protocol.Field.Offset),
                        fields.requiredBytes(EncryptedUploadV2Protocol.Field.ManifestSha256),
                        bytes,
                    ),
                )
            }
            0x4a -> EncryptedUploadV2TransferPayload.MarkerChunk(EncryptedUploadV2MarkerChunkValue(
                sessionId, fields.requiredUInt(EncryptedUploadV2Protocol.Field.Sequence), fields.requiredUInt(85),
                fields.requiredUShort(EncryptedUploadV2Protocol.Field.Offset),
                fields.requiredUShort(EncryptedUploadV2Protocol.Field.BodyLength), fields.requiredBytes(123),
                fields.requiredBytes(EncryptedUploadV2Protocol.Field.Value),
            ))
            0x44 -> EncryptedUploadV2TransferPayload.Eof(
                EncryptedUploadV2EofValue(
                    sessionId,
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.Sequence),
                    fields.requiredUInt(EncryptedUploadV2Protocol.Field.BlockCount),
                    fields.requiredULong(EncryptedUploadV2Protocol.Field.CiphertextLength),
                    fields.requiredBytes(EncryptedUploadV2Protocol.Field.CiphertextSha256),
                    fields.requiredBytes(EncryptedUploadV2Protocol.Field.ManifestSha256),
                ),
            )
            0x4f -> EncryptedUploadV2TransferPayload.Error(transferError(fields, sessionId))
            else -> throw invalid("encrypted-upload-v2 notification is not a transfer payload")
        }
    }

    private fun signedBlobTerminal(messageType: ULong, kind: UByte, writeId: UInt): ByteArray = encode(
        EncryptedUploadV2Protocol.Kind.EncodeSignedBlob,
        listOf(
            Field.unsigned(EncryptedUploadV2Protocol.Field.MessageType, messageType),
            Field.unsigned(EncryptedUploadV2Protocol.Field.BlobKind, kind.toULong()),
            Field.unsigned(EncryptedUploadV2Protocol.Field.WriteId, writeId.toULong()),
        ),
    )

    private fun transferFields(data: ByteArray): PacketFields {
        val fields = decode(EncryptedUploadV2Protocol.Kind.DecodeTransferOrStatus, data)
        if (fields.requiredUByte(EncryptedUploadV2Protocol.Field.ProtocolVariant) != 3.toUByte()) {
            throw BotaSDKError.Core(
                BotaErrorCode.ProtocolRejected,
                BotaOperation.Decode,
                false,
                null,
                MixedEncryptedUploadProfile,
            )
        }
        return fields
    }

    private fun transferError(fields: PacketFields, sessionId: ULong) = EncryptedUploadV2TransferErrorValue(
        sessionId,
        fields.requiredUShort(EncryptedUploadV2Protocol.Field.DetailCode),
        fields.requiredUByte(EncryptedUploadV2Protocol.Field.Command),
        fields.requiredUInt(EncryptedUploadV2Protocol.Field.CheckpointRevision),
    )

    private fun transferIdentityFields(
        messageType: ULong,
        transportSessionId: ULong,
        uploadSessionId: UUID,
        recordingUuid: String,
        recordingGeneration: UInt,
    ) = listOf(
        Field.unsigned(EncryptedUploadV2Protocol.Field.MessageType, messageType),
        Field.unsigned(EncryptedUploadV2Protocol.Field.TransportSessionId, transportSessionId),
        Field.bytes(EncryptedUploadV2Protocol.Field.UploadSessionUuid, uuidBytes(uploadSessionId)),
        Field.text(EncryptedUploadV2Protocol.Field.RecordingUuid, recordingUuid),
        Field.unsigned(EncryptedUploadV2Protocol.Field.RecordingGeneration, recordingGeneration.toULong()),
    )

    override fun close() {
        core.close()
    }

    private fun decode(kind: Int, data: ByteArray): PacketFields = nativeCall {
        PacketFields(core.decode(packet(kind, listOf(Field.bytes(Protocol.Field.Value, data)))))
    }

    private fun encode(kind: Int, fields: List<Field>): ByteArray = nativeCall {
        PacketFields(core.encode(packet(kind, fields))).requiredBytes(Protocol.Field.Value)
    }

    private inline fun <T> nativeCall(block: () -> T): T = try {
        block()
    } catch (error: NativeCoreException) {
        throw error.toPublicError()
    }

    private fun packet(kind: Int, fields: List<Field>): NativePacket = NativePacket(
        kind = kind,
        fieldIds = fields.map(Field::id).toIntArray(),
        fieldTypes = fields.map(Field::type).toIntArray(),
        unsignedValues = fields.map(Field::unsignedValue).toLongArray(),
        signedValues = fields.map(Field::signedValue).toLongArray(),
        dataValues = fields.map(Field::dataValue).toTypedArray(),
    )
}

internal const val MixedEncryptedUploadProfile = "encrypted_upload_v2_mixed_profile"

internal object BotaProtocolConstants {
    fun byteNamed(name: String): Byte = when (name) {
        "PROVISIONING_SUCCESS" -> 0x00
        "PROVISIONING_ALREADY_PAIRED" -> 0x04
        "PROVISIONING_BUSY" -> 0x05
        "DEVICE_CMD_BLE_DEPROVISION" -> 0x05
        "DEVICE_CMD_BLE_FACTORY_RESET" -> 0x06
        "DEVICE_CMD_BLE_FACTORY_RESET_RESULT_ACK" -> 0x0a
        else -> throw invalid("unknown protocol constant $name")
    }
}

internal data class Field(
    val id: Int,
    val type: Int,
    val unsignedValue: Long = 0,
    val signedValue: Long = 0,
    val dataValue: Any? = null,
) {
    companion object {
        fun unsigned(id: Int, value: ULong) = Field(
            id,
            NativePacket.FIELD_TYPE_UNSIGNED,
            unsignedValue = value.toLong(),
        )

        fun signed(id: Int, value: Long) = Field(id, NativePacket.FIELD_TYPE_SIGNED, signedValue = value)

        fun boolean(id: Int, value: Boolean) = Field(
            id,
            NativePacket.FIELD_TYPE_BOOL,
            unsignedValue = if (value) 1 else 0,
        )

        fun text(id: Int, value: String) = Field(
            id,
            NativePacket.FIELD_TYPE_UTF8,
            dataValue = value.encodeToByteArray(),
        )

        fun bytes(id: Int, value: ByteArray) = Field(
            id,
            NativePacket.FIELD_TYPE_BYTES,
            dataValue = value.copyOf(),
        )
    }
}

internal class PacketFields(private val packet: NativePacket) {
    fun clear() { packet.dataValues.forEach { (it as? ByteArray)?.fill(0) } }
    fun unsigneds(id: Int): List<ULong> = packet.unsigneds(id)
    fun signeds(id: Int): List<Long> = packet.fieldIds.indices.filter {
        packet.fieldIds[it] == id && packet.fieldTypes[it] == NativePacket.FIELD_TYPE_SIGNED
    }.map { packet.signedValues[it] }
    fun booleans(id: Int): List<Boolean> = packet.booleans(id)
    fun texts(id: Int): List<String> = packet.texts(id)
    fun text(id: Int): String? = texts(id).firstOrNull()
    fun boolean(id: Int): Boolean? = booleans(id).firstOrNull()

    fun requiredBoolean(id: Int): Boolean = boolean(id) ?: throw invalid("missing Boolean field $id")
    fun requiredBytes(id: Int): ByteArray = packet.bytes(id) ?: throw invalid("missing bytes field $id")
    fun requiredText(id: Int): String = text(id) ?: throw invalid("missing text field $id")
    fun optionalBytes(id: Int): ByteArray? = packet.bytes(id)
    fun requiredUByte(id: Int): UByte = unsigneds(id).firstOrNull()?.toUByteExact("field $id")
        ?: throw invalid("missing UByte field $id")
    fun optionalUByte(id: Int): UByte? = unsigneds(id).firstOrNull()?.toUByteExact("field $id")
    fun requiredUShort(id: Int): UShort = unsigneds(id).firstOrNull()?.toUShortExact("field $id")
        ?: throw invalid("missing UShort field $id")
    fun optionalUShort(id: Int): UShort? = unsigneds(id).firstOrNull()?.toUShortExact("field $id")
    fun requiredUInt(id: Int): UInt = unsigneds(id).firstOrNull()?.toUIntExact("field $id")
        ?: throw invalid("missing UInt field $id")
    fun optionalUInt(id: Int): UInt? = unsigneds(id).firstOrNull()?.toUIntExact("field $id")
    fun optionalULong(id: Int): ULong? = unsigneds(id).firstOrNull()
    fun requiredULong(id: Int): ULong = optionalULong(id) ?: throw invalid("missing ULong field $id")
    fun requiredInt(id: Int): Int = unsigneds(id).firstOrNull()?.toIntExact("field $id")
        ?: throw invalid("missing integer field $id")
    fun optionalInt(id: Int): Int? = unsigneds(id).firstOrNull()?.toIntExact("field $id")
    fun requiredSignedInt(id: Int): Int = packet.signed(id)?.let {
        if (it !in Int.MIN_VALUE.toLong()..Int.MAX_VALUE.toLong()) throw invalid("field $id exceeds Int")
        it.toInt()
    } ?: throw invalid("missing signed field $id")
}

// Map typed C ABI event groups, never the BLE payload or an opaque JSON document.
internal fun mapDiagnosticFields(packet: NativePacket): DeviceDiagnosticsBatch? {
    if (packet.fieldIds.isEmpty()) return null
    val fields = PacketFields(packet)
    val starts = packet.fieldIds.indices.filter { packet.fieldIds[it] == 173 }
    if (starts.size != fields.requiredInt(172)) throw invalid("diagnostic event count mismatch")
    val events = starts.indices.map { index ->
        val start = starts[index]
        val end = starts.getOrNull(index + 1) ?: packet.fieldIds.size
        val event = PacketFields(NativePacket(
            kind = packet.kind,
            fieldIds = packet.fieldIds.copyOfRange(start, end),
            fieldTypes = packet.fieldTypes.copyOfRange(start, end),
            unsignedValues = packet.unsignedValues.copyOfRange(start, end),
            signedValues = packet.signedValues.copyOfRange(start, end),
            dataValues = packet.dataValues.copyOfRange(start, end),
        ))
        DeviceDiagnosticEvent(
            eventId = event.requiredText(173), eventType = event.requiredText(174),
            reasonCode = event.requiredText(175), uptimeMs = event.requiredUInt(176),
            signature = event.requiredText(177), firmwareBuildId = event.requiredText(178),
            subsystem = event.requiredText(179), stateBeforeEvent = event.requiredText(180),
            report = if (event.requiredBoolean(181)) diagnosticReport(event) else null,
        )
    }
    return DeviceDiagnosticsBatch(fields.requiredInt(171), events)
}

private fun diagnosticReport(fields: PacketFields): DeviceDiagnosticReport {
    val trace = fields.texts(192)
    val codes = fields.texts(197)
    val deltas = fields.signeds(196)
    val arguments = fields.signeds(198)
    val count = fields.requiredInt(195)
    if (trace.size != fields.requiredInt(191) || listOf(codes.size, deltas.size, arguments.size).any { it != count }) {
        throw invalid("diagnostic report count mismatch")
    }
    val breadcrumbs = codes.indices.map { index ->
        val delta = deltas[index]
        val argument = arguments[index]
        if (delta !in Int.MIN_VALUE.toLong()..Int.MAX_VALUE.toLong() ||
            argument !in Int.MIN_VALUE.toLong()..Int.MAX_VALUE.toLong()) {
            throw invalid("diagnostic breadcrumb exceeds Int32")
        }
        DeviceDiagnosticBreadcrumb(delta.toInt(), codes[index], argument.toInt())
    }
    val heap = fields.optionalUInt(193)
    val stack = fields.optionalUInt(194)
    return DeviceDiagnosticReport(
        fault = DeviceDiagnosticFault(
            fields.requiredInt(182), fields.requiredText(183), fields.requiredText(184),
            fields.requiredText(185), fields.requiredText(186), fields.requiredText(187),
        ),
        execution = DeviceDiagnosticExecution(fields.text(188), fields.text(189), fields.text(190), trace),
        runtime = if (heap == null && stack == null) null else DeviceDiagnosticRuntime(heap, stack),
        breadcrumbs = breadcrumbs.takeIf { it.isNotEmpty() },
    )
}

private fun uuidBytes(value: UUID): ByteArray = ByteBuffer.allocate(16)
    .putLong(value.mostSignificantBits)
    .putLong(value.leastSignificantBits)
    .array()

private fun uuid(value: ByteArray): UUID {
    if (value.size != 16) throw invalid("upload session UUID must be 16 bytes")
    val bytes = ByteBuffer.wrap(value)
    return UUID(bytes.long, bytes.long)
}

private fun packUInts(values: List<UInt>): ByteArray = ByteBuffer.allocate(values.size * UInt.SIZE_BYTES)
    .order(java.nio.ByteOrder.LITTLE_ENDIAN)
    .also { buffer -> values.forEach { buffer.putInt(it.toInt()) } }
    .array()

private fun deviceState(raw: UByte): WireValue<DeviceState> = when (raw.toInt()) {
    0 -> WireValue.Known(DeviceState.Idle)
    1 -> WireValue.Known(DeviceState.Recording)
    2 -> WireValue.Known(DeviceState.Syncing)
    3 -> WireValue.Known(DeviceState.Uploading)
    4 -> WireValue.Known(DeviceState.Charging)
    5 -> WireValue.Known(DeviceState.LowBattery)
    6 -> WireValue.Known(DeviceState.StorageFull)
    7 -> WireValue.Known(DeviceState.Error)
    8 -> WireValue.Known(DeviceState.Paused)
    9 -> WireValue.Known(DeviceState.Ota)
    else -> WireValue.Unknown(raw.toULong())
}

private fun lteStatus(raw: UByte): WireValue<LteStatus> = when (raw.toInt()) {
    0 -> WireValue.Known(LteStatus.Off)
    1 -> WireValue.Known(LteStatus.Searching)
    2 -> WireValue.Known(LteStatus.Registered)
    3 -> WireValue.Known(LteStatus.Connected)
    4 -> WireValue.Known(LteStatus.Denied)
    5 -> WireValue.Known(LteStatus.NoSim)
    6 -> WireValue.Known(LteStatus.Error)
    7 -> WireValue.Known(LteStatus.LowVoltage)
    8 -> WireValue.Known(LteStatus.Disabled)
    else -> WireValue.Unknown(raw.toULong())
}

private fun wifiStatus(raw: UByte): WireValue<WifiRadioStatus> = when (raw.toInt()) {
    0 -> WireValue.Known(WifiRadioStatus.Off)
    1 -> WireValue.Known(WifiRadioStatus.Scanning)
    2 -> WireValue.Known(WifiRadioStatus.Connecting)
    3 -> WireValue.Known(WifiRadioStatus.Connected)
    4 -> WireValue.Known(WifiRadioStatus.ConnectFailed)
    5 -> WireValue.Known(WifiRadioStatus.NoCredentials)
    6 -> WireValue.Known(WifiRadioStatus.Disabled)
    7 -> WireValue.Known(WifiRadioStatus.Error)
    else -> WireValue.Unknown(raw.toULong())
}

private fun wifiConnectionStatus(raw: UByte): WiFiConnectionStatus = when (raw.toInt()) {
    0 -> WiFiConnectionStatus.Idle
    1 -> WiFiConnectionStatus.Connecting
    2 -> WiFiConnectionStatus.Connected
    3 -> WiFiConnectionStatus.Failed
    4 -> WiFiConnectionStatus.Disconnected
    else -> WiFiConnectionStatus.Unknown(raw)
}

private fun recordingControlError(value: String?): RecordingControlError =
    RecordingControlError.entries.firstOrNull { it.wireValue == value } ?: RecordingControlError.UnknownError

private fun audioCodec(raw: UByte): WireValue<AudioCodec> = when (raw.toInt()) {
    0x00 -> WireValue.Known(AudioCodec.Pcm16k)
    0x01 -> WireValue.Known(AudioCodec.Pcm8k)
    0x10 -> WireValue.Known(AudioCodec.Opus16k)
    0x11 -> WireValue.Known(AudioCodec.Opus8k)
    else -> WireValue.Unknown(raw.toULong())
}

private fun connectionType(raw: UByte): DeviceConnectionSettings.ConnectionType = when (raw.toInt()) {
    1 -> DeviceConnectionSettings.ConnectionType.Wifi
    2 -> DeviceConnectionSettings.ConnectionType.Ble
    3 -> DeviceConnectionSettings.ConnectionType.Cellular
    else -> DeviceConnectionSettings.ConnectionType.Unknown(raw)
}

private fun connectionCode(value: DeviceConnectionSettings.ConnectionType): Byte = when (value) {
    DeviceConnectionSettings.ConnectionType.Wifi -> 1
    DeviceConnectionSettings.ConnectionType.Ble -> 2
    DeviceConnectionSettings.ConnectionType.Cellular -> 3
    is DeviceConnectionSettings.ConnectionType.Unknown -> value.rawValue.toByte()
}

private fun deviceTypeCode(value: DeviceType): UByte = when (value) {
    DeviceType.BotaPin -> 1u
    DeviceType.BotaPin4G -> 2u
    DeviceType.BotaNote -> 3u
    is DeviceType.Unknown -> value.rawValue
}

private fun ackCode(value: AckType): ULong = when (value) {
    AckType.Ack -> 1u
    AckType.Nack -> 2u
    AckType.Abort -> 3u
}

private fun invalid(detail: String): BotaSDKError.Core = BotaSDKError.Core(
    code = BotaErrorCode.InvalidInput,
    operation = BotaOperation.Decode,
    retryable = false,
    protocolStatus = null,
    detail = detail,
)

private fun ULong.toUByteExact(label: String): UByte {
    if (this > UByte.MAX_VALUE.toULong()) throw invalid("$label exceeds UByte")
    return toUByte()
}

private fun ULong.toUShortExact(label: String): UShort {
    if (this > UShort.MAX_VALUE.toULong()) throw invalid("$label exceeds UShort")
    return toUShort()
}

private fun ULong.toUIntExact(label: String): UInt {
    if (this > UInt.MAX_VALUE.toULong()) throw invalid("$label exceeds UInt")
    return toUInt()
}

private fun ULong.toIntExact(label: String): Int {
    if (this > Int.MAX_VALUE.toULong()) throw invalid("$label exceeds Int")
    return toInt()
}

private fun Int.toULongChecked(label: String): ULong {
    if (this < 0) throw invalid("$label cannot be negative")
    return toULong()
}

private object Protocol {
    object Kind {
        const val DecodeDeviceStatus = 0x0501
        const val DecodeRecordingList = 0x0502
        const val DecodeTransferPacket = 0x0503
        const val DecodeTriggerUploadResponse = 0x0504
        const val DecodeFirmwareStatus = 0x0506
        const val DecodeWifiConfigResult = 0x0507
        const val DecodeFactoryResetResult = 0x0508
        const val DecodeConnectionSettings = 0x0509
        const val DecodeDeviceLogs = 0x050a
        const val DecodeWifiStatus = 0x050b
        const val DecodeWifiScan = 0x050c
        const val DecodeRecordingState = 0x050d
        const val DecodeRecordingControlResult = 0x050e
        const val EncodeAck = 0x0510
        const val EncodeTransferCommand = 0x0511
        const val EncodeDeviceCommand = 0x0512
        const val EncodeFirmwareUploadStart = 0x0513
        const val EncodeFirmwareData = 0x0514
        const val EncodeFirmwareWindowAck = 0x0515
        const val EncodeFirmwareUploadVerify = 0x0516
        const val EncodeFirmwareStatus = 0x0517
        const val EncodeConnectionSettings = 0x0518
        const val EncodeBoundedPayload = 0x0519
        const val EncodeWifiGrant = 0x051a
        const val EncodeWifiScan = 0x051b
        const val EncodeWifiCredentials = 0x051d
        const val EncodeProvisioningChunks = 0x051c
        const val EncodeTimeSync = 0x051e
        const val EncodeRecordingControlCommand = 0x051f
    }

    object Field {
        const val RecordingUuid = 13
        const val FirmwareSizeBytes = 19
        const val FirmwareCrc32 = 20
        const val ResultCode = 24
        const val DeletedRecordingCount = 25
        const val Value = 30
        const val Payload = 33
        const val Sequence = 38
        const val Grant = 58
        const val BatteryPercent = 62
        const val BatteryMv = 63
        const val StorageTotalMb = 64
        const val StorageUsedMb = 65
        const val DeviceState = 66
        const val PendingRecordings = 67
        const val Timestamp = 68
        const val Flags = 69
        const val LteStatusRaw = 70
        const val LteSignalQuality = 71
        const val WifiStatusRaw = 72
        const val ModemImei = 73
        const val ModemIccid = 74
        const val ModemOperator = 75
        const val ModemRat = 76
        const val ModemBand = 77
        const val ModemApn = 78
        const val ModemSimStatus = 79
        const val ModemCsq = 80
        const val ModemIpAddress = 81
        const val ModemVoltageMv = 82
        const val ModemFirmware = 83
        const val ModemRoaming = 84
        const val RecordingCount = 85
        const val StartedAt = 86
        const val DurationMs = 87
        const val FileSizeBytes = 88
        const val AudioCodec = 89
        const val Encrypted = 90
        const val Checksum = 91
        const val BytesSent = 92
        const val EphemeralPublicKey = 93
        const val Salt = 94
        const val Accepted = 95
        const val AckType = 96
        const val Command = 97
        const val Result = 98
        const val WifiResult = 99
        const val SupportedVersion = 100
        const val EnabledWifi = 101
        const val EnabledCellular = 102
        const val ConnectionType = 103
        const val CellularIdleTimeout = 104
        const val WifiIdleTimeout = 105
        const val StreamingEnabled = 106
        const val StreamingFlushInterval = 107
        const val HeartbeatWifi = 108
        const val HeartbeatCellular = 109
        const val HeartbeatUnknownMask = 110
        const val DeviceModel = 111
        const val Capacity = 112
        const val ProtocolVariant = 61
        const val ErrorCode = 47
        const val LogMessage = 46
        const val IsBacklog = 51
        const val ErrorDetail = 50
        const val StatusCode = 60
        const val WifiSsid = 114
        const val WifiSignalStrength = 115
        const val WifiQuality = 116
        const val WifiIsCurrent = 117
        const val WifiIsOpen = 118
        const val WifiPassword = 119
        const val RecordingActive = 120
        const val RecordingInitiatedRemotely = 121
        const val RecordingSuccess = 122
        const val Mtu = 57
        const val Chunk = 113
        const val Offset = 39
    }
}
