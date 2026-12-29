# Secure personal WiFi provisioning v2 and v3

Contract: `wifi-config-v2-2026-11-02`. This is a coordinated source change;
package publication, firmware image qualification and phone/radio acceptance
are separate release gates. Legacy plaintext credential encoding is disabled
on all shared-core adapters. The React Native JavaScript runtime implements
this profile. The [native and Flutter source examples](../docs/secure-wifi.md)
use the same set and disconnect protocol. Published beta.28 native adapters
and the legacy string-grant APIs reject before credential writes.

## Token-delivery-independent binding (v3)

Contract `wifi-config-v3-2026-11-04` removes the requirement to retain an encrypted device-token
installation envelope. Token binding/refresh still selects its own delivery
format. WiFi authorization never reads that compatibility switch.

The SDK reads the capability before requesting authority. Exact capability
`b2 03 07 00 1d 02 7e 00` selects `protocol_version: 3` and response
`format: bota-wifi-config-v3`. V2 capability selects version 2; omitted API
version retains v2 for existing clients. A capability/response/envelope version
mismatch fails before credential writes. Never retry a v3 refusal through v2.
The updated reference firmware advertises v3 only; old SDKs fail capability
validation and require an SDK/App update.

V3 retains the v2 algorithms, identity fields, actions, expiry, nonce and
credential/result framing. Its envelope is 541 bytes: magic `BOTAWFP3`, HPKE
info `bota-wifi-config-v3`, payload 344 bytes, and the existing header/signature/tag
sizes. Payload offsets 0..79 are unchanged. Offsets 80..111 contain the active
credential commitment; the four identity fields start at offset 112 and remaining
padding is zero. The commitment is SHA256 of ASCII
`bota/enc-v2/credential/v1`, one NUL byte, the token byte length as u16LE and
the installed token bytes. It is encrypted to the pinned PK_D;
it is never returned as a public response field or logged. The credential/result
HKDF domains, AAD and `b2` framing remain v2; the envelope transcript hash binds
them to the exact v3 grant, preventing cross-version substitution.

