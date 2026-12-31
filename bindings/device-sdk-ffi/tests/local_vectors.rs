//! Replay the independently generated RC1 ATT values through the public native
//! Rust transport. The test peripheral has no protocol or crypto implementation.
#![cfg(feature = "local-mode")]

use bota_device_sdk_core::{
    error::{DeviceSdkError, ErrorCode},
    protocol::local_mode::{
        Commands, DEVICE_IDENTITY_SIGNING_OID, FactoryPolicy, Field, Gatt, InstallationStore,
        Intent, LocalTransport, SecureSlots,
    },
};
use serde_json::Value;
use std::collections::VecDeque;
use zeroize::Zeroizing;

#[path = "local_vectors/retirement.rs"]
mod retirement;

const VECTORS: &str = include_str!("../../../protocol/vectors/local-mode-v1/vectors.json");
const SIGNED: &str = include_str!("../../../protocol/vectors/local-mode-v1/signed-fixture.json");
const PROFILE: &str = include_str!("../../../protocol/manifest/local-mode-v1-interop.json");

fn bytes(v: &Value) -> Vec<u8> {
    let s = v.as_str().unwrap();
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

fn commands() -> Commands {
    let manifest: Value = serde_json::from_str(PROFILE).unwrap();
    let id = |key: &str| u8::try_from(manifest["commands"][key].as_u64().unwrap()).unwrap();
    Commands {
        factory_cert: id("factory_cert"),
        bind_begin: id("bind_begin"),
        bind_reveal: id("bind_reveal"),
        bind_poll: id("bind_poll"),
        bind_confirm: id("bind_confirm"),
        bind_cancel: id("bind_cancel"),
        auth_begin: id("auth_begin"),
        auth_finish: id("auth_finish"),
        get_state: id("get_state"),
        list: id("list"),
        catalog_event: id("catalog_event"),
    }
}

#[derive(Default)]
struct Slot(Option<Zeroizing<Vec<u8>>>);

impl SecureSlots for &mut Slot {
    fn read(&mut self, _: &str) -> Result<Option<Zeroizing<Vec<u8>>>, DeviceSdkError> {
        Ok(self.0.clone())
    }
    fn compare_exchange(
        &mut self,
        _: &str,
        old: Option<&[u8]>,
        new: &[u8],
    ) -> Result<bool, DeviceSdkError> {
        if self.0.as_ref().map(|v| v.as_slice()) != old {
            return Ok(false);
        }
        self.0 = Some(Zeroizing::new(new.to_vec()));
        Ok(true)
    }
}

#[derive(Debug, PartialEq)]
enum Step {
    Write(Vec<u8>),
    Indicate(Vec<u8>),
    Prompt([bool; 4]),
    Wait,
    Random(Vec<u8>),
    LostReply,
}

fn fragments(frame: &Value) -> impl Iterator<Item = Step> {
    frame["fragments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|fragment| match frame["direction"].as_str().unwrap() {
            "c2d" => Step::Write(bytes(fragment)),
            "d2c" => Step::Indicate(bytes(fragment)),
            _ => panic!("unknown direction"),
        })
}

fn steps(v: &Value, reconnect: bool, fault: &Value) -> VecDeque<Step> {
    let mut queue = VecDeque::new();
    let flows: &[&str] = if reconnect {
        &["reconnect"]
    } else {
        &["bind", "firstAuth"]
    };
    for flow in flows {
        for name in v[*flow]["flow"].as_array().unwrap() {
            if fault["replace"] == *name {
                queue.extend(fragments(&fault["frame"]));
                if let Some(after) = fault["after"].as_array() {
                    for step in after {
                        queue.extend(fragments(&v["frames"][step.as_str().unwrap()]));
                    }
                }
                return queue; // No additional traffic after rejection or cancellation.
            }
            queue.extend(fragments(&v["frames"][name.as_str().unwrap()]));
            if name == "proof" {
                queue.push_back(Step::Prompt(
                    serde_json::from_value(v["bind"]["longPresses"].clone()).unwrap(),
                ));
            } else if name == "wait" {
                queue.push_back(Step::Wait);
            }
        }
    }
    assert!(fault.is_null(), "unmatched negative fixture");
    queue
}

