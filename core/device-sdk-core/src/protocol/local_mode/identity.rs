//! Offline factory certificate validation. The handshake separately proves
//! possession of this certificate's private key over fresh session material.

use super::{DeviceSdkError, invalid};
use p256::ecdsa::{Signature, VerifyingKey, signature::Verifier};
use rustls_pki_types::{
    AlgorithmIdentifier, CertificateDer, InvalidSignature, SignatureVerificationAlgorithm,
    UnixTime, alg_id,
};
use sha2::{Digest, Sha256};
use std::time::Duration;
use x509_cert::{
    Certificate,
    der::{
        Decode, Encode, Tag, Tagged,
        asn1::{AnyRef, PrintableStringRef},
        oid::{
            AssociatedOid,
            db::rfc5912::{ID_EC_PUBLIC_KEY, SECP_256_R_1},
        },
        referenced::OwnedToRef,
    },
    ext::pkix::{BasicConstraints, ExtendedKeyUsage, KeyUsage, KeyUsages},
};

#[cfg(test)]
pub(crate) mod tests;

/// FactoryCert profile 2 device identity signing (2.25.23724691111113583587961337807395349098).
/// DER OID value octets, without the tag and length.
pub const DEVICE_IDENTITY_SIGNING_OID: &[u8] = &[
    0x69, 0xa3, 0xd9, 0x9a, 0xe5, 0x9c, 0xd6, 0x92, 0xb8, 0x93, 0xbb, 0xea, 0x82, 0x90, 0xab, 0x84,
    0xff, 0xc4, 0x6a,
];

/// Supplied by trusted SDK configuration, never by the BLE peer. No default
/// roots, clock, or purpose. Do not start if the offline policy is unavailable.
pub struct FactoryPolicy<'a> {
    /// Pinned factory CA certificates (DER). No OS or network fallback.
    pub roots: &'a [Vec<u8>],
    /// Offline denylist of SHA-256 over DER SubjectPublicKeyInfo, including CAs.
    /// Revoking keys also covers reissued or equivalently signed certificates.
    pub revoked_sha256: &'a [[u8; 32]],
    pub trusted_time_unix_seconds: u64,
    pub expected_sku: &'a str,
    /// Select [DEVICE_IDENTITY_SIGNING_OID] only for qualified profile 2 batches.
    pub signing_purpose: &'static [u8],
}

pub struct VerifiedIdentity {
    serial: String,
    leaf_hash: [u8; 32],
    public_key: [u8; 64],
}

impl VerifiedIdentity {
    pub fn serial(&self) -> &str {
        &self.serial
    }
    pub fn leaf_hash(&self) -> [u8; 32] {
        self.leaf_hash
    }
    pub fn public_key(&self) -> [u8; 64] {
        self.public_key
    }
}

// Keep WebPKI's path validation portable by using the same RustCrypto P-256
// implementation as the handshake, including on wasm without a native backend.
#[derive(Debug)]
struct FactorySignature;

impl SignatureVerificationAlgorithm for FactorySignature {
    fn public_key_alg_id(&self) -> AlgorithmIdentifier {
        alg_id::ECDSA_P256
    }
    fn signature_alg_id(&self) -> AlgorithmIdentifier {
        alg_id::ECDSA_SHA256
    }

    fn verify_signature(
        &self,
        key: &[u8],
        message: &[u8],
        signature: &[u8],
    ) -> Result<(), InvalidSignature> {
        let key = VerifyingKey::from_sec1_bytes(key).map_err(|_| InvalidSignature)?;
        let sig = Signature::from_der(signature).map_err(|_| InvalidSignature)?;
        // X.509 permits either S. This does not change the handshake's low-S rule.
        key.verify(message, &sig.normalize_s())
            .map_err(|_| InvalidSignature)
    }
}

