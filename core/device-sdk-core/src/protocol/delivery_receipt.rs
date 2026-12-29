//! Framing and timing of delivery receipts. Signature verification remains
//! with the issuing service and the device.
use super::{cursor::Cursor, decode_marker_document_header};
use crate::{
    error::{DeviceSdkError, ErrorCode, Operation},
    generated::protocol::*,
};
use sha2::{Digest, Sha256};

const RENEWAL_SECONDS: u64 = 30 * 86_400;
// Offsets in the signed RecordingMarkerCompletion body, after its header.
const MARKER_ISSUED: usize = RECORDING_MARKER_HEADER_LENGTH + 4;
const MARKER_EXPIRES: usize = MARKER_ISSUED + 8;
const MARKER_REVISION: usize = MARKER_EXPIRES + 8;
const AUDIO_DIGEST: usize = RECORDING_MARKER_HEADER_LENGTH + 60;
const PUBLICATION_DIGEST: usize = AUDIO_DIGEST + 32;
const MARKER_SIGNATURE: usize = RECORDING_MARKER_COMPLETION_LENGTH - 64;

fn invalid() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::InvalidInput, Operation::Decode, false)
        .with_detail("invalid delivery receipt")
}

/// Check audio framing for both custom and managed upload hosts.
pub fn validate_completion_receipt_header(audio: &[u8]) -> Result<(), DeviceSdkError> {
    let cursor = Cursor::new(audio);
    cursor.require_exact(COMPLETION_RECEIPT_V2_FIXED_LENGTH)?;
    if !audio.starts_with(COMPLETION_RECEIPT_V2_MAGIC)
        || cursor.u16_le(COMPLETION_RECEIPT_V2_VERSION_OFFSET)?
            != u16::from(ENCRYPTED_UPLOAD_V2_DOCUMENT_VERSION)
        || usize::from(cursor.u16_le(COMPLETION_RECEIPT_V2_TOTAL_LENGTH_OFFSET)?) != audio.len()
    {
        return Err(invalid());
    }
    Ok(())
}

struct Receipt<'a> {
    audio: &'a [u8],
    marker: Option<&'a [u8]>,
    issued: u64,
    expires: u64,
}

impl<'a> Receipt<'a> {
    fn parse(bytes: &'a [u8], marked: bool) -> Result<Self, DeviceSdkError> {
        let (audio, tail) = bytes
            .split_at_checked(COMPLETION_RECEIPT_V2_FIXED_LENGTH)
            .ok_or_else(invalid)?;
        validate_completion_receipt_header(audio)?;
        let cursor = Cursor::new(audio);
        let issued = cursor.u64_le(COMPLETION_RECEIPT_V2_ISSUED_AT_OFFSET)?;
        let expires = cursor.u64_le(COMPLETION_RECEIPT_V2_EXPIRES_AT_OFFSET)?;
        if expires <= issued || (!marked && !tail.is_empty()) {
            return Err(invalid());
        }
        if marked {
            let header =
                decode_marker_document_header(tail, RECORDING_MARKER_COMPLETION_LENGTH as u32)?;
            let marker = Cursor::new(tail);
            let publication = COMPLETION_RECEIPT_V2_PUBLICATION_IDENTITY_DIGEST_OFFSET;
            if header.kind != RECORDING_MARKER_COMPLETION
                || marker.u64_le(MARKER_ISSUED)? != issued
                || marker.u64_le(MARKER_EXPIRES)? != expires
                || tail[AUDIO_DIGEST..PUBLICATION_DIGEST] != Sha256::digest(audio)[..]
                || tail[PUBLICATION_DIGEST..PUBLICATION_DIGEST + 32]
                    != audio[publication..publication + 32]
            {
                return Err(invalid());
            }
        }
        Ok(Self {
            audio,
            marker: marked.then_some(tail),
            issued,
            expires,
        })
    }

    fn same_publication(&self, other: &Self) -> bool {
        let immutable = COMPLETION_RECEIPT_V2_UPLOAD_SESSION_UUID_OFFSET
            ..COMPLETION_RECEIPT_V2_SIGNATURE_OFFSET;
        self.audio[..COMPLETION_RECEIPT_V2_ISSUED_AT_OFFSET]
            == other.audio[..COMPLETION_RECEIPT_V2_ISSUED_AT_OFFSET]
            && self.audio[immutable.clone()] == other.audio[immutable]
            && match (self.marker, other.marker) {
                (None, None) => true,
                (Some(a), Some(b)) => {
                    a[..MARKER_ISSUED] == b[..MARKER_ISSUED]
                        && a[MARKER_REVISION..AUDIO_DIGEST] == b[MARKER_REVISION..AUDIO_DIGEST]
                        && a[PUBLICATION_DIGEST..MARKER_SIGNATURE]
                            == b[PUBLICATION_DIGEST..MARKER_SIGNATURE]
                }
                _ => false,
            }
    }
}

