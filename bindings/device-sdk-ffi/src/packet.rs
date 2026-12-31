use crate::{ABI_VERSION, BotaDeviceSdkSliceV1, BotaDeviceSdkStatusV1};
use std::panic::{AssertUnwindSafe, catch_unwind};

pub mod kind {
    pub const COMMAND_RANGE_START: u32 = 0x0100;
    pub const COMMAND_DISCOVER_DEVICES: u32 = 0x0101;
    pub const COMMAND_CONNECT: u32 = 0x0102;
    pub const COMMAND_RECONNECT: u32 = 0x0103;
    pub const COMMAND_PROVISION: u32 = 0x0104;
    pub const COMMAND_TRANSFER_RECORDING: u32 = 0x0105;
    pub const COMMAND_UPLOAD_RECORDING: u32 = 0x0106;
    pub const COMMAND_UPDATE_FIRMWARE: u32 = 0x0107;
    pub const COMMAND_READ_DEVICE_LOGS: u32 = 0x0108;
    pub const COMMAND_FACTORY_RESET: u32 = 0x0109;
    pub const COMMAND_RESUME_FACTORY_RESET: u32 = 0x010a;
    pub const COMMAND_STREAM_RECORDING: u32 = 0x010b;
    pub const COMMAND_TRANSFER_ENCRYPTED_RECORDING: u32 = 0x010c;

