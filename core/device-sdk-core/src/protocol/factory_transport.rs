//! Online factory identity and connection certificate transport.
//! The backend verifies the signature and its fresh challenge. A matching
//! receipt confirms local storage only, before the server's connection trial.
use super::encode_provisioning_chunks;
use crate::{
    error::{DeviceSdkError, ErrorCode, Operation},
    generated::protocol as wire,
};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

fn invalid() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::ProtocolRejected, Operation::Provision, false)
        .with_detail("invalid factory proof or installation receipt")
}

pub struct FactoryChallenge {
    pub chunks: Vec<Vec<u8>>,
    pub selectors: Vec<[u8; 2]>,
}

pub fn factory_challenge(purpose: &str, nonce: &[u8]) -> Result<FactoryChallenge, DeviceSdkError> {
    let purpose = match purpose {
        "bind" => wire::FACTORY_BIND,
        "recover" => wire::FACTORY_RECOVER,
        _ => return Err(invalid()),
    };
    if nonce.len() != 2 * wire::FACTORY_CHALLENGE_FRAME_DATA_WIDTH {
        return Err(invalid());
    }
    let chunks = nonce
        .as_chunks::<{ wire::FACTORY_CHALLENGE_FRAME_DATA_WIDTH }>()
        .0
        .iter()
        .enumerate()
        .map(|(i, part)| {
            let mut frame = vec![purpose, i as u8];
            frame.extend_from_slice(part);
            frame
        })
        .collect();
    let selectors = (0..wire::FACTORY_SIGNATURE_PAGES)
        .map(|index| [wire::FACTORY_SELECT_PAGE, index])
        .collect();
    Ok(FactoryChallenge { chunks, selectors })
}

pub fn factory_signature(pages: &[Vec<u8>]) -> Result<Vec<u8>, DeviceSdkError> {
    if pages.len() != usize::from(wire::FACTORY_SIGNATURE_PAGES) {
        return Err(invalid());
    }
    let mut signature = Vec::with_capacity(64);
    for (index, page) in pages.iter().enumerate() {
        if page.len() != wire::FACTORY_SIGNATURE_FRAME_FIXED_LENGTH
            || page[wire::FACTORY_SIGNATURE_FRAME_INDEX_OFFSET] != index as u8
            || page[wire::FACTORY_SIGNATURE_FRAME_COUNT_OFFSET] != wire::FACTORY_SIGNATURE_PAGES
        {
            return Err(invalid());
        }
        signature.extend_from_slice(&page[wire::FACTORY_SIGNATURE_FRAME_DATA_OFFSET..]);
    }
    if signature.len() != 64 {
        return Err(invalid());
    }
    let (r, s) = signature.split_at(32);
    if r.iter().all(|&b| b == 0)
        || r >= wire::COUNTRY_CONFIG_P256_ORDER
        || s.iter().all(|&b| b == 0)
        || s > wire::COUNTRY_CONFIG_P256_HALF_ORDER
    {
        return Err(invalid());
    }
    Ok(signature)
}

pub struct CertificateInstallation {
    pub chunks: Vec<Vec<u8>>,
    pub digest: [u8; wire::CERTIFICATE_RECEIPT_DIGEST_WIDTH],
}

impl Drop for CertificateInstallation {
    fn drop(&mut self) {
        self.chunks.zeroize();
        self.digest.zeroize();
    }
}

pub fn certificate_installation(
    certificate: &str,
    key: String,
    mtu: usize,
) -> Result<CertificateInstallation, DeviceSdkError> {
    let key = Zeroizing::new(key);
    let (certificate, key) = (certificate.trim(), key.trim());
    if !(23..=517).contains(&mtu)
        || [certificate, key].iter().any(|s| {
            s.is_empty()
                || s.len() > usize::from(wire::CERTIFICATE_PEM_MAX_BYTES)
                || s.contains('\0')
        })
    {
        return Err(invalid());
    }
    let payload = Zeroizing::new(format!("{certificate}\n{key}\n"));
    let digest = Sha256::digest(payload.as_bytes())[..wire::CERTIFICATE_RECEIPT_DIGEST_WIDTH]
        .try_into()
        .map_err(|_| invalid())?;
    let chunks = encode_provisioning_chunks(payload.as_bytes(), mtu)?;
    Ok(CertificateInstallation { chunks, digest })
}

pub fn certificate_receipt(
    bytes: &[u8],
    expected: Option<&[u8]>,
) -> Result<&'static str, DeviceSdkError> {
    if bytes.len() != wire::CERTIFICATE_RECEIPT_FIXED_LENGTH
        || bytes[wire::CERTIFICATE_RECEIPT_VERSION_OFFSET] != wire::CERTIFICATE_RECEIPT_VERSION
    {
        return Err(invalid());
    }
    let status = bytes[wire::CERTIFICATE_RECEIPT_STATUS_OFFSET];
    // A preflight read checks capability only. Never treat a previous receipt as the current result.
    if expected.is_none()
        && matches!(
            status,
            wire::CERTIFICATE_RECEIPT_PENDING
                | wire::CERTIFICATE_RECEIPT_INSTALLED
                | wire::CERTIFICATE_RECEIPT_FAILED
        )
    {
        return Ok("ready");
    }
    let digest = expected
        .filter(|d| d.len() == wire::CERTIFICATE_RECEIPT_DIGEST_WIDTH)
        .ok_or_else(invalid)?;
    match status {
        wire::CERTIFICATE_RECEIPT_PENDING => Ok("pending"),
        wire::CERTIFICATE_RECEIPT_INSTALLED
            if &bytes[wire::CERTIFICATE_RECEIPT_DIGEST_OFFSET..] == digest =>
        {
            Ok("installed")
        }
        _ => Err(invalid()),
    }
}
