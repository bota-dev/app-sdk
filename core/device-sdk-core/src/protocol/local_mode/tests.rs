// Independent synthetic Node/OpenSSL answers. The test-only scalar and shared
// secrets are derived at runtime. No certificate or production key is embedded.
use super::*;

fn hex<const N: usize>(text: &str) -> [u8; N] {
    assert_eq!(text.len(), 2 * N);
    std::array::from_fn(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16).unwrap())
}
fn seed(label: &str) -> [u8; 32] {
    Sha256::digest(format!("Bota TEST ONLY {label}")).into()
}
fn random(out: &mut [u8]) -> Result<(), DeviceSdkError> {
    match out.len() {
        48 => {
            out[..32].copy_from_slice(&seed("client"));
            out[32..].copy_from_slice(&seed("Nc22")[..16]);
        }
        16 => out.copy_from_slice(&seed("client_nonce")[..16]),
        _ => panic!("unexpected entropy length"),
    }
    Ok(())
}
const SN: &str = "TEST000001";
const PK: &str = "db5e57a4c80101133291024bdf6982b68570431c2dae4c434defad4146c050550b019f3c133a856eabb1ddc4a21ca8c3b9b12e0541adf20c360089d95cdf8391";
const LEAF: &str = "e5cdeb7325be3b42c8cba9a29f245140ef67f83c3e0b2e17ad7631df03524aaf";
const CHALLENGE: &str = "ddad300ea6c951250e34d75ad1e36cd15f704d0f9297e059731904768ee432f985e56c2f8d0e61ca0ff3068fad4f7381484e612294e2a9da0e764ce37c8b8409414a649ff5f244729a157e38256bc62c";
const PROOF: &str = "5765b14f6488f43d75ca51a34315b980fd651ab62c9c9c2298cb601bfb12f392557a16e86ead48090484852d2d83f7029cbf139303cbce8012b1e5d512e1d69d";
const HIGH_S: &str = "5765b14f6488f43d75ca51a34315b980fd651ab62c9c9c2298cb601bfb12f392aa85e9169152b7f7fb7b7ad2d27c08fd2027e71aa34bd004e107e4ede9814eb4";
const OFFER: &str = "9b8c28581f819cd3824bde7b40679b623e23af041d2df02ccdc52aff59bdf63437a572a60462fc3a44775d932a9d420ccb83ec3165a27f311e423121678da716237f4f2fd998fa0db3601b86";
const AUTH: &str = "d55d08b8cbc2c749b604461e33ce557e8a6e282ff0c96264fdbfaa8e5d7468e83d55cf97b39bd50297a21c7a8039f60e";
const FINISH: &str = "0112000000000000000012000000ae3e49215d5fda3ba34a3b559715de007f6d9db41c0f9d3f27c81c5f96751d330de5";
const STATE: &str = "01130100000000000000070000008cebf4f5aca5288b6c74bce09006c1b7cc192ef8c66ebd";

fn begin() -> BindStart {
    BindStart::new(SN, hex(LEAF), hex(PK), random).unwrap()
}
fn proof() -> BindProof {
    begin().reveal(hex(CHALLENGE)).unwrap().0
}
fn offer() -> BindOffer {
    proof().verify(hex(PROOF)).unwrap()
}
fn id() -> [u8; 16] {
    seed("binding")[..16].try_into().unwrap()
}
fn reconnect() -> Reconnect {
    Reconnect::new(SN, id(), Zeroizing::new(seed("K_bind")), random).unwrap()
}
fn pending() -> PendingSession {
    reconnect().verify(hex(AUTH)).unwrap().0
}

#[test]
fn independently_signed_transcript_drives_presses_offer_and_durable_confirmation() {
    let start = begin();
    assert_eq!(
        start.commitment(),
        hex("dfe35308d44fbfbd4f210b3305ceb9af7c536ab53a28f5189468a6e15741fcc9")
    );
    let (proof, reveal) = start.reveal(hex(CHALLENGE)).unwrap();
    assert_eq!(
        reveal,
        hex(
            "db065c28c4ff6c2315abdf0fa8b1aabe9f582216d65db950a609e3d742d287387252717061ae8c1c7cbc1df94fd52fe28b5d7be2fb307458fa2642153aaeea0c29bcc71491c256b8940fb91b692eed9e"
        )
    );
    let offer = proof.verify(hex(PROOF)).unwrap();
    assert_eq!(offer.long_presses(), [false, true, false, true]);
    let confirmation = offer
        .save_and_confirm(&hex::<76>(OFFER), |binding, key| {
            assert_eq!(binding, id());
            assert_eq!(key, &seed("K_bind"));
            Ok(Zeroizing::new(*key))
        })
        .unwrap();
    assert_eq!(
        confirmation,
        hex(
            "4ece50c3beec795b84ffb47c4df675cda64716cd0ed3d62dec7d6a71463520c0ee3d9d5480516243c0d419f2dc25090e"
        )
    );
}

#[test]
fn reject_entropy_failure_bad_identity_and_wrong_or_malleated_proof() {
    assert!(BindStart::new(SN, hex(LEAF), hex(PK), |_| Err(invalid())).is_err());
    assert!(BindStart::new(SN, hex(LEAF), hex(PK), |_| Ok(())).is_err());
    for name in ["", "TEST000001\0", &"x".repeat(256)] {
        assert!(BindStart::new(name, hex(LEAF), hex(PK), random).is_err());
    }
    assert!(BindStart::new(SN, hex(LEAF), [0; 64], random).is_err());
    assert!(begin().reveal([0; 80]).is_err());
    let mut challenge = hex(CHALLENGE);
    challenge[0] ^= 1;
    assert!(
        begin()
            .reveal(challenge)
            .unwrap()
            .0
            .verify(hex(PROOF))
            .is_err()
    );
    let other = BindStart::new(SN, [1; 32], hex(PK), random).unwrap();
    assert!(
        other
            .reveal(hex(CHALLENGE))
            .unwrap()
            .0
            .verify(hex(PROOF))
            .is_err()
    );
    assert!(proof().verify(hex(HIGH_S)).is_err());
    assert!(proof().verify([0; 64]).is_err());
}

