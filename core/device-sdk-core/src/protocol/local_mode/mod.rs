//! Offline Local Mode for native Rust integrations. Use [LocalTransport::connect]
//! with a trusted manufacturing policy, an exclusive BLE connection and
//! installation-scoped protected storage. There is no default production
//! profile and no fallback to Online. Shipping facades keep this feature off.
//!
//! Run on a worker with independent BLE callbacks. Supply the profile from
//! trusted SDK configuration. Use a new link and the original installation
//! store on reconnect. Drop the handle to end the session.
//!
//! ```
//! use bota_device_sdk_core::{error::DeviceSdkError, protocol::local_mode::*};
//!
//! fn count_owned_recordings<G: Gatt, H: SecureSlots>(
//!     radio: G, store: &mut InstallationStore<H>, policy: &FactoryPolicy<'_>,
//!     commands: Commands, serial: &str,
//! ) -> Result<usize, DeviceSdkError> {
//!     let mut link = LocalTransport::new(radio);
//!     let mut owner = link.connect(store, policy, commands, Intent::Reconnect { serial })?;
//!     Ok(owner.list_recordings()?.entries.len())
//! }
//! ```

use crate::error::{DeviceSdkError, ErrorCode, Operation};
use chacha20poly1305::{
    ChaCha20Poly1305, KeyInit,
    aead::{Aead, Payload},
};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use p256::{
    PublicKey, SecretKey,
    ecdh::diffie_hellman,
    ecdsa::{Signature, VerifyingKey, signature::hazmat::PrehashVerifier},
    elliptic_curve::sec1::ToSec1Point,
};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

mod identity;
mod transport;
mod workflow;
pub use identity::{DEVICE_IDENTITY_SIGNING_OID, FactoryPolicy};
pub use transport::{Field, Gatt, LocalTransport};
pub use workflow::retirement::{RetirementAction, RetirementCommands, RetirementStatus};
pub use workflow::{Authenticated, Commands, Intent, ProtectionReason, ProtectionReport};
mod storage;
pub use storage::{InstallationStore, SecureSlots};
mod session;
#[cfg(test)]
use session::PendingSession;
use session::{LocalSession, Reconnect};
#[cfg(test)]
mod tests;

type Secret = Zeroizing<[u8; 32]>;

fn invalid() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::IntegrityFailed, Operation::Decode, false)
        .with_detail("local authentication failed")
}

// Reject a zero-filled read or failed generator before persistence or proof.
fn check_credential(binding: &[u8; 16], key: &[u8; 32]) -> Result<(), DeviceSdkError> {
    if *binding == [0; 16] || key.iter().fold(0, |acc, byte| acc | byte) == 0 {
        return Err(invalid());
    }
    Ok(())
}

fn transcript(domain: &[u8], serial: &str) -> Result<Sha256, DeviceSdkError> {
    let len = u8::try_from(serial.len()).map_err(|_| invalid())?;
    if len == 0 || serial.contains('\0') {
        return Err(invalid());
    }
    Ok(Sha256::new()
        .chain_update(domain)
        .chain_update([len])
        .chain_update(serial.as_bytes()))
}

fn point(raw: &[u8; 64]) -> Result<PublicKey, DeviceSdkError> {
    let mut sec1 = [4; 65];
    sec1[1..].copy_from_slice(raw);
    PublicKey::from_sec1_bytes(&sec1).map_err(|_| invalid())
}

fn derive(input: &[u8], salt: &[u8; 32], info: &[u8]) -> Result<Secret, DeviceSdkError> {
    let mut key = Zeroizing::new([0; 32]);
    Hkdf::<Sha256>::new(Some(salt), input)
        .expand(info, key.as_mut())
        .map_err(|_| invalid())?;
    Ok(key)
}

fn mac(key: &[u8; 32], parts: &[&[u8]]) -> Result<Hmac<Sha256>, DeviceSdkError> {
    let mut m = Hmac::<Sha256>::new_from_slice(key).map_err(|_| invalid())?;
    for part in parts {
        m.update(part);
    }
    Ok(m)
}

/// Called only after validating the leaf against the pinned factory profile.
struct BindStart {
    hash: Sha256,
    identity: VerifyingKey,
    private: SecretKey,
    reveal: [u8; 80],
}

