use bota_device_sdk_ffi::{
    BotaDeviceSdkPacketV1, BotaDeviceSdkPacketViewV1, BotaDeviceSdkStatusV1,
    bota_device_sdk_v1_engine_free, bota_device_sdk_v1_engine_new, bota_device_sdk_v1_packet_free,
    bota_device_sdk_v1_packet_view, bota_device_sdk_v1_protocol_decode,
    bota_device_sdk_v1_protocol_encode, field_id, packet_kind,
};
use std::{ptr, slice};

#[test]
fn device_status_decode_and_firmware_data_encode_use_core_codecs() {
    let engine = bota_device_sdk_v1_engine_new();
    let status_bytes = hex("306300020100000009000100000300e20e");
    let input = BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_DECODE_DEVICE_STATUS)
        .with_bytes(field_id::VALUE, status_bytes);
    let decoded = decode(engine, &input);
    let fields = unsafe { slice::from_raw_parts(decoded.fields, decoded.field_count as usize) };
    assert!(fields.iter().any(|field| {
        field.field_id == field_id::BATTERY_PERCENT && field.unsigned_value == 48
    }));

    let input = BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_ENCODE_FIRMWARE_DATA)
        .with_u64(field_id::SEQUENCE, 0x1234)
        .with_bytes(field_id::PAYLOAD, vec![0, 255, 1]);
    let encoded = encode(engine, &input);
    let fields = unsafe { slice::from_raw_parts(encoded.fields, encoded.field_count as usize) };
    let value = fields
        .iter()
        .find(|field| field.field_id == field_id::VALUE)
        .unwrap();
    let bytes = unsafe { slice::from_raw_parts(value.data.data, value.data.len as usize) };
    assert_eq!(bytes, [0x20, 0x34, 0x12, 0x00, 0xff, 0x01]);
    unsafe { bota_device_sdk_v1_engine_free(engine) };
}

#[test]
fn raw_factory_reset_decoder_returns_the_status_and_count_fields() {
    let engine = bota_device_sdk_v1_engine_new();
    for (bytes, status, count) in [
        (vec![1, 0, 0], 1, 0),
        (vec![5, 0x34, 0x12, 0xff], 5, 0x1234),
        (vec![0, 1, 1, 0], 0, 257),
    ] {
        let input = BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_DECODE_FACTORY_RESET_RESULT)
            .with_bytes(field_id::VALUE, bytes);
        let decoded = decode(engine, &input);
        let fields = unsafe { slice::from_raw_parts(decoded.fields, decoded.field_count as usize) };
        for (id, expected) in [
            (field_id::RESULT_CODE, status),
            (field_id::DELETED_RECORDING_COUNT, count),
        ] {
            assert_eq!(
                fields
                    .iter()
                    .find(|field| field.field_id == id)
                    .unwrap()
                    .unsigned_value,
                expected
            );
        }
    }
    unsafe { bota_device_sdk_v1_engine_free(engine) };
}

#[test]
fn fragmented_device_logs_keep_decoder_state_on_the_engine() {
    let engine = bota_device_sdk_v1_engine_new();
    let first = BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_DECODE_DEVICE_LOGS)
        .with_bytes(field_id::VALUE, hex("000000626f6f74207061"));
    let decoded = decode(engine, &first);
    assert_eq!(decoded.field_count, 0);

    let second = BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_DECODE_DEVICE_LOGS)
        .with_bytes(field_id::VALUE, hex("01000073730a"));
    let decoded = decode(engine, &second);
    let fields = unsafe { slice::from_raw_parts(decoded.fields, decoded.field_count as usize) };
    let message = fields
        .iter()
        .find(|field| field.field_id == field_id::LOG_MESSAGE)
        .unwrap();
    let bytes = unsafe { slice::from_raw_parts(message.data.data, message.data.len as usize) };
    assert_eq!(bytes, b"boot pass");
    unsafe { bota_device_sdk_v1_engine_free(engine) };
}

#[test]
fn malformed_protocol_input_returns_a_structured_engine_error() {
    let engine = bota_device_sdk_v1_engine_new();
    let input = BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_DECODE_DEVICE_STATUS)
        .with_bytes(field_id::VALUE, vec![1, 2]);
    let mut output = ptr::null_mut();
    let status = unsafe { bota_device_sdk_v1_protocol_decode(engine, &input.view(), &mut output) };
    assert_eq!(status, BotaDeviceSdkStatusV1::OperationFailed);
    assert!(output.is_null());
    unsafe { bota_device_sdk_v1_engine_free(engine) };
}

