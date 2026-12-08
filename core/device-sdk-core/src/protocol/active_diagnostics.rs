//! DES-005 V1 diagnostic transactions on the dedicated request/indication pair.
use crate::error::{DeviceSdkError, ErrorCode, Operation};

const HEADER: usize = 14;
const MAX_BODY: usize = 4096;

fn invalid() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::InvalidInput, Operation::Decode, false)
        .with_detail("invalid active diagnostics frame")
}

fn opcode_valid(op: u8) -> bool {
    matches!(op, 1..=3 | 0x10..=0x12 | 0x20..=0x23 | 0x30)
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = u32::MAX;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xedb8_8320 & 0u32.wrapping_sub(crc & 1));
        }
    }
    !crc
}

pub fn active_diagnostic_frames(
    op: u8,
    tx: u32,
    mtu: u16,
    body: &[u8],
) -> Result<Vec<Vec<u8>>, DeviceSdkError> {
    if tx == 0 || !opcode_valid(op) || mtu < 23 || !(2..=MAX_BODY).contains(&body.len()) {
        return Err(invalid());
    }
    let payload = usize::from(mtu - 3).min(512) - HEADER;
    let crc = crc32(body);
    let mut frames = Vec::new();
    for (index, piece) in body.chunks(payload).enumerate() {
        let mut frame = vec![1, op];
        frame.extend_from_slice(&tx.to_le_bytes());
        frame.extend_from_slice(&((index * payload) as u16).to_le_bytes());
        frame.extend_from_slice(&(body.len() as u16).to_le_bytes());
        frame.extend_from_slice(&crc.to_le_bytes());
        frame.extend_from_slice(piece);
        frames.push(frame);
    }
    Ok(frames)
}

#[derive(Default)]
pub struct ActiveDiagnosticReply {
    body: Vec<u8>,
    header: Option<(usize, u32)>,
}

impl ActiveDiagnosticReply {
    /// Ignore delayed fragments belonging to an earlier transaction on this connection.
    pub fn push(
        &mut self,
        op: u8,
        tx: u32,
        frame: &[u8],
    ) -> Result<Option<serde_json::Value>, DeviceSdkError> {
        if !(HEADER + 1..=512).contains(&frame.len()) || frame[0] != 1 {
            return Err(invalid());
        }
        let id = u32::from_le_bytes(frame[2..6].try_into().unwrap());
        if id != 0 && id < tx {
            return Ok(None);
        }
        if id != tx || frame[1] != (op | 0x80) {
            return Err(invalid());
        }
        let offset = usize::from(u16::from_le_bytes([frame[6], frame[7]]));
        let total = usize::from(u16::from_le_bytes([frame[8], frame[9]]));
        let crc = u32::from_le_bytes(frame[10..14].try_into().unwrap());
        let data = &frame[HEADER..];
        if !(2..=MAX_BODY).contains(&total)
            || offset + data.len() > total
            || self.header.is_some_and(|header| header != (total, crc))
        {
            return Err(invalid());
        }
        if offset < self.body.len() && self.body.get(offset..offset + data.len()) == Some(data) {
            return Ok(None);
        }
        if offset != self.body.len() {
            return Err(invalid());
        }
        self.header = Some((total, crc));
        self.body.extend_from_slice(data);
        if self.body.len() < total {
            return Ok(None);
        }
        if crc32(&self.body) != crc {
            return Err(invalid());
        }
        let json: serde_json::Value = serde_json::from_slice(&self.body).map_err(|_| invalid())?;
        if !json.is_object() {
            return Err(invalid());
        }
        Ok(Some(json))
    }
}