impl BindStart {
    pub fn new(
        serial: &str,
        leaf_hash: [u8; 32],
        verified_key: [u8; 64],
        fill_random: impl FnOnce(&mut [u8]) -> Result<(), DeviceSdkError>,
    ) -> Result<Self, DeviceSdkError> {
        let hash = transcript(b"bota/local/bind/v1", serial)?.chain_update(leaf_hash);
        let identity = VerifyingKey::from(point(&verified_key)?);
        let mut random = Zeroizing::new([0; 48]);
        fill_random(random.as_mut())?;
        // Reject an invalid scalar. A retry must draw all material again.
        let private = SecretKey::from_slice(&random[..32]).map_err(|_| invalid())?;
        if random[32..] == [0; 16] {
            return Err(invalid());
        }
        let mut reveal = [0; 80];
        reveal[..16].copy_from_slice(&random[32..]);
        reveal[16..].copy_from_slice(&private.public_key().to_sec1_point(false).as_bytes()[1..]);
        Ok(Self {
            hash,
            identity,
            private,
            reveal,
        })
    }

    pub fn commitment(&self) -> [u8; 32] {
        Sha256::digest(self.reveal).into()
    }

    pub fn reveal(self, challenge: [u8; 80]) -> Result<(BindProof, [u8; 80]), DeviceSdkError> {
        let peer = point(challenge[16..].try_into().map_err(|_| invalid())?)?;
        let t = self
            .hash
            .chain_update(self.reveal)
            .chain_update(challenge)
            .finalize()
            .into();
        Ok((
            BindProof {
                identity: self.identity,
                private: self.private,
                peer,
                t,
            },
            self.reveal,
        ))
    }
}

struct BindProof {
    identity: VerifyingKey,
    private: SecretKey,
    peer: PublicKey,
    t: [u8; 32],
}

impl BindProof {
    pub fn verify(self, proof: [u8; 64]) -> Result<BindOffer, DeviceSdkError> {
        let sig = Signature::from_slice(&proof).map_err(|_| invalid())?;
        if sig.normalize_s() != sig {
            return Err(invalid());
        }
        self.identity
            .verify_prehash(&self.t, &sig)
            .map_err(|_| invalid())?;
        let shared = diffie_hellman(self.private.to_nonzero_scalar(), self.peer.as_affine());
        let key = derive(shared.raw_secret_bytes(), &self.t, b"bota/local/offer/v1")?;
        Ok(BindOffer { key, t: self.t })
    }
}

/// Available only after proof verification. Firmware compares the four
/// physical presses locally before releasing the encrypted credential.
struct BindOffer {
    key: Secret,
    t: [u8; 32],
}

impl BindOffer {
    pub fn long_presses(&self) -> [bool; 4] {
        std::array::from_fn(|i| self.t[0] & (0x80 >> i) != 0)
    }

    /// Persist pending material under the verified identity and binding ID in
    /// non-syncing OS storage. Return the key actually read back. Keep it pending
    /// until a new authenticated state read proves commitment, even on timeout.
    pub fn save_and_confirm(
        self,
        offer: &[u8],
        save_and_read: impl FnOnce([u8; 16], &[u8; 32]) -> Result<Zeroizing<[u8; 32]>, DeviceSdkError>,
    ) -> Result<[u8; 48], DeviceSdkError> {
        if offer.len() != 76 {
            return Err(invalid());
        }
        let nonce: &[u8; 12] = offer[..12].try_into().map_err(|_| invalid())?;
        let cipher = ChaCha20Poly1305::new((&*self.key).into());
        let plain = Zeroizing::new(
            cipher
                .decrypt(
                    nonce.into(),
                    Payload {
                        msg: &offer[12..],
                        aad: &self.t,
                    },
                )
                .map_err(|_| invalid())?,
        );
        let id: [u8; 16] = plain[..16].try_into().map_err(|_| invalid())?;
        let key: &[u8; 32] = plain[16..].try_into().map_err(|_| invalid())?;
        check_credential(&id, key)?;
        let stored = save_and_read(id, key)?;
        let parts: [&[u8]; 3] = [b"bind-confirm", &self.t, &id];
        let proof = mac(&stored, &parts)?.finalize().into_bytes();
        mac(key, &parts)?.verify_slice(&proof).map_err(|_| {
            DeviceSdkError::new(ErrorCode::PersistenceFailed, Operation::Provision, false)
        })?;
        let mut result = [0; 48];
        result[..16].copy_from_slice(&id);
        result[16..].copy_from_slice(&proof);
        Ok(result)
    }
}