    pub const HOST_EVENT_RANGE_START: u32 = 0x0200;
    pub const HOST_EVENT_BLE_SCAN_RESULT: u32 = 0x0201;
    pub const HOST_EVENT_BLE_SCAN_STOPPED: u32 = 0x0202;
    pub const HOST_EVENT_BLE_CONNECTED: u32 = 0x0203;
    pub const HOST_EVENT_BLE_SERVICES_DISCOVERED: u32 = 0x0204;
    pub const HOST_EVENT_BLE_SUBSCRIBED: u32 = 0x0205;
    pub const HOST_EVENT_BLE_DISCONNECTED: u32 = 0x0206;
    pub const HOST_EVENT_BLE_READ_COMPLETED: u32 = 0x0207;
    pub const HOST_EVENT_BLE_WRITE_COMPLETED: u32 = 0x0208;
    pub const HOST_EVENT_BLE_NOTIFICATION: u32 = 0x0209;
    pub const HOST_EVENT_BLE_FAILED: u32 = 0x020a;
    pub const HOST_EVENT_TIMER_FIRED: u32 = 0x0210;
    pub const HOST_EVENT_CHECKPOINT_LOADED: u32 = 0x0211;
    pub const HOST_EVENT_CHECKPOINT_SAVED: u32 = 0x0212;
    pub const HOST_EVENT_CONNECTION_IDENTITY_SAVED: u32 = 0x0213;
    pub const HOST_EVENT_FACTORY_RESET_RESULT_SAVED: u32 = 0x0214;
    pub const HOST_EVENT_FACTORY_RESET_RESULT_DELETED: u32 = 0x0215;
    pub const HOST_EVENT_PERSISTENCE_FAILED: u32 = 0x0216;
    pub const HOST_EVENT_PROVISIONING_MATERIAL_PREPARED: u32 = 0x0217;
    pub const HOST_EVENT_FACTORY_RESET_GRANT_PREPARED: u32 = 0x0218;
    pub const HOST_EVENT_HOST_MATERIAL_FAILED: u32 = 0x0219;
    pub const HOST_EVENT_RECORDING_SINK_TRUNCATED: u32 = 0x021a;
    pub const HOST_EVENT_RECORDING_SINK_APPEND_COMPLETED: u32 = 0x021b;
    pub const HOST_EVENT_RECORDING_SINK_FINALIZED: u32 = 0x021c;
    pub const HOST_EVENT_RECORDING_SINK_INTEGRITY_FAILED: u32 = 0x021d;
    pub const HOST_EVENT_RECORDING_SINK_FAILED: u32 = 0x021e;
    pub const HOST_EVENT_FIRMWARE_CHUNK_READ: u32 = 0x021f;
    pub const HOST_EVENT_FIRMWARE_BLOB_FAILED: u32 = 0x0220;
    pub const HOST_EVENT_SECRET_LOADED: u32 = 0x0221;
    pub const HOST_EVENT_SECRET_STORED: u32 = 0x0222;
    pub const HOST_EVENT_NETWORK_DOWNLOAD_PROGRESS: u32 = 0x0223;
    pub const HOST_EVENT_NETWORK_DOWNLOAD_COMPLETED: u32 = 0x0224;
    pub const HOST_EVENT_NETWORK_UPLOAD_PROGRESS: u32 = 0x0225;
    pub const HOST_EVENT_NETWORK_UPLOAD_COMPLETED: u32 = 0x0226;
    pub const HOST_EVENT_NETWORK_FAILED: u32 = 0x0227;
    pub const HOST_EVENT_STREAMING_SINK_ACCEPTED: u32 = 0x0228;
    pub const HOST_EVENT_STREAMING_SINK_FINALIZED: u32 = 0x0229;
    pub const HOST_EVENT_STREAMING_SINK_FAILED: u32 = 0x022a;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_CHECKPOINT_LOADED: u32 = 0x022b;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_SINK_TRUNCATED: u32 = 0x022c;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_SESSION_PREPARED: u32 = 0x022d;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_TRANSFER_STARTED: u32 = 0x022e;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_RESUME_REJECTED: u32 = 0x022f;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_WINDOW_STAGED: u32 = 0x0230;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_CHECKPOINT_SAVED: u32 = 0x0231;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_WINDOW_ACKNOWLEDGED: u32 = 0x0232;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_TRANSFER_COMPLETED: u32 = 0x0233;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_ARTIFACTS_STAGED: u32 = 0x0234;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_RECEIPT_ACCEPTED: u32 = 0x0235;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_RECORDING_CONFIRMED: u32 = 0x0236;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_MIXED_PROFILE: u32 = 0x0237;
    pub const HOST_EVENT_ENCRYPTED_UPLOAD_V2_FAILED: u32 = 0x0238;
    pub const HOST_EFFECT_RANGE_START: u32 = 0x0300;
    pub const HOST_EFFECT_TIMER_SCHEDULE: u32 = 0x0301;
    pub const HOST_EFFECT_TIMER_CANCEL: u32 = 0x0302;
    pub const HOST_EFFECT_PERSISTENCE_LOAD_CHECKPOINT: u32 = 0x0303;
    pub const HOST_EFFECT_PERSISTENCE_SAVE_CHECKPOINT: u32 = 0x0304;
    pub const HOST_EFFECT_PERSISTENCE_DELETE_CHECKPOINT: u32 = 0x0305;
    pub const HOST_EFFECT_PERSISTENCE_SAVE_CONNECTION_IDENTITY: u32 = 0x0306;
    pub const HOST_EFFECT_PERSISTENCE_SAVE_FACTORY_RESET_RESULT: u32 = 0x0307;
    pub const HOST_EFFECT_PERSISTENCE_DELETE_FACTORY_RESET_RESULT: u32 = 0x0308;
    pub const HOST_EFFECT_SECURE_STORAGE_READ: u32 = 0x0309;
    pub const HOST_EFFECT_SECURE_STORAGE_WRITE: u32 = 0x030a;
    pub const HOST_EFFECT_SECURE_STORAGE_DELETE: u32 = 0x030b;
    pub const HOST_EFFECT_BLE_START_SCAN: u32 = 0x0310;
    pub const HOST_EFFECT_BLE_STOP_SCAN: u32 = 0x0311;
    pub const HOST_EFFECT_BLE_CONNECT: u32 = 0x0312;
    pub const HOST_EFFECT_BLE_DISCOVER_SERVICES: u32 = 0x0313;
    pub const HOST_EFFECT_BLE_DISCONNECT: u32 = 0x0314;
    pub const HOST_EFFECT_BLE_READ: u32 = 0x0315;
    pub const HOST_EFFECT_BLE_WRITE: u32 = 0x0316;
    pub const HOST_EFFECT_BLE_SUBSCRIBE: u32 = 0x0317;
    pub const HOST_EFFECT_BLE_UNSUBSCRIBE: u32 = 0x0318;
    pub const HOST_EFFECT_NETWORK_DOWNLOAD: u32 = 0x0320;
    pub const HOST_EFFECT_NETWORK_UPLOAD: u32 = 0x0321;
    pub const HOST_EFFECT_PROGRESS: u32 = 0x0328;
    pub const HOST_EFFECT_PREPARE_PROVISIONING: u32 = 0x0330;
    pub const HOST_EFFECT_PREPARE_FACTORY_RESET_GRANT: u32 = 0x0331;
    pub const HOST_EFFECT_RECORDING_SINK_TRUNCATE: u32 = 0x0338;
    pub const HOST_EFFECT_RECORDING_SINK_APPEND: u32 = 0x0339;
    pub const HOST_EFFECT_RECORDING_SINK_FINALIZE: u32 = 0x033a;
    pub const HOST_EFFECT_RECORDING_SINK_DISCARD: u32 = 0x033b;
    pub const HOST_EFFECT_STREAMING_SINK_APPEND_PLAINTEXT: u32 = 0x033c;
    pub const HOST_EFFECT_STREAMING_SINK_BEGIN_ENCRYPTED: u32 = 0x033d;
    pub const HOST_EFFECT_STREAMING_SINK_APPEND_ENCRYPTED: u32 = 0x033e;
    pub const HOST_EFFECT_STREAMING_SINK_FINALIZE: u32 = 0x033f;
    pub const HOST_EFFECT_FIRMWARE_BLOB_READ: u32 = 0x0340;
    pub const HOST_EFFECT_STREAMING_SINK_DISCARD: u32 = 0x0341;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_LOAD_CHECKPOINT: u32 = 0x0342;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_DELETE_CHECKPOINT: u32 = 0x0343;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_TRUNCATE_SINK: u32 = 0x0344;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_PREPARE_SESSION: u32 = 0x0345;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_START_TRANSFER: u32 = 0x0346;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_REPAIR_WINDOW: u32 = 0x0347;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_SAVE_CHECKPOINT: u32 = 0x0348;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_ACKNOWLEDGE_WINDOW: u32 = 0x0349;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_STAGE_ARTIFACTS: u32 = 0x034a;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_AWAIT_RECEIPT: u32 = 0x034b;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_CONFIRM_WITH_RECEIPT: u32 = 0x034c;
    pub const HOST_EFFECT_ENCRYPTED_UPLOAD_V2_ABORT: u32 = 0x034d;
    pub const NOTIFICATION_RANGE_START: u32 = 0x0400;
    pub const NOTIFICATION_STARTED: u32 = 0x0401;
    pub const NOTIFICATION_DEVICE_DISCOVERED: u32 = 0x0402;
    pub const NOTIFICATION_CONNECTION_ESTABLISHED: u32 = 0x0403;
    pub const NOTIFICATION_PROGRESS: u32 = 0x0404;
    pub const NOTIFICATION_RETRYING: u32 = 0x0405;
    pub const NOTIFICATION_DEVICE_UPLOAD_PRESERVED: u32 = 0x0406;
    pub const NOTIFICATION_BLE_FALLBACK_READY: u32 = 0x0407;
    pub const NOTIFICATION_FIRMWARE_PROGRESS: u32 = 0x0408;
    pub const NOTIFICATION_DEVICE_LOG: u32 = 0x0409;
    pub const NOTIFICATION_COMPLETED: u32 = 0x040a;
    pub const NOTIFICATION_CANCELLED: u32 = 0x040b;
    pub const NOTIFICATION_FAILED: u32 = 0x040c;
    pub const NOTIFICATION_STREAMING_PAUSED: u32 = 0x040d;
    pub const NOTIFICATION_STREAMING_RESUMED: u32 = 0x040e;
    pub const NOTIFICATION_STREAMING_COMPLETED: u32 = 0x040f;
    pub const NOTIFICATION_ENCRYPTED_UPLOAD_V2_STAGED: u32 = 0x0410;
    pub const PROTOCOL_VALUE_RANGE_START: u32 = 0x0500;
    pub const PROTOCOL_DECODE_DEVICE_STATUS: u32 = 0x0501;
    pub const PROTOCOL_DECODE_RECORDING_LIST: u32 = 0x0502;
    pub const PROTOCOL_DECODE_TRANSFER_PACKET: u32 = 0x0503;
    pub const PROTOCOL_DECODE_TRIGGER_UPLOAD_RESPONSE: u32 = 0x0504;
    pub const PROTOCOL_DECODE_ACK: u32 = 0x0505;
    pub const PROTOCOL_DECODE_FIRMWARE_STATUS: u32 = 0x0506;
    pub const PROTOCOL_DECODE_WIFI_CONFIG_RESULT: u32 = 0x0507;
    pub const PROTOCOL_DECODE_FACTORY_RESET_RESULT: u32 = 0x0508;
    pub const PROTOCOL_DECODE_CONNECTION_SETTINGS: u32 = 0x0509;
    pub const PROTOCOL_DECODE_DEVICE_LOGS: u32 = 0x050a;
    pub const PROTOCOL_DECODE_WIFI_STATUS: u32 = 0x050b;
    pub const PROTOCOL_DECODE_WIFI_SCAN: u32 = 0x050c;
    pub const PROTOCOL_DECODE_RECORDING_STATE: u32 = 0x050d;
    pub const PROTOCOL_DECODE_RECORDING_CONTROL_RESULT: u32 = 0x050e;
    pub const PROTOCOL_ENCODE_ACK: u32 = 0x0510;
    pub const PROTOCOL_ENCODE_TRANSFER_COMMAND: u32 = 0x0511;
    pub const PROTOCOL_ENCODE_DEVICE_COMMAND: u32 = 0x0512;
    pub const PROTOCOL_ENCODE_FIRMWARE_UPLOAD_START: u32 = 0x0513;
    pub const PROTOCOL_ENCODE_FIRMWARE_DATA: u32 = 0x0514;
    pub const PROTOCOL_ENCODE_FIRMWARE_WINDOW_ACK: u32 = 0x0515;
    pub const PROTOCOL_ENCODE_FIRMWARE_UPLOAD_VERIFY: u32 = 0x0516;
    pub const PROTOCOL_ENCODE_FIRMWARE_STATUS: u32 = 0x0517;
    pub const PROTOCOL_ENCODE_CONNECTION_SETTINGS: u32 = 0x0518;
    pub const PROTOCOL_ENCODE_BOUNDED_PAYLOAD: u32 = 0x0519;
    pub const PROTOCOL_ENCODE_WIFI_GRANT: u32 = 0x051a;
    pub const PROTOCOL_ENCODE_WIFI_SCAN: u32 = 0x051b;
    pub const PROTOCOL_ENCODE_PROVISIONING_CHUNKS: u32 = 0x051c;
    pub const PROTOCOL_ENCODE_WIFI_CREDENTIALS: u32 = 0x051d;
    pub const PROTOCOL_ENCODE_TIME_SYNC: u32 = 0x051e;
    pub const PROTOCOL_ENCODE_RECORDING_CONTROL_COMMAND: u32 = 0x051f;
    pub const PROTOCOL_DECODE_ENCRYPTED_UPLOAD_V2_CAPABILITY: u32 = 0x0520;
    pub const PROTOCOL_DECODE_ENCRYPTED_UPLOAD_V2_SIGNED_BLOB: u32 = 0x0521;
    pub const PROTOCOL_DECODE_ENCRYPTED_UPLOAD_V2_TRANSFER_OR_STATUS: u32 = 0x0522;
    pub const PROTOCOL_ENCODE_ENCRYPTED_UPLOAD_V2_SIGNED_BLOB: u32 = 0x0523;
    pub const PROTOCOL_ENCODE_ENCRYPTED_UPLOAD_V2_TRANSFER: u32 = 0x0524;
    pub const PROTOCOL_DECODE_DIAGNOSTICS: u32 = 0x0525;
    pub const PROTOCOL_ENCODE_DIAGNOSTIC_COMMAND: u32 = 0x0526;
    pub const PROTOCOL_DECODE_ENCRYPTED_UPLOAD_V2_CATALOG: u32 = 0x0527;
    pub const PROTOCOL_ENCODE_UPLOAD_CONTEXT_BEGIN: u32 = 0x0528;
    pub const PROTOCOL_DECODE_UPLOAD_CONTEXT_SNAPSHOT: u32 = 0x0529;
    pub const PROTOCOL_DECODE_UPLOAD_CONTEXT_DOCUMENT: u32 = 0x052a;
    pub const PROTOCOL_DECODE_ENCRYPTED_UPLOAD_V2_AUTHORIZATION_IDENTITY: u32 = 0x052b;
    pub const PROTOCOL_VALIDATE_ENCRYPTED_UPLOAD_V2_ADMISSION: u32 = 0x052c;
    // Retired unpublished upload API slots. Never reassign.
    pub const PROTOCOL_REDUCE_BYO_RECOVERY: u32 = 0x052d;
    pub const PROTOCOL_ENCODE_BYO_BLE: u32 = 0x052e;
    pub const PROTOCOL_DECODE_BYO_BLE: u32 = 0x052f;
    pub const PROTOCOL_BYO_CUSTOMER: u32 = 0x0530;
    pub const PROTOCOL_PREPARE_COUNTRY: u32 = 0x0531;
    pub const PROTOCOL_VALIDATE_WIFI_CAPABILITY: u32 = 0x0532;
    pub const PROTOCOL_BEGIN_SECURE_WIFI: u32 = 0x0533;
    pub const PROTOCOL_FINISH_SECURE_WIFI: u32 = 0x0534;
    pub const PROTOCOL_CANCEL_SECURE_WIFI: u32 = 0x0535;
    pub const PROTOCOL_VALIDATE_LINK_SECURITY: u32 = 0x0536;
    pub const PROTOCOL_SAVED_WIFI_CAPABILITIES: u32 = 0x0537;
    pub const PROTOCOL_RECORDING_ACTIVITY: u32 = 0x0538;
    pub const PROTOCOL_LOCAL_WIFI: u32 = 0x0539;
    pub const PROTOCOL_RECORDING_ACCESS: u32 = 0x053a;
}

