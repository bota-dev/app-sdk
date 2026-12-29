package dev.bota.sdk.internal.bluetooth

import java.util.UUID

internal object BotaBluetoothUUIDs {
    val DeviceInformationService: UUID = uuid(ProtocolIdentifiers.SERVICE_DEVICE_INFO)
    val BatteryService: UUID = uuid(ProtocolIdentifiers.SERVICE_BATTERY)
    val SerialNumber: UUID = uuid(ProtocolIdentifiers.CHAR_SERIAL_NUMBER)
    val FirmwareRevision: UUID = uuid(ProtocolIdentifiers.CHAR_FIRMWARE_REVISION)
    val Cccd: UUID = shortUuid(0x2902)

    val AudioService: UUID = uuid(ProtocolIdentifiers.SERVICE_BOTA_AUDIO)
    val ControlService: UUID = uuid(ProtocolIdentifiers.SERVICE_BOTA_CONTROL)
    val DeviceStatus: UUID = uuid(ProtocolIdentifiers.CHAR_DEVICE_STATUS)
    val RecordingControl: UUID = uuid(ProtocolIdentifiers.CHAR_RECORDING_CONTROL)
    val RecordingStatus: UUID = uuid(ProtocolIdentifiers.CHAR_RECORDING_STATUS)
    val RecordingCapabilities: UUID = uuid(ProtocolIdentifiers.CHAR_RECORDING_CAPABILITIES)
    val TimeSync: UUID = uuid(ProtocolIdentifiers.CHAR_TIME_SYNC)
    val DeviceCommand: UUID = uuid(ProtocolIdentifiers.CHAR_DEVICE_COMMAND)
    val ProvisioningService: UUID = uuid(ProtocolIdentifiers.SERVICE_BOTA_PROVISIONING)
    val PairingState: UUID = uuid(ProtocolIdentifiers.CHAR_PAIRING_STATE)
    val ApiEndpoint: UUID = uuid(ProtocolIdentifiers.CHAR_API_ENDPOINT)
    val DeviceSettings: UUID = uuid(ProtocolIdentifiers.CHAR_DEVICE_SETTINGS)
    val StorageService: UUID = uuid(ProtocolIdentifiers.SERVICE_BOTA_STORAGE)
    val TransferCapabilitiesV2: UUID = uuid(ProtocolIdentifiers.CHAR_STORAGE_TRANSFER_CAPABILITIES_V2)
    val UploadExtensionsService: UUID = uuid(ProtocolIdentifiers.SERVICE_BOTA_UPLOAD_EXTENSIONS)
    val TransferCapabilitiesExtended: UUID = uuid(ProtocolIdentifiers.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT)
    val TransferSignedBlobV2: UUID = uuid(ProtocolIdentifiers.CHAR_TRANSFER_SIGNED_BLOB_V2)
    val TransferControlV2: UUID = uuid(ProtocolIdentifiers.CHAR_TRANSFER_CONTROL_V2)
    val RecordingTransferV2: UUID = uuid(ProtocolIdentifiers.CHAR_RECORDING_TRANSFER_V2)
    val TransferStatusV2: UUID = uuid(ProtocolIdentifiers.CHAR_TRANSFER_STATUS_V2)
    val RecordingListV2: UUID = uuid(ProtocolIdentifiers.CHAR_RECORDING_LIST_V2)
    val UploadContextV2: UUID = uuid(ProtocolIdentifiers.CHAR_UPLOAD_CONTEXT_V2)
    val AuthService: UUID = uuid(ProtocolIdentifiers.SERVICE_BOTA_AUTH)
    val DevicePublicKey: UUID = uuid(ProtocolIdentifiers.CHAR_PK_D)
    val AuthNonce: UUID = uuid(ProtocolIdentifiers.CHAR_AUTH_NONCE)
    val LinkSecurity: UUID = uuid(ProtocolIdentifiers.CHAR_LINK_SECURITY)
    val BackendPublicKey: UUID = uuid(ProtocolIdentifiers.CHAR_BACKEND_PUBKEY)
    val DeviceCertificate: UUID = uuid(ProtocolIdentifiers.CHAR_DEVICE_CERT)
    val WifiService: UUID = uuid(ProtocolIdentifiers.SERVICE_BOTA_WIFI_CONFIG)
    val WifiGrant: UUID = uuid(ProtocolIdentifiers.CHAR_WIFI_GRANT)
    val WifiCredential: UUID = uuid(ProtocolIdentifiers.CHAR_WIFI_CREDENTIAL)
    val WifiStatus: UUID = uuid(ProtocolIdentifiers.CHAR_WIFI_STATUS)
    val WifiScan: UUID = uuid(ProtocolIdentifiers.CHAR_WIFI_SCAN)
    val LocalWiFiService: UUID = uuid(ProtocolIdentifiers.SERVICE_BOTA_LOCAL_WIFI)
    val LocalWiFiCapabilities: UUID = uuid(ProtocolIdentifiers.CHAR_LOCAL_WIFI_CAPABILITIES)
    val LocalWiFiControl: UUID = uuid(ProtocolIdentifiers.CHAR_LOCAL_WIFI_CONTROL)
    val LocalWiFiEvent: UUID = uuid(ProtocolIdentifiers.CHAR_LOCAL_WIFI_EVENT)
    val LocalWiFiMarkers: UUID = uuid(ProtocolIdentifiers.CHAR_LOCAL_WIFI_MARKERS)
    val LocalWiFiHandover: UUID = uuid(ProtocolIdentifiers.CHAR_LOCAL_WIFI_HANDOVER)
    val DiagnosticsService: UUID = uuid(ProtocolIdentifiers.SERVICE_BOTA_DIAGNOSTICS)

    val BotaServices: Set<UUID> = setOf(
        AudioService,
        ControlService,
        ProvisioningService,
        StorageService,
        AuthService,
        WifiService,
        DiagnosticsService,
    )

    const val ManufacturerId: Int = 0xb07a

    private fun shortUuid(value: Int): UUID =
        UUID.fromString("%08x-0000-1000-8000-00805f9b34fb".format(value))

    // Manifest UUIDs are 16-bit ("180A") or full 128-bit values.
    private fun uuid(value: String): UUID =
        if (value.length == 4) shortUuid(value.toInt(16)) else UUID.fromString(value)
}
