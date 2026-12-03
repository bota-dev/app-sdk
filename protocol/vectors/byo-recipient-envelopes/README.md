# Ordinary BYO recording-key envelopes

The customer chooses a recipient key for a recording and retains its private key. The signed authorization binds that public key and its profile. The device wraps the 32-byte recording key for the recipient. A customer can check the authorization and manifest and open the envelope using the sample in `documents.py`. This directory defines and tests the ordinary batch wire extension. Enabling a project requires matching platform, SDK and firmware support.

| Profile | KEM / KDF / AEAD (hex) | Key format | Public key bytes | Envelope bytes | BOTAAUT2 / BOTAMNF2 bytes |
| --- | --- | --- | ---: | ---: | ---: |
| hpke-x25519 | 0020 / 0001 / 0003 | 1, raw X25519 | 32 | 144 | 408 / 580 |
| hpke-p256 | 0010 / 0001 / 0003 | 2, uncompressed SEC1 | 65 | 177 | 441 / 613 |
| hpke-p384 | 0011 / 0002 / 0003 | 2, uncompressed SEC1 | 97 | 209 | 473 / 645 |
| rsa-oaep-256 | 0000 / 0000 / 0000 | 3, DER SubjectPublicKeyInfo | 294 | 256 | 670 / 692 |

For HPKE use RFC 9180 Base mode with the listed suites. The EC curves are secp256r1 and secp384r1. SEC1 points have prefix 04 and fixed-width big-endian coordinates. RSA accepts a 2048-bit modulus, exponent 65537 and canonical rsaEncryption SPKI with NULL parameters. Use RSAES-OAEP with SHA-256, MGF1 with SHA-256, and the empty label. An RSA envelope contains the single ciphertext. The zero tuple has meaning only with key format 3. Reject other tuples and lengths. P-521 and JOSE signature identifiers are outside this contract.

## Project selection and device admission

The customer selects the envelope profile for a Project storage configuration revision. The upload hook supplies only the corresponding public key. A recording retains its original storage revision, including the selected profile, across grant renewal. Bota checks the key representation before it signs the authorization.

The 24-byte batch capability document reserves flag `0x0800` for the three additional ordinary recipient suites. Advertise it with generic-target flag `0x0400` only when the device implements the suites end to end. The maximum signed-blob and manifest sizes at offsets 8 and 10 must also fit the selected profile. Refuse an unsupported profile before requesting its upload URL. A relay must carry the device capabilities and the exact signed documents intact.

## Wire layout

Both documents retain version 2, with actual little-endian total length at offset 10. In BOTAAUT2, KEM/KDF/AEAD are at offsets 20/22/24 and recipient key format is at 28. The customer public key starts at 152. Its end determines the positions of the following five existing 32-byte digest fields. The last 64 bytes are Bota's existing P-256 low-S signature over every preceding byte. New profiles require an ordinary external-target grant. The recipient key is Base64url without padding in the existing customer grant field `data.public_key`.

In BOTAMNF2, the corresponding fields are at 18/20/22 and 26. Bytes 0 through 403 retain their field layout. The envelope starts at 404. The final 32 bytes are the existing HMAC-SHA256 over the manifest authentication domain and the entire preceding manifest. Keep the recording UUID and generation as the HKDF salt. Include the full signed authorization in the upload context digest and in the authorization hash. The envelope plaintext is exactly `file_key || storage_identity_digest || upload_context_digest`.

For HPKE, use `enc || ciphertext_with_tag`. The info is ASCII `bota/enc-v2/hpke-key-export/v1`, LE16(2) and LE16(recipient key format). The associated data is `upload_context_digest || storage_identity_digest`. For every profile, verify the recovered context and manifest tag before using the key. See [RFC 9180](https://www.rfc-editor.org/rfc/rfc9180#section-7) and [RFC 8017](https://www.rfc-editor.org/rfc/rfc8017#section-7.1).

## Local verification

In a disposable Python environment, install `pyhpke==0.6.4` and `cryptography==46.0.7`. From this directory run `python -m unittest -v`. The tests generate transient recipient keys, exercise complete signed authorizations and authenticated manifests, then decrypt the repository's BOTAENC2 storage fixture and verify the plaintext digest. They also check the existing X25519 fixture byte for byte at the consumer and reject wrong keys, inconsistent documents, altered bytes and unsupported profiles. The example requires the caller to obtain Bota's signing public key through a trusted channel and check its expected recording, scope, validity time and policy.

To pass the same freshly signed grants and authenticated manifests through the SDK relay, first run `cargo build -p bota-device-sdk-js --bin js-trace` from the repository root. Then run `BOTA_TEST_RECIPIENT_RELAY=1 python -m unittest -v` here. This checks the relay's extraction of the ciphertext digest after each variable key and its admission of the exact document pair before recipient decryption. Device transport and live customer storage still need their own tests.