/// Only a valid original may request renewal. A renewal must already be
/// deliverable and must not change either publication or snapshot identity.
pub(crate) fn delivery_receipt_expired(
    bytes: &[u8],
    marked: bool,
    original: Option<&[u8]>,
    now_ms: u64,
) -> Result<bool, DeviceSdkError> {
    let receipt = Receipt::parse(bytes, marked)?;
    let now = now_ms / 1000;
    if now < receipt.issued {
        return Err(invalid());
    }
    if let Some(bytes) = original {
        let first = Receipt::parse(bytes, marked)?;
        if !receipt.same_publication(&first)
            || receipt.issued < first.expires
            || now >= receipt.expires
            || receipt.expires.checked_sub(receipt.issued) != Some(RENEWAL_SECONDS)
        {
            return Err(invalid());
        }
    }
    Ok(now >= receipt.expires)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Exercise both halves of the u64 timestamps and the exact millisecond boundary.
    const NOW: u64 = (1 << 32) + 5;
    fn audio(issued: u64, expires: u64) -> Vec<u8> {
        let mut bytes = vec![0; 336];
        bytes[..8].copy_from_slice(b"BOTARCPT");
        bytes[8..10].copy_from_slice(&2u16.to_le_bytes());
        bytes[10..12].copy_from_slice(&336u16.to_le_bytes());
        bytes[32..40].copy_from_slice(&issued.to_le_bytes());
        bytes[40..48].copy_from_slice(&expires.to_le_bytes());
        bytes
    }
    fn pair(audio: &[u8]) -> Vec<u8> {
        let mut marker = vec![0; 296];
        marker[..8].copy_from_slice(b"BOTAMRK1");
        marker[8..10].copy_from_slice(&1u16.to_le_bytes());
        marker[10..12].copy_from_slice(&0x1002u16.to_le_bytes());
        marker[12..16].copy_from_slice(&296u32.to_le_bytes());
        marker[16] = 1;
        marker[68..84].copy_from_slice(&audio[32..48]);
        marker[124..156].copy_from_slice(&Sha256::digest(audio));
        marker[156..188].copy_from_slice(&audio[208..240]);
        [audio, &marker].concat()
    }

    #[test]
    fn expiry_is_exclusive_and_invalid_headers_or_intervals_fail_closed() {
        let first = audio(NOW - RENEWAL_SECONDS, NOW);
        let check = |bytes: &[u8], ms| delivery_receipt_expired(bytes, false, None, ms);
        assert_eq!(check(&first, NOW * 1000 - 1), Ok(false));
        assert_eq!(check(&first, NOW * 1000), Ok(true));
        for i in [0, 8, 10] {
            let mut bad = first.clone();
            bad[i] ^= 0x80;
            assert!(check(&bad, NOW * 1000).is_err());
        }
        for bad in [
            audio(NOW, NOW),
            audio(u64::MAX, 1),
            audio(NOW + 1, NOW + 2),
            pair(&first),
        ] {
            assert!(check(&bad, NOW * 1000).is_err());
        }
        assert!(check(&first[..335], NOW * 1000).is_err());
    }

    #[test]
    fn renewal_only_changes_validity_and_signature_for_the_same_publication() {
        let first = audio(NOW - RENEWAL_SECONDS, NOW);
        let mut next = audio(NOW, NOW + RENEWAL_SECONDS);
        next[272] = 5;
        let check = |bytes: &[u8]| delivery_receipt_expired(bytes, false, Some(&first), NOW * 1000);
        assert_eq!(check(&next), Ok(false));
        for (issued, expires) in [
            (NOW - 1, NOW - 1 + RENEWAL_SECONDS),
            (NOW + 1, NOW + 1 + RENEWAL_SECONDS),
            (NOW, NOW + RENEWAL_SECONDS - 1),
            (NOW, u64::MAX),
        ] {
            assert!(check(&audio(issued, expires)).is_err());
        }
        assert!(
            delivery_receipt_expired(&next, false, Some(&first), (NOW + RENEWAL_SECONDS) * 1000)
                .is_err()
        );
        for i in [16, 31, 48, 80, 208, 271] {
            let mut bad = next.clone();
            bad[i] ^= 1;
            assert!(check(&bad).is_err());
        }
    }

    #[test]
    fn marked_renewal_requires_the_same_snapshot_and_matching_new_audio() {
        let first = pair(&audio(NOW - RENEWAL_SECONDS, NOW));
        let mut next = pair(&audio(NOW, NOW + RENEWAL_SECONDS));
        next[336 + 232] = 1;
        let check = |bytes: &[u8]| delivery_receipt_expired(bytes, true, Some(&first), NOW * 1000);
        assert_eq!(check(&next), Ok(false));
        for len in [336, 337, 631] {
            assert!(check(&next[..len]).is_err());
        }
        for i in [0, 10, 16, 32, 64, 68, 76, 84, 92, 124, 156, 188, 224] {
            let mut bad = next.clone();
            bad[336 + i] ^= 1;
            assert!(check(&bad).is_err());
        }
    }
}