pub mod field_type {
    pub const UNSIGNED: u32 = 1;
    pub const SIGNED: u32 = 2;
    pub const BOOL: u32 = 3;
    pub const UTF8: u32 = 4;
    pub const BYTES: u32 = 5;
}

pub mod field_id {
    pub const TIMEOUT_MS: u32 = 1;
    pub const ALLOW_DUPLICATES: u32 = 2;
    pub const SERIAL_NUMBER: u32 = 3;
    pub const PERIPHERAL_ID: u32 = 4;
    pub const NAME: u32 = 5;
    pub const ADVERTISED_ADDRESS: u32 = 6;
    pub const RSSI: u32 = 7;
    pub const STORED_PERIPHERAL_ID: u32 = 8;
    pub const STORED_NAME: u32 = 9;
    pub const SCAN_TIMEOUT_MS: u32 = 10;
    pub const CONNECTION_TIMEOUT_MS: u32 = 11;
    pub const MATERIAL_ID: u32 = 12;
    pub const RECORDING_UUID: u32 = 13;
    pub const SINK_ID: u32 = 14;
    pub const TOTAL_UNITS: u32 = 15;
    pub const UPLOAD_ID: u32 = 16;
    pub const DESTINATION_ID: u32 = 17;
    pub const FIRMWARE_VERSION: u32 = 18;
    pub const FIRMWARE_SIZE_BYTES: u32 = 19;
    pub const FIRMWARE_CRC32: u32 = 20;
    pub const DOWNLOAD_ID: u32 = 21;
    pub const COMMAND_ID: u32 = 22;
    pub const GRANT_ID: u32 = 23;
    pub const RESULT_CODE: u32 = 24;
    pub const DELETED_RECORDING_COUNT: u32 = 25;
    pub const TIMER_ID: u32 = 26;
    pub const DELAY_MS: u32 = 27;
    pub const CHECKPOINT: u32 = 28;
    pub const KEY: u32 = 29;
    pub const VALUE: u32 = 30;
    pub const SERVICE_UUID: u32 = 31;
    pub const CHARACTERISTIC_UUID: u32 = 32;
    pub const PAYLOAD: u32 = 33;
    pub const WITH_RESPONSE: u32 = 34;
    pub const UPLOAD_SOURCE: u32 = 35;
    pub const COMPLETED_UNITS: u32 = 36;
    pub const EXPECTED_CRC32: u32 = 37;
    pub const SEQUENCE: u32 = 38;
    pub const OFFSET: u32 = 39;
    pub const MAX_LENGTH: u32 = 40;
    pub const NONCE: u32 = 41;
    pub const DEVICE_PUBLIC_KEY: u32 = 42;
    pub const ATTEMPT: u32 = 43;
    pub const CONNECTION_MODE: u32 = 44;
    pub const FIRMWARE_PHASE: u32 = 45;
    pub const LOG_MESSAGE: u32 = 46;
    pub const ERROR_CODE: u32 = 47;
    pub const RETRYABLE: u32 = 48;
    pub const PROTOCOL_STATUS: u32 = 49;
    pub const ERROR_DETAIL: u32 = 50;
    pub const IS_BACKLOG: u32 = 51;
    pub const PLATFORM_CODE: u32 = 52;
    pub const REASON_CODE: u32 = 53;
    pub const DURABLE_UNITS: u32 = 54;
    pub const API_ENDPOINT: u32 = 55;
    pub const DEVICE_TOKEN: u32 = 56;
    pub const CREDENTIAL_ENVELOPE: u32 = 223;
    pub const MTU: u32 = 57;
    pub const GRANT: u32 = 58;
    pub const TRANSFER_ID: u32 = 59;
    pub const STATUS_CODE: u32 = 60;
    pub const PROTOCOL_VARIANT: u32 = 61;
    pub const BATTERY_PERCENT: u32 = 62;
    pub const BATTERY_MV: u32 = 63;
    pub const STORAGE_TOTAL_MB: u32 = 64;
    pub const STORAGE_USED_MB: u32 = 65;
    pub const DEVICE_STATE: u32 = 66;
    pub const PENDING_RECORDINGS: u32 = 67;
    pub const TIMESTAMP: u32 = 68;
    pub const FLAGS: u32 = 69;
    pub const LTE_STATUS_RAW: u32 = 70;
    pub const LTE_SIGNAL_QUALITY: u32 = 71;
    pub const WIFI_STATUS_RAW: u32 = 72;
    pub const MODEM_IMEI: u32 = 73;
    pub const MODEM_ICCID: u32 = 74;
    pub const MODEM_OPERATOR: u32 = 75;
    pub const MODEM_RAT: u32 = 76;
    pub const MODEM_BAND: u32 = 77;
    pub const MODEM_APN: u32 = 78;
    pub const MODEM_SIM_STATUS: u32 = 79;
    pub const MODEM_CSQ: u32 = 80;
    pub const MODEM_IP_ADDRESS: u32 = 81;
    pub const MODEM_VOLTAGE_MV: u32 = 82;
    pub const MODEM_FIRMWARE: u32 = 83;
    pub const MODEM_ROAMING: u32 = 84;
    pub const RECORDING_COUNT: u32 = 85;
    pub const STARTED_AT: u32 = 86;
    pub const DURATION_MS: u32 = 87;
    pub const FILE_SIZE_BYTES: u32 = 88;
    pub const AUDIO_CODEC: u32 = 89;
    pub const ENCRYPTED: u32 = 90;
    pub const CHECKSUM: u32 = 91;
    pub const BYTES_SENT: u32 = 92;
    pub const EPHEMERAL_PUBLIC_KEY: u32 = 93;
    pub const SALT: u32 = 94;
    pub const ACCEPTED: u32 = 95;
    pub const ACK_TYPE: u32 = 96;
    pub const COMMAND: u32 = 97;
    pub const RESULT: u32 = 98;
    pub const WIFI_RESULT: u32 = 99;
    pub const SUPPORTED_VERSION: u32 = 100;
    pub const ENABLED_WIFI: u32 = 101;
    pub const ENABLED_CELLULAR: u32 = 102;
    pub const CONNECTION_TYPE: u32 = 103;
    pub const CELLULAR_IDLE_TIMEOUT: u32 = 104;
    pub const WIFI_IDLE_TIMEOUT: u32 = 105;
    pub const STREAMING_ENABLED: u32 = 106;
    pub const STREAMING_FLUSH_INTERVAL: u32 = 107;
    pub const HEARTBEAT_WIFI: u32 = 108;
    pub const HEARTBEAT_CELLULAR: u32 = 109;
    pub const HEARTBEAT_UNKNOWN_MASK: u32 = 110;
    pub const DEVICE_MODEL: u32 = 111;
    pub const CAPACITY: u32 = 112;
    pub const CHUNK: u32 = 113;
    pub const WIFI_SSID: u32 = 114;
    pub const WIFI_SIGNAL_STRENGTH: u32 = 115;
    pub const WIFI_QUALITY: u32 = 116;
    pub const WIFI_IS_CURRENT: u32 = 117;
    pub const WIFI_IS_OPEN: u32 = 118;
    pub const WIFI_PASSWORD: u32 = 119;
    pub const RECORDING_ACTIVE: u32 = 120;
    pub const RECORDING_INITIATED_REMOTELY: u32 = 121;
    pub const RECORDING_SUCCESS: u32 = 122;
    pub const CONTENT_SHA256: u32 = 123;
    pub const CONFIRM_ON_COMPLETION: u32 = 124;
    pub const EXPECTED_CHUNKS: u32 = 125;
    pub const UPLOADED_CHUNKS: u32 = 126;
    pub const MESSAGE_TYPE: u32 = 127;
    pub const TRANSPORT_SESSION_ID: u32 = 128;
    pub const RECORDING_GENERATION: u32 = 129;
    pub const CIPHERTEXT_LENGTH: u32 = 130;
    pub const PLAINTEXT_LENGTH: u32 = 131;
    pub const UPLOAD_SESSION_UUID: u32 = 132;
    pub const CHECKPOINT_REVISION: u32 = 133;
    pub const WINDOW_PACKETS: u32 = 134;
    pub const DATA_PAYLOAD_BYTES: u32 = 135;
    pub const MISSING_SEQUENCE: u32 = 136;
    pub const CAPABILITY_FLAGS: u32 = 137;
    pub const MAX_SIGNED_BLOB_BYTES: u32 = 138;
    pub const MAX_MANIFEST_BYTES: u32 = 139;
    pub const CHECKPOINT_INTERVAL: u32 = 140;
    pub const MAX_MISSING_SEQUENCES: u32 = 141;
    pub const MANIFEST_SHA256: u32 = 142;
    pub const PREFIX_SHA256: u32 = 143;
    pub const CIPHERTEXT_SHA256: u32 = 144;
    pub const BLOCK_COUNT: u32 = 145;
    pub const COMPLETION_STATE: u32 = 146;
    pub const STORAGE_FORMAT: u32 = 147;
    pub const LIST_REVISION: u32 = 148;
    pub const DURATION_SECONDS: u32 = 149;
    pub const BODY_LENGTH: u32 = 150;
    pub const BLOB_KIND: u32 = 151;
    pub const WRITE_ID: u32 = 152;
    pub const PHASE: u32 = 153;
    pub const TRANSPORT_PROFILE: u32 = 154;
    pub const DETAIL_CODE: u32 = 155;
    pub const PROFILE_VERSION: u32 = 156;
    pub const REQUEST_FLAGS: u32 = 157;
    pub const FIRST_SEQUENCE: u32 = 158;
    pub const LAST_SEQUENCE: u32 = 159;
    pub const WINDOW_INDEX: u32 = 160;
    pub const AUTHORIZATION_SHA256: u32 = 161;
    pub const RECEIPT_SHA256: u32 = 162;
    pub const PROGRESS_PERCENT: u32 = 163;
    pub const DURABLE_CIPHERTEXT_BYTES: u32 = 164;
    pub const OWNER_REVISION: u32 = 165;
    pub const UPLOAD_PROFILE: u32 = 166;
    pub const UPLOAD_SECURITY_POLICY: u32 = 167;
    pub const MANIFEST_LENGTH: u32 = 168;
    pub const MAX_DATA_PAYLOAD_BYTES: u32 = 169;
    pub const MAX_WINDOW_PACKETS: u32 = 170;
    pub const DIAGNOSTIC_SCHEMA_VERSION: u32 = 171;
    pub const DIAGNOSTIC_EVENT_COUNT: u32 = 172;
    pub const DIAGNOSTIC_EVENT_ID: u32 = 173;
    pub const DIAGNOSTIC_EVENT_TYPE: u32 = 174;
    pub const DIAGNOSTIC_REASON_CODE: u32 = 175;
    pub const DIAGNOSTIC_UPTIME_MS: u32 = 176;
    pub const DIAGNOSTIC_SIGNATURE: u32 = 177;
    pub const DIAGNOSTIC_FIRMWARE_BUILD_ID: u32 = 178;
    pub const DIAGNOSTIC_SUBSYSTEM: u32 = 179;
    pub const DIAGNOSTIC_STATE_BEFORE_EVENT: u32 = 180;
    pub const DIAGNOSTIC_HAS_REPORT: u32 = 181;
    pub const DIAGNOSTIC_CPU_ID: u32 = 182;
    pub const DIAGNOSTIC_CPU_EMU: u32 = 183;
    pub const DIAGNOSTIC_CORE_EMU: u32 = 184;
    pub const DIAGNOSTIC_HSB_EMU: u32 = 185;
    pub const DIAGNOSTIC_AUDIO_EMU: u32 = 186;
    pub const DIAGNOSTIC_WIRELESS_EMU: u32 = 187;
    pub const DIAGNOSTIC_TASK: u32 = 188;
    pub const DIAGNOSTIC_RETI: u32 = 189;
    pub const DIAGNOSTIC_RETS: u32 = 190;
    pub const DIAGNOSTIC_PC_TRACE_COUNT: u32 = 191;
    pub const DIAGNOSTIC_PC_TRACE: u32 = 192;
    pub const DIAGNOSTIC_HEAP_FREE_BYTES: u32 = 193;
    pub const DIAGNOSTIC_TASK_STACK_REMAINING_BYTES: u32 = 194;
    pub const DIAGNOSTIC_BREADCRUMB_COUNT: u32 = 195;
    pub const DIAGNOSTIC_DELTA_MS: u32 = 196;
    pub const DIAGNOSTIC_BREADCRUMB_CODE: u32 = 197;
    pub const DIAGNOSTIC_BREADCRUMB_ARG0: u32 = 198;
    pub const CONTEXT_ATTEMPT_ID: u32 = 199;
    pub const CONTEXT_STATE: u32 = 200;
    pub const AUTHORIZATION_CHANNELS: u32 = 201;
    pub const MIN_CIPHERTEXT_LENGTH: u32 = 202;
    pub const MAX_CIPHERTEXT_LENGTH: u32 = 203;
    pub const REQUIRE_EXPIRED_SESSION_RECOVERY: u32 = 204;
    pub const BYO_ENVIRONMENT: u32 = 205;
    pub const BYO_ORGANIZATION_ID: u32 = 206;
    pub const BYO_PROJECT_ID: u32 = 207;
    pub const BYO_DEVICE_ID: u32 = 208;
    pub const BYO_BINDING_GENERATION: u32 = 209;
    pub const BYO_ASSIGNMENT_GENERATION: u32 = 210;
    pub const BYO_POLICY_REVISION: u32 = 211;
    pub const BYO_RECORDING_ID: u32 = 212;
    pub const BYO_CONFIGURATION_ID: u32 = 213;
    pub const BYO_CONFIGURATION_REVISION: u32 = 214;
    pub const BYO_CONFIGURATION_SHA256: u32 = 215;
    pub const BYO_DESTINATION_REF: u32 = 216;
    pub const BYO_SESSION_ID: u32 = 217;
    pub const BYO_MODE: u32 = 218;
    pub const BYO_OPERATION_ID: u32 = 219;
    pub const BYO_RETRY_AFTER_MS: u32 = 220;
    pub const BYO_MAY_CLEANUP: u32 = 221;
    pub const BYO_RENEWAL_REVISION: u32 = 222;
    pub const COUNTRY_ALPHA2: u32 = 224;
    pub const COUNTRY_REVISION: u32 = 225;
    pub const BINDING_GENERATION: u32 = 226;
    pub const EXPECTED_FIRMWARE_VERSION: u32 = 227;
    pub const WIFI_REQUEST_ID: u32 = 228;
    pub const WIFI_GRANT_NONCE: u32 = 229;
    pub const WIFI_GRANT_SERIAL: u32 = 230;
    pub const WIFI_USE_SAVED: u32 = 231;
    pub const WIFI_HANDLE: u32 = 232;
    pub const COUNTRY_DEVICE_ID: u32 = 233;
    pub const WIFI_LIST_SUPPORTED: u32 = 234;
    pub const WIFI_FORGET_SUPPORTED: u32 = 235;
    pub const WIFI_MAX_SSID_BYTES: u32 = 236;
    pub const WIFI_SNAPSHOT_ID: u32 = 237;
    pub const WIFI_REFERENCE: u32 = 238;
    pub const WIFI_SOURCE: u32 = 239;
    pub const WIFI_CAN_FORGET: u32 = 240;
    pub const RECORDING_CAPABILITIES: u32 = 241;
    pub const RECORDING_STATUS: u32 = 242;
    pub const RECORDING_AFTER: u32 = 243;
    pub const RECORDING_PHASE: u32 = 244;
    pub const PAUSE_SUPPORTED: u32 = 245;
    pub const LOCAL_WIFI: u32 = 246;
    pub const LOCAL_PATH: u32 = 247;
    pub const LOCAL_ETAG: u32 = 248;
    pub const LOCAL_IPV4: u32 = 249;
    pub const LOCAL_PORT: u32 = 250;
    pub const LOCAL_EXPIRY: u32 = 251;
    pub const LOCAL_PIN: u32 = 252;
    pub const LOCAL_TOKEN: u32 = 253;
    pub const LOCAL_RANGE: u32 = 254;
    pub const LOCAL_ENCODING: u32 = 255;
    pub const MARKER_CAPABILITY: u32 = 256;
    pub const MARKER_CONTEXT: u32 = 257;
    pub const HANDOVER_CAPABILITY: u32 = 258;
    pub const MARKER_INDEX: u32 = 259;
    pub const MARKER_COUNT: u32 = 260;
    pub const MARKER_SHA256: u32 = 261;
    pub const DELIVERY: u32 = 262;
    pub const OPERATION_NAME: u32 = 263;
    pub const LINK_STATE: u32 = 264;
    pub const REASON: u32 = 265;
    pub const WAKE: u32 = 266;
    pub const WRITER: u32 = 267;
    pub const ACK: u32 = 268;
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct BotaDeviceSdkFieldViewV1 {
    pub field_id: u32,
    pub field_type: u32,
    pub unsigned_value: u64,
    pub signed_value: i64,
    pub data: BotaDeviceSdkSliceV1,
}

#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct BotaDeviceSdkPacketViewV1 {
    pub abi_version: u32,
    pub kind: u32,
    pub operation: u32,
    pub reserved: u32,
    pub request_id: u64,
    pub cancellation_id_high: u64,
    pub cancellation_id_low: u64,
    pub fields: *const BotaDeviceSdkFieldViewV1,
    pub field_count: u64,
}

