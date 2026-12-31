import BotaDeviceSDKC
import Foundation

final class CoreModelMapper: @unchecked Sendable {
    private let client: CoreAbiClient

    init(client: CoreAbiClient? = nil) throws {
        self.client = try client ?? CoreAbiClient()
    }

    func decodeDiagnosticEvents(_ data: Data) throws -> DeviceDiagnosticsBatch? {
        try Self.diagnosticBatch(from: decode(0x0525, data).values)
    }

    func createDiagnosticCommand(_ acceptedEventId: String?) throws -> Data {
        var fields: [CoreField] = [.unsigned(id: 97, value: acceptedEventId == nil ? 0x10 : 0x11)]
        if let acceptedEventId { fields.append(.text(id: 173, value: acceptedEventId)) }
        return try encode(0x0526, fields: fields)
    }

    // These are typed C ABI fields, not BLE payload bytes. Each event starts at field 173.
    static func diagnosticBatch(from values: [CoreField]) throws -> DeviceDiagnosticsBatch? {
        if values.isEmpty { return nil }
        let fields = PacketFields(values)
        let starts = values.indices.filter { index in
            if case .text(id: 173, value: _) = values[index] { return true }
            return false
        }
        guard starts.count == (try fields.requiredInt(172)) else {
            throw invalid("diagnostic event count mismatch")
        }
        let events = try starts.indices.map { index in
            let end = index + 1 < starts.count ? starts[index + 1] : values.endIndex
            let event = PacketFields(Array(values[starts[index]..<end]))
            let report = try event.requiredBool(181) ? diagnosticReport(event) : nil
            return DeviceDiagnosticEvent(
                eventId: try event.requiredText(173), eventType: try event.requiredText(174),
                reasonCode: try event.requiredText(175), uptimeMs: try event.requiredUInt32(176),
                signature: try event.requiredText(177), firmwareBuildId: try event.requiredText(178),
                subsystem: try event.requiredText(179), stateBeforeEvent: try event.requiredText(180),
                report: report
            )
        }
        return DeviceDiagnosticsBatch(schemaVersion: try fields.requiredInt(171), events: events)
    }

    private static func diagnosticReport(_ fields: PacketFields) throws -> DeviceDiagnosticReport {
        let trace = fields.texts(192)
        let codes = fields.texts(197)
        let deltas = fields.signeds(196)
        let arguments = fields.signeds(198)
        let count = try fields.requiredInt(195)
        guard trace.count == (try fields.requiredInt(191)),
              codes.count == count, deltas.count == count, arguments.count == count else {
            throw invalid("diagnostic report count mismatch")
        }
        let breadcrumbs = try codes.indices.map { index in
            guard let delta = Int32(exactly: deltas[index]), let argument = Int32(exactly: arguments[index]) else {
                throw invalid("diagnostic breadcrumb exceeds Int32")
            }
            return DeviceDiagnosticBreadcrumb(deltaMs: delta, code: codes[index], arg0: argument)
        }
        let heap = try fields.optionalUInt32(193)
        let stack = try fields.optionalUInt32(194)
        return DeviceDiagnosticReport(
            fault: DeviceDiagnosticFault(
                cpuId: try fields.requiredInt(182), cpuEmu: try fields.requiredText(183),
                coreEmu: try fields.requiredText(184), hsbEmu: try fields.requiredText(185),
                audioEmu: try fields.requiredText(186), wirelessEmu: try fields.requiredText(187)
            ),
            execution: DeviceDiagnosticExecution(
                task: fields.text(188), reti: fields.text(189), rets: fields.text(190), pcTrace: trace
            ),
            runtime: heap == nil && stack == nil ? nil : .init(heapFreeBytes: heap, taskStackRemainingBytes: stack),
            breadcrumbs: breadcrumbs.isEmpty ? nil : breadcrumbs
        )
    }