struct ProtocolOutput {
    owner: *mut BotaDeviceSdkPacketV1,
    view: BotaDeviceSdkPacketViewV1,
}

impl ProtocolOutput {
    fn data(&self, id: u32) -> Vec<u8> {
        assert!(self.field_count > 0);
        // The view borrows this output's owned packet until Drop. Only copy
        // nonempty binary or text payloads inside that lifetime.
        let fields = unsafe { slice::from_raw_parts(self.fields, self.field_count as usize) };
        let data = &fields
            .iter()
            .find(|field| field.field_id == id)
            .unwrap()
            .data;
        assert!(data.len > 0 && !data.data.is_null());
        unsafe { slice::from_raw_parts(data.data, data.len as usize) }.to_vec()
    }
}

impl Drop for ProtocolOutput {
    fn drop(&mut self) {
        unsafe { bota_device_sdk_v1_packet_free(self.owner) };
    }
}

impl std::ops::Deref for ProtocolOutput {
    type Target = BotaDeviceSdkPacketViewV1;

    fn deref(&self) -> &Self::Target {
        &self.view
    }
}

fn decode(
    engine: *mut bota_device_sdk_ffi::BotaDeviceSdkEngineV1,
    input: &BotaDeviceSdkPacketV1,
) -> ProtocolOutput {
    call(engine, input, bota_device_sdk_v1_protocol_decode)
}

fn encode(
    engine: *mut bota_device_sdk_ffi::BotaDeviceSdkEngineV1,
    input: &BotaDeviceSdkPacketV1,
) -> ProtocolOutput {
    call(engine, input, bota_device_sdk_v1_protocol_encode)
}

fn call(
    engine: *mut bota_device_sdk_ffi::BotaDeviceSdkEngineV1,
    input: &BotaDeviceSdkPacketV1,
    operation: unsafe extern "C" fn(
        *mut bota_device_sdk_ffi::BotaDeviceSdkEngineV1,
        *const BotaDeviceSdkPacketViewV1,
        *mut *mut BotaDeviceSdkPacketV1,
    ) -> BotaDeviceSdkStatusV1,
) -> ProtocolOutput {
    let mut owner = ptr::null_mut();
    let status = unsafe { operation(engine, &input.view(), &mut owner) };
    assert_eq!(status, BotaDeviceSdkStatusV1::Ok);
    let mut view = BotaDeviceSdkPacketViewV1::default();
    assert_eq!(
        unsafe { bota_device_sdk_v1_packet_view(owner, &mut view) },
        BotaDeviceSdkStatusV1::Ok
    );
    ProtocolOutput { owner, view }
}

fn hex(value: &str) -> Vec<u8> {
    let (pairs, remainder) = value.as_bytes().as_chunks::<2>();
    assert!(remainder.is_empty());
    pairs
        .iter()
        .map(|pair| {
            let text = std::str::from_utf8(pair).unwrap();
            u8::from_str_radix(text, 16).unwrap()
        })
        .collect()
}

