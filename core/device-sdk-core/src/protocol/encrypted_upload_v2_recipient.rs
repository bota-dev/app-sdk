//! Framing of ordinary recording-key envelopes. Device and recipient perform
//! cryptographic verification. A relay never reserializes the signed material.
use super::{EncryptedUploadV2Capabilities, cursor::Cursor};
use crate::{
    error::{DeviceSdkError, ErrorCode, Operation},
    generated::protocol as w,
};
use sha2::{Digest, Sha256};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct OrdinaryRecipientProfile {
    pub authorization_length: usize,
    pub manifest_length: usize,
    suite: [u16; 4],
}

const PROFILES: [OrdinaryRecipientProfile; 4] = [
    OrdinaryRecipientProfile {
        authorization_length: w::UPLOAD_AUTHORIZATION_V2_FIXED_LENGTH,
        manifest_length: w::UPLOAD_MANIFEST_V2_FIXED_LENGTH,
        suite: [
            w::ENCRYPTED_UPLOAD_V2_HPKE_KEM_X25519_HKDF_SHA256,
            w::ENCRYPTED_UPLOAD_V2_HPKE_KDF_HKDF_SHA256,
            w::ENCRYPTED_UPLOAD_V2_HPKE_AEAD_CHACHA20_POLY1305,
            w::ENCRYPTED_UPLOAD_V2_KEY_FORMAT_X25519,
        ],
    },
    OrdinaryRecipientProfile {
        authorization_length: w::ENCRYPTED_UPLOAD_V2_P256_AUTH_BYTES as usize,
        manifest_length: w::ENCRYPTED_UPLOAD_V2_P256_MANIFEST_BYTES as usize,
        suite: [
            w::ENCRYPTED_UPLOAD_V2_HPKE_KEM_P256_HKDF_SHA256,
            w::ENCRYPTED_UPLOAD_V2_HPKE_KDF_HKDF_SHA256,
            w::ENCRYPTED_UPLOAD_V2_HPKE_AEAD_CHACHA20_POLY1305,
            w::ENCRYPTED_UPLOAD_V2_KEY_FORMAT_SEC1,
        ],
    },
    OrdinaryRecipientProfile {
        authorization_length: w::ENCRYPTED_UPLOAD_V2_P384_AUTH_BYTES as usize,
        manifest_length: w::ENCRYPTED_UPLOAD_V2_P384_MANIFEST_BYTES as usize,
        suite: [
            w::ENCRYPTED_UPLOAD_V2_HPKE_KEM_P384_HKDF_SHA384,
            w::ENCRYPTED_UPLOAD_V2_HPKE_KDF_HKDF_SHA384,
            w::ENCRYPTED_UPLOAD_V2_HPKE_AEAD_CHACHA20_POLY1305,
            w::ENCRYPTED_UPLOAD_V2_KEY_FORMAT_SEC1,
        ],
    },
    OrdinaryRecipientProfile {
        authorization_length: w::ENCRYPTED_UPLOAD_V2_RSA2048_AUTH_BYTES as usize,
        manifest_length: w::ENCRYPTED_UPLOAD_V2_RSA2048_MANIFEST_BYTES as usize,
        suite: [0, 0, 0, w::ENCRYPTED_UPLOAD_V2_KEY_FORMAT_RSA_SPKI],
    },
];

fn invalid() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::InvalidInput, Operation::Decode, false)
        .with_detail("unsupported or inconsistent ordinary recipient envelope")
}

fn suite(c: &Cursor<'_>, offset: usize) -> Result<[u16; 4], DeviceSdkError> {
    Ok([
        c.u16_le(offset)?,
        c.u16_le(offset + 2)?,
        c.u16_le(offset + 4)?,
        c.u16_le(offset + 8)?,
    ])
}

impl OrdinaryRecipientProfile {
    pub fn for_authorization_length(length: usize) -> Option<Self> {
        PROFILES
            .into_iter()
            .find(|p| p.authorization_length == length)
    }

    pub fn for_manifest_length(length: usize) -> Option<Self> {
        PROFILES.into_iter().find(|p| p.manifest_length == length)
    }

    pub fn extended(self) -> bool {
        self != PROFILES[0]
    }

    /// Following digests and signature move together as the public key grows.
    pub fn digest_shift(self) -> usize {
        self.authorization_length - w::UPLOAD_AUTHORIZATION_V2_FIXED_LENGTH
    }

    pub fn supported_by(self, caps: EncryptedUploadV2Capabilities) -> bool {
        self.supported_by_limits(
            caps.flags,
            caps.maximum_signed_blob_bytes,
            caps.maximum_manifest_bytes,
        )
    }

    pub fn supported_by_limits(
        self,
        flags: u32,
        maximum_signed_blob_bytes: u16,
        maximum_manifest_bytes: u16,
    ) -> bool {
        let required = w::ENCRYPTED_UPLOAD_V2_CAP_GENERIC_TARGET
            | w::ENCRYPTED_UPLOAD_V2_CAP_RECIPIENT_PROFILES;
        (!self.extended() || flags & required == required)
            && usize::from(maximum_signed_blob_bytes) >= self.authorization_length
            && usize::from(maximum_manifest_bytes) >= self.manifest_length
    }

    pub fn from_authorization(bytes: &[u8]) -> Result<Self, DeviceSdkError> {
        let p = Self::for_authorization_length(bytes.len()).ok_or_else(invalid)?;
        let c = Cursor::new(bytes);
        if c.slice(0, 8)? != w::UPLOAD_AUTHORIZATION_V2_MAGIC
            || c.u16_le(8)? != u16::from(w::ENCRYPTED_UPLOAD_V2_DOCUMENT_VERSION)
            || usize::from(c.u16_le(10)?) != bytes.len()
            || suite(&c, w::UPLOAD_AUTHORIZATION_V2_HPKE_KEM_ID_OFFSET)? != p.suite
            || (p.extended()
                && c.u16_le(w::UPLOAD_AUTHORIZATION_V2_FLAGS_OFFSET)?
                    & w::ENCRYPTED_UPLOAD_V2_AUTH_GENERIC_TARGET
                    == 0)
        {
            return Err(invalid());
        }
        Ok(p)
    }

    /// The legacy receiver transports opaque fixed-size manifests. Extended
    /// documents also have to identify the suite selected by the grant.
    pub fn validate_manifest(self, bytes: &[u8]) -> Result<(), DeviceSdkError> {
        let c = Cursor::new(bytes);
        if bytes.len() != self.manifest_length
            || (self.extended()
                && (c.slice(0, 8)? != w::UPLOAD_MANIFEST_V2_MAGIC
                    || c.u16_le(8)? != u16::from(w::ENCRYPTED_UPLOAD_V2_DOCUMENT_VERSION)
                    || usize::from(c.u16_le(10)?) != bytes.len()
                    || suite(&c, w::UPLOAD_MANIFEST_V2_HPKE_KEM_ID_OFFSET)? != self.suite))
        {
            return Err(invalid());
        }
        Ok(())
    }

    pub fn validate_pair(authorization: &[u8], manifest: &[u8]) -> Result<Self, DeviceSdkError> {
        let p = Self::from_authorization(authorization)?;
        p.validate_manifest(manifest)?;
        if p.extended()
            && Cursor::new(manifest).slice(w::UPLOAD_MANIFEST_V2_AUTHORIZATION_SHA256_OFFSET, 32)?
                != Sha256::digest(authorization).as_slice()
        {
            return Err(invalid());
        }
        Ok(p)
    }
}
