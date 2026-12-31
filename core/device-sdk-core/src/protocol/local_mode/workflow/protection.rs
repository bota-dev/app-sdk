//! Read-only diagnostics. No credential, proof of possession or session handle.
use super::*;
use crate::protocol::local_mode::{Gatt, LocalTransport};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum ProtectionReason {
    Revoked = 1,
    Erasing = 2,
    EraseFailed = 3,
    Inconsistent = 4,
}

/// Only the certificate chain and its serial have been validated. The reason
/// is advisory and cannot authorize any operation or invalidate stored keys.
pub struct ProtectionReport {
    pub serial: String,
    pub reason: ProtectionReason,
}

impl<G: Gatt> LocalTransport<G> {
    /// Inspect a protected peer on a fresh encrypted link. This deliberately
    /// takes no store. A report does not authenticate the peer as an owner.
    pub fn inspect_protection(
        &mut self,
        policy: &FactoryPolicy<'_>,
        commands: Commands,
        expected_serial: Option<&str>,
    ) -> Result<ProtectionReport, DeviceSdkError> {
        let mut link = Link {
            generation: self.generation(),
            io: self,
            commands,
        };
        commands.validate()?;
        if commands.factory_cert != 0x02 {
            return Err(error(ErrorCode::InvalidInput));
        }
        link.check(link.after(PAIR_MS))?;
        let first = link.discovery()?;
        if expected_serial.is_some_and(|s| s != first.serial) {
            return Err(error(ErrorCode::IdentityMismatch));
        }
        let (3, [1, 0, 3, code, _, _]) = (first.legacy, first.state) else {
            return Err(error(ErrorCode::ProtocolRejected));
        };
        let reason = match code {
            1 => ProtectionReason::Revoked,
            2 => ProtectionReason::Erasing,
            3 => ProtectionReason::EraseFailed,
            4 => ProtectionReason::Inconsistent,
            _ => return Err(invalid()),
        };
        link.identity(&first.serial, policy)?;
        let last = link.discovery()?;
        if first.serial != last.serial || first.legacy != last.legacy || first.state != last.state {
            return Err(error(ErrorCode::ProtocolRejected));
        }
        Ok(ProtectionReport {
            serial: first.serial,
            reason,
        })
    }
}