    func parseDeviceStatus(_ data: Data) throws -> DeviceStatus {
        let fields = try decode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_DECODE_DEVICE_STATUS), data)
        let timestamp = try fields.requiredUInt32(UInt32(BOTA_DEVICE_SDK_V1_FIELD_TIMESTAMP))
        let flagBits = try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_FLAGS))
        let modem = ModemInfo(
            imei: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_IMEI)),
            iccid: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_ICCID)),
            operator: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_OPERATOR)),
            rat: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_RAT)),
            band: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_BAND)),
            apn: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_APN)),
            simStatus: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_SIM_STATUS)),
            csq: try fields.optionalInt(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_CSQ)),
            ipAddress: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_IP_ADDRESS)),
            modemVoltage: try fields.optionalInt(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_VOLTAGE_MV)),
            modemFirmware: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_FIRMWARE)),
            roaming: fields.bool(UInt32(BOTA_DEVICE_SDK_V1_FIELD_MODEM_ROAMING))
        )
        let hasModem = modem.imei != nil || modem.iccid != nil || modem.operator != nil
            || modem.rat != nil || modem.band != nil || modem.apn != nil || modem.simStatus != nil
            || modem.csq != nil || modem.ipAddress != nil || modem.modemVoltage != nil
            || modem.modemFirmware != nil || modem.roaming != nil
        return DeviceStatus(
            batteryLevel: try fields.requiredInt(UInt32(BOTA_DEVICE_SDK_V1_FIELD_BATTERY_PERCENT)),
            batteryMv: try fields.optionalInt(UInt32(BOTA_DEVICE_SDK_V1_FIELD_BATTERY_MV)),
            storageTotalMb: try fields.requiredInt(UInt32(BOTA_DEVICE_SDK_V1_FIELD_STORAGE_TOTAL_MB)),
            storageUsedMb: try fields.requiredInt(UInt32(BOTA_DEVICE_SDK_V1_FIELD_STORAGE_USED_MB)),
            state: Self.deviceState(try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_DEVICE_STATE))),
            pendingRecordings: try fields.requiredInt(UInt32(BOTA_DEVICE_SDK_V1_FIELD_PENDING_RECORDINGS)),
            lastTimeSyncAt: timestamp == 0 ? nil : Date(timeIntervalSince1970: TimeInterval(timestamp)),
            flags: DeviceFlags(
                charging: flagBits & 0x01 != 0,
                lowBattery: flagBits & 0x02 != 0,
                storageFull: flagBits & 0x04 != 0,
                wifiConnected: flagBits & 0x08 != 0,
                lteConnected: flagBits & 0x10 != 0,
                syncActive: flagBits & 0x20 != 0,
                wifiNoInternet: flagBits & 0x40 != 0
            ),
            timestamp: timestamp,
            lteStatus: Self.lteStatus(try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_LTE_STATUS_RAW))),
            lteSignalQuality: try fields.optionalInt(UInt32(BOTA_DEVICE_SDK_V1_FIELD_LTE_SIGNAL_QUALITY)),
            wifiStatus: try fields.optionalUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_WIFI_STATUS_RAW)).map(Self.wifiStatus),
            modemInfo: hasModem ? modem : nil
        )
    }

    func parseRecordingList(_ data: Data) throws -> [DeviceRecording] {
        let fields = try decode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_DECODE_RECORDING_LIST), data)
        let count = try fields.requiredInt(UInt32(BOTA_DEVICE_SDK_V1_FIELD_RECORDING_COUNT))
        let uuids = fields.texts(UInt32(BOTA_DEVICE_SDK_V1_FIELD_RECORDING_UUID))
        let started = fields.unsigneds(UInt32(BOTA_DEVICE_SDK_V1_FIELD_STARTED_AT))
        let durations = fields.unsigneds(UInt32(BOTA_DEVICE_SDK_V1_FIELD_DURATION_MS))
        let sizes = fields.unsigneds(UInt32(BOTA_DEVICE_SDK_V1_FIELD_FILE_SIZE_BYTES))
        let codecs = fields.unsigneds(UInt32(BOTA_DEVICE_SDK_V1_FIELD_AUDIO_CODEC))
        let encrypted = fields.bools(UInt32(BOTA_DEVICE_SDK_V1_FIELD_ENCRYPTED))
        guard [uuids.count, started.count, durations.count, sizes.count, codecs.count, encrypted.count]
            .allSatisfy({ $0 == count })
        else {
            throw Self.invalid("recording-list fields have inconsistent counts")
        }
        return try (0..<count).map { index in
            DeviceRecording(
                uuid: uuids[index],
                startedAt: Date(timeIntervalSince1970: TimeInterval(try Self.uint32(started[index], "recording timestamp"))),
                durationMs: durations[index],
                fileSizeBytes: sizes[index],
                codec: Self.audioCodec(try Self.uint8(codecs[index], "audio codec")),
                isEncrypted: encrypted[index]
            )
        }
    }

    func parseRecordingState(_ data: Data) throws -> RecordingState {
        let fields = try decode(BotaPrivateProtocol.decodeRecordingState, data)
        return RecordingState(
            active: try fields.requiredBool(BotaPrivateProtocol.recordingActive),
            recordingID: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_RECORDING_UUID)),
            initiatedBy: try fields.requiredBool(BotaPrivateProtocol.recordingInitiatedRemotely)
                ? .remote
                : .local
        )
    }

    func parseRecordingControlResult(_ data: Data) throws -> RecordingControlResult {
        let fields = try decode(BotaPrivateProtocol.decodeRecordingControlResult, data)
        let success = try fields.requiredBool(BotaPrivateProtocol.recordingSuccess)
        return RecordingControlResult(
            success: success,
            error: success ? nil : Self.recordingControlError(
                fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_ERROR_DETAIL))
            )
        )
    }

    func parseTransferPacket(_ data: Data) throws -> TransferPacket {
        let fields = try decode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_DECODE_TRANSFER_PACKET), data)
        let variant = try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_PROTOCOL_VARIANT))
        let sequence = try fields.optionalUInt16(UInt32(BOTA_DEVICE_SDK_V1_FIELD_SEQUENCE)) ?? 0
        switch variant {
        case 1:
            return TransferPacket(type: .data, sequenceNumber: sequence, data: try fields.requiredBytes(UInt32(BOTA_DEVICE_SDK_V1_FIELD_VALUE)))
        case 2:
            return TransferPacket(type: .eof, sequenceNumber: sequence, checksum: try fields.requiredUInt32(UInt32(BOTA_DEVICE_SDK_V1_FIELD_CHECKSUM)))
        case 3:
            return TransferPacket(type: .paused, sequenceNumber: sequence, bytesSent: try fields.optionalUInt32(UInt32(BOTA_DEVICE_SDK_V1_FIELD_BYTES_SENT)))
        case 4:
            return TransferPacket(type: .sha256, sha256: try fields.requiredBytes(UInt32(BOTA_DEVICE_SDK_V1_FIELD_VALUE)))
        case 5:
            return TransferPacket(
                type: .e2eStart,
                e2eEphemeralPublicKey: try fields.requiredBytes(UInt32(BOTA_DEVICE_SDK_V1_FIELD_EPHEMERAL_PUBLIC_KEY)),
                e2eSalt: try fields.requiredBytes(UInt32(BOTA_DEVICE_SDK_V1_FIELD_SALT))
            )
        case 6:
            return TransferPacket(type: .encryptedData, sequenceNumber: sequence, e2eChunk: try fields.requiredBytes(UInt32(BOTA_DEVICE_SDK_V1_FIELD_VALUE)))
        case 7:
            return TransferPacket(type: .encryptedEof, sequenceNumber: sequence)
        case 8:
            return TransferPacket(type: .error, sequenceNumber: sequence, errorCode: try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_ERROR_CODE)))
        default:
            throw Self.invalid("unknown transfer packet variant \(variant)")
        }
    }

    func parseTriggerDeviceUploadResponse(_ data: Data) throws -> TriggerDeviceUploadResponse? {
        let fields = try decode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_DECODE_TRIGGER_UPLOAD_RESPONSE), data)
        guard try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_PROTOCOL_VARIANT)) != 0 else {
            return nil
        }
        return TriggerDeviceUploadResponse(
            accepted: try fields.requiredBool(UInt32(BOTA_DEVICE_SDK_V1_FIELD_ACCEPTED)),
            errorCode: try fields.optionalUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_ERROR_CODE))
        )
    }

    func parseFirmwareStatus(_ data: Data) throws -> FirmwareStatus {
        let fields = try decode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_DECODE_FIRMWARE_STATUS), data)
        return FirmwareStatus(
            command: try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_COMMAND)),
            result: try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_RESULT)),
            sequenceNumber: try fields.optionalUInt16(UInt32(BOTA_DEVICE_SDK_V1_FIELD_SEQUENCE))
        )
    }

    func localWiFi(_ command: String, handle: UInt64? = nil, fields: [CoreField] = []) throws -> PacketFields {
        var input: [CoreField] = [.text(id: 97, value: command)]
        if let handle { input.append(.unsigned(id: 232, value: handle)) }
        return try encodePacket(0x0539, input + fields)
    }

    func preflightLocalWiFi(_ capability: Data, mtu: Int) throws {
        guard let mtu = UInt64(exactly: mtu) else { throw Self.invalid("invalid local Wi-Fi MTU") }
        _ = try localWiFi("preflight", fields: [.bytes(id: 30, value: capability), .unsigned(id: 57, value: mtu)])
    }

    private func encodePacket(_ kind: UInt32, _ fields: [CoreField]) throws -> PacketFields {
        do {
            return PacketFields(try client.protocolEncode(Self.protocolPacket(kind: kind, fields: fields)).fields)
        } catch let error as CoreError {
            throw BotaSDKError(error)
        }
    }

    func recordingAccessField(_ command: UInt64, _ bytes: Data) throws -> Data {
        try encodePacket(0x053a, [.unsigned(id: 97, value: command), .bytes(id: 30, value: bytes)]).requiredBytes(30)
    }

    func validateLinkSecurity(_ probe: Data) throws {
        _ = try encodePacket(0x0536, [.bytes(id: 30, value: probe)])
    }

    func prepareCountry(_ delivery: CountryConfigurationDelivery, firmware: String, capacity: Int,
                        deviceID: String? = nil) throws -> (UInt8, Data) {
        let document = delivery.document
        guard document.data.utf8.count <= 1024 else { throw Self.invalid("oversize country document") }
        let encoded = document.data.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        guard delivery.protocolVersion == 1, delivery.bindingGeneration > 0,
              document.format == "bota-country-config-v1", document.encoding == "base64url",
              !document.data.contains("+"), !document.data.contains("/"), !document.data.contains("="),
              let bytes = Data(base64Encoded: encoded), bytes.base64EncodedString() == encoded
        else { throw Self.invalid("invalid country document wrapper") }
        var fields: [CoreField] = [
            .bytes(id: 33, value: bytes), .text(id: 224, value: delivery.countryAlpha2),
            .text(id: 225, value: delivery.countryRevision), .unsigned(id: 226, value: UInt64(delivery.bindingGeneration)),
            .text(id: 18, value: firmware), .text(id: 227, value: delivery.expectedFirmwareVersion),
            .unsigned(id: 112, value: UInt64(capacity)),
        ]
        if let deviceID { fields.append(.text(id: 233, value: deviceID)) }
        let reply = try encodePacket(0x0531, fields)
        return try (reply.requiredUInt8(151), reply.requiredBytes(30))
    }

    func wiFiProvisioningVersion(_ capability: Data) throws -> Int {
        try Int(encodePacket(0x0532, [.bytes(id: 30, value: capability)]).requiredUInt8(100))
    }

    func beginSecureWiFi(_ grant: WiFiConfigGrant, version: Int, nonce: Data, serial: String, ssid: String,
                         password: String, useSaved: Bool, capacity: Int, target: SavedWiFiTarget? = nil) throws -> (handle: UInt64, chunks: [Data], credentials: Data) {
        guard grant.format == "bota-wifi-config-v\(version)", grant.bindingGeneration > 0,
              grant.grantBlob.utf8.count <= 1024, grant.keyBase64.utf8.count <= 64,
              let envelope = Data(base64Encoded: grant.grantBlob), envelope.base64EncodedString() == grant.grantBlob,
              var key = Data(base64Encoded: grant.keyBase64), key.base64EncodedString() == grant.keyBase64
        else { throw Self.invalid("invalid Wi-Fi grant") }
        defer { key.resetBytes(in: key.indices) }
        var fields: [CoreField] = [
            .bytes(id: 58, value: envelope), .bytes(id: 29, value: key),
            .text(id: 228, value: grant.requestId), .unsigned(id: 100, value: UInt64(version)),
            .text(id: 97, value: grant.action), .bytes(id: 41, value: nonce), .text(id: 229, value: grant.authNonce),
            .text(id: 3, value: serial), .text(id: 230, value: grant.serialNumber),
            .unsigned(id: 226, value: UInt64(grant.bindingGeneration)), .text(id: 114, value: ssid),
            .text(id: 119, value: password), .bool(id: 231, value: useSaved), .unsigned(id: 112, value: UInt64(capacity)),
        ]
        if let target {
            guard let reference = UInt64(exactly: target.reference) else { throw Self.invalid("invalid Wi-Fi profile") }
            fields += [.text(id: 237, value: target.snapshotID), .unsigned(id: 238, value: reference)]
        }
        let reply = try encodePacket(0x0533, fields)
        let handle = try reply.requiredUInt64(232)
        do { return try (handle, reply.bytes(113), reply.requiredBytes(33)) }
        catch { releaseSecureWiFi(handle); throw error }
    }

    func releaseSecureWiFi(_ handle: UInt64) {
        _ = try? encodePacket(0x0535, [.unsigned(id: 232, value: handle)])
    }

    func savedWiFiProbe() throws -> Data {
        try encodePacket(0x0537, []).requiredBytes(33)
    }

    func savedWiFiCapabilities(_ data: Data, capacity: Int) throws -> SavedWiFiCapabilities? {
        let fields = try encodePacket(0x0537, [.bytes(id: 30, value: data), .unsigned(id: 112, value: UInt64(capacity))])
        guard let list = fields.bool(234) else { return nil }
        return try SavedWiFiCapabilities(list: list, forget: fields.requiredBool(235), maxForgetSsidBytes: fields.requiredInt(236))
    }

    func acceptSecureWiFiResult(_ data: Data, handle: UInt64) throws -> SecureWiFiReceipt? {
        let fields = try encodePacket(0x0534, [.unsigned(id: 232, value: handle), .bytes(id: 30, value: data)])
        guard let code = try fields.optionalUInt8(99) else { return nil }
        let result = Self.wifiConfigResult(code)
        guard let id = fields.text(237) else { return SecureWiFiReceipt(result: result, list: nil) }
        let refs = fields.unsigneds(238), sources = fields.texts(239), ssids = fields.texts(114)
        let current = fields.bools(117), forget = fields.bools(240)
        guard [sources.count, ssids.count, current.count, forget.count].allSatisfy({ $0 == refs.count }) else {
            throw Self.invalid("inconsistent Wi-Fi snapshot")
        }
        let networks = try refs.indices.map { i in
            try SavedWiFiNetwork(reference: Int(Self.uint8(refs[i], "profile reference")), source: sources[i],
                                 isCurrent: current[i], canForget: forget[i], ssid: ssids[i])
        }
        return SecureWiFiReceipt(result: result, list: SavedWiFiList(snapshotID: id, networks: networks))
    }

    func parseWiFiConfigResult(_ data: Data) throws -> WiFiConfigResult {
        let fields = try decode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_DECODE_WIFI_CONFIG_RESULT), data)
        return try Self.wifiConfigResult(fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_WIFI_RESULT)))
    }

    private static func wifiConfigResult(_ result: UInt8) -> WiFiConfigResult {
        switch result {
        case 0: return .success
        case 1: return .invalidGrant
        case 2: return .grantExpired
        case 3: return .decryptionError
        case 4: return .storageError
        case 5: return .authFailed
        case let value: return .unknown(value)
        }
    }

    func parseWiFiStatusInfo(_ data: Data) throws -> WiFiStatusInfo {
        let fields = try decode(BotaPrivateProtocol.decodeWiFiStatus, data)
        return WiFiStatusInfo(
            status: Self.wifiConnectionStatus(
                try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_STATUS_CODE))
            ),
            signalStrength: try fields.optionalUInt8(
                BotaPrivateProtocol.wifiSignalStrength
            ),
            ssid: fields.text(BotaPrivateProtocol.wifiSSID),
            lastError: fields.text(UInt32(BOTA_DEVICE_SDK_V1_FIELD_ERROR_DETAIL))
        )
    }

    func parseWiFiScanResult(_ data: Data) throws -> WiFiScanUpdate {
        let fields = try decode(BotaPrivateProtocol.decodeWiFiScan, data)
        let status = try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_STATUS_CODE))
        guard status == 2 else { return .pending(status) }
        let ssids = fields.texts(BotaPrivateProtocol.wifiSSID)
        let qualities = fields.unsigneds(BotaPrivateProtocol.wifiQuality)
        let current = fields.bools(BotaPrivateProtocol.wifiIsCurrent)
        let open = fields.bools(BotaPrivateProtocol.wifiIsOpen)
        guard [qualities.count, current.count, open.count].allSatisfy({ $0 == ssids.count }) else {
            throw Self.invalid("WiFi scan fields have inconsistent counts")
        }
        let networks = try ssids.indices.map { index in
            WiFiScanNetwork(
                ssid: ssids[index],
                quality: try Self.uint8(qualities[index], "WiFi quality"),
                isCurrent: current[index],
                isOpen: open[index]
            )
        }
        return .done(DeviceWiFiScanResult(
            networks: networks,
            currentSSID: networks.first(where: \.isCurrent)?.ssid
        ))
    }

    func parseFactoryResetResult(_ data: Data) throws -> FactoryResetResult {
        let fields = try decode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_DECODE_FACTORY_RESET_RESULT), data)
        return FactoryResetResult(
            resultCode: try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_RESULT_CODE)),
            deletedRecordingCount: try fields.requiredUInt16(UInt32(BOTA_DEVICE_SDK_V1_FIELD_DELETED_RECORDING_COUNT))
        )
    }

    func parseConnectionSettings(_ data: Data) throws -> ParsedConnectionSettings {
        let fields = try decode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_DECODE_CONNECTION_SETTINGS), data)
        let priorities = try fields.unsigneds(UInt32(BOTA_DEVICE_SDK_V1_FIELD_CONNECTION_TYPE)).map {
            Self.connectionType(try Self.uint8($0, "connection type"))
        }
        return ParsedConnectionSettings(
            settings: DeviceConnectionSettings(
                enabledConnections: .init(
                    wifi: try fields.requiredBool(UInt32(BOTA_DEVICE_SDK_V1_FIELD_ENABLED_WIFI)),
                    cellular: try fields.requiredBool(UInt32(BOTA_DEVICE_SDK_V1_FIELD_ENABLED_CELLULAR))
                ),
                heartbeatEnabledConnections: .init(
                    wifi: try fields.requiredBool(UInt32(BOTA_DEVICE_SDK_V1_FIELD_HEARTBEAT_WIFI)),
                    cellular: try fields.requiredBool(UInt32(BOTA_DEVICE_SDK_V1_FIELD_HEARTBEAT_CELLULAR))
                ),
                heartbeatUnknownMask: try fields.requiredUInt8(UInt32(BOTA_DEVICE_SDK_V1_FIELD_HEARTBEAT_UNKNOWN_MASK)),
                uploadNetworkPreference: priorities,
                powerManagement: .init(
                    wifiIdleTimeoutSeconds: try fields.requiredIntFromSigned(UInt32(BOTA_DEVICE_SDK_V1_FIELD_WIFI_IDLE_TIMEOUT)),
                    cellularIdleTimeoutSeconds: try fields.requiredIntFromSigned(UInt32(BOTA_DEVICE_SDK_V1_FIELD_CELLULAR_IDLE_TIMEOUT))
                ),
                streamingEnabled: try fields.requiredBool(UInt32(BOTA_DEVICE_SDK_V1_FIELD_STREAMING_ENABLED)),
                streamingFlushIntervalSeconds: try fields.requiredInt(UInt32(BOTA_DEVICE_SDK_V1_FIELD_STREAMING_FLUSH_INTERVAL))
            ),
            supportedVersion: try fields.requiredBool(UInt32(BOTA_DEVICE_SDK_V1_FIELD_SUPPORTED_VERSION))
        )
    }

    func decodeDeviceLogs(_ data: Data) throws -> [DeviceLogLine] {
        let fields = try decode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_DECODE_DEVICE_LOGS), data)
        let messages = fields.texts(UInt32(BOTA_DEVICE_SDK_V1_FIELD_LOG_MESSAGE))
        let backlog = fields.bools(UInt32(BOTA_DEVICE_SDK_V1_FIELD_IS_BACKLOG))
        guard messages.count == backlog.count else {
            throw Self.invalid("device-log fields have inconsistent counts")
        }
        return zip(messages, backlog).map(DeviceLogLine.init)
    }

    func createAckPacket(type: AckType, sequenceNumber: UInt16) throws -> Data {
        try encode(
            UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_ACK),
            fields: [
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_ACK_TYPE), value: Self.ackCode(type)),
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_SEQUENCE), value: UInt64(sequenceNumber)),
            ]
        )
    }

    func createTransferCommand(_ command: TransferCommand) throws -> Data {
        var fields: [CoreField]
        switch command {
        case .list:
            fields = [.unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_COMMAND), value: 1)]
        case let .start(uuid):
            fields = [
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_COMMAND), value: 2),
                .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_RECORDING_UUID), value: uuid),
            ]
        case .triggerDeviceUpload:
            fields = [.unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_COMMAND), value: 3)]
        case let .confirm(uuid):
            fields = [
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_COMMAND), value: 4),
                .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_RECORDING_UUID), value: uuid),
            ]
        }
        return try encode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_TRANSFER_COMMAND), fields: fields)
    }

    func recordingFormat(_ settings: Data? = nil) throws -> (minimumMTU: Int, selection: Data, state: String?) {
        var input: [CoreField] = [.unsigned(id: 97, value: 5)]
        if let settings { input.append(.bytes(id: 30, value: settings)) }
        let output = try encodePacket(0x0538, input)
        return try (output.requiredInt(112), output.requiredBytes(33), output.text(244))
    }

    func recordingActivity(before: Data, capability: Data, capacity: Int,
                           status: Data? = nil, after: Data? = nil) throws -> RecordingActivity? {
        var fields: [CoreField] = [.bytes(id: 30, value: before), .bytes(id: 241, value: capability),
                                   .unsigned(id: 112, value: UInt64(capacity))]
        if let status, let after { fields += [.bytes(id: 242, value: status), .bytes(id: 243, value: after)] }
        let value = try encodePacket(0x0538, fields)
        guard let phase = value.text(244) else { return nil }
        return try RecordingActivity(state: phase, recordingUUID: value.text(13), mediaDurationMs: value.optionalUInt64(87),
                                     pauseSupported: value.requiredBool(245))
    }

    func validateFirmwareGrant(_ grant: Data, capacity: Int) throws {
        _ = try encodePacket(0x0538, [.unsigned(id: 97, value: 6), .bytes(id: 58, value: grant),
                                      .unsigned(id: 112, value: UInt64(capacity))])
    }

    func validateDeviceGrant(_ grant: Data, capacity: Int) throws {
        _ = try encodePacket(0x0538, [.bytes(id: 58, value: grant), .unsigned(id: 112, value: UInt64(capacity))])
    }

    func recordingReceipt(_ data: Data, command: RecordingControlCommand) throws -> RecordingControlResult? {
        let value = try encodePacket(0x0538, [.unsigned(id: 97, value: command.rawValue), .bytes(id: 30, value: data)])
        guard let success = value.bool(122) else { return nil }
        return RecordingControlResult(success: success, error: success ? nil : Self.recordingControlError(value.text(50)))
    }

    func createRecordingControlCommand(_ command: RecordingControlCommand) throws -> Data {
        try encode(
            BotaPrivateProtocol.encodeRecordingControlCommand,
            fields: [
                .unsigned(
                    id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_COMMAND),
                    value: command.rawValue
                ),
            ]
        )
    }

    func encodeDeviceCommand(_ command: UInt8) throws -> Data {
        try encode(
            UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_DEVICE_COMMAND),
            fields: [.unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_COMMAND), value: UInt64(command))]
        )
    }

    func firmwareUploadStart(size: UInt32) throws -> Data {
        try encode(
            UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_FIRMWARE_UPLOAD_START),
            fields: [.unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_FIRMWARE_SIZE_BYTES), value: UInt64(size))]
        )
    }

    func firmwareDataPacket(sequenceNumber: UInt16, payload: Data) throws -> Data {
        try encode(
            UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_FIRMWARE_DATA),
            fields: [
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_SEQUENCE), value: UInt64(sequenceNumber)),
                .bytes(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_PAYLOAD), value: payload),
            ]
        )
    }

    func firmwareWindowAck(sequenceNumber: UInt16) throws -> Data {
        try encode(
            UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_FIRMWARE_WINDOW_ACK),
            fields: [.unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_SEQUENCE), value: UInt64(sequenceNumber))]
        )
    }

    func firmwareUploadVerify(crc32: UInt32) throws -> Data {
        try encode(
            UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_FIRMWARE_UPLOAD_VERIFY),
            fields: [.unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_FIRMWARE_CRC32), value: UInt64(crc32))]
        )
    }

    func encodeFirmwareStatus(_ status: FirmwareStatus) throws -> Data {
        var fields: [CoreField] = [
            .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_COMMAND), value: UInt64(status.command)),
            .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_RESULT), value: UInt64(status.result)),
        ]
        if let sequence = status.sequenceNumber {
            fields.append(.unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_SEQUENCE), value: UInt64(sequence)))
        }
        return try encode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_FIRMWARE_STATUS), fields: fields)
    }

    func serializeConnectionSettings(_ settings: DeviceConnectionSettings, model: DeviceType) throws -> Data {
        let normalized = settings.normalized(for: model)
        return try encode(
            UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_CONNECTION_SETTINGS),
            fields: [
                .bool(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_ENABLED_WIFI), value: normalized.enabledConnections.wifi),
                .bool(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_ENABLED_CELLULAR), value: normalized.enabledConnections.cellular),
                .bytes(
                    id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_CONNECTION_TYPE),
                    value: Data(normalized.uploadNetworkPreference.map(Self.connectionCode))
                ),
                .signed(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_CELLULAR_IDLE_TIMEOUT), value: Int64(normalized.powerManagement.cellularIdleTimeoutSeconds)),
                .signed(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_WIFI_IDLE_TIMEOUT), value: Int64(normalized.powerManagement.wifiIdleTimeoutSeconds)),
                .bool(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_STREAMING_ENABLED), value: normalized.streamingEnabled),
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_STREAMING_FLUSH_INTERVAL), value: UInt64(normalized.streamingFlushIntervalSeconds)),
                .bool(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_HEARTBEAT_WIFI), value: normalized.heartbeatEnabledConnections.wifi),
                .bool(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_HEARTBEAT_CELLULAR), value: normalized.heartbeatEnabledConnections.cellular),
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_HEARTBEAT_UNKNOWN_MASK), value: UInt64(normalized.heartbeatUnknownMask)),
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_DEVICE_MODEL), value: UInt64(Self.deviceTypeCode(model))),
            ]
        )
    }

    func encodeBoundedPayload(_ data: Data, capacity: Int = Int.max) throws -> Data {
        try encode(
            UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_BOUNDED_PAYLOAD),
            fields: [
                .bytes(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_PAYLOAD), value: data),
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_CAPACITY), value: UInt64(capacity)),
            ]
        )
    }

    func createWiFiGrantPacket(_ grant: String, capacity: Int = Int.max) throws -> Data {
        try encode(
            UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_WIFI_GRANT),
            fields: [
                .text(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_GRANT), value: grant),
                .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_CAPACITY), value: UInt64(capacity)),
            ]
        )
    }

    func createWiFiScanCommand() throws -> Data {
        try encode(UInt32(BOTA_DEVICE_SDK_V1_PROTOCOL_ENCODE_WIFI_SCAN), fields: [])
    }

    func createProvisioningChunks(_ data: Data, mtu: Int) throws -> [Data] {
        do {
            let packet = try client.protocolEncode(Self.protocolPacket(
                kind: BotaPrivateProtocol.encodeProvisioningChunks,
                fields: [
                    .bytes(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_PAYLOAD), value: data),
                    .unsigned(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_MTU), value: UInt64(mtu)),
                ]
            ))
            return PacketFields(packet.fields).bytes(UInt32(BOTA_DEVICE_SDK_V1_FIELD_CHUNK))
        } catch let error as CoreError {
            throw BotaSDKError(error)
        }
    }

    func createTimeSyncData(
        epochMilliseconds: UInt64,
        timezoneOffsetMinutes: Int16
    ) throws -> Data {
        try encode(
            BotaPrivateProtocol.encodeTimeSync,
            fields: [
                .unsigned(
                    id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_TIMESTAMP),
                    value: epochMilliseconds
                ),
                .signed(
                    id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_OFFSET),
                    value: Int64(timezoneOffsetMinutes)
                ),
            ]
        )
    }

    func createWiFiCredentialPacket(ssid: String, password: String) throws -> Data {
        try encode(
            BotaPrivateProtocol.encodeWiFiCredentials,
            fields: [
                .text(id: BotaPrivateProtocol.wifiSSID, value: ssid),
                .text(id: BotaPrivateProtocol.wifiPassword, value: password),
            ]
        )
    }

    func inspectEncryptedUploadV2(operation: String, data: Data) throws -> EncryptedUploadV2ContractValue {
        let packetKind: UInt32
        switch operation {
        case "decodeCapabilities":
            packetKind = BotaPrivateProtocol.decodeEncryptedUploadV2Capability
        case "decodeSignedBlob":
            packetKind = BotaPrivateProtocol.decodeEncryptedUploadV2SignedBlob
        case "decodeTransfer":
            packetKind = BotaPrivateProtocol.decodeEncryptedUploadV2TransferOrStatus
        default:
            throw Self.invalid("unknown encrypted-upload-v2 operation \(operation)")
        }

        let fields = try decode(packetKind, data)
        return EncryptedUploadV2ContractValue(
            kind: try fields.requiredUInt8(BotaPrivateProtocol.protocolVariant),
            messageType: try fields.optionalUInt8(BotaPrivateProtocol.messageType),
            flags: try fields.optionalUInt32(BotaPrivateProtocol.capabilityFlags)
                ?? fields.optionalUInt32(BotaPrivateProtocol.flags),
            transportSessionID: fields.optionalUInt64(BotaPrivateProtocol.transportSessionID),
            recordingUUID: fields.text(BotaPrivateProtocol.recordingUUID),
            recordingGeneration: try fields.optionalUInt32(BotaPrivateProtocol.recordingGeneration),
            sequence: try fields.optionalUInt32(BotaPrivateProtocol.sequence),
            offset: fields.optionalUInt64(BotaPrivateProtocol.offset),
            length: fields.optionalUInt64(BotaPrivateProtocol.bodyLength)
                ?? fields.optionalUInt64(BotaPrivateProtocol.ciphertextLength)
                ?? fields.optionalUInt64(BotaPrivateProtocol.plaintextLength),
            result: try fields.optionalUInt16(BotaPrivateProtocol.detailCode),
            authorizationSHA256: fields.bytes(BotaPrivateProtocol.authorizationSHA256).first,
            ciphertextSHA256: fields.bytes(BotaPrivateProtocol.ciphertextSHA256).first,
            prefixSHA256: fields.bytes(BotaPrivateProtocol.prefixSHA256).first,
            manifestSHA256: fields.bytes(BotaPrivateProtocol.manifestSHA256).first,
            receiptSHA256: fields.bytes(BotaPrivateProtocol.receiptSHA256).first
        )
    }

    func decodeEncryptedUploadV2Capabilities(
        _ data: Data
    ) throws -> EncryptedUploadV2CapabilitiesValue {
        let fields = try decode(BotaPrivateProtocol.decodeEncryptedUploadV2Capability, data)
        return EncryptedUploadV2CapabilitiesValue(
            flags: try fields.requiredUInt32(BotaPrivateProtocol.capabilityFlags),
            maximumSignedBlobBytes: try fields.requiredUInt16(
                BotaPrivateProtocol.maximumSignedBlobBytes
            ),
            maximumManifestBytes: try fields.requiredUInt16(
                BotaPrivateProtocol.maximumManifestBytes
            ),
            maximumDataPayloadBytes: try fields.requiredUInt16(BotaPrivateProtocol.dataPayloadBytes),
            maximumWindowPackets: try fields.requiredUInt16(BotaPrivateProtocol.windowPackets),
            durableCheckpointIntervalBlocks: try fields.requiredUInt32(
                BotaPrivateProtocol.checkpointInterval
            ),
            maximumMissingSequences: try fields.requiredUInt16(
                BotaPrivateProtocol.maximumMissingSequences
            )
        )
    }

    func createEncryptedUploadV2SignedBlobBegin(
        kind: UInt8,
        writeID: UInt32,
        totalLength: UInt16,
        sha256: Data
    ) throws -> Data {
        try encode(BotaPrivateProtocol.encodeEncryptedUploadV2SignedBlob, fields: [
            .unsigned(id: BotaPrivateProtocol.messageType, value: 0x60),
            .unsigned(id: BotaPrivateProtocol.blobKind, value: UInt64(kind)),
            .unsigned(id: BotaPrivateProtocol.writeID, value: UInt64(writeID)),
            .unsigned(id: BotaPrivateProtocol.bodyLength, value: UInt64(totalLength)),
            .bytes(id: BotaPrivateProtocol.contentSHA256, value: sha256),
        ])
    }

    func createEncryptedUploadV2SignedBlobData(
        kind: UInt8,
        writeID: UInt32,
        offset: UInt16,
        data: Data
    ) throws -> Data {
        try encode(BotaPrivateProtocol.encodeEncryptedUploadV2SignedBlob, fields: [
            .unsigned(id: BotaPrivateProtocol.messageType, value: 0x61),
            .unsigned(id: BotaPrivateProtocol.blobKind, value: UInt64(kind)),
            .unsigned(id: BotaPrivateProtocol.writeID, value: UInt64(writeID)),
            .unsigned(id: BotaPrivateProtocol.offset, value: UInt64(offset)),
            .bytes(id: BotaPrivateProtocol.value, value: data),
        ])
    }

    func createEncryptedUploadV2SignedBlobCommit(kind: UInt8, writeID: UInt32) throws -> Data {
        try encode(BotaPrivateProtocol.encodeEncryptedUploadV2SignedBlob, fields: [
            .unsigned(id: BotaPrivateProtocol.messageType, value: 0x62),
            .unsigned(id: BotaPrivateProtocol.blobKind, value: UInt64(kind)),
            .unsigned(id: BotaPrivateProtocol.writeID, value: UInt64(writeID)),
        ])
    }

    func createEncryptedUploadV2SignedBlobAbort(kind: UInt8, writeID: UInt32) throws -> Data {
        try encode(BotaPrivateProtocol.encodeEncryptedUploadV2SignedBlob, fields: [
            .unsigned(id: BotaPrivateProtocol.messageType, value: 0x63),
            .unsigned(id: BotaPrivateProtocol.blobKind, value: UInt64(kind)),
            .unsigned(id: BotaPrivateProtocol.writeID, value: UInt64(writeID)),
        ])
    }

    func decodeEncryptedUploadV2SignedBlobResult(
        _ data: Data
    ) throws -> EncryptedUploadV2SignedBlobResultValue {
        let fields = try decode(BotaPrivateProtocol.decodeEncryptedUploadV2SignedBlob, data)
        guard try fields.requiredUInt8(BotaPrivateProtocol.messageType) == 0x64 else {
            throw Self.invalid("encrypted-upload-v2 signed-blob notification is not a result")
        }
        return EncryptedUploadV2SignedBlobResultValue(
            kind: try fields.requiredUInt8(BotaPrivateProtocol.blobKind),
            writeID: try fields.requiredUInt32(BotaPrivateProtocol.writeID),
            result: try fields.requiredUInt16(BotaPrivateProtocol.detailCode)
        )
    }

    func createEncryptedUploadV2Start(
        transportSessionID: UInt64,
        uploadSessionID: UUID,
        recordingUUID: String,
        recordingGeneration: UInt32,
        authorizationSHA256: Data,
        checkpointRevision: UInt32,
        nextCiphertextOffset: UInt64,
        prefixSHA256: Data,
        windowPackets: UInt16,
        dataPayloadBytes: UInt16
    ) throws -> Data {
        try encode(BotaPrivateProtocol.encodeEncryptedUploadV2Transfer, fields: [
            .unsigned(id: BotaPrivateProtocol.messageType, value: 0x20),
            .unsigned(id: BotaPrivateProtocol.transportSessionID, value: transportSessionID),
            .bytes(id: BotaPrivateProtocol.uploadSessionUUID, value: Self.bytes(of: uploadSessionID)),
            .text(id: BotaPrivateProtocol.recordingUUID, value: recordingUUID),
            .unsigned(id: BotaPrivateProtocol.recordingGeneration, value: UInt64(recordingGeneration)),
            .bytes(id: BotaPrivateProtocol.authorizationSHA256, value: authorizationSHA256),
            .unsigned(id: BotaPrivateProtocol.checkpointRevision, value: UInt64(checkpointRevision)),
            .unsigned(id: BotaPrivateProtocol.offset, value: nextCiphertextOffset),
            .bytes(id: BotaPrivateProtocol.prefixSHA256, value: prefixSHA256),
            .unsigned(id: BotaPrivateProtocol.windowPackets, value: UInt64(windowPackets)),
            .unsigned(id: BotaPrivateProtocol.dataPayloadBytes, value: UInt64(dataPayloadBytes)),
        ])
    }

    func createEncryptedUploadV2ResumeRequest(
        transportSessionID: UInt64,
        uploadSessionID: UUID,
        recordingUUID: String,
        recordingGeneration: UInt32,
        checkpointRevision: UInt32,
        nextCiphertextOffset: UInt64,
        prefixSHA256: Data,
        windowPackets: UInt16,
        dataPayloadBytes: UInt16
    ) throws -> Data {
        try encode(BotaPrivateProtocol.encodeEncryptedUploadV2Transfer, fields: [
            .unsigned(id: BotaPrivateProtocol.messageType, value: 0x22),
            .unsigned(id: BotaPrivateProtocol.transportSessionID, value: transportSessionID),
            .bytes(id: BotaPrivateProtocol.uploadSessionUUID, value: Self.bytes(of: uploadSessionID)),
            .text(id: BotaPrivateProtocol.recordingUUID, value: recordingUUID),
            .unsigned(id: BotaPrivateProtocol.recordingGeneration, value: UInt64(recordingGeneration)),
            .unsigned(id: BotaPrivateProtocol.checkpointRevision, value: UInt64(checkpointRevision)),
            .unsigned(id: BotaPrivateProtocol.offset, value: nextCiphertextOffset),
            .bytes(id: BotaPrivateProtocol.prefixSHA256, value: prefixSHA256),
            .unsigned(id: BotaPrivateProtocol.windowPackets, value: UInt64(windowPackets)),
            .unsigned(id: BotaPrivateProtocol.dataPayloadBytes, value: UInt64(dataPayloadBytes)),
        ])
    }

    func createEncryptedUploadV2WindowAcknowledgement(
        transportSessionID: UInt64,
        windowIndex: UInt32,
        highestContiguousSequence: UInt32,
        nextCiphertextOffset: UInt64,
        prefixSHA256: Data,
        checkpointRevision: UInt32,
        missingSequences: [UInt32]
    ) throws -> Data {
        try encode(BotaPrivateProtocol.encodeEncryptedUploadV2Transfer, fields: [
            .unsigned(id: BotaPrivateProtocol.messageType, value: 0x21),
            .unsigned(id: BotaPrivateProtocol.transportSessionID, value: transportSessionID),
            .unsigned(id: BotaPrivateProtocol.windowIndex, value: UInt64(windowIndex)),
            .unsigned(
                id: BotaPrivateProtocol.sequence,
                value: UInt64(highestContiguousSequence)
            ),
            .unsigned(id: BotaPrivateProtocol.offset, value: nextCiphertextOffset),
            .bytes(id: BotaPrivateProtocol.prefixSHA256, value: prefixSHA256),
            .unsigned(
                id: BotaPrivateProtocol.checkpointRevision,
                value: UInt64(checkpointRevision)
            ),
            .bytes(
                id: BotaPrivateProtocol.missingSequence,
                value: Self.packLittleEndian(missingSequences)
            ),
        ])
    }

    func createEncryptedUploadV2Confirm(
        transportSessionID: UInt64,
        uploadSessionID: UUID,
        recordingUUID: String,
        recordingGeneration: UInt32,
        ownerRevision: UInt32,
        receiptSHA256: Data
    ) throws -> Data {
        try encode(BotaPrivateProtocol.encodeEncryptedUploadV2Transfer, fields: [
            .unsigned(id: BotaPrivateProtocol.messageType, value: 0x23),
            .unsigned(id: BotaPrivateProtocol.transportSessionID, value: transportSessionID),
            .bytes(id: BotaPrivateProtocol.uploadSessionUUID, value: Self.bytes(of: uploadSessionID)),
            .text(id: BotaPrivateProtocol.recordingUUID, value: recordingUUID),
            .unsigned(id: BotaPrivateProtocol.recordingGeneration, value: UInt64(recordingGeneration)),
            .unsigned(id: BotaPrivateProtocol.ownerRevision, value: UInt64(ownerRevision)),
            .bytes(id: BotaPrivateProtocol.receiptSHA256, value: receiptSHA256),
        ])
    }

    func createEncryptedUploadV2Abort(
        transportSessionID: UInt64,
        reason: UInt16
    ) throws -> Data {
        try encode(BotaPrivateProtocol.encodeEncryptedUploadV2Transfer, fields: [
            .unsigned(id: BotaPrivateProtocol.messageType, value: 0x24),
            .unsigned(id: BotaPrivateProtocol.transportSessionID, value: transportSessionID),
            .unsigned(id: BotaPrivateProtocol.detailCode, value: UInt64(reason)),
        ])
    }

    func decodeEncryptedUploadV2TransferControl(
        _ data: Data
    ) throws -> EncryptedUploadV2TransferControlValue {
        let fields = try decode(BotaPrivateProtocol.decodeEncryptedUploadV2TransferOrStatus, data)
        guard try fields.requiredUInt8(BotaPrivateProtocol.protocolVariant) == 3 else {
            throw Self.invalid("encrypted-upload-v2 notification is not a transfer packet")
        }

        let transportSessionID = try fields.requiredUInt64(
            BotaPrivateProtocol.transportSessionID
        )
        switch try fields.requiredUInt8(BotaPrivateProtocol.messageType) {
        case 0x40:
            return .startAccepted(EncryptedUploadV2StartAcknowledgementValue(
                transportSessionID: transportSessionID,
                uploadSessionID: try Self.uuid(
                    from: fields.requiredBytes(BotaPrivateProtocol.uploadSessionUUID)
                ),
                recordingUUID: try fields.requiredText(BotaPrivateProtocol.recordingUUID),
                recordingGeneration: try fields.requiredUInt32(
                    BotaPrivateProtocol.recordingGeneration
                ),
                ciphertextLength: try fields.requiredUInt64(BotaPrivateProtocol.ciphertextLength),
                ciphertextSHA256: try fields.requiredBytes(BotaPrivateProtocol.ciphertextSHA256),
                windowPackets: try fields.requiredUInt16(BotaPrivateProtocol.windowPackets),
                dataPayloadBytes: try fields.requiredUInt16(BotaPrivateProtocol.dataPayloadBytes),
                checkpointIntervalBlocks: try fields.requiredUInt32(
                    BotaPrivateProtocol.checkpointInterval
                ),
                checkpointRevision: try fields.requiredUInt32(
                    BotaPrivateProtocol.checkpointRevision
                ),
                nextCiphertextOffset: try fields.requiredUInt64(BotaPrivateProtocol.offset),
                prefixSHA256: try fields.requiredBytes(BotaPrivateProtocol.prefixSHA256)
            ))
        case 0x45:
            return .resumeAccepted(EncryptedUploadV2ResumeValue(
                transportSessionID: transportSessionID,
                uploadSessionID: try Self.uuid(
                    from: fields.requiredBytes(BotaPrivateProtocol.uploadSessionUUID)
                ),
                recordingUUID: try fields.requiredText(BotaPrivateProtocol.recordingUUID),
                recordingGeneration: try fields.requiredUInt32(
                    BotaPrivateProtocol.recordingGeneration
                ),
                checkpointRevision: try fields.requiredUInt32(
                    BotaPrivateProtocol.checkpointRevision
                ),
                nextCiphertextOffset: try fields.requiredUInt64(BotaPrivateProtocol.offset),
                prefixSHA256: try fields.requiredBytes(BotaPrivateProtocol.prefixSHA256),
                windowPackets: try fields.requiredUInt16(BotaPrivateProtocol.windowPackets),
                dataPayloadBytes: try fields.requiredUInt16(BotaPrivateProtocol.dataPayloadBytes)
            ))
        case 0x46:
            return .resumeRejected(EncryptedUploadV2ResumeRejectionValue(
                transportSessionID: transportSessionID,
                reason: try fields.requiredUInt16(BotaPrivateProtocol.detailCode),
                checkpointRevision: try fields.requiredUInt32(
                    BotaPrivateProtocol.checkpointRevision
                ),
                nextCiphertextOffset: try fields.requiredUInt64(BotaPrivateProtocol.offset),
                prefixSHA256: try fields.requiredBytes(BotaPrivateProtocol.prefixSHA256)
            ))
        case 0x4F:
            return .error(EncryptedUploadV2TransferErrorValue(
                transportSessionID: transportSessionID,
                result: try fields.requiredUInt16(BotaPrivateProtocol.detailCode),
                failedMessageType: try fields.requiredUInt8(BotaPrivateProtocol.command),
                checkpointRevision: try fields.requiredUInt32(
                    BotaPrivateProtocol.checkpointRevision
                )
            ))
        default:
            throw Self.invalid("encrypted-upload-v2 notification is not a control reply")
        }
    }

    func decodeEncryptedUploadV2TransferPayload(
        _ data: Data
    ) throws -> EncryptedUploadV2TransferPayloadValue {
        let fields = try decode(BotaPrivateProtocol.decodeEncryptedUploadV2TransferOrStatus, data)
        guard try fields.requiredUInt8(BotaPrivateProtocol.protocolVariant) == 3 else {
            throw Self.invalid("encrypted-upload-v2 notification is not a transfer packet")
        }

        let transportSessionID = try fields.requiredUInt64(
            BotaPrivateProtocol.transportSessionID
        )
        switch try fields.requiredUInt8(BotaPrivateProtocol.messageType) {
        case 0x41:
            let bytes = try fields.requiredBytes(BotaPrivateProtocol.value)
            guard try fields.requiredUInt64(BotaPrivateProtocol.bodyLength) == UInt64(bytes.count) else {
                throw Self.invalid("encrypted-upload-v2 DATA length does not match its payload")
            }
            return .data(EncryptedUploadV2DataValue(
                transportSessionID: transportSessionID,
                sequence: try fields.requiredUInt32(BotaPrivateProtocol.sequence),
                ciphertextOffset: try fields.requiredUInt64(BotaPrivateProtocol.offset),
                bytes: bytes
            ))
        case 0x42:
            return .windowEnd(EncryptedUploadV2WindowEndValue(
                transportSessionID: transportSessionID,
                windowIndex: try fields.requiredUInt32(BotaPrivateProtocol.windowIndex),
                firstSequence: try fields.requiredUInt32(BotaPrivateProtocol.firstSequence),
                lastSequence: try fields.requiredUInt32(BotaPrivateProtocol.lastSequence),
                nextCiphertextOffset: try fields.requiredUInt64(BotaPrivateProtocol.offset),
                prefixSHA256: try fields.requiredBytes(BotaPrivateProtocol.prefixSHA256),
                checkpointRevision: try fields.requiredUInt32(
                    BotaPrivateProtocol.checkpointRevision
                )
            ))
        case 0x43:
            let bytes = try fields.requiredBytes(BotaPrivateProtocol.value)
            guard try fields.requiredUInt64(BotaPrivateProtocol.bodyLength) == UInt64(bytes.count) else {
                throw Self.invalid("encrypted-upload-v2 manifest chunk length does not match its payload")
            }
            return .manifestChunk(EncryptedUploadV2ManifestChunkValue(
                transportSessionID: transportSessionID,
                totalManifestLength: try fields.requiredUInt16(
                    BotaPrivateProtocol.maximumManifestBytes
                ),
                chunkOffset: try fields.requiredUInt16(BotaPrivateProtocol.offset),
                manifestSHA256: try fields.requiredBytes(BotaPrivateProtocol.manifestSHA256),
                bytes: bytes
            ))
        case 0x4A:
            return .markerChunk(.init(
                transportSessionID: transportSessionID,
                documentIndex: try fields.requiredUInt32(BotaPrivateProtocol.sequence),
                documentCount: try fields.requiredUInt32(85),
                offset: try fields.requiredUInt16(BotaPrivateProtocol.offset),
                documentLength: try fields.requiredUInt16(BotaPrivateProtocol.bodyLength),
                sha256: try fields.requiredBytes(123),
                bytes: try fields.requiredBytes(BotaPrivateProtocol.value)
            ))
        case 0x44:
            return .eof(EncryptedUploadV2EOFValue(
                transportSessionID: transportSessionID,
                finalSequence: try fields.requiredUInt32(BotaPrivateProtocol.sequence),
                blockCount: try fields.requiredUInt32(BotaPrivateProtocol.blockCount),
                ciphertextLength: try fields.requiredUInt64(BotaPrivateProtocol.ciphertextLength),
                ciphertextSHA256: try fields.requiredBytes(BotaPrivateProtocol.ciphertextSHA256),
                manifestSHA256: try fields.requiredBytes(BotaPrivateProtocol.manifestSHA256)
            ))
        case 0x4F:
            return .error(EncryptedUploadV2TransferErrorValue(
                transportSessionID: transportSessionID,
                result: try fields.requiredUInt16(BotaPrivateProtocol.detailCode),
                failedMessageType: try fields.requiredUInt8(BotaPrivateProtocol.command),
                checkpointRevision: try fields.requiredUInt32(
                    BotaPrivateProtocol.checkpointRevision
                )
            ))
        default:
            throw Self.invalid("encrypted-upload-v2 notification is not a transfer payload")
        }
    }

    func createEncryptedUploadV2ContextBegin(attemptID: UInt32) throws -> Data {
        try encode(0x0528, fields: [.unsigned(id: 199, value: UInt64(attemptID))])
    }

    func decodeEncryptedUploadV2ContextSnapshot(_ data: Data) throws -> EncryptedUploadV2ContextSnapshot {
        let fields = try decode(0x0529, data)
        return .init(attemptID: try fields.requiredUInt32(199), state: try fields.requiredUInt8(200),
                     result: try fields.requiredUInt16(24), payload: try fields.requiredBytes(33))
    }

    func validateEncryptedUploadV2ContextDocument(kind: UInt8, data: Data) throws {
        _ = try client.protocolDecode(Self.protocolPacket(kind: 0x052a, fields: [
            .unsigned(id: 151, value: UInt64(kind)), .bytes(id: 30, value: data),
        ]))
    }

    func createEncryptedUploadV2List(transportSessionID: UInt64, includeMarkers: Bool = false) throws -> Data {
        var fields: [CoreField] = [
            .unsigned(id: 127, value: 0x25), .unsigned(id: 128, value: transportSessionID),
        ]
        if includeMarkers { fields.append(.unsigned(id: 157, value: 1)) }
        return try encode(0x0524, fields: fields)
    }

    func validateEncryptedUploadV2Admission(_ capability: Data) throws {
        _ = try client.protocolDecode(Self.protocolPacket(kind: 0x052c, fields: [
            .bytes(id: 30, value: capability), .bool(id: 204, value: false),
        ]))
    }

    func decodeEncryptedUploadV2Catalog(_ data: Data, transportSessionID: UInt64) throws -> [EncryptedUploadV2Recording]? {
        let packet = try client.protocolDecode(Self.protocolPacket(kind: 0x0527, fields: [
            .unsigned(id: 128, value: transportSessionID), .bytes(id: 30, value: data),
        ]))
        guard !packet.fields.isEmpty else { return nil }
        let fields = PacketFields(packet.fields)
        let count = try fields.requiredInt(85)
        let uuids = fields.texts(13)
        let generations = fields.unsigneds(129)
        let formats = fields.unsigneds(147)
        let completion = fields.unsigneds(146)
        let starts = fields.unsigneds(68)
        let durations = fields.unsigneds(149)
        let plaintext = fields.unsigneds(131)
        let ciphertext = fields.unsigneds(130)
        let hashes = fields.bytes(144)
        guard [uuids.count, generations.count, formats.count, completion.count, starts.count, durations.count,
               plaintext.count, ciphertext.count, hashes.count].allSatisfy({ $0 == count }) else {
            throw Self.invalid("v2 catalog fields have inconsistent counts")
        }
        return try (0..<count).map { index in
            let start = starts[index].multipliedReportingOverflow(by: 1000)
            let duration = durations[index].multipliedReportingOverflow(by: 1000)
            guard !start.overflow, !duration.overflow else { throw Self.invalid("v2 catalog time overflow") }
            return EncryptedUploadV2Recording(
                uuid: uuids[index], generation: try Self.uint32(generations[index], "recording generation"),
                ciphertextLength: ciphertext[index], ciphertextSHA256: hashes[index],
                startedAtMs: start.partialValue, durationMs: duration.partialValue, plaintextLength: plaintext[index],
                storageFormat: try Self.uint8(formats[index], "storage format"), markersRequired: completion[index] == 2
            )
        }
    }

    private func authorizationFields(
        _ data: Data, capabilities: EncryptedUploadV2Capabilities?, manifest: Data?
    ) throws -> PacketFields {
        var fields: [CoreField] = [.bytes(id: 30, value: data)]
        if let capabilities {
            fields.append(.unsigned(id: 137, value: UInt64(capabilities.flags)))
            fields.append(.unsigned(id: 138, value: UInt64(capabilities.maximumSignedBlobBytes)))
            fields.append(.unsigned(id: 139, value: UInt64(capabilities.maximumManifestBytes)))
        }
        if let manifest { fields.append(.bytes(id: 33, value: manifest)) }
        do {
            return PacketFields(try client.protocolDecode(Self.protocolPacket(kind: 0x052b, fields: fields)).fields)
        } catch let error as CoreError {
            throw BotaSDKError(error)
        }
    }

    func encryptedUploadV2ManifestLength(
        _ data: Data, capabilities: EncryptedUploadV2Capabilities? = nil, manifest: Data? = nil
    ) throws -> Int {
        Int(try authorizationFields(data, capabilities: capabilities, manifest: manifest).requiredUInt16(168))
    }

    func validateEncryptedUploadV2Selection(
        material: EncryptedUploadV2Material, recording: EncryptedUploadV2Recording,
        capability: EncryptedUploadV2CapabilitySnapshot, checkpoint: EncryptedUploadV2Checkpoint?
    ) throws {
        let bytes = material.authorization
        let auth = try authorizationFields(bytes.count == 864 ? bytes.prefix(408) : bytes,
                                           capabilities: capability.capabilities, manifest: nil)
        let flags = try auth.requiredUInt16(69)
        let channels = try auth.requiredUInt8(201)
        let replacement = flags & 8 != 0
        _ = try client.protocolDecode(Self.protocolPacket(kind: 0x052c, fields: [
            .bytes(id: 30, value: capability.rawValue), .bool(id: 204, value: replacement),
        ]))
        let policy: UInt8 = switch material.policy { case .legacyAllowed: 0; case .v2Preferred: 1; case .v2Required: 2 }
        guard recording.markersRequired == (material.authorization.count == 864),
              material.ownerRevision > 0, material.ownerRevision <= Int32.max,
              try auth.requiredUInt32(165) == material.ownerRevision,
              try auth.requiredUInt8(154) == 3, recording.storageFormat == 3,
              try auth.requiredUInt8(147) == recording.storageFormat,
              try auth.requiredUInt8(167) == policy,
              (material.localWiFi == nil ? channels & 1 != 0 : channels == 0x08), flags & ~0x1f == 0, flags & 1 != 0,
              flags & 0x10 == 0 || (!recording.markersRequired && capability.capabilities.flags & 0x400 != 0),
              try auth.requiredBytes(132) == Self.bytes(of: material.uploadSessionID),
              try auth.requiredText(13).lowercased() == recording.uuid.lowercased(),
              try auth.requiredUInt32(129) == recording.generation,
              try auth.requiredUInt64(202) == recording.ciphertextLength,
              try auth.requiredUInt64(203) == recording.ciphertextLength,
              try auth.requiredBytes(144) == recording.ciphertextSHA256
        else { throw Self.invalid("v2 authorization does not match selected recording and material") }
        if let checkpoint,
           checkpoint.uploadSessionID != material.uploadSessionID || checkpoint.ownerRevision != material.ownerRevision {
            guard replacement, material.ownerRevision > checkpoint.ownerRevision,
                  material.uploadSessionID != checkpoint.uploadSessionID,
                  checkpoint.ciphertextLength == recording.ciphertextLength,
                  checkpoint.ciphertextSHA256 == recording.ciphertextSHA256
            else { throw Self.invalid("v2 replacement does not match retained checkpoint identity") }
        }
    }

    private func decode(_ kind: UInt32, _ data: Data) throws -> PacketFields {
        do {
            let packet = try client.protocolDecode(Self.protocolPacket(kind: kind, fields: [
                .bytes(id: UInt32(BOTA_DEVICE_SDK_V1_FIELD_VALUE), value: data),
            ]))
            return PacketFields(packet.fields)
        } catch let error as CoreError {
            throw BotaSDKError(error)
        }
    }

    private func encode(_ kind: UInt32, fields: [CoreField]) throws -> Data {
        do {
            let packet = try client.protocolEncode(Self.protocolPacket(kind: kind, fields: fields))
            return try PacketFields(packet.fields).requiredBytes(UInt32(BOTA_DEVICE_SDK_V1_FIELD_VALUE))
        } catch let error as CoreError {
            throw BotaSDKError(error)
        }
    }

    private static func protocolPacket(kind: UInt32, fields: [CoreField]) -> CorePacket {
        CorePacket(
            kind: kind,
            operation: 0,
            requestID: 0,
            cancellationHigh: 0,
            cancellationLow: 0,
            fields: fields
        )
    }

    private static func bytes(of uuid: UUID) -> Data {
        var bytes = uuid.uuid
        return withUnsafeBytes(of: &bytes) { Data($0) }
    }

    private static func uuid(from data: Data) throws -> UUID {
        guard data.count == 16 else {
            throw invalid("encrypted-upload-v2 upload session UUID must contain 16 bytes")
        }
        let bytes = [UInt8](data)
        return UUID(uuid: (
            bytes[0], bytes[1], bytes[2], bytes[3],
            bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11],
            bytes[12], bytes[13], bytes[14], bytes[15]
        ))
    }

    private static func packLittleEndian(_ values: [UInt32]) -> Data {
        var data = Data(capacity: values.count * MemoryLayout<UInt32>.size)
        for value in values {
            var littleEndian = value.littleEndian
            withUnsafeBytes(of: &littleEndian) { data.append(contentsOf: $0) }
        }
        return data
    }

    private static func deviceState(_ raw: UInt8) -> WireValue<DeviceState> {
        switch raw {
        case 0: return .known(.idle)
        case 1: return .known(.recording)
        case 2: return .known(.syncing)
        case 3: return .known(.uploading)
        case 4: return .known(.charging)
        case 5: return .known(.lowBattery)
        case 6: return .known(.storageFull)
        case 7: return .known(.error)
        case 8: return .known(.paused)
        case 9: return .known(.ota)
        default: return .unknown(UInt64(raw))
        }
    }

    private static func lteStatus(_ raw: UInt8) -> WireValue<LteStatus> {
        switch raw {
        case 0: return .known(.off)
        case 1: return .known(.searching)
        case 2: return .known(.registered)
        case 3: return .known(.connected)
        case 4: return .known(.denied)
        case 5: return .known(.noSim)
        case 6: return .known(.error)
        case 7: return .known(.lowVoltage)
        case 8: return .known(.disabled)
        default: return .unknown(UInt64(raw))
        }
    }

    private static func wifiStatus(_ raw: UInt8) -> WireValue<WifiRadioStatus> {
        switch raw {
        case 0: return .known(.off)
        case 1: return .known(.scanning)
        case 2: return .known(.connecting)
        case 3: return .known(.connected)
        case 4: return .known(.connectFailed)
        case 5: return .known(.noCredentials)
        case 6: return .known(.disabled)
        case 7: return .known(.error)
        default: return .unknown(UInt64(raw))
        }
    }

    private static func wifiConnectionStatus(_ raw: UInt8) -> WiFiConnectionStatus {
        switch raw {
        case 0: .idle
        case 1: .connecting
        case 2: .connected
        case 3: .failed
        case 4: .disconnected
        default: .unknown(raw)
        }
    }

    private static func recordingControlError(_ value: String?) -> RecordingControlError {
        value.flatMap(RecordingControlError.init(rawValue:)) ?? .unknownError
    }

    private static func audioCodec(_ raw: UInt8) -> WireValue<AudioCodec> {
        switch raw {
        case 0x00: return .known(.pcm16k)
        case 0x01: return .known(.pcm8k)
        case 0x10: return .known(.opus16k)
        case 0x11: return .known(.opus8k)
        default: return .unknown(UInt64(raw))
        }
    }

    private static func connectionType(_ raw: UInt8) -> ConnectionType {
        switch raw {
        case 1: return .wifi
        case 2: return .ble
        case 3: return .cellular
        default: return .unknown(raw)
        }
    }

    private static func connectionCode(_ value: ConnectionType) -> UInt8 {
        switch value {
        case .wifi: return 1
        case .ble: return 2
        case .cellular: return 3
        case let .unknown(raw): return raw
        }
    }

    private static func deviceTypeCode(_ value: DeviceType) -> UInt8 {
        switch value {
        case .botaPin: return 1
        case .botaPin4G: return 2
        case .botaNote: return 3
        case let .unknown(raw): return raw
        }
    }

    private static func ackCode(_ value: AckType) -> UInt64 {
        switch value {
        case .ack: return 1
        case .nack: return 2
        case .abort: return 3
        }
    }

    private static func uint8(_ value: UInt64, _ label: String) throws -> UInt8 {
        guard let result = UInt8(exactly: value) else { throw invalid("\(label) exceeds UInt8") }
        return result
    }

    private static func uint32(_ value: UInt64, _ label: String) throws -> UInt32 {
        guard let result = UInt32(exactly: value) else { throw invalid("\(label) exceeds UInt32") }
        return result
    }

    fileprivate static func invalid(_ detail: String) -> BotaSDKError {
        BotaSDKError(code: .invalidInput, operation: .decode, retryable: false, detail: detail)
    }
}

