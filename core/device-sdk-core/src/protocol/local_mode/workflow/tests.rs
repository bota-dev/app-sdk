//! Synthetic peripheral. The firmware side derives the transcript and all
//! directional keys independently from the bytes the client actually sends.
use super::super::identity::tests::Fixture;
use super::super::{
    Aead, ChaCha20Poly1305, Digest, KeyInit, Payload, SecretKey, Sha256, Signature, ToSec1Point,
    derive, diffie_hellman, mac, point, transcript,
};
use super::*;
use hmac::Mac;
use p256::ecdsa::{SigningKey, signature::hazmat::PrehashSigner};

mod transport;
const BIND: Intent<'static> = Intent::Bind {
    expected_serial: Some(SN),
};
const RECONNECT: Intent<'static> = Intent::Reconnect { serial: SN };
const SN: &str = "TEST000001";
const ID: [u8; 16] = [42; 16];

#[test]
fn bind_read_back_and_reconnect_offline() {
    let mut device = Device::new();
    let mut store = Store::default();
    let session = device.connect(&mut store, BIND).unwrap();
    assert_eq!(session.features(), 3);
    drop(session);
    assert!(!store.value.as_ref().unwrap().pending);
    assert_eq!(device.prompts, 1);
    assert_eq!(device.commands, [2, 3, 4, 5, 5, 6, 0x11, 0x12, 0x13]);
    device.commands.clear();
    device.connect(&mut store, RECONNECT).unwrap();
    assert_eq!(device.commands, [2, 0x11, 0x12, 0x13]);
    assert_eq!(device.prompts, 1);
    device.commands.clear();
    for intent in [BIND, RECONNECT] {
        assert!(device.connect(&mut Store::default(), intent).is_err());
    }
    assert!(!device.commands.contains(&3));
    assert!(!device.commands.contains(&0x11));
}

// Both issuers sign the same synthetic device key with the same test CA.
#[test]
#[ignore = "run with tools/test-factory-cert.mjs and a Manufacturing checkout"]
fn manufacturing_profile_2_binds_and_rejects_legacy_or_wrong_proof_before_prompt() {
    let dir = std::path::PathBuf::from(
        std::env::var_os("BOTA_TEST_FACTORY_DIR").expect("run tools/test-factory-cert.mjs"),
    );
    let read = |name| std::fs::read(dir.join(name)).unwrap();
    let root = read("root.der");
    let pin = &read("pin.der");
    let note = &read("note.der");
    let legacy = &read("client-auth.der");
    for (leaf, sku) in [(pin, "PIN-C-US"), (note, "NOTE")] {
        let mut device = Device::new();
        device.fixture = Fixture::manufacturing(&root, leaf, sku).into();
        let mut store = Store::default();
        device.connect(&mut store, BIND).unwrap();
        assert_eq!(device.prompts, 1);
        assert!(!store.value.unwrap().pending);
    }

    for (leaf, fault) in [
        (legacy, Fault::None),
        (note, Fault::None), // The pinned Pin SKU must reject a valid Note certificate.
        (pin, Fault::WrongProof),
    ] {
        let mut device = Device::new();
        device.fixture = Fixture::manufacturing(&root, leaf, "PIN-C-US").into();
        device.fault = fault;
        let mut store = Store::default();
        assert!(device.connect(&mut store, BIND).is_err());
        assert_eq!(device.prompts, 0);
        assert!(store.value.is_none());
        assert!(!device.commands.contains(&6));
    }
}

#[test]
fn lost_confirmation_recovers_only_after_authenticated_owner_read() {
    let mut device = Device::new();
    let mut store = Store::default();
    device.fault = Fault::LostConfirmation;
    assert!(device.connect(&mut store, BIND).is_err());
    assert!(device.occupied && store.value.as_ref().unwrap().pending);
    device.fault = Fault::CorruptState;
    assert!(device.connect(&mut store, RECONNECT).is_err());
    assert!(store.value.as_ref().unwrap().pending);
    device.fault = Fault::None;
    device.connect(&mut store, RECONNECT).unwrap();
    assert!(!store.value.as_ref().unwrap().pending);
    assert_eq!(device.commands.iter().filter(|i| **i == 6).count(), 1);
}

