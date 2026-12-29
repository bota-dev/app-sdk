# Signed factory reset over Bluetooth

This is the proposed companion firmware contract for the React Native JS
runtime. Hardware acceptance is outstanding. A phone with internet access
can carry the operation while the device has no Wi-Fi or cellular service.
Lifecycle enrollment by itself never advertises support for this extension.

## Discovery and transport

Require an authenticated, encrypted link, the verified serial, ATT MTU at
least 67 and a signed blob capacity of at least 4096. Add optional Read to
`CHAR_TRANSFER_SIGNED_BLOB_V2` (B07A0004-0007-1000-8000-00805F9B34FB).
Keep its existing write and notification formats. Read returns exactly 56
bytes. Return no capability on older firmware. On missing, malformed or
unsupported data, stop. Never infer authorization from a GATT read.

| Offset | Bytes | Value |
| --- | --- | --- |
| 0 | 4 | ASCII BRS1 |
| 4 | 1 | 0 ready, 1 running, 2 wiped |
| 5 | 1 | zero |
| 6 | 2 | local recordings deleted, unsigned little endian |
| 8 | 16 | first 16 bytes of SHA-256 of the ASCII command ID |
| 24 | 32 | HMAC-SHA256 of bytes 0 through 23, keyed by the original ASCII completion token |

Zero bytes 6 through 55 for ready and running. Only wiped carries proof.
The SDK reads these bytes as opaque hex. The server verifies them for the
exact command. Use the existing AUTH_NONCE transaction and SIGNED_BLOB_V2
kind 09 for both replies. A matched transfer RESULT only ends the transfer.

## Execution

1. On ready, the phone requests the existing cloud reset using the original
   command ID, binding generation, signed-in owner and current 16-byte nonce.
   Decode the returned standard Base64 blob. HPKE base mode uses P-256,
   HKDF-SHA256, ChaCha20-Poly1305 and empty info and AAD. The first 65 bytes
   are the uncompressed encapsulated key. Open the rest with the device key.
2. The plaintext is ASCII BOTARST1, nonce, a length-prefixed lifecycle JWS,
   a length-prefixed completion token and a 64-byte signature. Both lengths
   are unsigned 16-bit big endian. Fields contain 1 to 3072 and 1 to 768
   ASCII bytes respectively. Reject extra bytes. Verify the raw low-S
   P-256 SHA-256 signature over every preceding plaintext byte against the
   trusted grant key. Consume the matching one-time nonce. Other kind 09
   payloads must never dispatch a reset.
3. Verify the existing ES256 `bota-lifecycle-action-v1` JWS exactly as on
   direct delivery. Require factory_reset, environment, device ID, device
   public key hash, current credential commitment, binding generation,
   command ID, trusted time and validity (300 seconds). Verify the embedded
   completion token digest. If secure time is unavailable, fail closed.
   Never accept a completion token as an execution grant.
4. Reject busy firmware before starting. Serialize with direct delivery.
   Journal the admitted operation, completion credential and phase durably
   before any destructive step. A renewal, a competing heartbeat or a reboot
   must recover that same operation. Acknowledge duplicates without wiping
   again. Preserve replay protection across wipe and rebind.

## Completion and qualification

Persist the exact proof only after the wipe completes. While it is outstanding
keep a restricted BLE recovery service with link security, stable identity,
nonce, capacity and receipt transport across restart. Erase user content and
normal credentials. Block new destructive work, provisioning and general
control through the recovery service. The phone can forward the proof after
restart without a new execution offer. The backend returns exactly 40 bytes,
ASCII BOTAROK1 followed by HMAC-SHA256 of BOTAROK1 concatenated with all 56
proof bytes under the same completion token. This message can only retire
the matching receipt. Compare in constant time before dropping the proof,
credential and temporary bond. Keep the receipt on timeout or invalid MAC.
An authenticated direct completion for the same command can finish recovery
as usual. Neither a disconnect nor a BLE RESULT proves an erase.

For interoperability, use command ID cmd_one, a synthetic MAC key of 32
ASCII A bytes and seven deleted recordings. These are test bytes only.

- Proof hex `42525331020007006614f1df7f7c66b7250f85a774533010c2784d802b399e6d5f2150d4414309dccdaddf6010983a312244dbc1e36bbb8d`
- Release hex `424f5441524f4b31e534e83e774de75a422301ff66a1aa6164d3fb1bfa0c1a87d8571e7cfe67260b`

Before shipping, test both phone platforms with device networking disabled,
including power cuts at admission, during wipe, after proof and after server
commit. Race a direct heartbeat. Try a changed nonce, signature, clock,
device, generation, commitment, command ID, receipt count and MAC. Confirm
one wipe, one matching cloud completion, no cross-binding cleanup, no second
wipe after reboot and successful fresh pairing. Repeat with a legacy device
and with an enrolled device lacking the new read.