impl Default for BotaDeviceSdkPacketViewV1 {
    fn default() -> Self {
        Self {
            abi_version: ABI_VERSION,
            kind: 0,
            operation: 0,
            reserved: 0,
            request_id: 0,
            cancellation_id_high: 0,
            cancellation_id_low: 0,
            fields: std::ptr::null(),
            field_count: 0,
        }
    }
}

struct OwnedFieldV1 {
    field_id: u32,
    field_type: u32,
    unsigned_value: u64,
    signed_value: i64,
    data: Vec<u8>,
}

impl OwnedFieldV1 {
    fn view(&self) -> BotaDeviceSdkFieldViewV1 {
        BotaDeviceSdkFieldViewV1 {
            field_id: self.field_id,
            field_type: self.field_type,
            unsigned_value: self.unsigned_value,
            signed_value: self.signed_value,
            data: slice_view(&self.data),
        }
    }
}

#[repr(C)]
pub struct BotaDeviceSdkPacketV1 {
    kind: u32,
    operation: u32,
    request_id: u64,
    cancellation_id_high: u64,
    cancellation_id_low: u64,
    fields: Vec<OwnedFieldV1>,
    field_views: Vec<BotaDeviceSdkFieldViewV1>,
}

impl BotaDeviceSdkPacketV1 {
    pub fn new(kind: u32) -> Self {
        Self {
            kind,
            operation: 0,
            request_id: 0,
            cancellation_id_high: 0,
            cancellation_id_low: 0,
            fields: Vec::new(),
            field_views: Vec::new(),
        }
    }