#[derive(Default)]
struct Store {
    value: Option<Credential>,
    corrupt: bool,
    fail_promote: bool,
}
impl SecureStore for Store {
    fn load(
        &mut self,
        serial: &str,
        _leaf: [u8; 32],
    ) -> Result<Option<Credential>, DeviceSdkError> {
        assert_eq!(serial, SN);
        Ok(self.value.as_ref().map(|r| Credential {
            binding_id: r.binding_id,
            key: if self.corrupt {
                Zeroizing::new([1; 32])
            } else {
                r.key.clone()
            },
            pending: r.pending,
        }))
    }
    fn insert_pending(
        &mut self,
        serial: &str,
        _leaf: [u8; 32],
        binding_id: [u8; 16],
        key: &[u8; 32],
    ) -> Result<(), DeviceSdkError> {
        assert!(self.value.is_none());
        assert_eq!(serial, SN);
        self.value = Some(Credential {
            binding_id,
            key: Zeroizing::new(*key),
            pending: true,
        });
        Ok(())
    }
    fn promote(
        &mut self,
        _serial: &str,
        _leaf: [u8; 32],
        binding_id: [u8; 16],
    ) -> Result<(), DeviceSdkError> {
        if self.fail_promote {
            return Err(invalid());
        }
        let value = self.value.as_mut().unwrap();
        assert_eq!(value.binding_id, binding_id);
        assert!(value.pending);
        value.pending = false;
        Ok(())
    }
}

