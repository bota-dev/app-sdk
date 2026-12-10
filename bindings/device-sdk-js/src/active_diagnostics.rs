use crate::{
    codecs::{input, output, public_output},
    engine::invalid,
};
use bota_device_sdk_core::{
    error::DeviceSdkError,
    protocol::{ActiveDiagnosticReply, active_diagnostic_frames},
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Begin {
        op: u8,
        tx: u32,
        mtu: u16,
        body: Value,
    },
    Push {
        tx: u32,
        bytes: Vec<u8>,
    },
    End {
        tx: u32,
    },
}
#[derive(Default)]
pub(crate) struct Codec {
    pending: Option<(u8, u32, ActiveDiagnosticReply)>,
}
impl Codec {
    pub(crate) fn call(&mut self, value: Value) -> Result<Vec<u8>, DeviceSdkError> {
        match input::<Request>(value)? {
            Request::Begin { op, tx, mtu, body } => {
                if !body.is_object() {
                    return Err(invalid("invalid diagnostics request"));
                }
                let bytes =
                    serde_json::to_vec(&body).map_err(|_| invalid("invalid diagnostics JSON"))?;
                let frames = active_diagnostic_frames(op, tx, mtu, &bytes)?;
                let encoded = output(&frames)?;
                self.pending = Some((op, tx, ActiveDiagnosticReply::default()));
                Ok(encoded)
            }
            Request::Push { tx, bytes } => {
                let (op, id, reply) = self
                    .pending
                    .as_mut()
                    .ok_or_else(|| invalid("no diagnostic transaction"))?;
                if *id != tx {
                    return Err(invalid("stale diagnostic transaction"));
                }
                let value = reply.push(*op, tx, &bytes)?.unwrap_or(Value::Null);
                if !safe_numbers(&value) {
                    return Err(invalid("unsafe diagnostics number"));
                }
                public_output(value)
            }
            Request::End { tx } => {
                if self.pending.as_ref().is_some_and(|(_, id, _)| *id == tx) {
                    self.pending = None;
                }
                output(&Value::Null)
            }
        }
    }
}

fn safe_numbers(value: &Value) -> bool {
    match value {
        Value::Number(n) => n
            .as_f64()
            .is_some_and(|v| v.abs() <= 9_007_199_254_740_991.0),
        Value::Array(items) => items.iter().all(safe_numbers),
        Value::Object(fields) => fields.values().all(safe_numbers),
        _ => true,
    }
}