    pub fn with_operation(mut self, operation: u32) -> Self {
        self.operation = operation;
        self
    }

    pub fn with_request_id(mut self, request_id: u64) -> Self {
        self.request_id = request_id;
        self
    }

    pub fn with_cancellation_id(mut self, high: u64, low: u64) -> Self {
        self.cancellation_id_high = high;
        self.cancellation_id_low = low;
        self
    }

    pub fn with_u64(self, field_id: u32, value: u64) -> Self {
        self.with_field(OwnedFieldV1 {
            field_id,
            field_type: field_type::UNSIGNED,
            unsigned_value: value,
            signed_value: 0,
            data: Vec::new(),
        })
    }

    pub fn with_i64(self, field_id: u32, value: i64) -> Self {
        self.with_field(OwnedFieldV1 {
            field_id,
            field_type: field_type::SIGNED,
            unsigned_value: 0,
            signed_value: value,
            data: Vec::new(),
        })
    }

    pub fn with_bool(self, field_id: u32, value: bool) -> Self {
        self.with_field(OwnedFieldV1 {
            field_id,
            field_type: field_type::BOOL,
            unsigned_value: u64::from(value),
            signed_value: 0,
            data: Vec::new(),
        })
    }

    pub fn with_text(self, field_id: u32, value: impl Into<String>) -> Self {
        self.with_field(OwnedFieldV1 {
            field_id,
            field_type: field_type::UTF8,
            unsigned_value: 0,
            signed_value: 0,
            data: value.into().into_bytes(),
        })
    }