#[test]
fn link_security_and_country_are_checked_before_the_native_write() {
    let engine = bota_device_sdk_v1_engine_new();
    let validated = encode(
        engine,
        &BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_VALIDATE_LINK_SECURITY)
            .with_bytes(field_id::VALUE, vec![1, 1, 16, 0]),
    );
    assert_eq!(validated.field_count, 0);
    let vector: serde_json::Value = serde_json::from_str(include_str!(
        "../../../protocol/vectors/country-config-v1.json"
    ))
    .unwrap();
    let document = hex(vector["documentHex"].as_str().unwrap());
    let country = |revision: &str, firmware: &str, capacity| {
        BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_PREPARE_COUNTRY)
            .with_bytes(field_id::PAYLOAD, document.clone())
            .with_text(field_id::COUNTRY_ALPHA2, "CN")
            .with_text(field_id::COUNTRY_REVISION, revision)
            .with_u64(field_id::BINDING_GENERATION, 7)
            .with_text(field_id::FIRMWARE_VERSION, firmware)
            .with_text(field_id::EXPECTED_FIRMWARE_VERSION, "1.2.3")
            .with_u64(field_id::CAPACITY, capacity)
    };
    let _legacy = encode(engine, &country("3", "1.2.3", 64));
    let output = encode(
        engine,
        &country("3", "1.2.3", 64).with_text(field_id::COUNTRY_DEVICE_ID, "dev_synthetic"),
    );
    // The returned packet owns both fields through the assertions below.
    let fields = unsafe { slice::from_raw_parts(output.fields, output.field_count as usize) };
    assert!(
        fields
            .iter()
            .any(|f| f.field_id == field_id::BLOB_KIND && f.unsigned_value == 8)
    );
    let value = fields
        .iter()
        .find(|f| f.field_id == field_id::VALUE)
        .unwrap();
    assert_eq!(
        unsafe { slice::from_raw_parts(value.data.data, value.data.len as usize) },
        document
    );
    let oversize = "f".repeat(1025);
    for input in [
        BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_PREPARE_COUNTRY)
            .with_bytes(field_id::PAYLOAD, document.clone())
            .with_text(field_id::COUNTRY_ALPHA2, "CN")
            .with_text(field_id::COUNTRY_REVISION, "3")
            .with_u64(field_id::BINDING_GENERATION, 7)
            .with_text(field_id::FIRMWARE_VERSION, &oversize)
            .with_text(field_id::EXPECTED_FIRMWARE_VERSION, &oversize)
            .with_u64(field_id::CAPACITY, 64),
        country("3", "1.2.3", 64).with_text(field_id::COUNTRY_DEVICE_ID, "dev_other"),
        country("03", "1.2.3", 64),
        country("3", "old", 64),
        country("3", "1.2.3", 63),
        BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_VALIDATE_LINK_SECURITY)
            .with_bytes(field_id::VALUE, vec![1, 0, 16, 0]),
    ] {
        let mut owner = ptr::null_mut();
        let status =
            unsafe { bota_device_sdk_v1_protocol_encode(engine, &input.view(), &mut owner) };
        assert_eq!(status, BotaDeviceSdkStatusV1::OperationFailed);
        assert!(owner.is_null());
    }
    unsafe { bota_device_sdk_v1_engine_free(engine) };
}