private enum BotaPrivateProtocol {
    static let decodeWiFiStatus: UInt32 = 0x050B
    static let decodeWiFiScan: UInt32 = 0x050C
    static let decodeRecordingState: UInt32 = 0x050D
    static let decodeRecordingControlResult: UInt32 = 0x050E
    static let encodeWiFiCredentials: UInt32 = 0x051D
    static let encodeProvisioningChunks: UInt32 = 0x051C
    static let encodeTimeSync: UInt32 = 0x051E
    static let encodeRecordingControlCommand: UInt32 = 0x051F
    static let decodeEncryptedUploadV2Capability: UInt32 = 0x0520
    static let decodeEncryptedUploadV2SignedBlob: UInt32 = 0x0521
    static let decodeEncryptedUploadV2TransferOrStatus: UInt32 = 0x0522
    static let encodeEncryptedUploadV2SignedBlob: UInt32 = 0x0523
    static let encodeEncryptedUploadV2Transfer: UInt32 = 0x0524
    static let value: UInt32 = 30
    static let protocolVariant: UInt32 = 61
    static let recordingUUID: UInt32 = 13
    static let sequence: UInt32 = 38
    static let offset: UInt32 = 39
    static let flags: UInt32 = 69
    static let wifiSSID: UInt32 = 114
    static let wifiSignalStrength: UInt32 = 115
    static let wifiQuality: UInt32 = 116
    static let wifiIsCurrent: UInt32 = 117
    static let wifiIsOpen: UInt32 = 118
    static let wifiPassword: UInt32 = 119
    static let recordingActive: UInt32 = 120
    static let recordingInitiatedRemotely: UInt32 = 121
    static let recordingSuccess: UInt32 = 122
    static let contentSHA256: UInt32 = 123
    static let messageType: UInt32 = 127
    static let transportSessionID: UInt32 = 128
    static let recordingGeneration: UInt32 = 129
    static let ciphertextLength: UInt32 = 130
    static let uploadSessionUUID: UInt32 = 132
    static let checkpointRevision: UInt32 = 133
    static let plaintextLength: UInt32 = 131
    static let windowPackets: UInt32 = 134
    static let dataPayloadBytes: UInt32 = 135
    static let missingSequence: UInt32 = 136
    static let capabilityFlags: UInt32 = 137
    static let maximumSignedBlobBytes: UInt32 = 138
    static let maximumManifestBytes: UInt32 = 139
    static let checkpointInterval: UInt32 = 140
    static let maximumMissingSequences: UInt32 = 141
    static let manifestSHA256: UInt32 = 142
    static let prefixSHA256: UInt32 = 143
    static let ciphertextSHA256: UInt32 = 144
    static let blockCount: UInt32 = 145
    static let bodyLength: UInt32 = 150
    static let blobKind: UInt32 = 151
    static let writeID: UInt32 = 152
    static let detailCode: UInt32 = 155
    static let firstSequence: UInt32 = 158
    static let lastSequence: UInt32 = 159
    static let windowIndex: UInt32 = 160
    static let authorizationSHA256: UInt32 = 161
    static let receiptSHA256: UInt32 = 162
    static let ownerRevision: UInt32 = 165
    static let command: UInt32 = 97
}