    pub fn with_bytes(self, field_id: u32, value: Vec<u8>) -> Self {
        self.with_field(OwnedFieldV1 {
            field_id,
            field_type: field_type::BYTES,
            unsigned_value: 0,
            signed_value: 0,
            data: value,
        })
    }

    fn with_field(mut self, field: OwnedFieldV1) -> Self {
        self.fields.push(field);
        self.rebuild_views();
        self
    }

    fn rebuild_views(&mut self) {
        self.field_views = self.fields.iter().map(OwnedFieldV1::view).collect();
    }

    pub fn view(&self) -> BotaDeviceSdkPacketViewV1 {
        BotaDeviceSdkPacketViewV1 {
            abi_version: ABI_VERSION,
            kind: self.kind,
            operation: self.operation,
            reserved: 0,
            request_id: self.request_id,
            cancellation_id_high: self.cancellation_id_high,
            cancellation_id_low: self.cancellation_id_low,
            fields: if self.field_views.is_empty() {
                std::ptr::null()
            } else {
                self.field_views.as_ptr()
            },
            field_count: self.field_views.len() as u64,
        }
    }
}

fn slice_view(value: &[u8]) -> BotaDeviceSdkSliceV1 {
    if value.is_empty() {
        BotaDeviceSdkSliceV1::default()
    } else {
        BotaDeviceSdkSliceV1 {
            data: value.as_ptr(),
            len: value.len() as u64,
        }
    }
}

