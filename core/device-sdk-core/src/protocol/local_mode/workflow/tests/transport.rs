//! Exercise the native Rust entry, including framing and a cold store reopen.
use super::*;
use crate::protocol::{
    CommonHeaderV2, EncryptedUploadV2Transfer as Transfer, RecordingEntryV2,
    encode_encrypted_upload_v2_transfer as encode,
    local_mode::{Field, Gatt, InstallationStore, LocalTransport, SecureSlots},
};
use std::collections::VecDeque;

pub(super) mod retirement;

struct Slots<'a>(&'a mut Option<Zeroizing<Vec<u8>>>);
impl SecureSlots for Slots<'_> {
    fn read(&mut self, _: &str) -> Result<Option<Zeroizing<Vec<u8>>>, DeviceSdkError> {
        Ok(self.0.clone())
    }
    fn compare_exchange(
        &mut self,
        _: &str,
        old: Option<&[u8]>,
        new: &[u8],
    ) -> Result<bool, DeviceSdkError> {
        if self.0.as_ref().map(|v| v.as_slice()) != old {
            return Ok(false);
        }
        *self.0 = Some(Zeroizing::new(new.to_vec()));
        Ok(true)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum CatalogFault {
    None,
    Replay,
    BadDigest,
    MissingEnd,
    WrongSession,
}
struct Radio<'a> {
    peer: &'a mut Device,
    request: Vec<u8>,
    queue: VecDeque<Vec<u8>>,
    fault: CatalogFault,
}
impl<'a> Radio<'a> {
    fn link(peer: &'a mut Device, fault: CatalogFault) -> LocalTransport<Self> {
        peer.generation += 1;
        LocalTransport::new(Self {
            peer,
            request: vec![],
            queue: VecDeque::new(),
            fault,
        })
    }
    fn enqueue(&mut self, v: &[u8]) {
        for (i, part) in v.chunks(16).enumerate() {
            let mut f = ((16 * i) as u16).to_le_bytes().to_vec();
            f.extend((v.len() as u16).to_le_bytes());
            f.extend(part);
            self.queue.push_back(f);
        }
    }
    fn list(&mut self, msg: &[u8]) -> Result<(), DeviceSdkError> {
        // Only a valid fresh client-to-device request after authenticated state read can list.
        if msg.len() != 46 || msg[..14] != [1, 0x30, 1, 0, 0, 0, 0, 0, 0, 0, 16, 0, 0, 0] {
            return Err(invalid());
        }
        let r = self.peer.r.ok_or_else(invalid)?;
        let k = derive(&seed("owner"), &r, b"bota/local/v1/c2d")?;
        let mut nonce = [0; 12];
        nonce[4] = 1;
        let body = ChaCha20Poly1305::new((&*k).into())
            .decrypt(
                (&nonce).into(),
                Payload {
                    aad: &[r.as_slice(), &msg[..14]].concat(),
                    msg: &msg[14..],
                },
            )
            .map_err(|_| invalid())?;
        assert_eq!(body[..4], [0x25, 2, 0, 0]);
        assert_eq!(body[12..], [1, 0, 0, 0]);
        let sid = u64::from_le_bytes(body[4..12].try_into().unwrap());
        let common = |message_type| CommonHeaderV2 {
            message_type,
            flags: 0,
            transport_session_id: if self.fault == CatalogFault::WrongSession {
                sid ^ 1
            } else {
                sid
            },
        };
        let entry = encode(&Transfer::RecordingEntry(RecordingEntryV2 {
            common: common(0x48),
            recording_uuid: [9; 16],
            recording_generation: 1,
            storage_format: 3,
            completion_state: 1,
            started_at: 10,
            duration_seconds: 2,
            plaintext_length: 100,
            ciphertext_length: 500,
            ciphertext_sha256: [7; 32],
        }))?;
        let mut digest: [u8; 32] = Sha256::digest(&entry[12..]).into();
        if self.fault == CatalogFault::BadDigest {
            digest[0] ^= 1;
        }
        let end = encode(&Transfer::RecordingListEnd {
            common: common(0x49),
            count: 1,
            list_revision: 2,
            list_sha256: digest,
        })?;
        self.peer.commands.push(0x30);
        self.enqueue(&self.peer.protected(2, 0x30, &[0]));
        let event = self.peer.protected(3, 0x70, &entry);
        self.enqueue(&event);
        if self.fault == CatalogFault::Replay {
            self.enqueue(&event);
        }
        if self.fault != CatalogFault::MissingEnd {
            self.enqueue(&self.peer.protected(4, 0x70, &end));
        }
        Ok(())
    }
}
impl Gatt for Radio<'_> {
    fn generation(&self) -> u64 {
        self.peer.generation
    }
    fn now_ms(&self) -> u64 {
        self.peer.now
    }
    fn check_link(&mut self, g: u64) -> Result<(), DeviceSdkError> {
        self.peer.check(g, u64::MAX)
    }
    fn value_limit(&self) -> usize {
        20
    }
    fn read(&mut self, f: Field, d: u64) -> Result<Option<Vec<u8>>, DeviceSdkError> {
        let state = self.peer.discover(self.peer.generation, d)?;
        Ok(Some(match f {
            Field::Security => {
                self.peer.now += 20_000;
                vec![1, 1, 16, 0]
            }
            Field::Serial | Field::VendorSerial => SN.as_bytes().to_vec(),
            Field::Pairing => vec![state.legacy],
            Field::Discovery => state.state.to_vec(),
        }))
    }
    fn subscribe(&mut self, _: u64) -> Result<(), DeviceSdkError> {
        Ok(())
    }
    fn write(&mut self, v: &[u8], d: u64) -> Result<(), DeviceSdkError> {
        assert!(v.len() <= 20);
        assert_eq!(
            u16::from_le_bytes([v[0], v[1]]) as usize,
            self.request.len()
        );
        self.request.extend(&v[4..]);
        if self.request.len() == u16::from_le_bytes([v[2], v[3]]) as usize {
            let req = std::mem::take(&mut self.request);
            if req.starts_with(&[1, 0x30]) {
                return self.list(&req);
            }
            let reply = self.peer.exchange(self.peer.generation, d, &req, 8194)?;
            self.enqueue(&reply);
        }
        Ok(())
    }
    fn indicate(&mut self, _: u64) -> Result<Vec<u8>, DeviceSdkError> {
        // At minimum MTU a healthy certificate stream can span many seconds.
        if self.peer.commands.last() == Some(&2) {
            self.peer.now += 250;
        }
        self.queue.pop_front().ok_or_else(invalid)
    }
    fn disconnect(&mut self, g: u64) {
        self.peer.close(g)
    }
    fn fill_random(&mut self, b: &mut [u8]) -> Result<(), DeviceSdkError> {
        self.peer.fill_random(b)
    }
    fn show_presses(&mut self, b: [bool; 4], d: u64) -> Result<(), DeviceSdkError> {
        self.peer.show_presses(b, d)
    }
    fn wait_until(&mut self, t: u64) -> Result<(), DeviceSdkError> {
        self.peer.wait_until(t)
    }
}