The backend locks current EndUser/device, checks binding/reset/enrollment, then
locks the one active, unrevoked, unexpired device credential for that exact
project/device/EndUser. Ambiguous, missing or legacy-null commitment refuses
issuance. WiFi issuance uses no submitted key as enrollment and makes no registry
changes. The separate [bind-time TOFU policy](device-token-v1.md#cryptography-and-byte-layout)
may establish a missing pin before WiFi use; manufacturing enrollment is optional.
Firmware verifies signature, recipient key and environment, requires paired
state, compares the signed serial and commitment with protected installed
credentials, and retains connection/credential-epoch, nonce and expiry fences.
The signature binds the full identity and current binding generation to this
credential. No token envelope, second persistent identity store or token
rotation is needed for each WiFi operation. Both token delivery formats qualify.
Credentials predating stored commitments require normal credential renewal or
reconfiguration; unsupported firmware still requires an update.

API failures distinguish `device_identity_not_enrolled`, `device_identity_revoked`,
`device_identity_mismatch` and `device_binding_proof_unavailable`. A successful
legacy bind without an explicit key is not evidence of a pin. Deployment, bind-time
pinning (or existing administrator enrollment),
SDK publication/adoption and physical firmware acceptance remain separate gates.
The v2 layout below is retained for existing callers; its device-side signed
installation-envelope prerequisite applies only to v2.

## Authority and capability

Use the existing WiFi service (`B07A0006`), grant characteristic (`0001`),
credential characteristic (`0002`) and status characteristic (`0003`). Handles
do not change. Read grant capability before writing:
`b2 02 07 00 fd 01 7e 00` means version 2, set/disconnect/protected-storage
flags, 509-byte envelope and 126-byte maximum credential frame. Missing or
different capability fails closed. Grant and credential writes require BLE
encryption with a 16-byte negotiated key. Just Works pairing is not identity
authentication; the signed device-targeted envelope provides that authority.

Read the 16-byte `AUTH_NONCE` and request a grant through the trusted backend
proxy. The backend locks the current EndUser and device, checks project,
binding generation, reset state and enrolled device public key. Partner
requests require a secret/restricted key with `devices:write` and explicit
`end_user_id`. Dashboard requests additionally require organization membership
and `config.manage`. Request fields are `action` (`set`, `disconnect`, or a negotiated
[saved profile action](#saved-profile-management-proposal-v1)),
`auth_nonce` (32 lowercase hex digits) and positive `binding_generation`.
SSID, password, profile references and snapshots never enter this API.

The no-store response is `format: bota-wifi-config-v2`, `envelope_base64`,
`key_base64` (random 32-byte operation key), decimal-u64 `request_id`, echoed
`auth_nonce`, `action`, `serial_number`, `binding_generation`, and UTC ISO
`expires_at`. The key is delivered to the App through authenticated HTTPS and
to the device through signed HPKE. Never log, persist, cache or reuse it.
The response bypasses generic idempotency caches. Every retry gets fresh
authority. The SDK checks serial, nonce, action, format and expiry; connection
generation, workspace scope and cancellation remain fenced throughout BLE work.

## Signed HPKE envelope

Envelope size is 509: header 52, uncompressed ephemeral P-256 public key 65,
encrypted payload 312 plus signature 64, and authentication tag 16. The suite
is DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, ChaCha20-Poly1305. HPKE info is
`bota-wifi-config-v2`; the full header is AAD. The backend signature is low-S
ECDSA P-256/SHA256 over header concatenated with the payload. Firmware pins
the backend signer and validates the installed device identity.

| Header offset | Field |
| --- | --- |
| 0 | ASCII `BOTAWFP2` (8 bytes) |
| 8 | Big-endian u16 suite IDs `0010 0001 0003` |
| 14 | Environment: 0 dev, 1 production, 2 gamma |
| 15 | Action byte. 1 set/replace, 2 disconnect, 3 forget, 4 list_saved. The last two require the extension. |
| 16 | First 4 bytes of SHA256(raw 64-byte signer public key) |
| 20 | SHA256(raw 64-byte enrolled device public key) |

| Payload offset | Field |
| --- | --- |
| 0 | Binding generation u64BE |
| 8 | Issued-at Unix seconds u64BE |
| 16 | Expiry u64BE, exactly issued-at + 60 |
| 24 | Nonzero request ID u64LE |
| 32 | AUTH_NONCE, 16 bytes |
| 48 | Nonzero operation key, 32 bytes |
| 80 | Four u16BE-length-prefixed UTF-8 values: serial (max 32), device ID, project ID, EndUser ID (each max 64) |
| after identity | Zero padding to 312 bytes |

The device compares the complete identity and generation with its retained,
verified signed device-token envelope. Legacy installations without that
envelope need encrypted credential reprovisioning/rebinding. A serial number,
BLE name, old unsigned token or proximity is insufficient. The shared nonce
read rotates after 30 seconds; installation atomically consumes a nonce younger
than 30 seconds. The operation expires at nonce creation + 60 seconds, also
checking signed UTC expiry when the device has a clock. Connection, credential
epoch change, reset, failed authentication and one completed operation retire
authority. Crypto, persistent reads/writes and radio work run on `app_core`,
outside ATT callbacks.

The envelope is split into grant writes:
`b2 00 || offset:u16LE || total:u16LE(509) || ciphertext fragment`.
Offsets must be sequential from zero, fragments nonempty, assembly under
10 seconds and within one connection. A write response only acknowledges
bounded enqueueing, not grant validation or configuration success.

## Credential and result frames

Compute HKDF-SHA256 with operation key as IKM and SHA256(envelope) as salt.
Expand independently to 44 bytes with info `bota/wifi-config/v2/app` and
`bota/wifi-config/v2/device`. Each output is a 32-byte ChaCha20-Poly1305 key
followed by its 12-byte nonce; each direction is used exactly once.

Header (12 bytes): `b2 || kind:u8 || action:u8 || 00 || request_id:u64LE`.
Kind 1 is credentials; kind 2 is the result. AAD is ASCII
`bota/wifi-config/v2` concatenated with the header. Wire form is header,
ciphertext, 16-byte tag. It has no plaintext SSID/password.

Credential plaintext: `ssid_length:u8 || password_length:u8 || ssid || password`.
Lengths are UTF-8 byte lengths, maximum 32/64, no NUL. Set requires a nonempty
SSID; disconnect requires both lengths zero. Frames are 30..126 bytes and must
fit one ATT write. For v2 and v3, use the smaller of the negotiated MTU minus 3
and the 512-byte GATT attribute limit. Each grant fragment includes its six-byte
header within that limit. Among writes, only the grant is fragmented. Insufficient
MTU fails before any write. Plaintext legacy packets and the old single-byte
disconnect command are rejected.

Subscribe before grant writes. A set or disconnect result is exactly 29 bytes, with one encrypted
[configuration status byte](../FIRMWARE_PROTOCOL.md#provisioning-wifi-and-device-settings).
Both v2 and v3 use 0 for success, 1 for an invalid grant or other connection
failure, 2 for expiry, 3 for decryption failure, 4 for storage failure and 5
for an incorrect WiFi password (`auth_failed`). This applies to supplied
credentials and saved profiles whose password has changed. Older firmware
may return 1 in either case. Only an authenticated 5 identifies a bad password.

A failed integrity check, ATT error or timeout does not identify a password
problem. The secure decoder rejects unsupported status bytes and consumes
each session once. Send a single result per request. Ordinary WiFi status packets
(including SSID-bearing status) are not configuration receipts. A result from
another request/action, a reflected credential or a duplicate fails validation.

When supplying new credentials, set success means encrypted A/B journal commit
and readback verification, then radio connection scheduling. DHCP/association
success is reported separately.
Disconnect stops the connection and preserves encrypted profiles.
Only the separately negotiated forget operation removes a profile. Firmware enables protected personal storage
independently of enterprise managed WiFi. It disables vendor plaintext saves,
raw PMK caching and credential logs. Legacy profile migration deletes a source
only after encrypted commit; failure prevents using that source. Factory reset
clears protected journals and legacy PMK. Physical flash remanence and hardware
reboot/factory-reset behavior still require target qualification.

### Reconnect using a device-saved profile

Firmware advertising scan flag `0x04` accepts the credential plaintext
`ssid_length:u8 || FF || exact_ssid_utf8` under a fresh v2/v3 `set` grant.
The second byte selects a stored profile. The frame ends after the SSID and
contains zero password bytes.
Password lengths `00..40` (hex) keep their existing meaning, including `00`
for explicitly configuring an open network. Older parsers reject `FF`.

Authenticate the frame and validate its length. The SSID must be 1..32 UTF-8
bytes without NUL. Resolve the exact SSID against the device's currently
eligible profiles and use the saved security mode and credentials. If the SSID
matches no eligible profile or matches several, return the authenticated storage
error (4) before scheduling a connection.
Preserve the credential store on both success and failure. Never try an open
connection as a fallback. If the access point rejects the saved password,
return `0x05` and let the user provide replacement credentials under a fresh
grant. A successful request still requires a separate connected status for
the selected SSID before the App can confirm the switch. The device never
returns a password to the SDK. The backend receives the existing grant request.

## Saved profile management (proposal v1)

Pending target firmware review. Reuse the v2/v3 grant and AEAD rules above.
Preserve the exact eight-byte provisioning capabilities on `0006/0001`.
On the encrypted link subscribe to `0006/0004` and serialize the probe with
scans. Write `02 01` and look for `04 01 flags` on the same characteristic.
Bit 0 allows listing and bit 1 allows forgetting a listed profile. A full
response is `04 01 03`. Absence, unknown versions or missing bit 0 disable
management. A scan's saved flag conveys no deletion permission. Probe again
on each new connection. The probe never returns profile data.

Use a fresh nonce and grant for each list, forget and refresh. Subscribe to
`0006/0003` before grant writes. Send each encrypted kind-1 request on
`0006/0002` in one write. Match the kind-2 reply to the request ID and signed
action. The limit per GATT value is `min(ATT_MTU - 3, 512)` bytes. The
following layouts show plaintext before authenticated encryption. Integers
are one byte unless explicitly sized.

| Action | Request | Successful result |
| --- | --- | --- |
| `04 list_saved` | `01 00` | `00 01 snapshot_id:u64LE count entry[count]` |
| `03 forget` | `01 snapshot_id:u64LE ref ssid_len ssid` | `00` |

A list includes hidden and out-of-range personal profiles for this binding.
A snapshot is nonzero, unique within a connection, and bound to that link,
binding generation and profile revision. A new list, profile change, reboot,
rebind or disconnect invalidates it. The SDK represents the ID as a decimal
string. Count is 0..64. Return storage error on overflow without truncation.

Each entry is `ref source flags ssid_len ssid`. References are unique and
nonzero within the snapshot. Source 1 is personal. Return source 2 (managed)
only if policy allows read-only display. Bit 0 identifies the single profile
in use, if any. Bit 1 permits forgetting a personal profile. Clear all other
bits. Preserve the exact 1..32 UTF-8 bytes of each SSID, including spaces.
Reject NUL. Keep duplicate names distinct. Never return credentials or hashes.

A list request is 30 bytes on the wire. Seal the **entire** list result once
(39..2343 bytes including header and tag). Send it directly if it fits.
Otherwise split that sealed frame into notifications of the following form.

```text
B2 03 04 00 | request_id:u64LE | offset:u16LE | total:u16LE | chunk
```

Each nonempty chunk starts at the next byte offset from zero. Include the
16-byte fragment header in the GATT limit. Check request, total and bounds
before buffering. Authenticate and parse only the complete result. Drop the
whole response on gaps, duplicate fragments, timeout or validation failure.
Never show a failed read as an empty list.

Validate the forget frame size (39 + SSID byte length) before requesting
authority. A 32-byte name requires ATT MTU 74. Require explicit confirmation,
including disconnection for the active profile. Under the storage lock verify
snapshot, ref, exact SSID, revision, current selection and permissions again.
Reject changed selections, protected entries, wildcards and bulk requests.
Refuse busy targets before changing storage. Block new reconnects, atomically
commit and read back the protected deletion, then clear that profile's cached
credentials and queued reconnects. Schedule disconnection only for the actual
active target. Preserve other connections and managed profiles.

The forget result and all management failures carry one encrypted status byte
(29 bytes on the wire). Retain errors 1..4. Reserve 5 for joins. Management
adds 6 `stale_profile`, 7 `not_allowed` and 8 `busy`. Success requires a
durable deletion and acceptance of any necessary disconnect request. Observe
actual connection state separately. After a lost receipt, re-list with a new
grant and require another selection and confirmation before any further delete.

The [synthetic v2/v3 cases](wifi-saved.vector.json) include a signer public
key and reference a test recipient for each version. They list connected Home
and offline Office, forget only Office, then return Home on a fresh snapshot.
Use the fixture clock and test keys only in isolated tests.

## Verification and rollout

`wifi-config-v2.vector.json` is generated using real backend HPKE/ECDSA and
Node AEAD. Shared Rust, committed generated JavaScript and firmware mbedTLS
consume the same bytes. Tests cover tamper, replay, identity, expiry, legacy
refusal, storage faults, protected-store reboot and PMK cleanup. Host results
do not establish vendor stack key-size enforcement, physical storage or phone
pairing behavior.

The [static-analysis review](../docs/security/2026-11-03-secure-wifi-sast.md)
records key-provenance regression evidence and the scoped scanner dispositions.

Publish compatible SDK, backend and firmware together, then update the App's
registry lock and build a new App. The App feature-detects
`DeviceManager.configureSecureWiFi`; its old pinned SDK fails safely until
upgraded. Test both Android and iOS, old/new peers, idle nonce renewal,
disconnect/reconnect, MTU limits, GATT cache refresh, packet capture, power loss
and factory reset before calling this released or hardware-qualified.
