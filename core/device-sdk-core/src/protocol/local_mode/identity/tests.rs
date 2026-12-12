// Test-only chains. The SDK ships no default trust root.
use super::*;
use p256::ecdsa::{SigningKey, signature::Signer};

const SN: &str = "TEST000001";
const SKU: &str = "PIN-C-US";
const PURPOSE: &[u8] = DEVICE_IDENTITY_SIGNING_OID;
const CLIENT_AUTH: &[u8] = &[43, 6, 1, 5, 5, 7, 3, 2];

fn key(label: &str) -> SigningKey {
    SigningKey::from_slice(&Sha256::digest(format!("TEST ONLY factory {label}"))).unwrap()
}

// Small fixture encoder so tests can also issue deliberately incompatible profiles.
fn tlv(tag: u8, value: &[u8]) -> Vec<u8> {
    let [hi, lo] = u16::try_from(value.len()).unwrap().to_be_bytes();
    let mut bytes = match (hi, lo) {
        (0, 0..=127) => vec![tag, lo],
        (0, _) => vec![tag, 0x81, lo],
        _ => vec![tag, 0x82, hi, lo],
    };
    bytes.extend(value);
    bytes
}
fn seq(items: &[Vec<u8>]) -> Vec<u8> {
    tlv(0x30, &items.concat())
}
fn rdn(id: u8, tag: u8, text: &str) -> Vec<u8> {
    tlv(
        0x31,
        &seq(&[tlv(6, &[85, 4, id]), tlv(tag, text.as_bytes())]),
    )
}
fn device_name(cn: &str, serial: &str) -> Vec<u8> {
    seq(&[
        rdn(10, 12, "Bota"),
        rdn(11, 12, SKU),
        rdn(3, 12, cn),
        rdn(5, 19, serial),
    ])
}
fn ca_name(name: &str) -> Vec<u8> {
    seq(&[rdn(3, 12, name)])
}
fn ext(id: u8, encoded: &[u8]) -> Vec<u8> {
    let oid = tlv(6, &[85, 29, id]);
    let value = tlv(4, encoded);
    if id == 37 {
        seq(&[oid, value])
    } else {
        seq(&[oid, tlv(1, &[255]), value])
    }
}
fn ca() -> Vec<Vec<u8>> {
    vec![ext(19, &seq(&[tlv(1, &[255])])), ext(15, &tlv(3, &[1, 6]))]
}
fn device() -> Vec<Vec<u8>> {
    vec![
        ext(19, &seq(&[])),
        ext(15, &tlv(3, &[7, 128])),
        ext(37, &seq(&[tlv(6, PURPOSE)])),
    ]
}
fn spki(key: &SigningKey) -> Vec<u8> {
    let mut point = vec![0];
    point.extend(key.verifying_key().to_sec1_point(false).as_bytes());
    seq(&[tlv(0x30, alg_id::ECDSA_P256.as_ref()), tlv(3, &point)])
}
fn issue(
    subject: Vec<u8>,
    key: &SigningKey,
    issuer: &str,
    signer: &SigningKey,
    extensions: &[Vec<u8>],
) -> Vec<u8> {
    let alg = tlv(0x30, alg_id::ECDSA_SHA256.as_ref());
    let tbs = seq(&[
        tlv(0xa0, &tlv(2, &[2])),
        tlv(2, &[1]),
        alg.clone(),
        ca_name(issuer),
        seq(&[tlv(23, b"250101000000Z"), tlv(24, b"99991231235959Z")]),
        subject,
        spki(key),
        tlv(0xa3, &seq(extensions)),
    ]);
    let sig: Signature = signer.sign(&tbs);
    let mut bits = vec![0];
    bits.extend(sig.to_der().as_bytes());
    seq(&[tbs, alg, tlv(3, &bits)])
}

pub(crate) struct Fixture {
    sku: &'static str,
    roots: [Vec<u8>; 1],
    intermediate: Option<Vec<u8>>,
    leaf: Vec<u8>,
}
impl Fixture {
    pub(crate) fn new(serial: &str, signing_key: &SigningKey) -> Self {
        let root = key("root");
        let issuer = key("issuer");
        Self {
            sku: SKU,
            roots: [issue(ca_name("root"), &root, "root", &root, &ca())],
            intermediate: Some(issue(ca_name("issuer"), &issuer, "root", &root, &ca())),
            leaf: issue(
                device_name(serial, serial),
                signing_key,
                "issuer",
                &issuer,
                &device(),
            ),
        }
    }
    pub(crate) fn manufacturing(root: &[u8], leaf: &[u8], sku: &'static str) -> Self {
        Self {
            sku,
            roots: [root.to_vec()],
            intermediate: None,
            leaf: leaf.to_vec(),
        }
    }
    pub(crate) fn chain(&self) -> Vec<&[u8]> {
        let mut chain = vec![self.leaf.as_slice()];
        if let Some(issuer) = &self.intermediate {
            chain.push(issuer);
        }
        chain
    }
    pub(crate) fn policy(&self) -> FactoryPolicy<'_> {
        FactoryPolicy {
            roots: &self.roots,
            revoked_sha256: &[],
            trusted_time_unix_seconds: 1_800_000_000,
            expected_sku: self.sku,
            signing_purpose: PURPOSE,
        }
    }
}