#[test]
fn only_original_installation_can_open_verified_catalog_after_lost_commit() {
    let mut dev = Device::new();
    let fixture = dev.fixture.clone();
    let policy = fixture.policy();
    let mut disk = None;
    dev.fault = Fault::LostConfirmation;
    assert!(
        Radio::link(&mut dev, CatalogFault::None)
            .connect(
                &mut InstallationStore::new(Slots(&mut disk)),
                &policy,
                COMMANDS,
                BIND
            )
            .is_err()
    );
    assert!(dev.occupied && disk.is_some());
    dev.fault = Fault::None;
    for intent in [BIND, RECONNECT] {
        assert!(
            Radio::link(&mut dev, CatalogFault::None)
                .connect(
                    &mut InstallationStore::new(Slots(&mut None)),
                    &policy,
                    COMMANDS,
                    intent
                )
                .is_err()
        );
    }
    assert!(!dev.commands.contains(&0x30));
    for fault in [
        CatalogFault::None,
        CatalogFault::Replay,
        CatalogFault::BadDigest,
        CatalogFault::WrongSession,
        CatalogFault::MissingEnd,
    ] {
        let mut link = Radio::link(&mut dev, fault);
        let mut session = link
            .connect(
                &mut InstallationStore::new(Slots(&mut disk)),
                &policy,
                COMMANDS,
                RECONNECT,
            )
            .unwrap();
        let result = session.list_recordings();
        if fault == CatalogFault::None {
            assert_eq!(result.unwrap().entries[0].recording_uuid, [9; 16]);
        } else {
            assert!(result.is_err());
            assert_eq!(session.features(), 0);
            assert!(session.list_recordings().is_err());
        }
    }
    assert_eq!(dev.prompts, 1);
}

#[test]
fn protection_reads_only_stable_public_identity_and_never_claims() {
    let mut dev = Device::new();
    let fixture = dev.fixture.clone();
    let policy = fixture.policy();
    for reason in 1..=4 {
        dev.diagnostic = Some((3, [1, 0, 3, reason, 0, 0]));
        let report = Radio::link(&mut dev, CatalogFault::None)
            .inspect_protection(&policy, COMMANDS, Some(SN))
            .unwrap();
        assert_eq!(report.serial, SN);
        assert_eq!(report.reason as u8, reason);
        assert_eq!(dev.commands, [2]);
        assert_eq!(dev.closed.last(), Some(&dev.generation));
        dev.commands.clear();
    }
    assert!(
        Radio::link(&mut dev, CatalogFault::None)
            .inspect_protection(&policy, COMMANDS, Some("OTHER"))
            .is_err()
    );
    for state in [
        (3, [2, 0, 3, 4, 3, 0]),
        (0, [1, 0, 3, 4, 3, 0]),
        (3, [1, 2, 3, 4, 3, 0]),
        (3, [1, 0, 3, 0, 3, 0]),
        (3, [1, 0, 3, 5, 3, 0]),
        (0, [1, 0, 0, 0, 3, 0]),
    ] {
        dev.diagnostic = Some(state);
        assert!(
            Radio::link(&mut dev, CatalogFault::None)
                .inspect_protection(&policy, COMMANDS, None)
                .is_err()
        );
    }
    dev.diagnostic = Some((3, [1, 0, 3, 4, 3, 0]));
    let mut disk = None;
    for intent in [BIND, Intent::Reconnect { serial: SN }] {
        assert!(
            Radio::link(&mut dev, CatalogFault::None)
                .connect(
                    &mut InstallationStore::new(Slots(&mut disk)),
                    &policy,
                    COMMANDS,
                    intent
                )
                .is_err()
        );
    }
    assert!(disk.is_none() && dev.commands.is_empty());
    assert_eq!(dev.draws, 0);
}
