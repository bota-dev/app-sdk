"""Bota ordinary BYO authorization and manifest recipient fields (little endian)."""
import hashlib
import hmac
import struct

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, utils
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from recipient_envelope import open_file_key, public_key_bytes


# (KEM, KDF, AEAD, recipient key format), serialized public key bytes, envelope bytes.
SUITES = {
    "hpke-x25519": ((0x20, 1, 3, 1), 32, 144),
    "hpke-p256": ((0x10, 1, 3, 2), 65, 177),
    "hpke-p384": ((0x11, 2, 3, 2), 97, 209),
    "rsa-oaep-256": ((0, 0, 0, 3), 294, 256),
}
P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551
DOMAIN = b"bota/enc-v2/"


def _check_header(document, magic, length):
    if len(document) != length or document[:12] != magic + struct.pack("<HH", 2, length):
        raise ValueError("invalid document header or length")


def _suite(document, offset):
    kem, kdf, aead, auth, key_format = struct.unpack_from("<5H", document, offset)
    if auth != 1:
        raise ValueError("unknown document authentication suite")
    return kem, kdf, aead, key_format


def storage_identity(manifest):
    return hashlib.sha256(DOMAIN + b"storage-identity/v1" + manifest[84:100] + manifest[36:40]
                          + manifest[340:404] + manifest[260:268] + manifest[276:308]
                          + manifest[268:276] + manifest[308:340]).digest()


def manifest_tag(file_key, unsigned):
    salt = unsigned[84:100] + unsigned[36:40]
    key = HKDF(hashes.SHA256(), 32, salt, DOMAIN + b"manifest-key/v1").derive(file_key)
    return hmac.digest(key, DOMAIN + b"manifest-auth/v1" + unsigned, "sha256")


def open_manifest_file_key(profile, private_key, signer_public_key, authorization, manifest):
    """Give the caller a key for a bound pair of documents after signature, context and MAC checks.

    The caller supplies its expected recipient profile and trusted Bota signing key. It must
    separately check project, device, recording identity, time and customer policy before use.
    """
    if profile not in SUITES:
        raise ValueError("unknown recipient profile")
    suite, public_size, sealed_size = SUITES[profile]
    _check_header(authorization, b"BOTAAUT2", 376 + public_size)
    _check_header(manifest, b"BOTAMNF2", 436 + sealed_size)
    if _suite(authorization, 20) != suite or _suite(manifest, 18) != suite:
        raise ValueError("recipient suite mismatch")
    if not isinstance(signer_public_key, ec.EllipticCurvePublicKey) or not isinstance(signer_public_key.curve, ec.SECP256R1):
        raise ValueError("expected Bota P-256 signing key")
    r = int.from_bytes(authorization[-64:-32], "big")
    s = int.from_bytes(authorization[-32:], "big")
    if not (0 < r < P256_ORDER and 0 < s <= P256_ORDER // 2):
        raise ValueError("noncanonical Bota signature")
    signer_public_key.verify(utils.encode_dss_signature(r, s), authorization[:-64], ec.ECDSA(hashes.SHA256()))
    public_end = 152 + public_size
    if authorization[152:public_end] != public_key_bytes(profile, private_key.public_key()):
        raise ValueError("recipient key mismatch")
    if hashlib.sha256(authorization).digest() != manifest[228:260]:
        raise ValueError("authorization digest mismatch")
    # Both the inner payload and the manifest MAC bind the context. Cross-check
    # the identities copied from the grant before accepting the resulting key.
    if (authorization[13:16] != manifest[12:15] or authorization[32:44] != manifest[28:40]
            or authorization[88:136] != manifest[52:100]
            or authorization[public_end:public_end + 128] != manifest[100:228]
            or authorization[-96:-64] != manifest[276:308]
            or authorization[72:80] != manifest[260:268] or authorization[80:88] != manifest[260:268]
            or not 1 <= manifest[15] <= 4 or not authorization[16] & (1 << (manifest[15] - 1))):
        raise ValueError("recording or authorization context mismatch")
    if profile != "hpke-x25519" and not (authorization[30] & 0x10):
        raise ValueError("recipient profile requires ordinary external authorization")
    context = hashlib.sha256(DOMAIN + b"upload-context/v1" + authorization).digest()
    key = open_file_key(profile, private_key, manifest[404:-32], storage_identity(manifest), context)
    if not hmac.compare_digest(manifest_tag(key, manifest[:-32]), manifest[-32:]):
        raise ValueError("manifest tag mismatch")
    return key
