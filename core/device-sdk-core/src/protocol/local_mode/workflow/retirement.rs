//! Gated receipt prototype. Firmware command numbers, capability and the
//! distinct factory signing purpose require board approval before adoption.
use super::*;
use crate::protocol::local_mode::{
    Digest, Gatt, InstallationStore, LocalTransport, PrehashVerifier, SecureSlots, Sha256,
    Signature, VerifyingKey, point, storage::PendingRetirement, transcript,
};

/// Only after explicit user confirmation on the current installation.
/// A reset permanently discards device-side data, including unread recordings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RetirementAction {
    RevokeOnly,
    FactoryReset,
}
impl RetirementAction {
    fn code(self) -> u8 {
        match self {
            Self::RevokeOnly => 1,
            Self::FactoryReset => 2,
        }
    }
}

/// Result for the exact old binding, never authorization to claim the device.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RetirementStatus {
    Protected,
    Erased,
}

/// Trusted integration configuration only. No defaults or production IDs.
/// The additional capability bit must be present in authenticated state.
#[derive(Clone, Copy)]
pub struct RetirementCommands {
    pub submit: u8,
    pub query: u8,
    pub capability: u16,
}
impl RetirementCommands {
    pub(super) fn validate(self, commands: Commands) -> Result<(), DeviceSdkError> {
        commands.validate()?;
        if (self.submit, self.query, self.capability) != (0x54, 0x55, 0x0010)
            || [self.submit, self.query]
                .iter()
                .any(|id| commands.ids().contains(id))
        {
            return Err(error(ErrorCode::InvalidInput));
        }
        Ok(())
    }
}

fn fresh(io: &mut impl Channel) -> Result<[u8; 16], DeviceSdkError> {
    let mut value = [0; 16];
    io.fill_random(&mut value)?;
    if value == [0; 16] {
        return Err(invalid());
    }
    Ok(value)
}

const OPERATION_DOMAIN: &[u8] = b"bota/local/retirement/v1";
const RESULT_DOMAIN: &[u8] = b"bota/local/retirement-result/v1";
const RESULT_BYTES: usize = 67;

// An erased device only needs this commitment and the terminal outcome.
// The journal need not retain the old binding ID or secret after erasure.
fn commitment(
    device: &identity::VerifiedIdentity,
    pending: &PendingRetirement,
) -> Result<[u8; 32], DeviceSdkError> {
    Ok(transcript(OPERATION_DOMAIN, device.serial())?
        .chain_update(device.leaf_hash())
        .chain_update(pending.binding())
        .chain_update(pending.operation())
        .chain_update([pending.action().code()])
        .finalize()
        .into())
}

// The controller never signs caller-provided bytes. It reconstructs the
// terminal tuple from its durable journal after revocation or verified erase.
// A challenge is needed because recovery may run after the old K_bind is gone.
fn accept<H: SecureSlots>(
    store: &mut InstallationStore<H>,
    pending: PendingRetirement,
    device: &identity::VerifiedIdentity,
    command: u8,
    challenge: [u8; 16],
    reply: &[u8],
) -> Result<RetirementStatus, DeviceSdkError> {
    let (result, raw) = plain_result(command, reply)?
        .split_first()
        .ok_or_else(invalid)?;
    let action = pending.action().code();
    let status = match (pending.action(), *result) {
        (RetirementAction::RevokeOnly, 1) => RetirementStatus::Protected,
        (RetirementAction::FactoryReset, 2) => RetirementStatus::Erased,
        _ => return Err(invalid()),
    };
    let digest = Sha256::new()
        .chain_update(RESULT_DOMAIN)
        .chain_update(commitment(device, &pending)?)
        .chain_update([command, action, *result])
        .chain_update(challenge)
        .finalize();
    let signature = Signature::from_slice(raw).map_err(|_| invalid())?;
    if signature.normalize_s() != signature {
        return Err(invalid());
    }
    VerifyingKey::from(point(&device.public_key())?)
        .verify_prehash(&digest, &signature)
        .map_err(|_| invalid())?;
    store.finish_retirement(pending)?;
    Ok(status)
}

