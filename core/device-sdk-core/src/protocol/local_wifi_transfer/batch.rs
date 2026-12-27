//! Batch admission and ATT framing. Only the device can open the grant and
//! authenticate its members. A matching acknowledgement confirms installation.
use super::{DeviceSdkError, invalid};
use sha2::{Digest, Sha256};

const VERSION: u8 = 1;
const FRAME_HEADER: usize = 6;

fn envelope_length(count: u8) -> Result<usize, DeviceSdkError> {
    if !(2..=8).contains(&count) {
        return Err(invalid());
    }
    Ok(261 + 192 * usize::from(count))
}

pub fn decode_local_wifi_batch_capability(bytes: &[u8]) -> Result<u8, DeviceSdkError> {
    let [VERSION, count, hi, lo] = *bytes else {
        return Err(invalid());
    };
    if usize::from(u16::from_be_bytes([hi, lo])) < envelope_length(count)? {
        return Err(invalid());
    }
    Ok(count)
}

pub fn validate_local_wifi_batch_envelope(bytes: &[u8], count: u8) -> Result<(), DeviceSdkError> {
    if bytes.len() != envelope_length(count)?
        || &bytes[..8] != b"BOTAWFB1"
        || bytes[8..14] != [0, 16, 0, 1, 0, 3]
        || bytes[14] > 2
        || bytes[15] != count
    {
        return Err(invalid());
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct LocalWifiBatchInstall {
    pub frames: Vec<Vec<u8>>,
    pub acknowledgement: Vec<u8>,
}

pub fn encode_local_wifi_batch_install(
    batch_id: [u8; 16],
    count: u8,
    envelope: &[u8],
    maximum_write_bytes: u16,
) -> Result<LocalWifiBatchInstall, DeviceSdkError> {
    validate_local_wifi_batch_envelope(envelope, count)?;
    let limit = usize::from(maximum_write_bytes).min(512);
    if batch_id == [0; 16] || limit <= FRAME_HEADER {
        return Err(invalid());
    }
    let mut frames = Vec::new();
    let mut offset = 0;
    for chunk in envelope.chunks(limit - FRAME_HEADER) {
        let last = offset + chunk.len() == envelope.len();
        let flags = u8::from(offset == 0) | (u8::from(last) << 1);
        let mut frame = Vec::with_capacity(FRAME_HEADER + chunk.len());
        frame.extend([VERSION, flags]);
        frame.extend((envelope.len() as u16).to_be_bytes());
        frame.extend((offset as u16).to_be_bytes());
        frame.extend(chunk);
        frames.push(frame);
        offset += chunk.len();
    }
    let mut acknowledgement = vec![VERSION, count];
    acknowledgement.extend(batch_id);
    acknowledgement.extend(Sha256::digest(envelope));
    Ok(LocalWifiBatchInstall {
        frames,
        acknowledgement,
    })
}