enum BotaProtocolConstants {
    static func byte(named name: String) throws -> UInt8 {
        switch name {
        case "PROVISIONING_SUCCESS": return 0x00
        case "PROVISIONING_ALREADY_PAIRED": return 0x04
        case "PROVISIONING_BUSY": return 0x05
        case "DEVICE_CMD_BLE_DEPROVISION": return 0x05
        case "DEVICE_CMD_BLE_FACTORY_RESET": return 0x06
        case "DEVICE_CMD_BLE_FACTORY_RESET_RESULT_ACK": return 0x0A
        default: throw CoreModelMapper.invalid("unknown protocol constant \(name)")
        }
    }
}

struct PacketFields {
    let values: [CoreField]

    init(_ values: [CoreField]) {
        self.values = values
    }

    func unsigneds(_ id: UInt32) -> [UInt64] {
        values.compactMap { field in
            guard case let .unsigned(fieldID, value) = field, fieldID == id else { return nil }
            return value
        }
    }

    func signeds(_ id: UInt32) -> [Int64] {
        values.compactMap { field in
            guard case let .signed(fieldID, value) = field, fieldID == id else { return nil }
            return value
        }
    }

    func bools(_ id: UInt32) -> [Bool] {
        values.compactMap { field in
            guard case let .bool(fieldID, value) = field, fieldID == id else { return nil }
            return value
        }
    }