#[test]
fn secure_wifi_owns_one_operation_and_never_accepts_an_ordinary_status_as_a_receipt() {
    with_engine(|engine, rejected| {
        let request = |version: u8,
                       nonce: u8,
                       id: &str,
                       action: &str,
                       ssid: &str,
                       password: &str,
                       saved: bool| {
            // Synthetic framing only. The device validates the encrypted grant.
            let mut grant = vec![0; if version == 3 { 541 } else { 509 }];
            grant[..8].copy_from_slice(if version == 3 {
                b"BOTAWFP3"
            } else {
                b"BOTAWFP2"
            });
            grant[8..16].copy_from_slice(&[0, 16, 0, 1, 0, 3, 0, 1]);
            grant[15] = match action {
                "disconnect" => 2,
                "forget" => 3,
                "list_saved" => 4,
                _ => 1,
            };
            grant[52] = 4;
            BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_BEGIN_SECURE_WIFI)
                .with_bytes(field_id::GRANT, grant)
                .with_bytes(field_id::KEY, vec![7; 32])
                .with_text(field_id::WIFI_REQUEST_ID, id)
                .with_u64(field_id::SUPPORTED_VERSION, version.into())
                .with_text(field_id::COMMAND, action)
                .with_bytes(field_id::NONCE, vec![nonce; 16])
                .with_text(field_id::WIFI_GRANT_NONCE, "09".repeat(16))
                .with_text(field_id::SERIAL_NUMBER, "synthetic")
                .with_text(field_id::WIFI_GRANT_SERIAL, "synthetic")
                .with_u64(field_id::BINDING_GENERATION, 7)
                .with_text(field_id::WIFI_SSID, ssid)
                .with_text(field_id::WIFI_PASSWORD, password)
                .with_bool(field_id::WIFI_USE_SAVED, saved)
                .with_u64(field_id::CAPACITY, 182)
        };
        let begin = |version, nonce, id: &str| {
            request(
                version,
                nonce,
                id,
                "set",
                "test-ssid",
                "test-password",
                false,
            )
        };
        let finish = |handle, data| {
            BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_FINISH_SECURE_WIFI)
                .with_u64(field_id::WIFI_HANDLE, handle)
                .with_bytes(field_id::VALUE, data)
        };
        let cancel = |handle| {
            BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_CANCEL_SECURE_WIFI)
                .with_u64(field_id::WIFI_HANDLE, handle)
        };
        rejected(begin(3, 8, "41"));
        rejected(begin(2, 9, "041"));
        rejected(begin(1, 9, "41"));
        rejected(
            BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_VALIDATE_WIFI_CAPABILITY)
                .with_bytes(field_id::VALUE, vec![1]),
        );
        for (version, handle, len, chunk_count) in [(2, 1, 253, 3), (3, 2, 29, 4)] {
            let capability =
                BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_VALIDATE_WIFI_CAPABILITY)
                    .with_bytes(
                        field_id::VALUE,
                        vec![0xb2, version, 7, 0, len, version - 1, 126, 0],
                    );
            let selected = encode(engine, &capability);
            assert_eq!(selected.field_count, 1);
            assert_eq!(
                unsafe { (*selected.fields).unsigned_value },
                u64::from(version)
            );
            let request_id = if version == 2 { "41" } else { "42" };
            let output = encode(engine, &begin(version, 9, request_id));
            let fields =
                unsafe { slice::from_raw_parts(output.fields, output.field_count as usize) };
            assert!(
                fields
                    .iter()
                    .any(|f| f.field_id == field_id::WIFI_HANDLE && f.unsigned_value == handle)
            );
            assert_eq!(
                fields
                    .iter()
                    .filter(|f| f.field_id == field_id::CHUNK)
                    .count(),
                chunk_count
            );
            assert_eq!(fields.len(), chunk_count + 2);
            let sealed = fields
                .iter()
                .find(|f| f.field_id == field_id::PAYLOAD)
                .unwrap();
            let payload =
                unsafe { slice::from_raw_parts(sealed.data.data, sealed.data.len as usize) };
            assert!(!payload.windows(5).any(|v| v == b"test-"));
            rejected(begin(version, 9, "42"));
            rejected(finish(handle + 1, vec![0xb2; 29]));
            encode(engine, &cancel(handle - 1));
            assert_eq!(encode(engine, &finish(handle, vec![2])).field_count, 0);
            if version == 2 {
                rejected(finish(handle, vec![0xb2; 29]));
            } else {
                encode(engine, &cancel(handle));
            }
            rejected(finish(handle, vec![2]));
            encode(engine, &cancel(handle));
            rejected(begin(version, 9, request_id));
        }
        rejected(request(3, 9, "43", "disconnect", "unexpected", "", false));
        rejected(request(3, 9, "44", "set", "saved", "password", true));
        for (id, action, ssid, saved, handle) in [
            ("45", "disconnect", "", false, 3),
            ("46", "set", "open", false, 4),
            ("47", "set", "saved", true, 5),
        ] {
            let output = encode(engine, &request(3, 9, id, action, ssid, "", saved));
            assert_eq!(output.field_count, 6);
            encode(engine, &cancel(handle));
        }
        let probe = BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_SAVED_WIFI_CAPABILITIES);
        assert_eq!(encode(engine, &probe).field_count, 1);
        assert_eq!(
            encode(
                engine,
                &probe
                    .with_bytes(field_id::VALUE, vec![4, 1, 3])
                    .with_u64(field_id::CAPACITY, 182)
            )
            .field_count,
            3
        );
        let list = request(3, 9, "48", "list_saved", "", "", false);
        assert_eq!(encode(engine, &list).field_count, 6);
        encode(engine, &cancel(6));
        rejected(request(3, 9, "49", "forget", "test", "", false));
        let forget = request(3, 9, "50", "forget", "test", "", false)
            .with_text(field_id::WIFI_SNAPSHOT_ID, "5")
            .with_u64(field_id::WIFI_REFERENCE, 1);
        assert_eq!(encode(engine, &forget).field_count, 6);
        encode(engine, &cancel(7));
    });
}