#[test]
fn binds_exact_identity_to_authenticated_chain_and_supports_direct_issuance() {
    let k = key("device");
    let f = Fixture::new(SN, &k);
    let identity = verify(SN, &f.chain(), &f.policy()).unwrap();
    assert_eq!(identity.serial(), SN);
    assert_eq!(
        identity.leaf_hash().as_slice(),
        Sha256::digest(&f.leaf).as_slice()
    );
    assert_eq!(
        identity.public_key().as_slice(),
        &k.verifying_key().to_sec1_point(false).as_bytes()[1..]
    );
    let leaf = issue(device_name(SN, SN), &k, "root", &key("root"), &device());
    assert!(verify(SN, &[&leaf], &f.policy()).is_ok());
    assert!(verify(SN, &[&leaf, f.chain()[1]], &f.policy()).is_err());
}

#[test]
fn rejects_untrusted_truncated_tampered_stale_or_revoked_chain() {
    let f = Fixture::new(SN, &key("device"));
    let p = f.policy();
    let chain = f.chain();
    assert!(verify(SN, &[], &p).is_err());
    assert!(verify(SN, &chain[..1], &p).is_err());
    assert!(verify(SN, &[chain[0], &chain[1][..50]], &p).is_err());
    assert!(verify(SN, &chain, &FactoryPolicy { roots: &[], ..p }).is_err());
    let other = key("other");
    let roots = [issue(ca_name("root"), &other, "root", &other, &ca())];
    assert!(verify(SN, &chain, &FactoryPolicy { roots: &roots, ..p }).is_err());
    let mut bad = f.leaf.clone();
    *bad.last_mut().unwrap() ^= 1;
    assert!(verify(SN, &[&bad, chain[1]], &p).is_err());
    for time in [0, 1_700_000_000, 253_402_300_800] {
        assert!(
            verify(
                SN,
                &chain,
                &FactoryPolicy {
                    trusted_time_unix_seconds: time,
                    ..p
                }
            )
            .is_err()
        );
    }
    for label in ["root", "issuer", "device"] {
        let revoked = [Sha256::digest(spki(&key(label))).into()];
        assert!(
            verify(
                SN,
                &chain,
                &FactoryPolicy {
                    revoked_sha256: &revoked,
                    ..p
                }
            )
            .is_err()
        );
    }
}

#[test]
fn rejects_ambiguous_identity_and_incompatible_extensions() {
    let k = key("device");
    let f = Fixture::new(SN, &k);
    let p = f.policy();
    assert!(verify("test000001", &f.chain(), &p).is_err());
    assert!(
        verify(
            SN,
            &f.chain(),
            &FactoryPolicy {
                expected_sku: "other",
                ..p
            }
        )
        .is_err()
    );
    assert!(
        verify(
            SN,
            &f.chain(),
            &FactoryPolicy {
                signing_purpose: CLIENT_AUTH,
                ..p
            }
        )
        .is_err()
    );
    let reject = |name, exts: &[Vec<u8>]| {
        let leaf = issue(name, &k, "issuer", &key("issuer"), exts);
        assert!(verify(SN, &[&leaf, f.chain()[1]], &p).is_err());
    };
    reject(device_name("other", SN), &device());
    reject(device_name(SN, "other"), &device());
    reject(
        seq(&[
            rdn(10, 12, "Bota"),
            rdn(11, 12, SKU),
            rdn(3, 12, SN),
            rdn(5, 19, SN),
            rdn(5, 19, SN),
        ]),
        &device(),
    );
    reject(device_name(SN, SN), &device()[..2]);
    reject(device_name(SN, SN), &ca());
    let mut bad = device();
    bad[2] = ext(37, &seq(&[tlv(6, CLIENT_AUTH)]));
    reject(device_name(SN, SN), &bad);
    for purposes in [
        seq(&[]),
        seq(&[tlv(4, PURPOSE)]),
        seq(&[tlv(6, PURPOSE), tlv(6, CLIENT_AUTH)]),
        seq(&[tlv(6, PURPOSE), tlv(6, PURPOSE)]),
        seq(&[tlv(6, &PURPOSE[..PURPOSE.len() - 1])]),
        seq(&[tlv(6, &[0x2a, 3, 4, 5])]),
    ] {
        bad[2] = ext(37, &purposes);
        reject(device_name(SN, SN), &bad);
    }
    let mut duplicate = device();
    duplicate.push(duplicate[2].clone());
    reject(device_name(SN, SN), &duplicate);
    let mut bad = device();
    bad[1] = ext(15, &tlv(3, &[5, 32]));
    reject(device_name(SN, SN), &bad);
    let mut bad = device();
    bad.push(ext(121, &seq(&[])));
    reject(device_name(SN, SN), &bad);
}

#[test]
fn enforces_issuer_usage_and_anchor_path_limit() {
    let f = Fixture::new(SN, &key("device"));
    let p = f.policy();
    let root = key("root");
    let mut constraints = ca();
    constraints[0] = ext(19, &seq(&[tlv(1, &[255]), tlv(2, &[0])]));
    let roots = [issue(ca_name("root"), &root, "root", &root, &constraints)];
    assert!(verify(SN, &f.chain(), &FactoryPolicy { roots: &roots, ..p }).is_err());

    let mut no_signing = ca();
    no_signing[1] = ext(15, &tlv(3, &[7, 128]));
    let mut wrong_purpose = ca();
    wrong_purpose.push(ext(37, &seq(&[tlv(6, CLIENT_AUTH)])));
    for extensions in [no_signing, wrong_purpose] {
        let issuer = issue(
            ca_name("issuer"),
            &key("issuer"),
            "root",
            &root,
            &extensions,
        );
        assert!(verify(SN, &[&f.leaf, &issuer], &p).is_err());
    }
}
