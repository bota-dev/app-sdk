use crate::{
    codecs::{input, output, public_output},
    dto,
    engine::invalid,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use bota_device_sdk_core::{error::DeviceSdkError, generated::protocol as p, protocol::*};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Default)]
pub(crate) struct WifiProvisioningCodecs {
    next: u32,
    sessions: BTreeMap<u32, WifiProvisioning>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Grant {
    format: String,
    grant_blob: String,
    key_base64: String,
    request_id: String,
    auth_nonce: String,
    action: String,
    serial_number: String,
    binding_generation: u64,
    expires_at: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
enum Request {
    SavedProbe,
    SavedCapability {
        bytes: Vec<u8>,
        capacity: usize,
    },
    Capability {
        bytes: Vec<u8>,
    },
    Create {
        grant: Box<Grant>,
        ssid: String,
        password: String,
        #[serde(default, rename = "useSaved")]
        use_saved: bool,
        #[serde(default)]
        target: Option<SavedWifiTarget>,
        nonce: String,
        serial: String,
        capacity: usize,
    },
    Result {
        id: u32,
        bytes: Vec<u8>,
    },
    Free {
        id: u32,
    },
}
fn decode(value: &str) -> Result<Vec<u8>, DeviceSdkError> {
    let bytes = STANDARD
        .decode(value)
        .map_err(|_| invalid("invalid secure WiFi grant"))?;
    if STANDARD.encode(&bytes) != value {
        return Err(invalid("invalid secure WiFi grant"));
    }
    Ok(bytes)
}
impl WifiProvisioningCodecs {
    pub(crate) fn call(&mut self, value: Value) -> Result<Vec<u8>, DeviceSdkError> {
        match input::<Request>(value)? {
            Request::SavedProbe => public_output(
                json!({"command":saved_wifi_probe(),"timeoutMs":p::WIFI_SAVED_PROBE_TIMEOUT_MS}),
            ),
            Request::SavedCapability { bytes, capacity } => {
                public_output(json!(saved_wifi_capabilities(&bytes, capacity)))
            }
            Request::Capability { bytes } => {
                output(&validate_wifi_provisioning_capability(&bytes)?)
            }
            Request::Create {
                grant,
                ssid,
                password,
                use_saved,
                target,
                nonce,
                serial,
                capacity,
            } => {
                if self.sessions.len() >= 16
                    || !["bota-wifi-config-v2", "bota-wifi-config-v3"]
                        .contains(&grant.format.as_str())
                    || grant.serial_number != serial
                    || grant.binding_generation == 0
                    || grant.expires_at.is_empty()
                    || grant.auth_nonce != nonce
                    || nonce.len() != 32
                    || nonce
                        .bytes()
                        .any(|b| !b.is_ascii_hexdigit() || b.is_ascii_uppercase())
                    || nonce.bytes().all(|b| b == b'0')
                {
                    return Err(invalid("invalid secure WiFi authority"));
                }
                let action = match grant.action.as_str() {
                    "set" => p::WIFI_ACTION_SET,
                    "disconnect" => p::WIFI_ACTION_DISCONNECT,
                    "forget" => p::WIFI_ACTION_FORGET,
                    "list_saved" => p::WIFI_ACTION_LIST_SAVED,
                    _ => return Err(invalid("invalid secure WiFi action")),
                };
                let request = grant
                    .request_id
                    .parse::<u64>()
                    .map_err(|_| invalid("invalid secure WiFi request"))?;
                if request.to_string() != grant.request_id {
                    return Err(invalid("invalid secure WiFi request"));
                }
                let envelope = decode(&grant.grant_blob)?;
                if grant.format
                    != format!(
                        "bota-wifi-config-v{}",
                        wifi_provisioning_version(&envelope)?
                    )
                {
                    return Err(invalid("WiFi grant protocol version mismatch"));
                }
                let mut key = decode(&grant.key_base64)?;
                let key_array = key
                    .as_slice()
                    .try_into()
                    .map_err(|_| invalid("invalid secure WiFi key"));
                key.fill(0);
                let mut session = WifiProvisioning::new(key_array?, &envelope, request, action)?;
                let credentials =
                    if matches!(action, p::WIFI_ACTION_FORGET | p::WIFI_ACTION_LIST_SAVED) {
                        if use_saved || !ssid.is_empty() || !password.is_empty() {
                            return Err(invalid("unexpected WiFi credentials"));
                        }
                        session.seal_management(target.as_ref())?
                    } else if target.is_some() {
                        return Err(invalid("unexpected WiFi target"));
                    } else if use_saved {
                        if !password.is_empty() {
                            return Err(invalid("saved WiFi reconnect accepts only an SSID"));
                        }
                        session.seal_saved_network(&ssid)?
                    } else {
                        session.seal_credentials(&ssid, &password)?
                    };
                if credentials.len() > capacity {
                    return Err(invalid("WiFi configuration requires a larger ATT MTU"));
                }
                let chunks = wifi_provisioning_grant_chunks(&envelope, capacity)?;
                self.next = self
                    .next
                    .checked_add(1)
                    .ok_or_else(|| invalid("WiFi handle exhausted"))?;
                let result = public_output(
                    json!({"id":self.next,"credentials":credentials,"chunks":chunks}),
                )?;
                self.sessions.insert(self.next, session);
                Ok(result)
            }
            Request::Result { id, bytes } => {
                let mut session = self
                    .sessions
                    .remove(&id)
                    .ok_or_else(|| invalid("WiFi session is unavailable"))?;
                match session.accept_result(&bytes)? {
                    None => {
                        self.sessions.insert(id, session);
                        output(&())
                    }
                    Some(WifiProvisioningReply::Saved(list)) => {
                        public_output(json!({"success":true,"list":list}))
                    }
                    Some(WifiProvisioningReply::Status(code)) => {
                        let error = match code {
                            p::WIFI_SAVED_STALE => "stale_profile",
                            p::WIFI_SAVED_NOT_ALLOWED => "not_allowed",
                            p::WIFI_SAVED_BUSY => "busy",
                            _ => return output(&dto::decode_wifi_config_result_dto(&[code])?),
                        };
                        output(&json!({"success":false,"error":error}))
                    }
                }
            }
            Request::Free { id } => {
                self.sessions.remove(&id);
                output(&())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bridge_executes_secure_vector_and_retires_handles() {
        for source in [
            include_str!("../../../protocol/wifi-config-v2.vector.json"),
            include_str!("../../../protocol/wifi-config-v3.vector.json"),
        ] {
            let v: Value = serde_json::from_str(source).unwrap();
            let r = &v["response"];
            let grant = json!({"format":r["format"],"grantBlob":r["envelope_base64"],"keyBase64":r["key_base64"],
            "requestId":r["request_id"],"authNonce":r["auth_nonce"],"action":r["action"],"serialNumber":r["serial_number"],
            "bindingGeneration":r["binding_generation"],"expiresAt":r["expires_at"]});
            let mut state = WifiProvisioningCodecs::default();
            let created:Value=serde_json::from_slice(&state.call(json!({"Create":{"grant":grant,"ssid":"Audit-Network",
            "password":"Audit-Only-123","nonce":r["auth_nonce"],"serial":"TEST000001","capacity":182}})).unwrap()).unwrap();
            assert_eq!(
                created["chunks"].as_array().unwrap().len(),
                if r["format"] == "bota-wifi-config-v3" {
                    4
                } else {
                    3
                }
            );
            let expected = v["credentialHex"].as_str().unwrap();
            let bytes: Vec<u8> = serde_json::from_value(created["credentials"].clone()).unwrap();
            assert_eq!(
                bytes.iter().map(|v| format!("{v:02x}")).collect::<String>(),
                expected
            );
            let raw = v["successHex"].as_str().unwrap();
            let wire: Vec<u8> = (0..raw.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&raw[i..i + 2], 16).unwrap())
                .collect();
            let result = json!({"Result":{"id":created["id"],"bytes":wire}});
            let result_json: Value =
                serde_json::from_slice(&state.call(result.clone()).unwrap()).unwrap();
            assert_eq!(result_json["success"], true);
            assert!(state.call(result).is_err());
        }
    }
}

#[cfg(test)]
mod management_tests {
    use super::*;

    #[test]
    fn numeric_fields_survive_the_public_bridge() {
        let mut state = WifiProvisioningCodecs::default();
        let probe: Value =
            serde_json::from_slice(&state.call(json!("SavedProbe")).unwrap()).unwrap();
        assert_eq!(probe, json!({"command":[2,1],"timeoutMs":1500}));
        let caps: Value = serde_json::from_slice(
            &state
                .call(json!({"SavedCapability":{"bytes":[4,1,3],"capacity":182}}))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            caps,
            json!({"list":true,"forget":true,"maxForgetSsidBytes":32})
        );
    }

    #[test]
    fn signed_management_vectors_round_trip_without_losing_snapshot_precision() {
        let data: Value =
            serde_json::from_str(include_str!("../../../protocol/wifi-saved.vector.json")).unwrap();
        for version in ["2", "3"] {
            let mut state = WifiProvisioningCodecs::default();
            for case in data["versions"][version]["cases"].as_array().unwrap() {
                let r = &case["response"];
                let grant = json!({"format":r["format"],"grantBlob":r["envelope_base64"],"keyBase64":r["key_base64"],
                    "requestId":r["request_id"],"authNonce":r["auth_nonce"],"action":r["action"],"serialNumber":r["serial_number"],
                    "bindingGeneration":r["binding_generation"],"expiresAt":r["expires_at"]});
                let mut request = json!({"grant":grant,"ssid":"","password":"","nonce":r["auth_nonce"],"serial":r["serial_number"],"capacity":182});
                if r["action"] == "forget" {
                    request["target"] =
                        json!({"snapshotId":"578437695752307201","ref":2,"ssid":"Office"});
                }
                let created: Value =
                    serde_json::from_slice(&state.call(json!({"Create":request})).unwrap())
                        .unwrap();
                let decode_hex = |s: &str| -> Vec<u8> {
                    (0..s.len())
                        .step_by(2)
                        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
                        .collect()
                };
                assert_eq!(
                    created["credentials"],
                    json!(decode_hex(case["credentialHex"].as_str().unwrap()))
                );
                let reply = json!({"Result":{"id":created["id"],"bytes":decode_hex(case["resultHex"].as_str().unwrap())}});
                let result: Value =
                    serde_json::from_slice(&state.call(reply.clone()).unwrap()).unwrap();
                assert_eq!(result["success"], true);
                if r["action"] == "list_saved" {
                    assert_eq!(result["list"]["networks"][0]["ref"], 1);
                    assert!(result["list"]["snapshotId"].is_string());
                }
                assert!(state.call(reply).is_err());
            }
        }
    }
}
