"""Reference implementation of the Bota BYO recording-key envelope payload."""
import hmac
from dataclasses import dataclass

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa, x25519
from pyhpke import AEADId, CipherSuite, KDFId, KEMId, KEMKey, PyHPKEError


@dataclass(frozen=True)
class CurveProfile:
    curve: type
    kem: KEMId
    kdf: KDFId
    enc_bytes: int


CURVES = {
    "hpke-x25519": CurveProfile(x25519.X25519PublicKey, KEMId.DHKEM_X25519_HKDF_SHA256, KDFId.HKDF_SHA256, 32),
    "hpke-p256": CurveProfile(ec.SECP256R1, KEMId.DHKEM_P256_HKDF_SHA256, KDFId.HKDF_SHA256, 65),
    "hpke-p384": CurveProfile(ec.SECP384R1, KEMId.DHKEM_P384_HKDF_SHA384, KDFId.HKDF_SHA384, 97),
}
RSA_PROFILE = "rsa-oaep-256"
def _hpke_info(profile):
    recipient_format = 1 if profile == "hpke-x25519" else 2
    return b"bota/enc-v2/hpke-key-export/v1" + bytes((2, 0, recipient_format, 0))


PAYLOAD_BYTES = 96
TAG_BYTES = 16


def _context(storage_identity, upload_context):
    if len(storage_identity) != 32 or len(upload_context) != 32:
        raise ValueError("both trusted context digests must be 32 bytes")
    return upload_context + storage_identity


def _oaep():
    return padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None)


def public_key_bytes(profile, public_key):
    """Serialize only keys usable for the selected recipient profile."""
    if profile == RSA_PROFILE:
        if not isinstance(public_key, rsa.RSAPublicKey) or public_key.key_size != 2048 or public_key.public_numbers().e != 65537:
            raise ValueError("expected RSA-2048 with exponent 65537")
        return public_key.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    curve = CURVES.get(profile)
    if curve is None:
        raise ValueError("unsupported recipient profile")
    if profile == "hpke-x25519":
        if not isinstance(public_key, x25519.X25519PublicKey):
            raise ValueError("expected X25519 public key")
        return public_key.public_bytes_raw()
    if not isinstance(public_key, ec.EllipticCurvePublicKey) or not isinstance(public_key.curve, curve.curve):
        raise ValueError("recipient key does not match the configured curve")
    return public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def parse_public_key(profile, encoded):
    if profile == RSA_PROFILE:
        if len(encoded) != 294:
            raise ValueError("invalid RSA-2048 SPKI length")
        public_key = serialization.load_der_public_key(encoded)
    elif profile == "hpke-x25519":
        public_key = x25519.X25519PublicKey.from_public_bytes(encoded)
    elif profile in CURVES:
        curve = CURVES[profile]
        if len(encoded) != curve.enc_bytes or encoded[:1] != b"\x04":
            raise ValueError("expected an uncompressed SEC1 point")
        public_key = ec.EllipticCurvePublicKey.from_encoded_point(curve.curve(), encoded)
    else:
        raise ValueError("unsupported recipient profile")
    if public_key_bytes(profile, public_key) != encoded:
        raise ValueError("non-canonical recipient public key")
    return public_key


def seal_file_key(profile, encoded_public_key, file_key, storage_identity, upload_context):
    aad = _context(storage_identity, upload_context)
    if len(file_key) != 32:
        raise ValueError("file key must be 32 bytes")
    plaintext = file_key + storage_identity + upload_context
    key = parse_public_key(profile, encoded_public_key)
    if profile == RSA_PROFILE:
        return key.encrypt(plaintext, _oaep())
    config = CURVES[profile]
    suite = CipherSuite.new(config.kem, config.kdf, AEADId.CHACHA20_POLY1305)
    enc, sender = suite.create_sender_context(KEMKey.from_pyca_cryptography_key(key), _hpke_info(profile))
    return enc + sender.seal(plaintext, aad)


def open_file_key(profile, private_key, envelope, storage_identity, upload_context):
    """The profile and expected digests must come from the verified recording context."""
    aad = _context(storage_identity, upload_context)
    public_key_bytes(profile, private_key.public_key())
    try:
        if profile == RSA_PROFILE:
            if len(envelope) != 256:
                raise ValueError("invalid envelope length")
            plaintext = private_key.decrypt(envelope, _oaep())
        else:
            config = CURVES[profile]
            if len(envelope) != config.enc_bytes + PAYLOAD_BYTES + TAG_BYTES:
                raise ValueError("invalid envelope length")
            suite = CipherSuite.new(config.kem, config.kdf, AEADId.CHACHA20_POLY1305)
            receiver = suite.create_recipient_context(envelope[:config.enc_bytes],
                KEMKey.from_pyca_cryptography_key(private_key), _hpke_info(profile))
            plaintext = receiver.open(envelope[config.enc_bytes:], aad)
        if len(plaintext) != PAYLOAD_BYTES or not hmac.compare_digest(plaintext[32:], storage_identity + upload_context):
            raise ValueError("wrong recording context")
    except (ValueError, PyHPKEError) as exc:
        raise ValueError("invalid recipient envelope") from exc
    return plaintext[:32]