const COMMANDS: Commands = Commands {
    factory_cert: 2,
    bind_begin: 3,
    bind_reveal: 4,
    bind_poll: 5,
    bind_confirm: 6,
    bind_cancel: 7,
    auth_begin: 0x11,
    auth_finish: 0x12,
    get_state: 0x13,
    list: 0x30,
    catalog_event: 0x70,
};
#[derive(Clone, Copy, PartialEq)]
enum Fault {
    None,
    LostConfirmation,
    CorruptState,
    WrongProof,
    WaitForever,
    LastPress,
    WaitWithPayload,
    TransportWait,
    Cancel,
    ReplaceLink,
    Insecure,
    WrongDiscovery,
    Mismatch,
    StaleAuth,
}
struct Device {
    retirement: Option<transport::retirement::Journal>,
    fixture: std::rc::Rc<Fixture>,
    signing: SigningKey,
    ephemeral: SecretKey,
    committed: [u8; 32],
    t: Option<[u8; 32]>,
    offer: Vec<u8>,
    r: Option<[u8; 32]>,
    occupied: bool,
    generation: u64,
    now: u64,
    state_seq: u8,
    prompts: usize,
    commands: Vec<u8>,
    diagnostic: Option<(u8, [u8; 6])>,
    closed: Vec<u64>,
    draws: u8,
    fault: Fault,
}
fn seed(label: &str) -> [u8; 32] {
    Sha256::digest(format!("workflow test only {label}")).into()
}
fn auth_mac(parts: &[&[u8]]) -> [u8; 32] {
    mac(&seed("owner"), parts)
        .unwrap()
        .finalize()
        .into_bytes()
        .into()
}
impl Device {
    fn new() -> Self {
        let signing = SigningKey::from_slice(&seed("factory")).unwrap();
        Self {
            retirement: None,
            fixture: std::rc::Rc::new(Fixture::new(SN, &signing)),
            signing,
            ephemeral: SecretKey::from_slice(&seed("peer")).unwrap(),
            committed: [0; 32],
            t: None,
            offer: vec![],
            r: None,
            occupied: false,
            generation: 0,
            now: 0,
            state_seq: 0,
            prompts: 0,
            commands: vec![],
            diagnostic: None,
            closed: vec![],
            draws: 0,
            fault: Fault::None,
        }
    }
    fn connect(
        &mut self,
        store: &mut impl SecureStore,
        intent: Intent<'_>,
    ) -> Result<Authenticated<'_, Self>, DeviceSdkError> {
        self.generation += 1;
        let fixture = self.fixture.clone();
        connect(self, store, &fixture.policy(), COMMANDS, intent)
    }
    fn challenge(&self) -> Vec<u8> {
        [
            [8; 16].as_slice(),
            &self.ephemeral.public_key().to_sec1_point(false).as_bytes()[1..],
        ]
        .concat()
    }
    fn proof(&mut self, reveal: &[u8]) -> Vec<u8> {
        assert_eq!(Sha256::digest(reveal).as_slice(), self.committed);
        let t: [u8; 32] = transcript(b"bota/local/bind/v1", SN)
            .unwrap()
            .chain_update(Sha256::digest(self.fixture.chain()[0]))
            .chain_update(reveal)
            .chain_update(self.challenge())
            .finalize()
            .into();
        self.t = Some(t);
        let public = point(reveal[16..].try_into().unwrap()).unwrap();
        let shared = diffie_hellman(self.ephemeral.to_nonzero_scalar(), public.as_affine());
        let key = derive(shared.raw_secret_bytes(), &t, b"bota/local/offer/v1").unwrap();
        let nonce = [5; 12];
        let plain = [ID.as_slice(), &seed("owner")].concat();
        self.offer = nonce.to_vec();
        self.offer.extend(
            ChaCha20Poly1305::new((&*key).into())
                .encrypt(
                    (&nonce).into(),
                    Payload {
                        aad: &t,
                        msg: &plain,
                    },
                )
                .unwrap(),
        );
        let signature: Signature = self.signing.sign_prehash(&t).unwrap();
        let mut bytes = signature.normalize_s().to_bytes().to_vec();
        if self.fault == Fault::WrongProof {
            bytes[0] ^= 1;
        }
        bytes
    }
    fn protected(&self, seq: u8, op: u8, body: &[u8]) -> Vec<u8> {
        let mut header = vec![1, op, seq];
        header.extend([0; 7]);
        header.extend((body.len() as u32).to_le_bytes());
        let mut nonce = [0; 12];
        nonce[4] = seq;
        let r = self.r.expect("authenticated device response");
        let key = derive(&seed("owner"), &r, b"bota/local/v1/d2c").unwrap();
        let aad = [r.as_slice(), &header].concat();
        header.extend(
            ChaCha20Poly1305::new((&*key).into())
                .encrypt(
                    (&nonce).into(),
                    Payload {
                        aad: &aad,
                        msg: body,
                    },
                )
                .unwrap(),
        );
        header
    }
}
impl Channel for Device {
    fn generation(&self) -> u64 {
        self.generation
    }
    fn now_ms(&self) -> u64 {
        self.now
    }
    fn check(&mut self, generation: u64, deadline_ms: u64) -> Result<(), DeviceSdkError> {
        if generation != self.generation || self.now >= deadline_ms || self.fault == Fault::Insecure
        {
            return Err(invalid());
        }
        Ok(())
    }
    fn close(&mut self, generation: u64) {
        self.closed.push(generation);
        if self.generation == generation {
            self.t = None;
            self.r = None;
        }
    }
    fn discover(&mut self, generation: u64, end: u64) -> Result<Discovery, DeviceSdkError> {
        self.check(generation, end)?;
        if let Some((legacy, state)) = self.diagnostic {
            return Ok(Discovery {
                serial: SN.into(),
                legacy,
                state,
            });
        }
        let ty = if self.occupied { 2 } else { 0 };
        Ok(Discovery {
            serial: SN.into(),
            legacy: if self.fault == Fault::WrongDiscovery {
                3
            } else {
                ty
            },
            state: [
                1,
                ty,
                ty,
                0,
                if self.retirement.is_some() { 0x13 } else { 3 },
                0,
            ],
        })
    }
    fn fill_random(&mut self, bytes: &mut [u8]) -> Result<(), DeviceSdkError> {
        self.draws += 1;
        bytes.fill(self.draws);
        Ok(())
    }
    fn show_presses(&mut self, long: [bool; 4], _: u64) -> Result<(), DeviceSdkError> {
        let t = self.t.ok_or_else(invalid)?;
        assert_eq!(long, std::array::from_fn(|i| t[0] & (128 >> i) != 0));
        self.prompts += 1;
        Ok(())
    }
    fn wait_until(&mut self, at: u64) -> Result<(), DeviceSdkError> {
        if self.fault == Fault::Cancel {
            return Err(DeviceSdkError::new(
                ErrorCode::Cancelled,
                Operation::Provision,
                false,
            ));
        }
        self.now = at;
        Ok(())
    }
    fn receive(&mut self, _: u64, _: u64, _: usize) -> Result<Vec<u8>, DeviceSdkError> {
        Err(invalid())
    }
    fn exchange(
        &mut self,
        generation: u64,
        end: u64,
        request: &[u8],
        _max_reply: usize,
    ) -> Result<Vec<u8>, DeviceSdkError> {
        self.check(generation, end)?;
        let op = if request[0] == 1 {
            request[1]
        } else {
            request[0]
        };
        self.commands.push(op);
        let body = &request[1..];
        let result = match op {
            2 => {
                let chain = self.fixture.chain();
                let mut out = vec![chain.len() as u8];
                for c in chain {
                    out.extend((c.len() as u16).to_le_bytes());
                    out.extend(c);
                }
                out
            }
            3 => {
                assert!(!self.occupied);
                assert_eq!(body[0], 1);
                self.committed.copy_from_slice(&body[1..]);
                self.challenge()
            }
            4 => self.proof(body),
            5 if self.fault == Fault::WaitWithPayload => return Ok(vec![5, 0x11, 0]),
            5 if self.fault == Fault::TransportWait => return Err(rejected(0x11)),
            5 if self.fault == Fault::Mismatch => return Ok(vec![5, 0x13]),
            5 if (self.fault == Fault::LastPress && self.now < PRESS_MS)
                || self.fault == Fault::WaitForever
                || self.commands.iter().filter(|i| **i == 5).count() == 1 =>
            {
                return Ok(vec![5, 0x11]);
            }
            5 => {
                if self.fault == Fault::ReplaceLink {
                    self.generation += 1;
                }
                self.offer.clone()
            }
            6 => {
                let t = self.t.take().ok_or_else(invalid)?;
                if body.len() != 48
                    || body[..16] != ID
                    || body[16..] != auth_mac(&[b"bind-confirm", &t, &ID])
                {
                    return Err(invalid());
                }
                self.occupied = true;
                if self.fault == Fault::LostConfirmation {
                    return Err(invalid());
                }
                vec![]
            }
            7 => vec![],
            0x11 => {
                assert!(self.occupied);
                assert_eq!(body[..16], ID);
                let nonce = [7; 16];
                let r: [u8; 32] = transcript(b"bota/local/auth/v1", SN)
                    .unwrap()
                    .chain_update(body)
                    .chain_update(nonce)
                    .finalize()
                    .into();
                self.r = Some(r);
                if self.fault == Fault::StaleAuth {
                    self.now += 10001;
                }
                [nonce.as_slice(), &auth_mac(&[b"device", &r])].concat()
            }
            0x12 => {
                self.state_seq = 0;
                let r = self.r.ok_or_else(invalid)?;
                if body != auth_mac(&[b"client", &r]) {
                    return Err(invalid());
                }
                return Ok(self.protected(0, op, &[[0, 2].as_slice(), &ID].concat()));
            }
            0x54 | 0x55 => return self.retirement_result(op, request),
            0x13 => {
                assert_eq!(request[0], 1);
                assert_eq!(&request[2..10], &(self.state_seq as u64).to_le_bytes());
                assert_eq!(&request[10..14], &[0; 4]);
                let mut nonce = [0; 12];
                nonce[4] = self.state_seq;
                let r = self.r.ok_or_else(invalid)?;
                let key = derive(&seed("owner"), &r, b"bota/local/v1/c2d").unwrap();
                let aad = [r.as_slice(), &request[..14]].concat();
                assert!(
                    ChaCha20Poly1305::new((&*key).into())
                        .decrypt(
                            (&nonce).into(),
                            Payload {
                                aad: &aad,
                                msg: &request[14..]
                            }
                        )
                        .unwrap()
                        .is_empty()
                );
                self.state_seq += 1;
                let bits = if self.retirement.is_some() { 0x13 } else { 3 };
                let mut response = self.protected(self.state_seq, op, &[0, 1, 2, 2, 0, bits, 0]);
                if self.fault == Fault::CorruptState {
                    response[14] ^= 1;
                }
                return Ok(response);
            }
            _ => panic!("unexpected command"),
        };
        Ok([[op, 0].as_slice(), &result].concat())
    }
}

