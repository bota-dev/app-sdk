enum BotaBluetoothUUIDs {
    static let deviceInformationService = ProtocolIdentifiers.SERVICE_DEVICE_INFO
    static let firmwareRevision = ProtocolIdentifiers.CHAR_FIRMWARE_REVISION
    static let batteryService = ProtocolIdentifiers.SERVICE_BATTERY
    static let audioService = ProtocolIdentifiers.SERVICE_BOTA_AUDIO
    static let controlService = ProtocolIdentifiers.SERVICE_BOTA_CONTROL
    static let provisioningService = ProtocolIdentifiers.SERVICE_BOTA_PROVISIONING
    static let storageService = ProtocolIdentifiers.SERVICE_BOTA_STORAGE
    static let uploadExtensionsService = ProtocolIdentifiers.SERVICE_BOTA_UPLOAD_EXTENSIONS
    static let storageTransferCapabilitiesExtended = ProtocolIdentifiers.CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT
    static let authService = ProtocolIdentifiers.SERVICE_BOTA_AUTH
    static let wifiService = ProtocolIdentifiers.SERVICE_BOTA_WIFI_CONFIG
    static let diagnosticsService = ProtocolIdentifiers.SERVICE_BOTA_DIAGNOSTICS
    static let credentialService = ProtocolIdentifiers.SERVICE_BOTA_CREDENTIAL

    static let deviceStatus = ProtocolIdentifiers.CHAR_DEVICE_STATUS
    static let recordingControl = ProtocolIdentifiers.CHAR_RECORDING_CONTROL
    static let recordingStatus = ProtocolIdentifiers.CHAR_RECORDING_STATUS
    static let timeSync = ProtocolIdentifiers.CHAR_TIME_SYNC
    static let deviceCommand = ProtocolIdentifiers.CHAR_DEVICE_COMMAND
    static let pairingState = ProtocolIdentifiers.CHAR_PAIRING_STATE
    // Known mismatch, kept unchanged: this is the manifest's CHAR_DEVICE_TOKEN; its
    // CHAR_PROVISIONING_RESULT is B07A0003-0005. Changing it needs a physical device
    // check; see the "provisioning-result: pending device check" exception in
    // scripts/protocol-identifiers.test.mjs.
    static let provisioningResult = "B07A0003-0002-1000-8000-00805F9B34FB"
    static let apiEndpoint = ProtocolIdentifiers.CHAR_API_ENDPOINT
    static let deviceSettings = ProtocolIdentifiers.CHAR_DEVICE_SETTINGS
    static let recordingList = ProtocolIdentifiers.CHAR_RECORDING_LIST
    static let transferControl = ProtocolIdentifiers.CHAR_TRANSFER_CONTROL
    static let storageTransferCapabilitiesV2 = ProtocolIdentifiers.CHAR_STORAGE_TRANSFER_CAPABILITIES_V2
    static let transferSignedBlobV2 = ProtocolIdentifiers.CHAR_TRANSFER_SIGNED_BLOB_V2
    static let transferControlV2 = ProtocolIdentifiers.CHAR_TRANSFER_CONTROL_V2
    static let recordingTransferV2 = ProtocolIdentifiers.CHAR_RECORDING_TRANSFER_V2
    static let transferStatusV2 = ProtocolIdentifiers.CHAR_TRANSFER_STATUS_V2
    static let recordingListV2 = ProtocolIdentifiers.CHAR_RECORDING_LIST_V2
    static let uploadContextV2 = ProtocolIdentifiers.CHAR_UPLOAD_CONTEXT_V2
    static let devicePublicKey = ProtocolIdentifiers.CHAR_PK_D
    static let authNonce = ProtocolIdentifiers.CHAR_AUTH_NONCE
    static let backendPublicKey = ProtocolIdentifiers.CHAR_BACKEND_PUBKEY
    static let deviceCertificate = ProtocolIdentifiers.CHAR_DEVICE_CERT
    static let wifiGrant = ProtocolIdentifiers.CHAR_WIFI_GRANT
    static let wifiCredential = ProtocolIdentifiers.CHAR_WIFI_CREDENTIAL
    static let wifiStatus = ProtocolIdentifiers.CHAR_WIFI_STATUS
    static let wifiScan = ProtocolIdentifiers.CHAR_WIFI_SCAN

    static let botaServices = [
        audioService,
        controlService,
        provisioningService,
        storageService,
        uploadExtensionsService,
        authService,
        wifiService,
        diagnosticsService,
        credentialService,
    ]
}
