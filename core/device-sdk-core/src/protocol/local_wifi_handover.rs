//! Control over a pinned device HTTPS connection. Credentials live only in the
//! active codec. A snapshot has no authority outside its original recording.
use super::{LocalWifiControl, decode_local_wifi_evidence, encode_local_wifi_finish};
use crate::{
    error::{DeviceSdkError, ErrorCode, Operation},
    generated::protocol as p,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use zeroize::{Zeroize, Zeroizing};

fn invalid() -> DeviceSdkError {
    DeviceSdkError::new(
        ErrorCode::IntegrityFailed,
        Operation::TransferRecording,
        false,
    )
    .with_detail("invalid local WiFi handover")
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    format: String,
    control: ControlGrant,
    grant_id: String,
    handover_key_base64: String,
    handover_envelope_base64: String,
    expires_in_seconds: u32,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ControlGrant {
    format: String,
    control_key_base64: String,
    envelope_base64: String,
    expires_in_seconds: u32,
}
impl Drop for ControlGrant {
    fn drop(&mut self) {
        self.control_key_base64.zeroize();
        self.envelope_base64.zeroize();
    }
}
impl Drop for Pair {
    fn drop(&mut self) {
        self.handover_key_base64.zeroize();
        self.handover_envelope_base64.zeroize();
    }
}
fn decode(s: &str, length: usize) -> Result<Zeroizing<Vec<u8>>, DeviceSdkError> {
    let v = Zeroizing::new(STANDARD.decode(s).map_err(|_| invalid())?);
    if v.len() != length || *Zeroizing::new(STANDARD.encode(&v)) != s {
        return Err(invalid());
    }
    Ok(v)
}
impl ControlGrant {
    fn open(&self, session: u64) -> Result<(LocalWifiControl, Vec<u8>), DeviceSdkError> {
        let envelope = decode(&self.envelope_base64, 509)?;
        if self.format != "bota-local-wifi-control-v1"
            || self.expires_in_seconds != 300
            || &envelope[..8] != b"BOTAWFC1"
            || envelope[8..14] != [0, 16, 0, 1, 0, 3]
            || envelope[14] > 2
            || envelope[15] != 1
        {
            return Err(invalid());
        }
        let key = decode(&self.control_key_base64, 32)?;
        let control = LocalWifiControl::new(
            key.as_slice().try_into().map_err(|_| invalid())?,
            Sha256::digest(&envelope).into(),
            session,
            false,
        )?;
        Ok((control, envelope.to_vec()))
    }
}
pub fn local_wifi_control_grant(
    json: &str,
    session: u64,
) -> Result<(LocalWifiControl, Vec<u8>), DeviceSdkError> {
    serde_json::from_str::<ControlGrant>(json)
        .map_err(|_| invalid())?
        .open(session)
}
pub struct LocalWifiHandover {
    marked: bool,
    session: u64,
    owner: u32,
    grant: [u8; 16],
    key: Zeroizing<Vec<u8>>,
    envelope: Zeroizing<Vec<u8>>,
    pub duration: u32,
    prepared: Vec<u8>,
    issued: BTreeMap<[u8; 16], (u8, [u8; 32])>,
}
#[derive(Serialize)]
pub struct LocalWifiPost {
    pub path: String,
    pub body: Vec<u8>,
}
#[derive(Serialize)]
pub struct LocalWifiSnapshot {
    pub link: u8,
    pub phase: u8,
    pub reason: u8,
    pub remaining: u32,
    pub evidence: Vec<u8>,
}
pub type LocalWifiGrantPair = (LocalWifiHandover, LocalWifiControl, Vec<u8>);
impl LocalWifiHandover {
    pub fn parse(
        json: &str,
        session: u64,
        owner: u32,
    ) -> Result<LocalWifiGrantPair, DeviceSdkError> {
        Self::parse_scoped(json, session, owner, false)
    }

    pub fn parse_marked(
        json: &str,
        session: u64,
        owner: u32,
    ) -> Result<LocalWifiGrantPair, DeviceSdkError> {
        Self::parse_scoped(json, session, owner, true)
    }

    fn parse_scoped(
        json: &str,
        session: u64,
        owner: u32,
        marked: bool,
    ) -> Result<LocalWifiGrantPair, DeviceSdkError> {
        let g: Pair = serde_json::from_str(json).map_err(|_| invalid())?;
        let format = if marked {
            "bota-local-wifi-handover-marked-v1"
        } else {
            "bota-local-wifi-handover-v1"
        };
        let magic = if marked { b"BOTAWFM1" } else { b"BOTAWFH1" };
        if g.format != format
            || !(1..=7200).contains(&g.expires_in_seconds)
            || owner == 0
            || session == 0
            || g.grant_id.len() != 32
            || !g
                .grant_id
                .bytes()
                .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
            || g.control.control_key_base64 == g.handover_key_base64
        {
            return Err(invalid());
        }
        let (control, ble) = g.control.open(session)?;
        let envelope = decode(
            &g.handover_envelope_base64,
            p::LOCAL_WIFI_HANDOVER_ENVELOPE_BYTES,
        )?;
        let key = decode(&g.handover_key_base64, 32)?;
        let mut grant = [0; 16];
        for (i, v) in grant.iter_mut().enumerate() {
            *v = u8::from_str_radix(&g.grant_id[2 * i..2 * i + 2], 16).map_err(|_| invalid())?;
        }
        if &envelope[..8] != magic
            || envelope[8..52] != ble[8..52]
            || grant == [0; 16]
            || key.as_slice() == [0; 32]
        {
            return Err(invalid());
        }
        Ok((
            Self {
                marked,
                session,
                owner,
                grant,
                key,
                envelope,
                duration: g.expires_in_seconds,
                prepared: Vec::new(),
                issued: BTreeMap::new(),
            },
            control,
            ble,
        ))
    }
    pub fn grant_id(&self) -> [u8; 16] {
        self.grant
    }
    pub fn request(
        &mut self,
        name: &str,
        id: [u8; 16],
        prepared: &[u8],
        finish: &[u8],
    ) -> Result<LocalWifiPost, DeviceSdkError> {
        use p::{
            LOCAL_WIFI_HANDOVER_FINISH as FINISH, LOCAL_WIFI_HANDOVER_STATUS as STATUS,
            LOCAL_WIFI_HANDOVER_TAKEOVER as TAKEOVER,
        };
        let op = match name {
            "takeover" => TAKEOVER,
            "status" => STATUS,
            "finish" => FINISH,
            "stop" => p::LOCAL_WIFI_HANDOVER_STOP,
            "close" => p::LOCAL_WIFI_HANDOVER_CLOSE,
            _ => return Err(invalid()),
        };
        let e = decode_local_wifi_evidence(prepared)?;
        if e.common.message_type != p::LOCAL_WIFI_PREPARED
            || e.common.transport_session_id != self.session
            || e.owner_revision != self.owner
            || (!self.prepared.is_empty() && self.prepared != prepared)
            || id == [0; 16]
            || (op == TAKEOVER) != (id == self.grant)
            || if op == FINISH {
                encode_local_wifi_finish(self.session, &e)? != finish
            } else {
                !finish.is_empty()
            }
        {
            return Err(invalid());
        }
        let version = if self.marked {
            2
        } else {
            p::LOCAL_WIFI_HANDOVER_VERSION
        };
        let mut body = vec![version, op, 0, 0];
        body.extend(self.session.to_le_bytes());
        body.extend(self.owner.to_le_bytes());
        body.extend(self.grant);
        body.extend(id);
        if matches!(op, TAKEOVER | STATUS) {
            body.extend_from_slice(&self.envelope);
        } else {
            body.extend_from_slice(finish);
        }
        let mut m = Hmac::<Sha256>::new_from_slice(&self.key).map_err(|_| invalid())?;
        m.update(if self.marked {
            b"bota/local-wifi/marked/v1/request"
        } else {
            p::LOCAL_WIFI_HANDOVER_AAD
        });
        m.update(&body);
        body.extend_from_slice(&m.finalize().into_bytes());
        let entry = (op, Sha256::digest(&body).into());
        if let Some(old) = self.issued.get(&id) {
            if old != &entry {
                return Err(invalid());
            }
        } else if self.issued.values().filter(|(kind, _)| *kind == op).count()
            >= if op == STATUS { 32 } else { 1 }
        {
            return Err(invalid());
        }
        self.issued.insert(id, entry);
        self.prepared = prepared.to_vec();
        Ok(LocalWifiPost {
            path: format!("/v1/local-wifi/{name}"),
            body,
        })
    }
    pub fn response(
        &self,
        request: &[u8],
        status: u16,
        body: &[u8],
    ) -> Result<LocalWifiSnapshot, DeviceSdkError> {
        let h = p::LOCAL_WIFI_HANDOVER_HEADER_BYTES;
        if request.len() < h
            || body.len() != p::LOCAL_WIFI_HANDOVER_RESPONSE_BYTES
            || request[..h] != body[..h]
            || body[51] != 0
        {
            return Err(invalid());
        }
        let id: [u8; 16] = body[32..48].try_into().map_err(|_| invalid())?;
        if self.issued.get(&id) != Some(&(body[1], Sha256::digest(request).into())) {
            return Err(invalid());
        }
        let snapshot = snapshot(
            &self.prepared,
            &body[56..],
            body[48],
            body[49],
            body[50],
            u32::from_le_bytes(body[52..56].try_into().map_err(|_| invalid())?),
        )?;
        let valid = matches!(
            (
                body[1],
                status,
                snapshot.link,
                snapshot.phase,
                snapshot.reason,
            ),
            (p::LOCAL_WIFI_HANDOVER_TAKEOVER, 200, 2, 1, 0)
                | (p::LOCAL_WIFI_HANDOVER_STATUS, 200, _, _, _)
                | (p::LOCAL_WIFI_HANDOVER_FINISH, 200, 2, 2, 0)
                | (p::LOCAL_WIFI_HANDOVER_STOP, 202, 3, 3, 1)
                | (p::LOCAL_WIFI_HANDOVER_CLOSE, 202, 3, 2, 0)
        );
        if !valid || snapshot.remaining > self.duration {
            return Err(invalid());
        }
        Ok(snapshot)
    }
}
fn snapshot(
    prepared: &[u8],
    evidence: &[u8],
    link: u8,
    phase: u8,
    reason: u8,
    remaining: u32,
) -> Result<LocalWifiSnapshot, DeviceSdkError> {
    let e = decode_local_wifi_evidence(prepared)?;
    if e.common.message_type != p::LOCAL_WIFI_PREPARED
        || evidence.len() != prepared.len()
        || evidence[1..] != prepared[1..]
        || evidence[0]
            != if phase == 2 {
                p::LOCAL_WIFI_EOF
            } else {
                p::LOCAL_WIFI_PREPARED
            }
        || !matches!((link, phase), (2, 0..=2) | (0 | 3 | 4, 2 | 3))
        || reason > 7
        || (link == 2 && reason != 0)
        || (link != 2 && remaining != 0)
        || (link == 4) != (reason == 7)
    {
        return Err(invalid());
    }
    Ok(LocalWifiSnapshot {
        link,
        phase,
        reason,
        remaining,
        evidence: evidence.to_vec(),
    })
}
pub fn local_wifi_result_query(
    session: u64,
    old: u64,
    grant: [u8; 16],
) -> Result<Vec<u8>, DeviceSdkError> {
    if session == old || old == 0 || session == 0 || grant == [0; 16] {
        return Err(invalid());
    }
    let mut frame = vec![p::LOCAL_WIFI_RESULT_QUERY, p::LOCAL_WIFI_VERSION, 0, 0];
    frame.extend(session.to_le_bytes());
    frame.extend(old.to_le_bytes());
    frame.extend(grant);
    Ok(frame)
}
pub fn local_wifi_result(
    session: u64,
    grant: [u8; 16],
    prepared: &[u8],
    frame: &[u8],
) -> Result<Option<LocalWifiSnapshot>, DeviceSdkError> {
    let old = decode_local_wifi_evidence(prepared)?
        .common
        .transport_session_id;
    let query = local_wifi_result_query(session, old, grant)?;
    if frame.len() != p::LOCAL_WIFI_RESULT_BYTES
        || frame[0] != p::LOCAL_WIFI_RESULT
        || frame[1..12] != query[1..12]
        || frame[16..32] != grant
    {
        return Err(invalid());
    }
    match frame[12] {
        1 if frame[13..16] == [0; 3] && frame[32..] == [0; 128] => Ok(None),
        0 if matches!(frame[13], 0 | 4) => {
            snapshot(prepared, &frame[32..], frame[13], frame[14], frame[15], 0).map(Some)
        }
        _ => Err(invalid()),
    }
}