#[test]
fn failures_never_confirm_or_overwrite() {
    for fault in [
        Fault::Insecure,
        Fault::WrongDiscovery,
        Fault::WrongProof,
        Fault::WaitForever,
        Fault::Cancel,
        Fault::ReplaceLink,
        Fault::Mismatch,
    ] {
        let mut device = Device::new();
        device.fault = fault;
        let mut store = Store::default();
        assert!(device.connect(&mut store, BIND).is_err());
        assert!(store.value.is_none() && !device.occupied);
        assert_eq!(device.closed, [1]);
        assert!(device.commands.len() < 70);
        if fault == Fault::WrongProof {
            assert_eq!(device.prompts, 0);
        }
        if fault == Fault::Cancel {
            assert_eq!(device.commands.last(), Some(&7));
        }
    }
    let mut device = Device::new();
    let mut store = Store {
        corrupt: true,
        ..Store::default()
    };
    assert!(device.connect(&mut store, BIND).is_err());
    assert!(!device.commands.contains(&6));
    assert!(device.connect(&mut store, BIND).is_err());
    assert_eq!(device.commands.iter().filter(|i| **i == 3).count(), 1);
}

#[test]
fn failed_promotion_or_late_authentication_never_grants_access() {
    let mut device = Device::new();
    let mut store = Store {
        fail_promote: true,
        ..Store::default()
    };
    assert!(device.connect(&mut store, BIND).is_err());
    store.fail_promote = false;
    device.fault = Fault::StaleAuth;
    assert!(device.connect(&mut store, RECONNECT).is_err());
    assert!(store.value.as_ref().unwrap().pending);
    device.fault = Fault::None;
    device.connect(&mut store, RECONNECT).unwrap();
}