#[unsafe(no_mangle)]
/// # Safety
///
/// `packet` must be a live SDK-owned packet and `out_view` must point to
/// writable storage. Fields and slices remain valid until `packet` is freed.
pub unsafe extern "C" fn bota_device_sdk_v1_packet_view(
    packet: *const BotaDeviceSdkPacketV1,
    out_view: *mut BotaDeviceSdkPacketViewV1,
) -> BotaDeviceSdkStatusV1 {
    if packet.is_null() || out_view.is_null() {
        return BotaDeviceSdkStatusV1::InvalidArgument;
    }

    match catch_unwind(AssertUnwindSafe(|| {
        // The documented packet owner remains live; null checks precede this borrowed view.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
        let packet = unsafe { &*packet };
        // The C ABI requires writable view storage; its null check precedes this write.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
        unsafe { out_view.write(packet.view()) };
    })) {
        Ok(()) => BotaDeviceSdkStatusV1::Ok,
        Err(_) => BotaDeviceSdkStatusV1::Panic,
    }
}

#[unsafe(no_mangle)]
/// # Safety
///
/// `packet` must be null or a live SDK-owned packet that has not been freed.
pub unsafe extern "C" fn bota_device_sdk_v1_packet_free(packet: *mut BotaDeviceSdkPacketV1) {
    if !packet.is_null() {
        // The documented C ABI transfers this SDK packet once; null is ignored before Box reclamation.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
        drop(unsafe { Box::from_raw(packet) });
    }
}