    func texts(_ id: UInt32) -> [String] {
        values.compactMap { field in
            guard case let .text(fieldID, value) = field, fieldID == id else { return nil }
            return value
        }
    }

    func bytes(_ id: UInt32) -> [Data] {
        values.compactMap { field in
            guard case let .bytes(fieldID, value) = field, fieldID == id else { return nil }
            return value
        }
    }

    func text(_ id: UInt32) -> String? { texts(id).first }
    func bool(_ id: UInt32) -> Bool? { bools(id).first }

    func requiredBool(_ id: UInt32) throws -> Bool {
        guard let value = bool(id) else { throw CoreModelMapper.invalid("missing Boolean field \(id)") }
        return value
    }

    func requiredText(_ id: UInt32) throws -> String {
        guard let value = text(id) else { throw CoreModelMapper.invalid("missing text field \(id)") }
        return value
    }

    func requiredBytes(_ id: UInt32) throws -> Data {
        for field in values {
            if case let .bytes(fieldID, value) = field, fieldID == id { return value }
        }
        throw CoreModelMapper.invalid("missing bytes field \(id)")
    }

    func requiredUInt8(_ id: UInt32) throws -> UInt8 {
        guard let value = unsigneds(id).first, let result = UInt8(exactly: value) else {
            throw CoreModelMapper.invalid("missing or invalid UInt8 field \(id)")
        }
        return result
    }

