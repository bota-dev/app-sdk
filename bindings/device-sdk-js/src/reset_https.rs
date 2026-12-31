use crate::{
    codecs::{input, public_output},
    engine::invalid,
};
use bota_device_sdk_core::{
    error::DeviceSdkError,
    protocol::{ResetHttps, reset_https_state},
    workflow::reset::{FactoryReset, Online, OnlineClaim},
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Claim {
    id: String,
    session: String,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    State {
        cap: Vec<u8>,
    },
    Open {
        cap: Vec<u8>,
        sid: u32,
        mtu: u16,
        host: u16,
        claim: Option<Claim>,
    },
    Send {
        bytes: Vec<u8>,
    },
    Receive {
        bytes: Vec<u8>,
    },
    Close {
        reason: u8,
    },
    Drop,
}

pub(super) fn execute(
    stream: &mut Option<ResetHttps>,
    value: Value,
) -> Result<Vec<u8>, DeviceSdkError> {
    let missing = || invalid("no active reset stream");
    let result = match input::<Action>(value)? {
        Action::State { cap } => json!(reset_https_state(&cap)?),
        Action::Open {
            cap,
            sid,
            mtu,
            host,
            claim,
        } => {
            if stream.is_some() {
                return Err(invalid("reset stream already active"));
            }
            let mut raw = [0u8; 16];
            let authority = if let Some(c) = &claim {
                if c.session.len() != 32
                    || !c
                        .session
                        .bytes()
                        .all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f'))
                {
                    return Err(invalid("invalid reset session"));
                }
                for (i, byte) in raw.iter_mut().enumerate() {
                    *byte = u8::from_str_radix(&c.session[i * 2..i * 2 + 2], 16)
                        .map_err(|_| invalid("invalid reset session"))?;
                }
                Some((c.id.as_str(), &raw))
            } else {
                None
            };
            let link = Online {
                capability: &cap,
                stream_id: sid,
                mtu,
                host_limit: host,
            };
            let (owner, bytes) = match authority {
                Some((command_id, session_id)) => link.factory_reset(OnlineClaim {
                    command_id,
                    session_id,
                }),
                None => link.recover_factory_reset(),
            }?
            .into_relay()?;
            let limit = owner.payload_limit();
            *stream = Some(owner);
            json!({"bytes":bytes,"limit":limit})
        }
        Action::Send { bytes } => json!(stream.as_mut().ok_or_else(missing)?.send(&bytes)?),
        Action::Receive { bytes } => match stream.as_mut().ok_or_else(missing)?.receive(&bytes)? {
            None => Value::Null,
            Some((event, bytes)) => json!({"event":event,"bytes":bytes}),
        },
        Action::Close { reason } => json!(stream.as_mut().ok_or_else(missing)?.close(reason)?),
        Action::Drop => {
            *stream = None;
            Value::Null
        }
    };
    public_output(result)
}
