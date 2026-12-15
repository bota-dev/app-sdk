//! Installation-local storage. The record format is internal and never sent over BLE.

use super::{
    DeviceSdkError, Digest, ErrorCode, Operation, Zeroizing, check_credential, transcript,
    workflow::{Credential, SecureStore},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use p256::elliptic_curve::ctutils::CtEq;
use std::ops::Range;

#[cfg(test)]
pub(super) mod tests;

/// Native callbacks for one installation's protected, non-syncing secret store.
///
/// On Android use authenticated Keystore encryption bound to the slot name
/// and atomic files excluded from backups. On Apple use non-synchronizing
/// ThisDeviceOnly Keychain entries scoped to the installation. A shared plugin
/// process needs an equivalent isolation boundary. Refuse unsupported hosts.
///
/// Keep bytes native, wipe temporary copies and exclude them from generic
/// serializable effects, logs, ordinary checkpoints and JS callbacks.
pub trait SecureSlots {
    /// Return None only for a genuinely absent slot. A locked, unreadable or
    /// damaged store is an error. Bound reads to this format's 82 bytes.
    fn read(&mut self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, DeviceSdkError>;

    /// Atomically create if absent (None) or replace only the exact prior bytes.
    /// Return true only after durable success. Return false on a conflict and
    /// an error on uncertain writes. Preserve the old or complete new record
    /// across crashes. Serialize competing writers across all host instances.
    /// An unconditional upsert after an unlocked read cannot implement this.
    fn compare_exchange(
        &mut self,
        name: &str,
        expected: Option<&[u8]>,
        replacement: &[u8],
    ) -> Result<bool, DeviceSdkError>;
}

/// One slot per verified serial. A changed certificate must surface a conflict
/// even after a restart. The encrypted value binds the exact serial and leaf
/// to the binding ID, phase and credential in one atomic host transaction.
pub struct InstallationStore<H> {
    host: H,
}

impl<H: SecureSlots> InstallationStore<H> {
    pub fn new(host: H) -> Self {
        Self { host }
    }

    fn read(&mut self, slot: &Slot) -> Result<Option<Zeroizing<Vec<u8>>>, DeviceSdkError> {
        let value = self.host.read(&slot.name).map_err(|_| failed())?;
        if let Some(bytes) = &value {
            if bytes.len() != SIZE
                || bytes[0] != VERSION
                || !matches!(bytes[1], PENDING | ACTIVE)
                || bytes[IDENTITY] != slot.identity
            {
                return Err(failed());
            }
            check_credential(
                bytes[BINDING].try_into().map_err(|_| failed())?,
                bytes[KEY].try_into().map_err(|_| failed())?,
            )
            .map_err(|_| failed())?;
        }
        Ok(value)
    }

    fn replace(
        &mut self,
        slot: &Slot,
        expected: Option<&[u8]>,
        value: &[u8],
    ) -> Result<(), DeviceSdkError> {
        // Never propagate host details, which may contain sensitive data.
        match self.host.compare_exchange(&slot.name, expected, value) {
            Ok(true) => Ok(()),
            _ => Err(failed()),
        }
    }
}

const VERSION: u8 = 1;
const PENDING: u8 = 0;
const ACTIVE: u8 = 1;
// version[1] | phase[1] | identity[32] | binding_id[16] | K_bind[32]
const IDENTITY: Range<usize> = 2..34;
const BINDING: Range<usize> = 34..50;
const KEY: Range<usize> = 50..82;
const SIZE: usize = KEY.end;

struct Slot {
    name: String,
    identity: [u8; 32],
}

impl Slot {
    fn new(serial: &str, leaf: [u8; 32]) -> Result<Self, DeviceSdkError> {
        let serial_hash = transcript(b"bota/local/store/v1", serial)?;
        Ok(Self {
            name: format!(
                "local.{}",
                URL_SAFE_NO_PAD.encode(serial_hash.clone().finalize())
            ),
            identity: serial_hash.chain_update(leaf).finalize().into(),
        })
    }

    fn pending(
        &self,
        binding_id: [u8; 16],
        key: &[u8; 32],
    ) -> Result<Zeroizing<[u8; SIZE]>, DeviceSdkError> {
        check_credential(&binding_id, key)?;
        let mut bytes = Zeroizing::new([0; SIZE]);
        bytes[0] = VERSION;
        bytes[1] = PENDING;
        bytes[IDENTITY].copy_from_slice(&self.identity);
        bytes[BINDING].copy_from_slice(&binding_id);
        bytes[KEY].copy_from_slice(key);
        Ok(bytes)
    }
}

fn failed() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::PersistenceFailed, Operation::Provision, false)
}

impl<H: SecureSlots> SecureStore for InstallationStore<H> {
    fn load(&mut self, serial: &str, leaf: [u8; 32]) -> Result<Option<Credential>, DeviceSdkError> {
        let Some(bytes) = self.read(&Slot::new(serial, leaf)?)? else {
            return Ok(None);
        };
        let mut key = Zeroizing::new([0; 32]);
        key.copy_from_slice(&bytes[KEY]);
        Ok(Some(Credential {
            binding_id: bytes[BINDING].try_into().map_err(|_| failed())?,
            key,
            pending: bytes[1] == PENDING,
        }))
    }

    fn insert_pending(
        &mut self,
        serial: &str,
        leaf: [u8; 32],
        binding_id: [u8; 16],
        key: &[u8; 32],
    ) -> Result<(), DeviceSdkError> {
        let slot = Slot::new(serial, leaf)?;
        let bytes = slot.pending(binding_id, key)?;
        self.replace(&slot, None, bytes.as_slice())
    }

    fn replace_pending(
        &mut self,
        serial: &str,
        leaf: [u8; 32],
        previous: &Credential,
        binding_id: [u8; 16],
        key: &[u8; 32],
    ) -> Result<(), DeviceSdkError> {
        if !previous.pending
            || previous.binding_id == binding_id
            || bool::from(key.ct_eq(&*previous.key))
        {
            return Err(failed());
        }
        let slot = Slot::new(serial, leaf)?;
        let old = slot.pending(previous.binding_id, &previous.key)?;
        let new = slot.pending(binding_id, key)?;
        self.replace(&slot, Some(old.as_slice()), new.as_slice())
    }

    fn promote(
        &mut self,
        serial: &str,
        leaf: [u8; 32],
        binding_id: [u8; 16],
    ) -> Result<(), DeviceSdkError> {
        let slot = Slot::new(serial, leaf)?;
        let old = self.read(&slot)?.ok_or_else(failed)?;
        if old[BINDING] != binding_id {
            return Err(failed());
        }
        if old[1] == ACTIVE {
            return Ok(());
        }
        let mut updated = old.clone();
        updated[1] = ACTIVE;
        self.replace(&slot, Some(old.as_slice()), &updated)
    }
}