    func optionalUInt8(_ id: UInt32) throws -> UInt8? {
        guard let value = unsigneds(id).first else { return nil }
        guard let result = UInt8(exactly: value) else { throw CoreModelMapper.invalid("invalid UInt8 field \(id)") }
        return result
    }

    func requiredUInt16(_ id: UInt32) throws -> UInt16 {
        guard let value = unsigneds(id).first, let result = UInt16(exactly: value) else {
            throw CoreModelMapper.invalid("missing or invalid UInt16 field \(id)")
        }
        return result
    }

    func optionalUInt16(_ id: UInt32) throws -> UInt16? {
        guard let value = unsigneds(id).first else { return nil }
        guard let result = UInt16(exactly: value) else { throw CoreModelMapper.invalid("invalid UInt16 field \(id)") }
        return result
    }

    func requiredUInt32(_ id: UInt32) throws -> UInt32 {
        guard let value = unsigneds(id).first, let result = UInt32(exactly: value) else {
            throw CoreModelMapper.invalid("missing or invalid UInt32 field \(id)")
        }
        return result
    }

    func optionalUInt32(_ id: UInt32) throws -> UInt32? {
        guard let value = unsigneds(id).first else { return nil }
        guard let result = UInt32(exactly: value) else { throw CoreModelMapper.invalid("invalid UInt32 field \(id)") }
        return result
    }

