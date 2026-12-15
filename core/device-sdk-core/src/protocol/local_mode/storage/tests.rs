use super::*;
use sha2::Sha256;
use std::collections::HashMap;

const SN: &str = "TEST000001";
const LEAF: [u8; 32] = [3; 32];
const ID: [u8; 16] = [4; 16];
fn key() -> [u8; 32] {
    Sha256::digest(b"synthetic installation store test").into()
}

// Only the host can enforce atomicity. Inject a competing write precisely
// between the SDK's read and the native conditional replacement.
#[derive(Default)]
pub(in super::super) struct Slots {
    entries: HashMap<String, Vec<u8>>,
    race: Option<Vec<u8>>,
    unavailable: bool,
}

impl SecureSlots for Slots {
    fn read(&mut self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, DeviceSdkError> {
        if self.unavailable {
            return Err(failed().with_detail("private host error"));
        }
        Ok(self.entries.get(name).cloned().map(Zeroizing::new))
    }

    fn compare_exchange(
        &mut self,
        name: &str,
        expected: Option<&[u8]>,
        replacement: &[u8],
    ) -> Result<bool, DeviceSdkError> {
        if let Some(value) = self.race.take() {
            self.entries.insert(name.into(), value);
        }
        if self.entries.get(name).map(Vec::as_slice) != expected {
            return Ok(false);
        }
        self.entries.insert(name.into(), replacement.into());
        Ok(true)
    }
}

#[test]
fn recovers_pending_after_restart_and_promotes_only_the_matching_record() {
    let mut store = InstallationStore::new(Slots::default());
    assert!(store.load(SN, LEAF).unwrap().is_none());
    store.insert_pending(SN, LEAF, ID, &key()).unwrap();
    let name = store.host.entries.keys().next().unwrap();
    // Pin the lookup name so an SDK update can still recover old records.
    assert_eq!(name, "local.x-evmrY1qjecZnbpi-Y7y_VTtKiQJeIVr-ED7CvLOyg");
    let bytes = &store.host.entries[name];
    assert_eq!(&bytes[..2], &[1, 0]);
    assert_eq!(&bytes[34..50], &ID);
    assert!(bytes[50..] == key());

    let mut restarted = InstallationStore::new(store.host);
    assert!(restarted.insert_pending(SN, LEAF, [8; 16], &key()).is_err());
    assert!(restarted.promote(SN, LEAF, [8; 16]).is_err());
    let saved = restarted.load(SN, LEAF).unwrap().unwrap();
    assert!(saved.pending && saved.binding_id == ID && *saved.key == key());
    restarted.promote(SN, LEAF, ID).unwrap();
    let ready = restarted.load(SN, LEAF).unwrap().unwrap();
    assert!(!ready.pending && ready.binding_id == ID && *ready.key == key());
    assert!(restarted.insert_pending(SN, LEAF, ID, &key()).is_err());
}

#[test]
fn changed_cert_moved_records_and_unavailable_storage_are_never_missing() {
    let mut store = InstallationStore::new(Slots::default());
    store.insert_pending(SN, LEAF, ID, &key()).unwrap();
    assert!(store.load(SN, [9; 32]).is_err());
    assert!(store.insert_pending(SN, [9; 32], ID, &key()).is_err());
    let old = store.host.entries.values().next().unwrap().clone();
    store.insert_pending("OTHER", LEAF, ID, &key()).unwrap();
    for bytes in store.host.entries.values_mut() {
        bytes.clone_from(&old);
    }
    assert!(store.load("OTHER", LEAF).is_err());
    store.host.unavailable = true;
    assert_eq!(store.load("MISSING", LEAF).err(), Some(failed()));
}

#[test]
fn rejects_damaged_future_or_empty_key_records() {
    let mut store = InstallationStore::new(Slots::default());
    assert!(store.insert_pending(SN, LEAF, ID, &[0; 32]).is_err());
    store.insert_pending(SN, LEAF, ID, &key()).unwrap();
    let original = store.host.entries.values().next().unwrap().clone();
    let mut future = original.clone();
    future[0] += 1;
    let mut unknown_phase = original.clone();
    unknown_phase[1] = 255;
    let mut empty_key = original.clone();
    empty_key[50..].fill(0);
    for bad in [
        vec![],
        original[..81].into(),
        [original.as_slice(), &[0]].concat(),
        future,
        unknown_phase,
        empty_key,
    ] {
        *store.host.entries.values_mut().next().unwrap() = bad;
        assert!(store.load(SN, LEAF).is_err());
        assert!(store.promote(SN, LEAF, ID).is_err());
    }
}

#[test]
fn competing_insert_and_promotion_cannot_overwrite_another_binding() {
    let mut store = InstallationStore::new(Slots::default());
    store.insert_pending(SN, LEAF, ID, &key()).unwrap();
    let original = store.host.entries.values().next().unwrap().clone();
    store.host.entries.clear();
    store.host.race = Some(original);
    assert!(store.insert_pending(SN, LEAF, [8; 16], &key()).is_err());
    let mut competing = store.host.entries.values().next().unwrap().clone();
    competing[34..50].fill(8);
    store.host.race = Some(competing);
    assert!(store.promote(SN, LEAF, ID).is_err());
    let current = store.load(SN, LEAF).unwrap().unwrap();
    assert!(current.pending && current.binding_id == [8; 16]);
}

#[test]
fn explicit_retry_requires_a_fresh_offer_and_the_exact_pending_predecessor() {
    let mut store = InstallationStore::new(Slots::default());
    store.insert_pending(SN, LEAF, ID, &key()).unwrap();
    let old = store.load(SN, LEAF).unwrap().unwrap();
    let next_id = [9; 16];
    let next_key = Sha256::digest(b"synthetic retry offer").into();
    for (id, value) in [(ID, next_key), (next_id, key()), (next_id, [0; 32])] {
        assert!(store.replace_pending(SN, LEAF, &old, id, &value).is_err());
    }
    assert!(
        store
            .replace_pending(SN, [7; 32], &old, next_id, &next_key)
            .is_err()
    );
    store
        .replace_pending(SN, LEAF, &old, next_id, &next_key)
        .unwrap();
    assert!(
        store
            .replace_pending(SN, LEAF, &old, [8; 16], &next_key)
            .is_err()
    );
    let next = store.load(SN, LEAF).unwrap().unwrap();
    assert!(next.pending && next.binding_id == next_id && *next.key == next_key);
    store.promote(SN, LEAF, next_id).unwrap();
    assert!(store.replace_pending(SN, LEAF, &next, ID, &key()).is_err());
    let active = store.load(SN, LEAF).unwrap().unwrap();
    assert!(!active.pending);
    assert!(
        store
            .replace_pending(SN, LEAF, &active, ID, &key())
            .is_err()
    );
}

#[test]
fn retiring_or_revoked_records_cannot_authenticate_promote_or_be_replaced() {
    let mut store = InstallationStore::new(Slots::default());
    store.insert_pending(SN, LEAF, ID, &key()).unwrap();
    store.promote(SN, LEAF, ID).unwrap();
    let mut original = store.host.entries.values().next().unwrap().clone();
    // Simulate restarting with a durable revoke-only tombstone. Its last
    // bytes identify retired material and must never become a key again.
    original[1] = PROTECTED;
    original.extend_from_slice(&[8; 16]);
    original[KEY].copy_from_slice(&Sha256::digest(key()));
    *store.host.entries.values_mut().next().unwrap() = original;
    let err = store.load(SN, LEAF).err().expect("retired");
    assert_eq!(err.code, ErrorCode::ProtocolRejected);
    assert!(store.promote(SN, LEAF, ID).is_err());
    assert!(store.insert_pending(SN, LEAF, [2; 16], &key()).is_err());
}

#[test]
fn reset_matches_exact_committed_slot_and_leaves_other_installation_data_untouched() {
    let reset = RetirementAction::FactoryReset;
    let mut store = InstallationStore::new(Slots::default());
    let old_media = vec![4, 2];
    let name = "independently imported media";
    store.host.entries.insert(name.into(), old_media.clone());
    store.insert_pending(SN, LEAF, ID, &key()).unwrap();
    assert!(
        store
            .begin_retirement(SN, LEAF, ID, reset, [7; 16])
            .is_err()
    );
    store.promote(SN, LEAF, ID).unwrap();
    for (leaf, binding, op) in [
        (LEAF, ID, [0; 16]),
        ([1; 32], ID, [7; 16]),
        (LEAF, [1; 16], [7; 16]),
    ] {
        assert!(
            store
                .begin_retirement(SN, leaf, binding, reset, op)
                .is_err()
        );
    }
    let pending = store
        .begin_retirement(SN, LEAF, ID, reset, [7; 16])
        .unwrap();
    assert!(store.load(SN, LEAF).is_err());
    assert!(store.promote(SN, LEAF, ID).is_err());
    assert!(
        store
            .begin_retirement(SN, LEAF, ID, reset, [8; 16])
            .is_err()
    );
    let mut store = InstallationStore::new(store.host);
    let duplicate = store.pending_retirement(SN, LEAF).unwrap();
    store.finish_retirement(pending).unwrap();
    assert!(store.load(SN, LEAF).unwrap().is_none());
    let other_key = Sha256::digest(b"new synthetic key").into();
    let other_id = [3; 16];
    assert!(store.insert_pending(SN, LEAF, ID, &other_key).is_err());
    assert!(store.insert_pending(SN, LEAF, other_id, &key()).is_err());
    store
        .insert_pending(SN, LEAF, other_id, &other_key)
        .unwrap();
    store.promote(SN, LEAF, other_id).unwrap();
    assert!(store.finish_retirement(duplicate).is_err());
    assert_eq!(store.load(SN, LEAF).unwrap().unwrap().binding_id, other_id);
    assert_eq!(store.host.entries[name], old_media);
}

#[test]
fn stale_retirement_ack_cannot_replace_a_changed_pending_operation() {
    let mut store = InstallationStore::new(Slots::default());
    store.insert_pending(SN, LEAF, ID, &key()).unwrap();
    store.promote(SN, LEAF, ID).unwrap();
    let pending = store
        .begin_retirement(SN, LEAF, ID, RetirementAction::FactoryReset, [7; 16])
        .unwrap();
    let mut replacement = pending.old.to_vec();
    replacement[SIZE] = 1;
    store.host.race = Some(replacement);
    assert!(store.finish_retirement(pending).is_err());
    assert!(store.load(SN, LEAF).is_err());
    assert_eq!(
        store.pending_retirement(SN, LEAF).unwrap().operation()[0],
        1
    );
}

#[test]
fn zero_id_in_a_committed_or_pending_slot_is_not_a_free_slot() {
    let mut store = InstallationStore::new(Slots::default());
    assert!(store.insert_pending(SN, LEAF, [0; 16], &key()).is_err());
    assert!(store.host.entries.is_empty());
    store.insert_pending(SN, LEAF, ID, &key()).unwrap();
    for phase in [PENDING, ACTIVE] {
        let bytes = store.host.entries.values_mut().next().unwrap();
        bytes[1] = phase;
        bytes[BINDING].fill(0);
        let before = store.host.entries.clone();
        assert!(store.load(SN, LEAF).is_err());
        assert!(store.promote(SN, LEAF, [0; 16]).is_err());
        assert!(store.insert_pending(SN, LEAF, ID, &key()).is_err());
        assert_eq!(store.host.entries, before);
    }
}
