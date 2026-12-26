use crate::{error::DeviceSdkError, generated::protocol};
use serde::{Deserialize, Serialize};

use super::cursor::Cursor;

#[derive(Clone, Copy, Debug)]
pub(crate) struct FirmwareWindowOffer {
    pub max_window: u8,
    pub payload: u16,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum FirmwareWindowReply {
    Committed(u8),
    Missing(u32),
}

// Extensions are opt-in. Ordinary READY and future formats retain legacy framing.
pub(crate) fn firmware_window_offer(bytes: &[u8]) -> Option<FirmwareWindowOffer> {
    use protocol::*;
    let &[
        FIRMWARE_UPLOAD_START,
        0,
        FIRMWARE_WINDOW_MAGIC,
        FIRMWARE_WINDOW_VERSION,
        max_window @ (8 | 16 | 32),
        low,
        high,
    ] = bytes
    else {
        return None;
    };
    let payload = u16::from_le_bytes([low, high]);
    (1..=FIRMWARE_CHUNK_SIZE)
        .contains(&usize::from(payload))
        .then_some(FirmwareWindowOffer {
            max_window,
            payload,
        })
}

pub(crate) fn firmware_window_end(base: u16, count: u8) -> Vec<u8> {
    let [low, high] = base.to_le_bytes();
    vec![protocol::FIRMWARE_WINDOW_END, low, high, count]
}

pub(crate) fn firmware_window_reply(
    bytes: &[u8],
    base: u16,
    count: u8,
    max_window: u8,
) -> Option<FirmwareWindowReply> {
    if !(1..=32).contains(&count) {
        return None;
    }
    match *bytes {
        [protocol::FIRMWARE_ACK, lo, hi, next @ (8 | 16 | 32)]
            if next <= max_window
                && base.checked_add(u16::from(count) - 1) == Some(u16::from_le_bytes([lo, hi])) =>
        {
            Some(FirmwareWindowReply::Committed(next))
        }
        [protocol::FIRMWARE_WINDOW_NACK, lo, hi, a, b, c, d]
            if u16::from_le_bytes([lo, hi]) == base =>
        {
            let bits = u32::from_le_bytes([a, b, c, d]);
            (bits != 0 && bits <= (u32::MAX >> (32 - count)))
                .then_some(FirmwareWindowReply::Missing(bits))
        }
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct FirmwareStatus {
    pub command: u8,
    pub result: u8,
    pub sequence: Option<u16>,
}

pub fn parse_ota_status(bytes: &[u8]) -> Result<FirmwareStatus, DeviceSdkError> {
    let cursor = Cursor::new(bytes);
    cursor.require(2)?;
    let command = cursor.u8(0)?;
    let (result, sequence) = if command == protocol::FIRMWARE_ACK {
        (0, Some(cursor.u16_le(1)?))
    } else {
        (cursor.u8(1)?, None)
    };
    Ok(FirmwareStatus {
        command,
        result,
        sequence,
    })
}

pub fn encode_ota_status(status: FirmwareStatus) -> Result<Vec<u8>, DeviceSdkError> {
    if status.command == protocol::FIRMWARE_ACK {
        let sequence = status.sequence.ok_or_else(|| {
            crate::error::DeviceSdkError::new(
                crate::error::ErrorCode::InvalidInput,
                crate::error::Operation::Encode,
                false,
            )
            .with_detail("firmware ACK requires a sequence")
        })?;
        let mut bytes = Vec::with_capacity(3);
        bytes.push(status.command);
        bytes.extend_from_slice(&sequence.to_le_bytes());
        return Ok(bytes);
    }
    Ok(vec![status.command, status.result])
}