    func optionalUInt64(_ id: UInt32) -> UInt64? {
        unsigneds(id).first
    }

    func requiredUInt64(_ id: UInt32) throws -> UInt64 {
        guard let value = unsigneds(id).first else {
            throw CoreModelMapper.invalid("missing UInt64 field \(id)")
        }
        return value
    }

    func requiredInt(_ id: UInt32) throws -> Int {
        guard let value = unsigneds(id).first, let result = Int(exactly: value) else {
            throw CoreModelMapper.invalid("missing or invalid integer field \(id)")
        }
        return result
    }

    func optionalInt(_ id: UInt32) throws -> Int? {
        guard let value = unsigneds(id).first else { return nil }
        guard let result = Int(exactly: value) else { throw CoreModelMapper.invalid("invalid integer field \(id)") }
        return result
    }

    func requiredIntFromSigned(_ id: UInt32) throws -> Int {
        for field in values {
            if case let .signed(fieldID, value) = field, fieldID == id {
                guard let result = Int(exactly: value) else { throw CoreModelMapper.invalid("invalid signed field \(id)") }
                return result
            }
        }
        throw CoreModelMapper.invalid("missing signed field \(id)")
    }
}

extension BotaSDKError {
    init(_ error: CoreError) {
        self.init(
            code: Self.code(error.code),
            operation: Self.operation(error.operation),
            retryable: error.retryable,
            protocolStatus: error.protocolStatus,
            detail: error.detail
        )
    }

