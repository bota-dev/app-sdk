//! Factory reset and receipt-only recovery. The caller chooses the mode of the
//! original binding and confirms data loss. Never switch modes on an error.
use crate::{
    error::{DeviceSdkError, ErrorCode, Operation},
    protocol::{ResetHttps, validate_reset_command_id},
};

mod sealed {
    pub trait Target {}
}

/// Both operations consume one link attempt. An ambiguous outcome requires
/// recovery with the original durable state, never another submission.
pub trait FactoryReset: sealed::Target + Sized {
    type Authorization;

    fn factory_reset(
        self,
        authorization: Self::Authorization,
    ) -> Result<ResetProgress, DeviceSdkError>;
    fn recover_factory_reset(self) -> Result<ResetProgress, DeviceSdkError>;
}

/// A relay or an outstanding command is never evidence of erasure.
pub enum ResetProgress {
    Relay {
        stream: ResetHttps,
        opening: Vec<u8>,
    },
    AwaitingConfirmation,
    Erased,
}

impl ResetProgress {
    pub fn is_erased(&self) -> bool {
        matches!(self, Self::Erased)
    }

    /// Hand off the single stream to the host's opaque TLS byte pump.
    pub fn into_relay(self) -> Result<(ResetHttps, Vec<u8>), DeviceSdkError> {
        match self {
            Self::Relay { stream, opening } => Ok((stream, opening)),
            _ => Err(rejected()),
        }
    }
}

fn rejected() -> DeviceSdkError {
    DeviceSdkError::new(ErrorCode::ProtocolRejected, Operation::FactoryReset, false)
        .with_detail("factory reset context or evidence mismatch")
}

/// PROTO-001 reset-https-v1. The device terminates TLS and verifies authority.
pub struct Online<'a> {
    pub capability: &'a [u8],
    pub stream_id: u32,
    pub mtu: u16,
    pub host_limit: u16,
}

/// Correlates the already confirmed, persisted command. Neither field
/// substitutes for a signed execution authorization.
pub struct OnlineClaim<'a> {
    pub command_id: &'a str,
    pub session_id: &'a [u8; 16],
}

impl Online<'_> {
    fn open(self, claim: Option<(&str, &[u8; 16])>) -> Result<ResetProgress, DeviceSdkError> {
        let (stream, opening) = ResetHttps::open(
            self.capability,
            self.stream_id,
            self.mtu,
            self.host_limit,
            claim,
        )?;
        Ok(ResetProgress::Relay { stream, opening })
    }
}

impl sealed::Target for Online<'_> {}

impl<'a> FactoryReset for Online<'a> {
    type Authorization = OnlineClaim<'a>;

    fn factory_reset(self, claim: Self::Authorization) -> Result<ResetProgress, DeviceSdkError> {
        self.open(Some((claim.command_id, claim.session_id)))
    }

    fn recover_factory_reset(self) -> Result<ResetProgress, DeviceSdkError> {
        self.open(None)
    }
}

/// Match a persisted command to an authenticated result. The host must fetch
/// the result under the original account and project. This comparison cannot
/// authenticate an API response or authorize a reset.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct CloudCommand<'a> {
    pub device_id: &'a str,
    pub command_id: &'a str,
    pub binding_generation: u32,
}

impl CloudCommand<'_> {
    pub fn reconcile(
        self,
        actual: Self,
        action: &str,
        status: &str,
    ) -> Result<ResetProgress, DeviceSdkError> {
        validate_reset_command_id(self.command_id)?;
        if self != actual
            || self.device_id.trim().is_empty()
            || self.binding_generation == 0
            || action != "factory_reset"
        {
            return Err(rejected());
        }
        match status {
            "executed" => Ok(ResetProgress::Erased),
            "pending" | "delivered" => Ok(ResetProgress::AwaitingConfirmation),
            _ => Err(rejected()),
        }
    }
}

#[cfg(any(feature = "local-mode", test))]
mod local {
    use super::*;
    use crate::protocol::local_mode::{
        Commands, FactoryPolicy, Gatt, InstallationStore, Intent, LocalTransport, RetirementAction,
        RetirementCommands, RetirementStatus, SecureSlots,
    };

    /// A fresh protected link, the original installation store and a trusted
    /// board profile. Never infer this mode from connectivity or advertisements.
    pub struct Local<'a, G: Gatt, H: SecureSlots> {
        pub link: &'a mut LocalTransport<G>,
        pub store: &'a mut InstallationStore<H>,
        pub policy: &'a FactoryPolicy<'a>,
        pub commands: Commands,
        pub receipts: RetirementCommands,
        pub serial: &'a str,
        pub binding: [u8; 16],
    }

    /// Supply only after settling transfers and confirming permanent loss
    /// of device data. The stored owner key still has to authenticate.
    pub enum LocalConfirmation {
        Erase,
    }

    fn verified(status: RetirementStatus) -> Result<ResetProgress, DeviceSdkError> {
        match status {
            RetirementStatus::Erased => Ok(ResetProgress::Erased),
            RetirementStatus::Protected => Err(rejected()),
        }
    }

    impl<G: Gatt, H: SecureSlots> sealed::Target for Local<'_, G, H> {}

    impl<G: Gatt, H: SecureSlots> FactoryReset for Local<'_, G, H> {
        type Authorization = LocalConfirmation;

        fn factory_reset(
            self,
            LocalConfirmation::Erase: Self::Authorization,
        ) -> Result<ResetProgress, DeviceSdkError> {
            let owner = self.link.connect(
                self.store,
                self.policy,
                self.commands,
                Intent::Reconnect {
                    serial: self.serial,
                },
            )?;
            if owner.binding_id() != self.binding {
                return Err(rejected());
            }
            verified(owner.retire(self.store, self.receipts, RetirementAction::FactoryReset)?)
        }

        fn recover_factory_reset(self) -> Result<ResetProgress, DeviceSdkError> {
            verified(self.link.recover_matching_retirement(
                self.store,
                self.policy,
                self.commands,
                self.receipts,
                self.serial,
                Some(self.binding),
            )?)
        }
    }
}

#[cfg(any(feature = "local-mode", test))]
pub use local::{Local, LocalConfirmation};