/// Enforce the manufacturing profile in addition to WebPKI's path rules.
/// WebPKI does not enforce digitalSignature/keyCertSign, and treats trust
/// anchors as prevalidated. Apply key revocation and usage at every level.
fn profile(der: &[u8], policy: &FactoryPolicy<'_>, ca_depth: Option<usize>) -> Option<Certificate> {
    let certificate = Certificate::from_der(der).ok()?;
    let tbs = certificate.tbs_certificate();
    let validity = tbs.validity();
    let now = Duration::from_secs(policy.trusted_time_unix_seconds);
    let spki = tbs.subject_public_key_info();
    spki.algorithm
        .owned_to_ref()
        .assert_oids(ID_EC_PUBLIC_KEY, SECP_256_R_1)
        .ok()?;
    let point = spki.subject_public_key.as_bytes()?;
    if now < validity.not_before.to_unix_duration()
        || now > validity.not_after.to_unix_duration()
        || point.len() != 65
        || point[0] != 4
        || policy
            .revoked_sha256
            .contains(&Sha256::digest(spki.to_der().ok()?).into())
    {
        return None;
    }
    VerifyingKey::from_sec1_bytes(point).ok()?;
    let (true, constraints) = tbs.get_extension::<BasicConstraints>().ok()?? else {
        return None;
    };
    let (true, usage) = tbs.get_extension::<KeyUsage>().ok()?? else {
        return None;
    };
    // The UUID arc exceeds const-oid's u32 limit. Decode the DER framing and
    // compare the complete OID value. sequence() requires exactly one item.
    let mut usages = tbs
        .extensions()?
        .iter()
        .filter(|ext| ext.extn_id == ExtendedKeyUsage::OID);
    if let Some(eku) = usages.next() {
        let purpose = AnyRef::from_der(eku.extn_value.as_bytes())
            .ok()?
            .sequence(AnyRef::decode)
            .ok()?;
        if usages.next().is_some()
            || purpose.tag() != Tag::ObjectIdentifier
            || purpose.value() != policy.signing_purpose
        {
            return None;
        }
    } else if ca_depth.is_none() {
        return None;
    }
    let valid = match ca_depth {
        Some(depth) => {
            constraints.ca
                && usage.key_cert_sign()
                && constraints
                    .path_len_constraint
                    .is_none_or(|n| depth <= usize::from(n))
        }
        None => {
            !constraints.ca
                && constraints.path_len_constraint.is_none()
                && usage == KeyUsage(KeyUsages::DigitalSignature.into())
        }
    };
    valid.then_some(certificate)
}

fn matches_subject(leaf: &Certificate, serial: &str, sku: &str) -> bool {
    let name = leaf.tbs_certificate().subject();
    // The subject serialNumber is distinct from the issuer's certificate serial.
    let expected = [
        (10, Tag::Utf8String, "Bota"),
        (11, Tag::Utf8String, sku),
        (3, Tag::Utf8String, serial),
        (5, Tag::PrintableString, serial),
    ];
    name.len() == expected.len()
        && name.iter_rdn().all(|rdn| rdn.len() == 1)
        && expected.iter().all(|&(id, tag, text)| {
            name.iter().any(|a| {
                a.oid.as_bytes() == [85, 4, id]
                    && a.value.tag() == tag
                    && a.value.value() == text.as_bytes()
            })
        })
}

/// Accept the leaf followed by exactly the necessary intermediates. Untrusted
/// input never supplies a trust anchor. This result still requires a fresh proof.
pub fn verify(
    serial: &str,
    chain: &[&[u8]],
    policy: &FactoryPolicy<'_>,
) -> Result<VerifiedIdentity, DeviceSdkError> {
    let (leaf, rest) = chain.split_first().ok_or_else(invalid)?;
    if chain.len() > 4
        || chain.iter().any(|c| c.len() > 4096)
        || chain.iter().map(|c| c.len() + 2).sum::<usize>() + 1 > 8192
        || serial.is_empty()
        || serial.len() > 255
        || PrintableStringRef::new(serial).is_err()
        || policy.expected_sku.is_empty()
        || policy.trusted_time_unix_seconds == 0
        || policy.signing_purpose != DEVICE_IDENTITY_SIGNING_OID
    {
        return Err(invalid());
    }

    let cert = profile(leaf, policy, None).ok_or_else(invalid)?;
    if !matches_subject(&cert, serial, policy.expected_sku) {
        return Err(invalid());
    }
    for (depth, der) in rest.iter().enumerate() {
        profile(der, policy, Some(depth)).ok_or_else(invalid)?;
    }
    let roots: Vec<_> = policy
        .roots
        .iter()
        .filter(|r| profile(r, policy, Some(rest.len())).is_some())
        .map(|r| CertificateDer::from(r.as_slice()))
        .collect();
    let anchors = roots
        .iter()
        .map(webpki::anchor_from_trusted_cert)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| invalid())?;
    let intermediates: Vec<_> = rest.iter().copied().map(CertificateDer::from).collect();
    let der = CertificateDer::from(*leaf);
    let end = webpki::EndEntityCert::try_from(&der).map_err(|_| invalid())?;
    let path = end
        .verify_for_usage(
            &[&FactorySignature],
            &anchors,
            &intermediates,
            UnixTime::since_unix_epoch(Duration::from_secs(policy.trusted_time_unix_seconds)),
            webpki::KeyUsage::required_if_present(policy.signing_purpose),
            None,
            None,
        )
        .map_err(|_| invalid())?;
    if !path
        .intermediate_certificates()
        .map(|c| c.der())
        .eq(intermediates.iter().cloned())
    {
        return Err(invalid());
    }
    let point = cert
        .tbs_certificate()
        .subject_public_key_info()
        .subject_public_key
        .as_bytes()
        .ok_or_else(invalid)?;
    Ok(VerifiedIdentity {
        serial: serial.to_owned(),
        leaf_hash: Sha256::digest(leaf).into(),
        public_key: point[1..].try_into().map_err(|_| invalid())?,
    })
}