#[test]
fn protected_recording_fields_have_exact_commands_and_bounds() {
    with_engine(|engine, rejected| {
        let packet = |command, bytes| {
            BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_RECORDING_ACCESS)
                .with_u64(field_id::COMMAND, command)
                .with_bytes(field_id::VALUE, bytes)
        };
        assert_eq!(encode(engine, &packet(0, vec![1; 17])).field_count, 1);
        assert_eq!(encode(engine, &packet(2, vec![1; 64])).field_count, 1);
        assert_eq!(encode(engine, &packet(3, vec![0; 4])).field_count, 1);
        rejected(packet(1, vec![0; 658]));
        rejected(packet(0, vec![0; 17]));
        rejected(packet(2, vec![1; 17]));
        rejected(packet(4, vec![0; 4]));
        rejected(packet(0, vec![1; 17]).with_u64(field_id::COMMAND, 0));
        rejected(packet(0, vec![1; 17]).with_u64(field_id::CAPACITY, 1));
    });
}

#[test]
fn activity_snapshots_and_control_notifications_are_distinct() {
    with_engine(|engine, rejected| {
        let activity = || BotaDeviceSdkPacketV1::new(packet_kind::PROTOCOL_RECORDING_ACTIVITY);
        assert_eq!(encode(engine, &activity()).field_count, 1);
        let snapshot = |size| {
            activity()
                .with_bytes(field_id::VALUE, vec![0; size])
                .with_bytes(field_id::RECORDING_CAPABILITIES, vec![1, 1])
                .with_u64(field_id::CAPACITY, 182)
        };
        assert_eq!(encode(engine, &snapshot(23)).field_count, 3);
        assert_eq!(encode(engine, &snapshot(18)).field_count, 1);
        for (action, active) in [(1, 1), (2, 0)] {
            let receipt = |v| {
                activity()
                    .with_u64(field_id::COMMAND, action)
                    .with_bytes(field_id::VALUE, v)
            };
            assert_eq!(
                encode(engine, &receipt(vec![1 - active, 0, 0, 0, 0, 0])).field_count,
                0
            );
            assert_eq!(
                encode(engine, &receipt(vec![active, 1, 0, 0, 0, 0])).field_count,
                0
            );
            assert_eq!(
                encode(engine, &receipt(vec![active, 0, 0, 0, 0, 0])).field_count,
                1
            );
            assert_eq!(
                encode(engine, &receipt(vec![1 - active, 0, 0, 0, 0, 4])).field_count,
                2
            );
        }
        for action in [3, 4] {
            let command = || activity().with_u64(field_id::COMMAND, action);
            assert_eq!(
                encode(
                    engine,
                    &BotaDeviceSdkPacketV1::new(
                        packet_kind::PROTOCOL_ENCODE_RECORDING_CONTROL_COMMAND
                    )
                    .with_u64(field_id::COMMAND, action)
                )
                .field_count,
                1
            );
            assert_eq!(
                encode(engine, &command().with_bytes(field_id::VALUE, vec![0; 23])).field_count,
                0
            );
            assert_eq!(
                encode(
                    engine,
                    &command().with_bytes(field_id::VALUE, vec![1, 0, 0, 0, 0, 0])
                )
                .field_count,
                1
            );
            rejected(command().with_bytes(field_id::VALUE, vec![0; 6]));
        }
        rejected(
            activity()
                .with_bytes(field_id::GRANT, vec![0; 171])
                .with_u64(field_id::CAPACITY, 170),
        );
        rejected(
            activity()
                .with_u64(field_id::COMMAND, 6)
                .with_bytes(field_id::GRANT, vec![0; 207])
                .with_u64(field_id::CAPACITY, 207),
        );
    });
}

fn with_engine(
    test: impl FnOnce(*mut bota_device_sdk_ffi::BotaDeviceSdkEngineV1, &dyn Fn(BotaDeviceSdkPacketV1)),
) {
    let engine = bota_device_sdk_v1_engine_new();
    let rejected = |packet: BotaDeviceSdkPacketV1| {
        let mut owner = ptr::null_mut();
        assert_eq!(
            unsafe { bota_device_sdk_v1_protocol_encode(engine, &packet.view(), &mut owner) },
            BotaDeviceSdkStatusV1::OperationFailed
        );
        assert!(owner.is_null());
    };
    test(engine, &rejected);
    unsafe { bota_device_sdk_v1_engine_free(engine) };
}

#[path = "protocol/local_wifi.rs"]
mod local_wifi;