impl<C: Channel> Authenticated<'_, C> {
    /// Submit once on this authenticated link and close it on every exit.
    /// Only invoke after settling transfers and obtaining explicit confirmation.
    /// If the result is ambiguous, use [LocalTransport::recover_retirement].
    /// Do not retry this method or erase the installation's media.
    pub fn retire<H: SecureSlots>(
        mut self,
        store: &mut InstallationStore<H>,
        ops: RetirementCommands,
        action: RetirementAction,
    ) -> Result<RetirementStatus, DeviceSdkError> {
        ops.validate(self.active.as_ref().ok_or_else(invalid)?.0.commands)?;
        if self.refresh_state()? & ops.capability == 0 {
            return Err(error(ErrorCode::UnsupportedCapability));
        }
        let (mut link, mut session) = self.active.take().ok_or_else(invalid)?;
        let operation = fresh(link.io)?;
        let challenge = fresh(link.io)?;
        if operation == challenge {
            return Err(invalid());
        }
        let body = [
            &[action.code()][..],
            &self.binding_id,
            &operation,
            &challenge,
        ]
        .concat();
        let wire = session.seal(ops.submit, &body)?;
        link.check(self.expires)?;
        let pending = store.begin_retirement(
            self.serial(),
            self.identity.leaf_hash(),
            self.binding_id,
            action,
            operation,
        )?;
        let reply = link.raw(&wire, RESULT_BYTES, self.expires.min(link.after(IO_MS)))?;
        accept(
            store,
            pending,
            &self.identity,
            ops.submit,
            challenge,
            &reply,
        )
    }
}

impl<G: Gatt> LocalTransport<G> {
    /// Authenticate only the active owner shown at confirmation. This
    /// operation never binds, retries a pending bind or promotes a credential.
    pub fn connect_for_retirement<H: SecureSlots>(
        &mut self,
        store: &mut InstallationStore<H>,
        policy: &FactoryPolicy<'_>,
        commands: Commands,
        serial: &str,
        binding: [u8; 16],
    ) -> Result<Authenticated<'_, Self>, DeviceSdkError> {
        connect_matching(
            self,
            store,
            policy,
            commands,
            Intent::Reconnect { serial },
            Some(binding),
        )
    }

    /// Query the original operation on a new protected connection. This path
    /// never submits a reset, reauthenticates with a retired key or changes
    /// permissions based on discovery. Unknown results leave the slot fenced.
    pub fn recover_retirement<H: SecureSlots>(
        &mut self,
        store: &mut InstallationStore<H>,
        policy: &FactoryPolicy<'_>,
        commands: Commands,
        ops: RetirementCommands,
        serial: &str,
    ) -> Result<RetirementStatus, DeviceSdkError> {
        self.recover_matching_retirement(store, policy, commands, ops, serial, None)
    }

    /// Recover only a revoke-only result for the original installation binding.
    /// Reset requests and receipts must use the unified reset workflow.
    pub fn recover_revoke(
        &mut self,
        store: &mut InstallationStore<impl SecureSlots>,
        policy: &FactoryPolicy<'_>,
        commands: Commands,
        ops: RetirementCommands,
        serial: &str,
        binding: [u8; 16],
    ) -> Result<RetirementStatus, DeviceSdkError> {
        self.recover_matching_retirement(
            store,
            policy,
            commands,
            ops,
            serial,
            Some((RetirementAction::RevokeOnly, binding)),
        )
    }

    pub(crate) fn recover_matching_retirement<H: SecureSlots>(
        &mut self,
        store: &mut InstallationStore<H>,
        policy: &FactoryPolicy<'_>,
        commands: Commands,
        ops: RetirementCommands,
        serial: &str,
        expected: Option<(RetirementAction, [u8; 16])>,
    ) -> Result<RetirementStatus, DeviceSdkError> {
        let mut link = Link {
            generation: self.generation(),
            io: self,
            commands,
        };
        ops.validate(commands)?;
        link.check(link.after(PAIR_MS))?;
        let discovery = link.discovery()?;
        if discovery.serial != serial {
            return Err(error(ErrorCode::IdentityMismatch));
        }
        // Never query across incompatible layouts. Boot state by itself
        // is neither evidence of erasure nor authority to submit again.
        if discovery.state[0] != 1 {
            return Err(error(ErrorCode::UnsupportedCapability));
        }
        let identity = link.identity(serial, policy)?;
        let pending = store.pending_retirement(serial, identity.leaf_hash())?;
        if let Some((action, binding)) = expected
            && (pending.action() != action || pending.binding() != binding)
        {
            return Err(invalid());
        }
        let challenge = fresh(link.io)?;
        let id = commitment(&identity, &pending)?;
        let request = [&[ops.query][..], &id, &challenge].concat();
        let reply = link.raw(&request, RESULT_BYTES, link.after(IO_MS))?;
        accept(store, pending, &identity, ops.query, challenge, &reply)
    }
}