#[test]
fn explicit_clean_retry_requires_fresh_physical_offer_and_matching_pending_record() {
    use super::super::{InstallationStore, storage::tests::Slots};
    let mut device = Device::new();
    let leaf = Sha256::digest(device.fixture.chain()[0]).into();
    let mut store = InstallationStore::new(Slots::default());
    let old = [5; 16];
    store
        .insert_pending(SN, leaf, old, &seed("previous"))
        .unwrap();
    let retry = Intent::RetryPendingBind { serial: SN };
    assert!(device.connect(&mut store, BIND).is_err());
    device.fault = Fault::Mismatch;
    assert!(device.connect(&mut store, retry).is_err());
    assert_eq!(store.load(SN, leaf).unwrap().unwrap().binding_id, old);
    device.fault = Fault::None;
    device.connect(&mut store, retry).unwrap();
    let active = store.load(SN, leaf).unwrap().unwrap();
    assert!(!active.pending);
    assert_eq!(active.binding_id, ID);
    device.connect(&mut store, RECONNECT).unwrap();
    device.occupied = false;
    assert!(device.connect(&mut store, retry).is_err());
}

#[test]
fn exact_serial_and_clean_or_occupied_state_are_required() {
    let mut device = Device::new();
    let mut store = Store::default();
    assert!(
        device
            .connect(
                &mut store,
                Intent::Bind {
                    expected_serial: Some("other")
                }
            )
            .is_err()
    );
    assert!(device.commands.is_empty());
    device.connect(&mut store, BIND).unwrap();
    device.commands.clear();
    assert!(
        device
            .connect(
                &mut store,
                Intent::Reconnect {
                    serial: "test000001"
                }
            )
            .is_err()
    );
    assert!(device.commands.is_empty());
    for state in [
        [1, 1, 2, 0, 3, 0],
        [1, 0, 1, 0, 3, 0],
        [1, 0, 3, 1, 3, 0],
        [2, 0, 0, 0, 3, 0],
        [1, 0, 0, 0, 1, 0],
        [1, 0, 0, 0, 2, 0],
    ] {
        let d = Discovery {
            serial: SN.into(),
            legacy: state[2],
            state,
        };
        for intent in [BIND, RECONNECT] {
            assert!(check_state(&d, intent).is_err());
        }
    }
}