    static func code(_ raw: UInt32) -> BotaSDKErrorCode {
        switch raw {
        case 1: return .invalidInput
        case 2: return .truncatedPacket
        case 3: return .unknownPacket
        case 4: return .payloadTooLarge
        case 5: return .unsupportedCapability
        case 6: return .unsupportedOperation
        case 7: return .featureUnavailable
        case 8: return .operationInProgress
        case 9: return .unexpectedEvent
        case 10: return .deviceNotFound
        case 11: return .identityMismatch
        case 12: return .connectionFailed
        case 13: return .persistenceFailed
        case 14: return .notConnected
        case 15: return .timeout
        case 16: return .cancelled
        case 17: return .protocolRejected
        case 18: return .integrityFailed
        case 19: return .uploadOwnershipUnknown
        case 20: return .downloadFailed
        case 21: return .internal
        case 22: return .deviceBusy
        default: return .unknown(raw)
        }
    }

    static func operation(_ raw: UInt32) -> BotaOperation {
        switch raw {
        case 1: return .validate
        case 2: return .decode
        case 3: return .encode
        case 4: return .discover
        case 5: return .connect
        case 6: return .reconnect
        case 7: return .provision
        case 8: return .transferRecording
        case 9: return .upload
        case 10: return .updateFirmware
        case 11: return .readDeviceLogs
        case 12: return .factoryReset
        default: return .unknown(raw)
        }
    }
}