#[test]
fn corrupt_or_unstored_offer_never_yields_confirmation() {
    let packet = hex::<76>(OFFER);
    for pos in [0, 12, 75] {
        let mut bad = packet;
        bad[pos] ^= 1;
        assert!(
            offer()
                .save_and_confirm(&bad, |_, _| panic!("stored corrupt key"))
                .is_err()
        );
    }
    assert!(
        offer()
            .save_and_confirm(&packet[..75], |_, _| unreachable!())
            .is_err()
    );
    assert!(
        offer()
            .save_and_confirm(&packet, |_, _| Err(invalid()))
            .is_err()
    );
    assert!(
        offer()
            .save_and_confirm(&packet, |_, _| Ok(Zeroizing::new([9; 32])))
            .is_err()
    );
}

#[test]
fn reconnect_requires_current_credential_serial_id_and_fresh_challenge() {
    let fail = |r: Reconnect| assert!(r.verify(hex(AUTH)).is_err());
    fail(Reconnect::new(SN, id(), Zeroizing::new(seed("other app")), random).unwrap());
    fail(Reconnect::new("OTHER", id(), Zeroizing::new(seed("K_bind")), random).unwrap());
    fail(Reconnect::new(SN, [1; 16], Zeroizing::new(seed("K_bind")), random).unwrap());
    fail(
        Reconnect::new(SN, id(), Zeroizing::new(seed("K_bind")), |out| {
            out.fill(4);
            Ok(())
        })
        .unwrap(),
    );
    let mut changed = hex(AUTH);
    changed[0] ^= 1;
    assert!(reconnect().verify(changed).is_err());
    let mut reflected = hex(AUTH);
    reflected[16..].copy_from_slice(&hex::<32>(
        "3f8ee609943d3cd2ec62c78a2a06e399c5e255887882556a49ed4f2c3f88eaaf",
    ));
    assert!(reconnect().verify(reflected).is_err());
}

#[test]
fn mutual_proof_and_protected_state_match_independent_frames() {
    let start = reconnect();
    assert_eq!(
        start.challenge(),
        hex("4ece50c3beec795b84ffb47c4df675cd700d93ce77c86d5a2c84136c6df75dc5")
    );
    let (pending, client_mac) = start.verify(hex(AUTH)).unwrap();
    assert_eq!(
        client_mac,
        hex("3f8ee609943d3cd2ec62c78a2a06e399c5e255887882556a49ed4f2c3f88eaaf")
    );
    let (read, request) = pending.read_state(0x12, 0x13, &hex::<48>(FINISH)).unwrap();
    assert_eq!(
        request,
        hex::<30>("01130000000000000000000000004c1e8a5f7c4bcefb5ac5be76f6ccb387")
    );
    let mut session = read.verify(&hex::<37>(STATE)).unwrap();
    assert_eq!(session.features(), Some(31));
    assert!(session.open(0x13, &hex::<37>(STATE)).is_err());
    assert!(session.seal(0x13, &[]).is_err());
}

#[test]
fn plaintext_wrong_type_order_and_tampering_never_admit() {
    let finish = hex::<48>(FINISH);
    assert!(pending().read_state(0x12, 0x13, &[0, 2]).is_err());
    assert!(pending().read_state(0x11, 0x13, &finish).is_err());
    assert!(pending().read_state(0x12, 0x13, &hex::<37>(STATE)).is_err());
    for pos in [0, 1, 2, 10, 14, 47] {
        let mut bad = finish;
        bad[pos] ^= 1;
        assert!(pending().read_state(0x12, 0x13, &bad).is_err());
    }
    for n in 0..finish.len() {
        assert!(pending().read_state(0x12, 0x13, &finish[..n]).is_err());
    }
}

#[test]
fn zero_filled_storage_or_offer_never_establishes_a_known_credential() {
    assert!(Reconnect::new(SN, id(), Zeroizing::new([0; 32]), random).is_err());
    let offer = offer();
    let mut plain = [0; 48];
    plain[..16].copy_from_slice(&id());
    let cipher = ChaCha20Poly1305::new((&*offer.key).into());
    let nonce = [3; 12];
    let mut wire = nonce.to_vec();
    wire.extend(
        cipher
            .encrypt(
                (&nonce).into(),
                Payload {
                    msg: &plain,
                    aad: &offer.t,
                },
            )
            .unwrap(),
    );
    assert!(
        offer
            .save_and_confirm(&wire, |_, _| panic!("stored an all-zero key"))
            .is_err()
    );
}

#[test]
fn zero_id_is_never_persisted_or_used_for_reconnect() {
    let offer = offer();
    let mut wire = vec![9; 12];
    let body = [[0; 16].as_slice(), &seed("K_bind")].concat();
    let encrypted = ChaCha20Poly1305::new((&*offer.key).into())
        .encrypt(
            (&[9; 12]).into(),
            Payload {
                msg: &body,
                aad: &offer.t,
            },
        )
        .unwrap();
    wire.extend(encrypted);
    assert!(
        offer
            .save_and_confirm(&wire, |_, _| panic!("invalid offer reached storage"))
            .is_err()
    );
    assert!(
        Reconnect::new(SN, [0; 16], Zeroizing::new(seed("K_bind")), |_| panic!(
            "unexpected challenge"
        ))
        .is_err()
    );
}
