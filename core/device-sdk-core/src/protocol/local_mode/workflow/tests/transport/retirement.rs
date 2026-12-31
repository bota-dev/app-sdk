//! Independent peripheral fixture for proposed command/receipt semantics.
use super::*;
use crate::protocol::local_mode::{RetirementAction, RetirementCommands, RetirementStatus};

mod persistence;

const OPS: RetirementCommands = RetirementCommands {
    submit: 0x54,
    query: 0x55,
    capability: 0x10,
};

#[derive(Default)]
pub(in super::super) struct Journal {
    action: u8,
    operation: [u8; 16],
    challenge: [u8; 16],
    fault: Receipt,
}

#[derive(Default, Clone, Copy)]
enum Receipt {
    #[default]
    Good,
    Lost,
    WrongOwner,
    WrongOperation,
    WrongAction,
    StaleChallenge,
    WrongPurpose,
    WrongStatus,
    BadSignature,
    PlainSuccess,
}

impl Device {
    pub(in super::super) fn retirement_result(
        &mut self,
        op: u8,
        request: &[u8],
    ) -> Result<Vec<u8>, DeviceSdkError> {
        let j = self.retirement.as_mut().expect("qualified board only");
        let mut nonce = [0; 16];
        match op {
            0x54 => {
                // Verify the original owner's AEAD, binding and exact sequence.
                assert!(self.occupied);
                assert_eq!(
                    request[..14],
                    [1, 0x54, 2, 0, 0, 0, 0, 0, 0, 0, 49, 0, 0, 0]
                );
                let r = self.r.unwrap();
                let k = derive(&seed("owner"), &r, b"bota/local/v1/c2d")?;
                let mut iv = [0; 12];
                iv[4] = 2;
                let body = ChaCha20Poly1305::new((&*k).into())
                    .decrypt(
                        (&iv).into(),
                        Payload {
                            aad: &[r.as_slice(), &request[..14]].concat(),
                            msg: &request[14..],
                        },
                    )
                    .map_err(|_| invalid())?;
                assert_eq!(body[1..17], ID);
                assert_eq!(j.action, 0, "never replay a destructive command");
                j.action = body[0];
                j.operation.copy_from_slice(&body[17..33]);
                nonce.copy_from_slice(&body[33..]);
                self.occupied = false;
                self.r = None;
            }
            0x55 => {
                assert_eq!(request.len(), 49);
                nonce.copy_from_slice(&request[33..]);
            }
            _ => unreachable!(),
        }
        assert_ne!(nonce, j.challenge);
        let mut action = j.action;
        let mut result = j.action;
        let mut owner = ID;
        let mut operation = j.operation;
        let mut purpose = b"bota/local/retirement-result/v1".as_slice();
        match j.fault {
            Receipt::Lost => {
                j.challenge = nonce;
                return Err(invalid());
            }
            Receipt::PlainSuccess => return Ok(vec![op, 0]),
            Receipt::WrongOwner => owner[0] ^= 1,
            Receipt::WrongOperation => operation[0] ^= 1,
            Receipt::WrongAction => action ^= 3,
            Receipt::StaleChallenge => nonce = j.challenge,
            Receipt::WrongPurpose => purpose = b"bota/local/bind/v1",
            Receipt::WrongStatus => result ^= 3,
            _ => (),
        }
        let commitment = |owner: [u8; 16], operation: [u8; 16]| {
            Sha256::new()
                .chain_update(b"bota/local/retirement/v1")
                .chain_update([SN.len() as u8])
                .chain_update(SN.as_bytes())
                .chain_update(Sha256::digest(self.fixture.chain()[0]))
                .chain_update(owner)
                .chain_update(operation)
                .chain_update([j.action])
                .finalize()
        };
        if op == 0x55 {
            assert_eq!(&request[1..33], commitment(ID, j.operation).as_slice());
        }
        let t = Sha256::new()
            .chain_update(purpose)
            .chain_update(commitment(owner, operation))
            .chain_update([op, action, result])
            .chain_update(nonce)
            .finalize();
        let proof: Signature = self.signing.sign_prehash(&t).unwrap();
        let mut out = vec![op, 0, result];
        out.extend_from_slice(&proof.normalize_s().to_bytes());
        if matches!(j.fault, Receipt::BadSignature) {
            out[3] ^= 1;
        }
        Ok(out)
    }
}

