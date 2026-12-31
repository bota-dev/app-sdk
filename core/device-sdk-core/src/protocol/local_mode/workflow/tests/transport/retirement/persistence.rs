//! Faults at the two crash boundaries of the Local reset journal.
use super::*;

/// Let the atomic write succeed, then lose the first read-back.
struct FaultSlots<'a> {
    inner: Slots<'a>,
    writes_before_fault: usize,
    fail_next_read: bool,
}

impl SecureSlots for FaultSlots<'_> {
    fn read(&mut self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, DeviceSdkError> {
        if std::mem::take(&mut self.fail_next_read) {
            return Err(invalid());
        }
        self.inner.read(name)
    }

    fn compare_exchange(
        &mut self,
        name: &str,
        old: Option<&[u8]>,
        new: &[u8],
    ) -> Result<bool, DeviceSdkError> {
        let saved = self.inner.compare_exchange(name, old, new)?;
        if saved && self.writes_before_fault > 0 {
            self.writes_before_fault -= 1;
            self.fail_next_read = self.writes_before_fault == 0;
        }
        Ok(saved)
    }
}

#[test]
fn reset_readback_failures_never_confirm_or_resubmit_after_restart() {
    for failed_write in [1, 2] {
        let mut d = Device::new();
        let fixture = d.fixture.clone();
        let policy = fixture.policy();
        let mut disk = None;
        d.retirement = Some(Journal::default());
        Radio::link(&mut d, CatalogFault::None)
            .connect(
                &mut InstallationStore::new(Slots(&mut disk)),
                &policy,
                COMMANDS,
                BIND,
            )
            .unwrap();
        {
            let mut store = InstallationStore::new(FaultSlots {
                inner: Slots(&mut disk),
                writes_before_fault: failed_write,
                fail_next_read: false,
            });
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
            assert!(reset.factory_reset(LocalConfirmation::Erase).is_err());
        }
        let written = disk.clone();
        assert_eq!(written.as_ref().unwrap().len(), 98);
        if failed_write == 1 {
            // No operation reached the board. Even this case must stay fenced.
            assert_eq!(d.retirement.as_ref().unwrap().action, 0);
            d.retirement.as_mut().unwrap().fault = Receipt::Lost;
        } else {
            assert_eq!(d.retirement.as_ref().unwrap().action, 2);
            assert_ne!(written.as_ref().unwrap()[50..82], seed("owner"));
        }
        for submit in [true, false] {
            let mut store = InstallationStore::new(Slots(&mut disk));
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
            if submit {
                assert!(reset.factory_reset(LocalConfirmation::Erase).is_err());
            } else if failed_write == 1 {
                assert!(reset.recover_factory_reset().is_err());
            } else {
                assert!(reset.recover_factory_reset().unwrap().is_erased());
            }
        }
        assert!(disk == written);
        assert_eq!(
            d.commands.iter().filter(|&&c| c == OPS.submit).count(),
            failed_write - 1
        );
        assert_eq!(d.commands.iter().filter(|&&c| c == OPS.query).count(), 1);
    }
}

/// A delayed confirmation cannot finish a different pending bind, even if
/// the new owner could authenticate on the exact same device.
#[test]
fn stale_reset_leaves_a_new_pending_binding_untouched() {
    let mut d = Device::new();
    let fixture = d.fixture.clone();
    let policy = fixture.policy();
    let mut disk = None;
    d.retirement = Some(Journal::default());
    Radio::link(&mut d, CatalogFault::None)
        .connect(
            &mut InstallationStore::new(Slots(&mut disk)),
            &policy,
            COMMANDS,
            BIND,
        )
        .unwrap();
    // Reproduce a lost bind-confirm reply. The device has committed but
    // this installation has not yet promoted the pending credential.
    let record = disk.as_mut().unwrap();
    assert_eq!(record[1], 1);
    record[1] = 0;
    let pending = disk.clone();
    d.commands.clear();
    {
        let mut store = InstallationStore::new(Slots(&mut disk));
        let mut link = Radio::link(&mut d, CatalogFault::None);
        let reset = Local {
            link: &mut link,
            store: &mut store,
            policy: &policy,
            commands: COMMANDS,
            receipts: OPS,
            serial: SN,
            binding: [9; 16],
        };
        assert!(reset.factory_reset(LocalConfirmation::Erase).is_err());
    }
    assert!(disk == pending);
    assert_eq!(d.commands, [COMMANDS.factory_cert]);
    Radio::link(&mut d, CatalogFault::None)
        .connect(
            &mut InstallationStore::new(Slots(&mut disk)),
            &policy,
            COMMANDS,
            RECONNECT,
        )
        .unwrap();
    assert_eq!(disk.unwrap()[1], 1);
}
