import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import unittest

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, rsa, utils, x25519
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305

from documents import DOMAIN, P256_ORDER, SUITES, manifest_tag, open_manifest_file_key, storage_identity
from recipient_envelope import CURVES, RSA_PROFILE, open_file_key, public_key_bytes, seal_file_key


def key_for(profile):
    if profile == RSA_PROFILE:
        # RSA-2048 OAEP-SHA256 is the specified customer recipient profile; its 670/692-byte envelope layout is fixed by FIRMWARE_PROTOCOL.md, so this test key cannot be larger.
        # nosemgrep: python.cryptography.security.insufficient-rsa-key-size.insufficient-rsa-key-size
        return rsa.generate_private_key(public_exponent=65537, key_size=2048)
    if profile == "hpke-x25519":
        return x25519.X25519PrivateKey.generate()
    return ec.generate_private_key(CURVES[profile].curve())


class RecipientEnvelopeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        vectors = json.loads((Path(__file__).resolve().parents[1] / "encrypted-upload-v2.json").read_text())
        cases = {case["name"]: case for case in vectors["cases"]}
        manifest = cases["manifest-hpke"]
        normalized = manifest["expected"]["normalized"]
        cls.file_key = bytes.fromhex(vectors["keys"]["dataKeyHex"])
        cls.storage = bytes.fromhex(normalized["storageIdentityDigestHex"])
        cls.context = bytes.fromhex(normalized["uploadContextDigestHex"])
        cls.old_key = bytes.fromhex(vectors["keys"]["hpkeRecipientPrivateKeyHex"])
        cls.signer = ec.derive_private_key(int(vectors["keys"]["backendP256SigningKeyHex"], 16), ec.SECP256R1())
        cls.authorization = bytes.fromhex(cases["authorization-production"]["inputHex"])
        cls.old_manifest = bytes.fromhex(manifest["inputHex"])
        cls.audio = bytes.fromhex(cases["storage-partial-block"]["inputHex"])
        cls.expected_hash = normalized["plaintextSha256Hex"]
        cls.profiles = (*CURVES, RSA_PROFILE)

    def check_relay(self, grant, manifest):
        """Exercise the shipping Rust bridge using the same signed pair the recipient opens."""
        trace = Path(__file__).resolve().parents[3] / "target" / "debug" / "js-trace"
        requests = [
            ("decodeUploadAuthorizationIdentity", {"bytes": list(grant)}),
            ("validateEncryptedUploadV2Manifest", {"authorization": list(grant), "manifest": list(manifest)}),
        ]
        lines = [json.dumps({"version": 1, "action": "codec", "codec": name, "input": value})
                 for name, value in requests]
        result = subprocess.run([trace], input="\n".join(lines) + "\n", text=True,
                                capture_output=True, check=True, timeout=30)
        identity, pair = map(json.loads, result.stdout.splitlines())
        self.assertTrue(identity["ok"])
        self.assertEqual(bytes(identity["result"]["ciphertextSha256"]), manifest[276:308])
        self.assertTrue(pair["ok"] and pair["result"])

    def check_audio(self, file_key):
        # This canonical storage fixture has one complete frame at offset 128.
        audio = self.audio
        length = int.from_bytes(audio[128:130], "little")
        aad = (b"bota/enc-v2/block-aad/v1" + audio[8:10] + audio[28:44]
               + audio[44:48] + struct.pack("<IQI", 0, 0, length))
        plaintext = ChaCha20Poly1305(file_key).decrypt(audio[48:60], audio[132:132 + length + 16], aad)
        self.assertEqual(hashlib.sha256(plaintext).hexdigest(), self.expected_hash)

    def test_existing_x25519_manifest_still_opens(self):
        key = x25519.X25519PrivateKey.from_private_bytes(self.old_key)
        self.assertEqual(open_file_key("hpke-x25519", key, self.old_manifest[404:548],
                                     self.storage, self.context), self.file_key)

    def test_legacy_document_pair(self):
        key = x25519.X25519PrivateKey.from_private_bytes(self.old_key)
        opened = open_manifest_file_key("hpke-x25519", key, self.signer.public_key(),
                                       self.authorization, self.old_manifest)
        self.check_audio(opened)

    def test_authenticated_document_pairs(self):
        for profile, (suite, key_size, sealed_size) in SUITES.items():
            with self.subTest(profile=profile):
                key = key_for(profile)
                public = public_key_bytes(profile, key.public_key())
                self.assertEqual(len(public), key_size)
                auth = bytearray(self.authorization[:152] + public + self.authorization[184:-64])
                struct.pack_into("<H", auth, 10, len(auth) + 64)
                struct.pack_into("<5H", auth, 20, *suite[:3], 1, suite[3])
                auth[30] |= 0x10
                signature = self.signer.sign(bytes(auth), ec.ECDSA(hashes.SHA256()))
                r, s = utils.decode_dss_signature(signature)
                auth = bytes(auth) + r.to_bytes(32, "big") + min(s, P256_ORDER - s).to_bytes(32, "big")
                prefix = bytearray(self.old_manifest[:404])
                struct.pack_into("<H", prefix, 10, 436 + sealed_size)
                struct.pack_into("<5H", prefix, 18, *suite[:3], 1, suite[3])
                prefix[228:260] = hashlib.sha256(auth).digest()
                context = hashlib.sha256(DOMAIN + b"upload-context/v1" + auth).digest()
                unsigned = bytes(prefix) + seal_file_key(profile, public, self.file_key,
                                                         storage_identity(prefix), context)
                manifest = unsigned + manifest_tag(self.file_key, unsigned)
                def open_pair(grant, document):
                    return open_manifest_file_key(profile, key, self.signer.public_key(), grant, document)
                if os.environ.get("BOTA_TEST_RECIPIENT_RELAY") == "1":
                    self.check_relay(auth, manifest)
                self.check_audio(open_pair(auth, manifest))
                for offset in (10, 18, 26, 52, 228, 404, len(manifest) - 1):
                    changed = bytearray(manifest)
                    changed[offset] ^= 1
                    with self.assertRaises(ValueError):
                        open_pair(auth, bytes(changed))
                with self.assertRaises((InvalidSignature, ValueError)):
                    open_pair(auth[:152] + bytes([auth[152] ^ 1]) + auth[153:], manifest)
                with self.assertRaises(ValueError):
                    open_pair(auth, manifest + b"x")

    def test_all_profiles_recover_the_same_recording(self):
        for profile in self.profiles:
            with self.subTest(profile=profile):
                key = key_for(profile)
                public = public_key_bytes(profile, key.public_key())
                sealed = seal_file_key(profile, public, self.file_key, self.storage, self.context)
                self.assertEqual(len(sealed), 256 if profile == RSA_PROFILE else CURVES[profile].enc_bytes + 112)
                opened = open_file_key(profile, key, sealed, self.storage, self.context)
                self.assertEqual(opened, self.file_key)
                self.check_audio(opened)
                self.assertNotEqual(sealed, seal_file_key(profile, public, self.file_key, self.storage, self.context))

    def test_wrong_key_context_and_bad_envelopes_fail(self):
        for profile in self.profiles:
            with self.subTest(profile=profile):
                key = key_for(profile)
                wrong = key_for(profile)
                sealed = seal_file_key(profile, public_key_bytes(profile, key.public_key()),
                                       self.file_key, self.storage, self.context)
                for bad in [sealed[:-1], sealed + b"x", sealed[:-1] + bytes([sealed[-1] ^ 1])]:
                    with self.assertRaises(ValueError):
                        open_file_key(profile, key, bad, self.storage, self.context)
                for other, storage, context in [(wrong, self.storage, self.context),
                                                (key, bytes(32), self.context), (key, self.storage, bytes(32))]:
                    with self.assertRaises(ValueError):
                        open_file_key(profile, other, sealed, storage, context)

    def test_reject_signing_names_and_mismatched_keys(self):
        self.assertNotIn("hpke-p521", self.profiles)
        with self.assertRaises(ValueError):
            public_key_bytes("hpke-p521", ec.generate_private_key(ec.SECP521R1()).public_key())
        key = key_for("hpke-p256")
        for profile in ("ES256", "ES384", "ES512", "RS256", "hpke-p384", "hpke-p521", RSA_PROFILE):
            with self.subTest(profile=profile), self.assertRaises(ValueError):
                public_key_bytes(profile, key.public_key())
        public = public_key_bytes("hpke-p256", key.public_key())
        for bad in (public[:-1], public + b"x", b"\x04" + bytes(64)):
            with self.assertRaises(ValueError):
                seal_file_key("hpke-p256", bad, self.file_key, self.storage, self.context)

if __name__ == "__main__":
    unittest.main()
