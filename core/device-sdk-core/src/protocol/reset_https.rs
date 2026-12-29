//! PROTO-001 reset-https-v1. No device secrets cross this transport.
use crate::{
    error::{DeviceSdkError, ErrorCode, Operation},
    generated::protocol as wire,
};
use sha2::{Digest, Sha256};

fn rejected() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::ProtocolRejected, Operation::FactoryReset, false)
        .with_detail("invalid reset HTTPS transport or state")
}

pub fn reset_https_state(cap: &[u8]) -> Result<u8, DeviceSdkError> {
    match cap {
        [wire::RESET_HTTPS_VERSION, state @ 0..=4, lo, hi]
            if (64..=512).contains(&u16::from_le_bytes([*lo, *hi])) =>
        {
            Ok(*state)
        }
        _ => Err(rejected()),
    }
}

pub(crate) fn validate_reset_command_id(id: &str) -> Result<(), DeviceSdkError> {
    let suffix = id.strip_prefix("cmd_").ok_or_else(rejected)?;
    if !(1..=60).contains(&suffix.len())
        || !suffix
            .bytes()
            .all(|x| x.is_ascii_alphanumeric() || matches!(x, b'_' | b'-'))
    {
        return Err(rejected());
    }
    Ok(())
}

pub struct ResetHttps {
    sid: u32,
    mode: u8,
    max: u16,
    sent: u32,
    received: u32,
    ready: bool,
    closed: bool,
}

pub type ResetEvent<'a> = Option<(&'static str, &'a [u8])>;

impl ResetHttps {
    pub fn open(
        cap: &[u8],
        sid: u32,
        mtu: u16,
        host: u16,
        claim: Option<(&str, &[u8; 16])>,
    ) -> Result<(Self, Vec<u8>), DeviceSdkError> {
        let state = reset_https_state(cap)?;
        let max = mtu
            .saturating_sub(3)
            .min(host)
            .min(u16::from_le_bytes([cap[2], cap[3]]));
        if max < 64 || sid == 0 {
            return Err(rejected());
        }
        let mode = match (state, claim) {
            (0, Some(_)) => 1,
            (3, None) => 2,
            _ => return Err(rejected()),
        };
        let stream = Self {
            sid,
            mode,
            max,
            sent: 0,
            received: 0,
            ready: false,
            closed: false,
        };
        let mut bytes = stream.frame(wire::RESET_HTTPS_OPEN, 0, &stream.echo());
        if let Some((id, session)) = claim {
            validate_reset_command_id(id)?;
            bytes.extend_from_slice(session);
            bytes.extend_from_slice(&Sha256::digest(id.as_bytes()));
        }
        Ok((stream, bytes))
    }

    fn echo(&self) -> [u8; 3] {
        let [a, b] = self.max.to_le_bytes();
        [self.mode, a, b]
    }

    pub fn payload_limit(&self) -> usize {
        self.max as usize - 9
    }

    fn frame(&self, kind: u8, offset: u32, payload: &[u8]) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(9 + payload.len());
        bytes.push(kind);
        bytes.extend_from_slice(&self.sid.to_le_bytes());
        bytes.extend_from_slice(&offset.to_le_bytes());
        bytes.extend_from_slice(payload);
        bytes
    }

    pub fn send(&mut self, bytes: &[u8]) -> Result<Vec<u8>, DeviceSdkError> {
        if self.closed || !self.ready || bytes.is_empty() || bytes.len() > self.payload_limit() {
            self.closed = true;
            return Err(rejected());
        }
        let frame = self.frame(wire::RESET_HTTPS_DATA, self.sent, bytes);
        self.sent = self
            .sent
            .checked_add(bytes.len() as u32)
            .ok_or_else(rejected)?;
        Ok(frame)
    }

    pub fn close(&mut self, reason: u8) -> Result<Vec<u8>, DeviceSdkError> {
        if self.closed || reason > 5 {
            return Err(rejected());
        }
        self.closed = true;
        Ok(self.frame(wire::RESET_HTTPS_CLOSE, 0, &[reason]))
    }

    pub fn receive<'a>(&mut self, bytes: &'a [u8]) -> Result<ResetEvent<'a>, DeviceSdkError> {
        if self.closed {
            return Err(rejected());
        }
        if bytes.len() >= 5 && bytes[1..5] != self.sid.to_le_bytes() {
            return Ok(None);
        }
        self.closed = true;
        if bytes.len() < 10 || bytes.len() > self.max as usize {
            return Err(rejected());
        }
        let offset = u32::from_le_bytes(bytes[5..9].try_into().map_err(|_| rejected())?);
        let payload = &bytes[9..];
        let event = match bytes[0] {
            wire::RESET_HTTPS_READY if !self.ready && offset == 0 && payload == self.echo() => {
                self.ready = true;
                ("ready", &payload[..0])
            }
            wire::RESET_HTTPS_DATA if self.ready && offset == self.received => {
                self.received = self
                    .received
                    .checked_add(payload.len() as u32)
                    .ok_or_else(rejected)?;
                ("data", payload)
            }
            wire::RESET_HTTPS_CLOSE if offset == 0 && matches!(payload, [0..=5]) => {
                return Ok(Some(("closed", payload)));
            }
            _ => return Err(rejected()),
        };
        self.closed = false;
        Ok(Some(event))
    }
}