#[test]
fn reset_lost_response_restart_requires_fresh_bound_receipt_and_never_replays() {
    let mut d = Device::new();
    let fixture = d.fixture.clone();
    let policy = fixture.policy();
    let mut disk = None;
    d.retirement = Some(Journal {
        fault: Receipt::Lost,
        ..Journal::default()
    });
    {
        let mut store = InstallationStore::new(Slots(&mut disk));
        let mut link = Radio::link(&mut d, CatalogFault::None);
        let owner = link.connect(&mut store, &policy, COMMANDS, BIND).unwrap();
        assert!(
            owner
                .retire(&mut store, OPS, RetirementAction::FactoryReset)
                .is_err()
        );
    }
    let original = disk.as_ref().unwrap().to_vec();
    assert_eq!(original.len(), 98);
    assert_eq!(original[50..82], seed("owner"));
    // A peer appearing clean does not prove erasure.
    for intent in [BIND, RECONNECT] {
        let mut store = InstallationStore::new(Slots(&mut disk));
        assert!(
            Radio::link(&mut d, CatalogFault::None)
                .connect(&mut store, &policy, COMMANDS, intent)
                .is_err()
        );
    }
    for fault in [
        Receipt::WrongOwner,
        Receipt::WrongOperation,
        Receipt::StaleChallenge,
        Receipt::WrongPurpose,
        Receipt::WrongAction,
        Receipt::WrongStatus,
        Receipt::BadSignature,
        Receipt::PlainSuccess,
    ] {
        d.retirement.as_mut().unwrap().fault = fault;
        let mut store = InstallationStore::new(Slots(&mut disk));
        assert!(
            Radio::link(&mut d, CatalogFault::None)
                .recover_retirement(&mut store, &policy, COMMANDS, OPS, SN)
                .is_err()
        );
        assert_eq!(disk.as_ref().unwrap().as_slice(), original);
    }
    d.retirement.as_mut().unwrap().fault = Receipt::Good;
    for _ in 0..2 {
        // Also cover a crash after durable completion but before UI delivery.
        let mut store = InstallationStore::new(Slots(&mut disk));
        assert_eq!(
            Radio::link(&mut d, CatalogFault::None)
                .recover_retirement(&mut store, &policy, COMMANDS, OPS, SN)
                .unwrap(),
            RetirementStatus::Erased
        );
        assert_ne!(disk.as_ref().unwrap()[50..82], seed("owner"));
    }
    assert_eq!(d.prompts, 1);
    assert_eq!(d.commands.iter().filter(|&&c| c == OPS.submit).count(), 1);
    assert_eq!(
        d.commands
            .iter()
            .filter(|&&c| c == COMMANDS.auth_begin)
            .count(),
        1
    );
}

#[test]
fn revoke_only_is_terminal_but_does_not_unlock_new_binding() {
    let mut d = Device::new();
    let fixture = d.fixture.clone();
    let policy = fixture.policy();
    let mut disk = None;
    d.retirement = Some(Journal::default());
    {
        let mut store = InstallationStore::new(Slots(&mut disk));
        let mut link = Radio::link(&mut d, CatalogFault::None);
        let owner = link.connect(&mut store, &policy, COMMANDS, BIND).unwrap();
        assert_eq!(
            owner
                .retire(&mut store, OPS, RetirementAction::RevokeOnly)
                .unwrap(),
            RetirementStatus::Protected
        );
    }
    assert_ne!(disk.as_ref().unwrap()[50..82], seed("owner"));
    let mut store = InstallationStore::new(Slots(&mut disk));
    assert!(
        Radio::link(&mut d, CatalogFault::None)
            .connect(&mut store, &policy, COMMANDS, BIND)
            .is_err()
    );
    assert_eq!(d.prompts, 1);
}

#[test]
fn missing_capability_command_collision_or_wrong_slot_blocks_submission() {
    for ops in [
        OPS,
        RetirementCommands {
            submit: COMMANDS.list,
            ..OPS
        },
        RetirementCommands {
            query: OPS.submit,
            ..OPS
        },
        RetirementCommands {
            capability: 1,
            ..OPS
        },
        RetirementCommands {
            capability: 12,
            ..OPS
        },
    ] {
        let mut d = Device::new();
        let fixture = d.fixture.clone();
        let mut disk = None;
        let mut store = InstallationStore::new(Slots(&mut disk));
        let mut link = Radio::link(&mut d, CatalogFault::None);
        let owner = link
            .connect(&mut store, &fixture.policy(), COMMANDS, BIND)
            .unwrap();
        assert!(
            owner
                .retire(&mut store, ops, RetirementAction::FactoryReset)
                .is_err()
        );
        drop(link);
        assert_eq!(disk.as_ref().unwrap().len(), 82);
        assert!(!d.commands.contains(&OPS.submit));
    }
    let mut d = Device::new();
    d.retirement = Some(Journal::default());
    let fixture = d.fixture.clone();
    let mut disk = None;
    let mut store = InstallationStore::new(Slots(&mut disk));
    let mut link = Radio::link(&mut d, CatalogFault::None);
    let owner = link
        .connect(&mut store, &fixture.policy(), COMMANDS, BIND)
        .unwrap();
    let mut empty = None;
    assert!(
        owner
            .retire(
                &mut InstallationStore::new(Slots(&mut empty)),
                OPS,
                RetirementAction::FactoryReset
            )
            .is_err()
    );
    drop(link);
    assert!(!d.commands.contains(&OPS.submit));
}