#[test]
fn state_refresh_is_encrypted_and_retires_on_expiry_or_replacement() {
    let mut device = Device::new();
    let mut store = Store::default();
    for intent in [BIND, RECONNECT] {
        let mut session = device.connect(&mut store, intent).unwrap();
        assert_eq!(session.serial(), SN);
        assert_eq!(session.binding_id(), ID);
        assert_eq!(session.refresh_state().unwrap(), 3);
        let io = &mut session.active.as_mut().unwrap().0.io;
        if intent == BIND {
            io.now += IDLE_MS;
        } else {
            io.generation += 1;
        }
        assert!(session.refresh_state().is_err());
        assert_eq!(session.features(), 0);
        assert!(session.refresh_state().is_err());
    }
}

#[test]
fn chain_and_command_bounds_are_strict() {
    assert_eq!(chain(&[1, 1, 0, 42]).unwrap(), [&[42][..]]);
    for wire in [
        &[][..],
        &[0],
        &[5],
        &[1, 0, 0],
        &[1, 1, 0],
        &[1, 1, 0, 42, 0],
        &[2, 1, 0, 42],
        &[1, 0, 32],
    ] {
        assert!(chain(wire).is_err());
    }
    assert!(
        Commands {
            bind_begin: 1,
            ..COMMANDS
        }
        .validate()
        .is_err()
    );
    assert!(
        Commands {
            bind_begin: COMMANDS.auth_begin,
            ..COMMANDS
        }
        .validate()
        .is_err()
    );
}

#[test]
fn knowing_serial_and_binding_id_does_not_authorize_another_client() {
    let mut device = Device::new();
    let mut owner = Store::default();
    device.connect(&mut owner, BIND).unwrap();
    let mut other = Store {
        value: Some(Credential {
            binding_id: ID,
            key: Zeroizing::new(seed("wrong client")),
            pending: false,
        }),
        ..Store::default()
    };
    device.commands.clear();
    assert!(device.connect(&mut other, RECONNECT).is_err());
    assert_eq!(device.commands, [2, 0x11]);
    device.connect(&mut owner, RECONNECT).unwrap();
}

#[test]
fn only_an_exact_poll_wait_reply_is_retryable() {
    for fault in [Fault::WaitWithPayload, Fault::TransportWait] {
        let mut device = Device::new();
        device.fault = fault;
        let mut store = Store::default();
        assert!(device.connect(&mut store, BIND).is_err());
        assert_eq!(device.commands, [2, 3, 4, 5]);
        assert!(store.value.is_none());
    }
}

#[test]
fn final_poll_collects_a_match_just_before_the_input_window_closed() {
    let mut device = Device::new();
    device.fault = Fault::LastPress;
    device.connect(&mut Store::default(), BIND).unwrap();
    assert_eq!(device.now, PRESS_MS);
    assert_eq!(device.prompts, 1);
}

#[test]
fn peer_rejects_confirmation_and_finish_without_a_live_transcript() {
    let mut peer = Device::new();
    let mut confirm = vec![6];
    confirm.extend(ID);
    confirm.extend([0; 32]);
    assert!(peer.exchange(0, 100, &confirm, 2).is_err());
    assert!(!peer.occupied);
    assert!(peer.exchange(0, 100, &[0x12; 33], 48).is_err());
}