struct Replay<'a> {
    v: &'a Value,
    queue: &'a mut VecDeque<Step>,
    reconnect: bool,
    occupied: bool,
    now: u64,
}
impl Gatt for Replay<'_> {
    fn generation(&self) -> u64 {
        1 + u64::from(self.reconnect)
    }
    fn now_ms(&self) -> u64 {
        self.now
    }
    fn check_link(&mut self, g: u64) -> Result<(), DeviceSdkError> {
        assert_eq!(g, self.generation());
        Ok(())
    }
    fn value_limit(&self) -> usize {
        20
    }
    fn read(&mut self, field: Field, _: u64) -> Result<Option<Vec<u8>>, DeviceSdkError> {
        Ok(Some(match field {
            Field::Security => vec![1, 1, 16, 0],
            Field::Serial | Field::VendorSerial => {
                self.v["serial"].as_str().unwrap().as_bytes().to_vec()
            }
            Field::Pairing => vec![if self.occupied { 2 } else { 0 }],
            Field::Discovery => bytes(&self.v[if self.occupied { "occupied" } else { "clean" }]),
        }))
    }
    fn subscribe(&mut self, _: u64) -> Result<(), DeviceSdkError> {
        Ok(())
    }
    fn write(&mut self, value: &[u8], _: u64) -> Result<(), DeviceSdkError> {
        assert_eq!(self.queue.pop_front(), Some(Step::Write(value.to_vec())));
        Ok(())
    }
    fn indicate(&mut self, _: u64) -> Result<Vec<u8>, DeviceSdkError> {
        if self.queue.front() == Some(&Step::LostReply) {
            self.queue.pop_front();
            return Err(DeviceSdkError::new(
                ErrorCode::Timeout,
                bota_device_sdk_core::error::Operation::Connect,
                false,
            ));
        }
        let Some(Step::Indicate(value)) = self.queue.pop_front() else {
            panic!("unexpected indication")
        };
        self.occupied |= value == bytes(&self.v["frames"]["confirmed"]["fragments"][0]);
        Ok(value)
    }
    fn disconnect(&mut self, g: u64) {
        assert_eq!(self.generation(), g);
    }
    fn fill_random(&mut self, b: &mut [u8]) -> Result<(), DeviceSdkError> {
        if let Some(Step::Random(value)) = self.queue.front() {
            b.copy_from_slice(value);
            self.queue.pop_front();
            return Ok(());
        }
        let v = self.v;
        b.copy_from_slice(&match b.len() {
            48 => [
                bytes(&v["bind"]["clientScalar"]),
                bytes(&v["bind"]["clientNonce"]),
            ]
            .concat(),
            16 => bytes(
                &v[if self.reconnect {
                    "reconnect"
                } else {
                    "firstAuth"
                }]["clientNonce"],
            ),
            8 => bytes(&v["catalogSid"]),
            _ => panic!("unexpected entropy request"),
        });
        Ok(())
    }
    fn show_presses(&mut self, presses: [bool; 4], _: u64) -> Result<(), DeviceSdkError> {
        assert_eq!(self.queue.pop_front(), Some(Step::Prompt(presses)));
        Ok(())
    }
    fn wait_until(&mut self, at: u64) -> Result<(), DeviceSdkError> {
        assert_eq!(self.queue.pop_front(), Some(Step::Wait));
        assert_eq!(at - self.now, 500);
        self.now = at;
        Ok(())
    }
}

fn replay(slot: &mut Slot, reconnect: bool, fault: &Value) -> Result<(), DeviceSdkError> {
    let v: Value = serde_json::from_str(VECTORS).unwrap();
    let signed: Value = serde_json::from_str(SIGNED).unwrap();
    let policy = FactoryPolicy {
        roots: &[bytes(&signed["rootDer"])],
        revoked_sha256: &[],
        trusted_time_unix_seconds: v["trustedTime"].as_u64().unwrap(),
        expected_sku: v["sku"].as_str().unwrap(),
        signing_purpose: DEVICE_IDENTITY_SIGNING_OID,
    };
    let serial = v["serial"].as_str().unwrap();
    let intent = if reconnect {
        Intent::Reconnect { serial }
    } else {
        Intent::Bind {
            expected_serial: Some(serial),
        }
    };
    let mut queue = steps(&v, reconnect, fault);
    let result = (|| {
        let mut link = LocalTransport::new(Replay {
            v: &v,
            queue: &mut queue,
            reconnect,
            occupied: reconnect,
            now: 0,
        });
        let mut owner = link.connect(
            &mut InstallationStore::new(slot),
            &policy,
            commands(),
            intent,
        )?;
        assert_eq!(owner.serial(), serial);
        assert_eq!(
            owner.binding_id().as_slice(),
            bytes(&v["bind"]["bindingId"])
        );
        assert_eq!(owner.features(), 3);
        if reconnect {
            let snapshot = owner.list_recordings()?;
            assert_eq!(snapshot.entries.len(), 1);
            assert_eq!(snapshot.entries[0].recording_uuid, [9; 16]);
        }
        Ok(())
    })();
    assert!(
        queue.is_empty(),
        "stopped early at {:?}, result {result:?}",
        queue.front()
    );
    result
}

#[test]
fn native_offline_bind_reopen_and_list_match_the_rc1_wire() {
    let mut slot = Slot::default();
    replay(&mut slot, false, &Value::Null).unwrap();
    assert!(slot.0.is_some());
    replay(&mut slot, true, &Value::Null).unwrap();
}

#[test]
fn native_rejections_stop_at_the_offending_frame_and_preserve_storage() {
    let v: Value = serde_json::from_str(VECTORS).unwrap();
    let mut owner = Slot::default();
    replay(&mut owner, false, &Value::Null).unwrap();
    for (name, fault) in v["failures"].as_object().unwrap() {
        let reconnect = fault["replace"].as_str().unwrap().starts_with("next");
        let mut slot = if reconnect {
            Slot(owner.0.clone())
        } else {
            Slot::default()
        };
        let before = slot.0.clone();
        let error = replay(&mut slot, reconnect, fault).unwrap_err();
        assert_eq!(slot.0, before, "{name}");
        let status = match name.as_str() {
            "wrongPresses" => Some(0x13),
            "authRejected" => Some(0x15),
            _ => None,
        };
        assert_eq!(error.protocol_status, status, "{name}");
        assert_eq!(
            error.code,
            if status.is_some() {
                ErrorCode::ProtocolRejected
            } else {
                ErrorCode::IntegrityFailed
            },
            "{name}"
        );
    }
}