#[test]
fn marker_ota_or_other_assignments_cannot_authorize_retirement() {
    for capability in [0x04, 0x08, 0x20, 0x14] {
        assert!(
            RetirementCommands { capability, ..OPS }
                .validate(COMMANDS)
                .is_err()
        );
    }
    for (submit, query) in [(0x50, 0x55), (0x54, 0x53), (0x55, 0x54)] {
        assert!(
            RetirementCommands {
                submit,
                query,
                ..OPS
            }
            .validate(COMMANDS)
            .is_err()
        );
    }
    OPS.validate(COMMANDS).unwrap();
}

use crate::workflow::reset::{FactoryReset, Local, LocalConfirmation, ResetProgress};

#[test]
fn unified_local_reset_accepts_a_signed_reply_on_the_first_attempt() {
    let mut d = Device::new();
    let fixture = d.fixture.clone();
    let policy = fixture.policy();
    let mut disk = None;
    d.retirement = Some(Journal::default());
    let mut store = InstallationStore::new(Slots(&mut disk));
    Radio::link(&mut d, CatalogFault::None)
        .connect(&mut store, &policy, COMMANDS, BIND)
        .unwrap();
    {
        let mut link = Radio::link(&mut d, CatalogFault::None);
        let reset = Local {
            link: &mut link,
            store: &mut store,
            policy: &policy,
            commands: COMMANDS,
            receipts: OPS,
            serial: SN,
            binding: ID,
        };
        assert!(
            reset
                .factory_reset(LocalConfirmation::Erase)
                .unwrap()
                .is_erased()
        );
    }
    assert_eq!(d.commands.iter().filter(|&&c| c == OPS.submit).count(), 1);
    assert!(!d.commands.contains(&OPS.query));
    assert_ne!(disk.unwrap()[50..82], seed("owner"));
}

#[test]
fn unified_local_reset_reconnects_only_to_submit_once_and_queries_after_restart() {
    let mut d = Device::new();
    let fixture = d.fixture.clone();
    let policy = fixture.policy();
    let mut disk = None;
    d.retirement = Some(Journal {
        fault: Receipt::Lost,
        ..Journal::default()
    });
    {
        let mut store = InstallationStore::new(Slots(&mut disk));
        Radio::link(&mut d, CatalogFault::None)
            .connect(&mut store, &policy, COMMANDS, BIND)
            .unwrap();
    }
    let run = |d: &mut Device, disk: &mut _, binding, start| {
        let mut store = InstallationStore::new(Slots(disk));
        let mut link = Radio::link(d, CatalogFault::None);
        let reset = Local {
            link: &mut link,
            store: &mut store,
            policy: &policy,
            commands: COMMANDS,
            receipts: OPS,
            serial: SN,
            binding,
        };
        if start {
            reset.factory_reset(LocalConfirmation::Erase)
        } else {
            reset.recover_factory_reset()
        }
    };
    assert!(run(&mut d, &mut disk, [9; 16], true).is_err());
    assert!(!d.commands.contains(&OPS.submit));
    assert!(run(&mut d, &mut disk, ID, true).is_err());
    assert_eq!(d.commands.iter().filter(|&&c| c == OPS.submit).count(), 1);
    let pending = disk.clone();
    assert!(run(&mut d, &mut disk, ID, true).is_err());
    assert!(run(&mut d, &mut disk, [9; 16], false).is_err());
    assert!(!d.commands.contains(&OPS.query));
    assert!(pending == disk);
    d.retirement.as_mut().unwrap().fault = Receipt::WrongOperation;
    assert!(run(&mut d, &mut disk, ID, false).is_err());
    assert!(pending == disk);
    d.retirement.as_mut().unwrap().fault = Receipt::Good;
    assert!(matches!(
        run(&mut d, &mut disk, ID, false).unwrap(),
        ResetProgress::Erased
    ));
    assert_eq!(d.commands.iter().filter(|&&c| c == OPS.submit).count(), 1);
    assert_ne!(disk.unwrap()[50..82], seed("owner"));
}

#[test]
fn unified_reset_cannot_consume_a_revoke_only_slot() {
    let mut d = Device::new();
    let fixture = d.fixture.clone();
    let policy = fixture.policy();
    let mut disk = None;
    d.retirement = Some(Journal {
        fault: Receipt::Lost,
        ..Journal::default()
    });
    let mut store = InstallationStore::new(Slots(&mut disk));
    Radio::link(&mut d, CatalogFault::None)
        .connect(&mut store, &policy, COMMANDS, BIND)
        .unwrap()
        .retire(&mut store, OPS, RetirementAction::RevokeOnly)
        .unwrap_err();
    d.retirement.as_mut().unwrap().fault = Receipt::Good;
    {
        let mut link = Radio::link(&mut d, CatalogFault::None);
        let reset = Local {
            link: &mut link,
            store: &mut store,
            policy: &policy,
            commands: COMMANDS,
            receipts: OPS,
            serial: SN,
            binding: ID,
        };
        assert!(reset.recover_factory_reset().is_err());
    }
    assert!(!d.commands.contains(&OPS.query));
    assert_eq!(
        Radio::link(&mut d, CatalogFault::None)
            .recover_retirement(&mut store, &policy, COMMANDS, OPS, SN)
            .unwrap(),
        RetirementStatus::Protected
    );
}
