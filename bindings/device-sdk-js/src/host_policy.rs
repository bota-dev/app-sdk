//! Foreground policy decisions for the generated JS facade.
use crate::{
    codecs::{input, public_output},
    engine::invalid,
};
use bota_device_sdk_core::error::DeviceSdkError;
use serde::Deserialize;
use serde_json::{Value, json};

pub(crate) const BLE_MTU_OBSERVATION_ATTEMPTS: u32 = 10;
pub(crate) const BLE_MTU_OBSERVATION_DELAY_MS: u32 = 200;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reconnect {
    max_attempts: Option<u32>,
    delay_ms: Option<u32>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Retry {
    policy: Reconnect,
    attempt: u32,
    retryable: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BoundRetry {
    attempt: u32,
    code: String,
    retryable: bool,
    platform: String,
}
// The host supplies structured manufacturer fields from the current scan.
// This can shorten observation only. The connection reducer still selects
// probes, reads the full GATT serial and owns the decision to persist identity.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ForegroundProbe {
    serial: String,
    model: String,
    suffix: String,
    name: String,
    stored_name: Option<String>,
    address: String,
    stored_address: Option<String>,
}

fn foreground_probe_delay(probe: ForegroundProbe) -> Option<u32> {
    let model = match probe.model.as_str() {
        "bota_note" => "Bota Note",
        "bota_pin" => "Bota Pin",
        "bota_pin_pro" => "Bota Pin Pro",
        "bota_pin_4g" => "Bota Pin 4G",
        _ => return None,
    };
    let suffix = &probe.suffix;
    if suffix.len() != 4
        || !suffix.bytes().all(|b| b.is_ascii_alphanumeric())
        || !probe.serial.ends_with(suffix)
        || probe.name != format!("{model} {suffix}")
        || probe
            .stored_name
            .is_some_and(|n| n != model && n != probe.name)
        || probe.address.len() != 17
        || !probe
            .address
            .split(':')
            .all(|part| part.len() == 2 && part.bytes().all(|b| b.is_ascii_hexdigit()))
        || matches!(
            probe.address.as_str(),
            "00:00:00:00:00:00" | "FF:FF:FF:FF:FF:FF"
        )
        || probe
            .stored_address
            .is_some_and(|addr| !addr.eq_ignore_ascii_case(&probe.address))
    {
        return None;
    }
    Some(400)
}

#[derive(Deserialize)]
struct Failure {
    error: DeviceSdkError,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConnectionAdoption {}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BluetoothState {
    state: String,
}
fn policy(value: Reconnect) -> Result<(u32, u32), DeviceSdkError> {
    let attempts = value.max_attempts.unwrap_or(1);
    let delay = value.delay_ms.unwrap_or(3000);
    if !(1..=10).contains(&attempts) || delay > 60_000 {
        return Err(invalid("invalid foreground reconnect policy"));
    }
    Ok((attempts, delay))
}
pub(crate) fn supports(name: &str) -> bool {
    matches!(
        name,
        "normalizeForegroundReconnect"
            | "planForegroundReconnect"
            | "planBoundReconnect"
            | "planForegroundProbe"
            | "normalizeWorkflowError"
            | "planConnectionAdoption"
            | "normalizeBluetoothState"
    )
}
#[inline(never)]
pub(crate) fn call(name: &str, value: Value) -> Result<Vec<u8>, DeviceSdkError> {
    match name {
        "planForegroundProbe" => public_output(json!({
            "observationMs": foreground_probe_delay(input(value)?)
        })),
        "planBoundReconnect" => {
            let request: BoundRetry = input(value)?;
            if request.attempt == 0 || !matches!(request.platform.as_str(), "ios" | "android") {
                return Err(invalid("invalid bound reconnect request"));
            }
            let retry = request.retryable
                && matches!(
                    request.code.as_str(),
                    "connection_failed"
                        | "timeout"
                        | "not_connected"
                        | "status_subscription_failed"
                        | "operation_in_progress"
                );
            let delay = match (request.platform.as_str(), request.attempt) {
                ("ios", 1) => 0,
                ("ios", attempt) => (2000u32 << (attempt - 2).min(2)).min(8000),
                (_, attempt) => (2000u32 << (attempt - 1).min(4)).min(30000),
            };
            public_output(json!({"retryMs": retry.then_some(delay)}))
        }
        "normalizeBluetoothState" => {
            let request: BluetoothState = input(value)?;
            let state = match request.state.as_str() {
                "Resetting" | "resetting" => "resetting",
                "Unsupported" | "unsupported" => "unsupported",
                "Unauthorized" | "unauthorized" => "unauthorized",
                "PoweredOff" | "poweredOff" => "poweredOff",
                "PoweredOn" | "poweredOn" => "poweredOn",
                _ => "unknown",
            };
            public_output(json!(state))
        }
        "planConnectionAdoption" => {
            let _: ConnectionAdoption = input(value)?;
            public_output(json!({"initializeTimeSync":true,"continueOnTimeSyncFailure":true}))
        }
        "normalizeWorkflowError" => {
            let request: Failure = input(value)?;
            public_output(
                json!({"code":request.error.code.as_str(),"operation":request.error.operation.as_str(),
                "retryable":request.error.retryable,"protocolStatus":request.error.protocol_status,
                "reason":request.error.detail.as_deref().filter(|detail| matches!(*detail,
                    "receive_buffer_overflow" | "sequence_gap" | "encrypted_chunk_too_short" |
                    "checksum_mismatch" | "encrypted_header_missing"))}),
            )
        }
        "normalizeForegroundReconnect" => {
            let (max_attempts, delay_ms) = policy(input(value)?)?;
            public_output(json!({"maxAttempts":max_attempts,"delayMs":delay_ms}))
        }
        "planForegroundReconnect" => {
            let request: Retry = input(value)?;
            let (max_attempts, delay_ms) = policy(request.policy)?;
            if request.attempt == 0 {
                return Err(invalid("invalid reconnect attempt"));
            }
            public_output(
                json!({"retryMs": if request.retryable && request.attempt < max_attempts { Some(delay_ms) } else { None }}),
            )
        }
        _ => Err(invalid("unknown foreground policy")),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn run(name: &str, value: Value) -> Value {
        serde_json::from_slice(&call(name, value).unwrap()).unwrap()
    }
    #[test]
    fn foreground_probe_requires_matching_manufacturer_and_binding_evidence() {
        let probe = json!({"serial":"C8SU2XXWHI", "model":"bota_note", "suffix":"XWHI",
            "name":"Bota Note XWHI", "storedName":"Bota Note", "address":"12:34:56:78:9A:BC"});
        assert_eq!(
            run("planForegroundProbe", probe.clone())["observationMs"],
            400
        );
        for (field, value) in [
            ("serial", "C8SU2XXWHA"),
            ("model", "bota_pin"),
            ("model", "unknown"),
            ("suffix", "HI"),
            ("name", "Bota Note"),
            ("storedName", "Bota Pin XWHI"),
            ("address", "00:00:00:00:00:00"),
            ("address", "partial"),
            ("storedAddress", "00:11:22:33:44:55"),
        ] {
            let mut invalid = probe.clone();
            invalid[field] = json!(value);
            assert!(
                run("planForegroundProbe", invalid)["observationMs"].is_null(),
                "{field}"
            );
        }
    }

    #[test]
    fn bound_retry_keeps_only_transient_failures_and_caps_the_delay() {
        let plan = |code, retryable, platform, attempt| {
            run(
                "planBoundReconnect",
                json!({"code":code,"retryable":retryable,"platform":platform,"attempt":attempt}),
            )
        };
        assert_eq!(
            plan("connection_failed", true, "ios", 1),
            json!({"retryMs":0})
        );
        assert_eq!(plan("timeout", true, "android", 1), json!({"retryMs":2000}));
        assert_eq!(
            plan("status_subscription_failed", true, "android", 100),
            json!({"retryMs":30000})
        );
        assert_eq!(
            plan("identity_mismatch", true, "ios", 2),
            json!({"retryMs":null})
        );
        assert_eq!(
            plan("connection_failed", false, "android", 2),
            json!({"retryMs":null})
        );
    }
    #[test]
    fn defaults_and_terminal_failures() {
        assert_eq!(
            run("normalizeForegroundReconnect", json!({})),
            json!({"maxAttempts":1,"delayMs":3000})
        );
        for (attempt, retryable, expected) in [
            (1, true, json!(400)),
            (2, true, Value::Null),
            (1, false, Value::Null),
        ] {
            assert_eq!(
                run(
                    "planForegroundReconnect",
                    json!({"policy":{"maxAttempts":2,"delayMs":400},"attempt":attempt,"retryable":retryable})
                )["retryMs"],
                expected
            );
        }
    }
    #[test]
    fn malformed_policy_is_rejected() {
        for value in [
            json!({"maxAttempts":0}),
            json!({"maxAttempts":11}),
            json!({"delayMs":60001}),
            json!({"delayMs":0.5}),
            json!({"maxAttempts":"2"}),
        ] {
            assert!(call("normalizeForegroundReconnect", value).is_err());
        }
    }
    #[test]
    fn connection_adoption_initializes_rtc_without_rejecting_legacy_firmware() {
        assert_eq!(
            run("planConnectionAdoption", json!({})),
            json!({"initializeTimeSync":true,"continueOnTimeSyncFailure":true})
        );
        assert!(call("planConnectionAdoption", json!({"skipTimeSync":true})).is_err());
    }
    #[test]
    fn bluetooth_readiness_uses_os_state_instead_of_driver_capability() {
        for (state, expected) in [
            ("Unknown", "unknown"),
            ("Resetting", "resetting"),
            ("Unsupported", "unsupported"),
            ("Unauthorized", "unauthorized"),
            ("PoweredOff", "poweredOff"),
            ("PoweredOn", "poweredOn"),
            ("future_os_state", "unknown"),
        ] {
            assert_eq!(
                run("normalizeBluetoothState", json!({"state":state})),
                json!(expected)
            );
        }
        assert!(call("normalizeBluetoothState", json!({"state":1})).is_err());
    }
    #[test]
    fn notification_errors_use_the_canonical_machine_names() {
        assert_eq!(
            run(
                "normalizeWorkflowError",
                json!({"error":{"code":"NotConnected","operation":"UpdateFirmware",
            "retryable":true,"protocol_status":7,"detail":null}})
            ),
            json!({"code":"not_connected","operation":"update_firmware","retryable":true,"protocolStatus":7,"reason":null})
        );
    }
    #[test]
    fn workflow_failure_diagnostics_never_export_arbitrary_detail() {
        for (detail, expected) in [
            ("sequence_gap", Some("sequence_gap")),
            ("receive_buffer_overflow", Some("receive_buffer_overflow")),
            ("https://private.invalid/?token=secret", None),
        ] {
            let value = run(
                "normalizeWorkflowError",
                json!({"error":{
                "code":"IntegrityFailed","operation":"TransferRecording","retryable":true,
                "protocol_status":null,"detail":detail}}),
            );
            assert_eq!(value["reason"], json!(expected));
        }
    }
}
