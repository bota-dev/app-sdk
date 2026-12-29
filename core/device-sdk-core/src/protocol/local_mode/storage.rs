//! Installation-local storage. The record format is internal and never sent over BLE.

use super::{
    DeviceSdkError, Digest, ErrorCode, Operation, RetirementAction, Zeroizing, check_credential,
    transcript,
    workflow::{Credential, SecureStore},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use p256::elliptic_curve::ctutils::CtEq;
use sha2::Sha256;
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
    /// damaged store is an error. Accept only 82-byte records or
    /// 98-byte retirement records.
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
            let valid = match bytes.get(1) {
                Some(&PENDING | &ACTIVE) => bytes.len() == SIZE,
                Some(&REVOKING | &RESETTING | &PROTECTED | &ERASED) => {
                    bytes.len() == SIZE + 16 && bytes[SIZE..] != [0; 16]
                }
                _ => false,
            };
            if !valid || bytes[0] != VERSION || bytes[IDENTITY] != slot.identity {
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
const REVOKING: u8 = 2;
const RESETTING: u8 = 3;
const PROTECTED: u8 = 4;
const ERASED: u8 = 5;
// version[1] | phase[1] | identity[32] | binding_id[16] | key or retired key digest[32]
// Retirement appends operation_id[16] even after completion for lost acknowledgments.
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
        match bytes[1] {
            ERASED => return Ok(None),
            PENDING | ACTIVE => (),
            phase => {
                let code = if phase == PROTECTED {
                    ErrorCode::ProtocolRejected
                } else {
                    ErrorCode::OperationInProgress
                };
                return Err(DeviceSdkError::new(code, Operation::FactoryReset, false));
            }
        }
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
        let previous = self.read(&slot)?;
        if let Some(old) = &previous {
            // A reset result never grants ownership. Only a new verified,
            // physically confirmed offer may replace this exact marker.
            if old[1] != ERASED
                || old[BINDING] == binding_id
                || bool::from(old[KEY].ct_eq(Sha256::digest(key).as_slice()))
            {
                return Err(failed());
            }
        }
        self.replace(
            &slot,
            previous.as_ref().map(|v| v.as_slice()),
            bytes.as_slice(),
        )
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
        if !matches!(old[1], PENDING | ACTIVE) || old[BINDING] != binding_id {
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

/// A retirement replaces one exact credential in the same durable slot.
/// A restart can only re-open the operation for a read-only receipt query.
pub(super) struct PendingRetirement {
    slot: Slot,
    old: Zeroizing<Vec<u8>>,
}
impl PendingRetirement {
    pub(super) fn action(&self) -> RetirementAction {
        if matches!(self.old[1], REVOKING | PROTECTED) {
            RetirementAction::RevokeOnly
        } else {
            RetirementAction::FactoryReset
        }
    }
    pub(super) fn binding(&self) -> &[u8] {
        &self.old[BINDING]
    }
    pub(super) fn operation(&self) -> &[u8] {
        &self.old[SIZE..]
    }
}

impl<H: SecureSlots> InstallationStore<H> {
    pub(super) fn begin_retirement(
        &mut self,
        serial: &str,
        leaf: [u8; 32],
        binding: [u8; 16],
        action: RetirementAction,
        operation: [u8; 16],
    ) -> Result<PendingRetirement, DeviceSdkError> {
        let slot = Slot::new(serial, leaf)?;
        let old = self.read(&slot)?.ok_or_else(failed)?;
        if old[1] != ACTIVE || old[BINDING] != binding || operation == [0; 16] {
            return Err(failed());
        }
        // Reserve the full size up front so appending the operation ID
        // cannot leave a copy of the secret in a released allocation.
        let mut next = Zeroizing::new(Vec::with_capacity(SIZE + 16));
        next.extend_from_slice(&old);
        next[1] = match action {
            RetirementAction::RevokeOnly => REVOKING,
            RetirementAction::FactoryReset => RESETTING,
        };
        next.extend_from_slice(&operation);
        self.replace(&slot, Some(&old), &next)?;
        let saved = self.pending_retirement(serial, leaf)?;
        if !bool::from(saved.old.as_slice().ct_eq(&next)) {
            return Err(failed());
        }
        Ok(saved)
    }

    pub(super) fn pending_retirement(
        &mut self,
        serial: &str,
        leaf: [u8; 32],
    ) -> Result<PendingRetirement, DeviceSdkError> {
        let slot = Slot::new(serial, leaf)?;
        let old = self.read(&slot)?.ok_or_else(failed)?;
        if !matches!(old[1], REVOKING | RESETTING | PROTECTED | ERASED) {
            return Err(failed());
        }
        Ok(PendingRetirement { slot, old })
    }

    pub(super) fn finish_retirement(
        &mut self,
        pending: PendingRetirement,
    ) -> Result<(), DeviceSdkError> {
        // Neither tombstone retains a usable key. Remember the prior ID
        // and key digest to reject an accidentally repeated offer.
        let mut marker = [0; SIZE + 16];
        marker[..KEY.start].copy_from_slice(&pending.old[..KEY.start]);
        marker[1] = match pending.action() {
            RetirementAction::RevokeOnly => PROTECTED,
            RetirementAction::FactoryReset => ERASED,
        };
        if matches!(pending.old[1], PROTECTED | ERASED) {
            marker[KEY].copy_from_slice(&pending.old[KEY]);
        } else {
            marker[KEY].copy_from_slice(&Sha256::digest(&pending.old[KEY]));
        }
        marker[SIZE..].copy_from_slice(pending.operation());
        if marker != pending.old.as_slice() {
            self.replace(&pending.slot, Some(&pending.old), &marker)?;
        }
        if self.read(&pending.slot)?.as_deref().map(Vec::as_slice) != Some(marker.as_slice()) {
            return Err(failed());
        }
        Ok(())
    }
}
