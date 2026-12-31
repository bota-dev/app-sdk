# Firmware Protocol Reference — Bota App SDK

This is the all-English, App-facing firmware integration reference for Bota App
SDK (`@bota.dev/react-native-app-sdk`, `BotaAppSDK`, and `dev.bota:bota-app-sdk`).
New SDK development belongs in this repository. The retired
`bota-dev/react-native-sdk` repository is retained as migration history.

The React Native `/runtime` entry executes generated Rust-to-JS code over narrow
OS ports. The SDK may relay bounded ciphertext and signed documents internally
in JS; device/backend retain signature trust and decryption. This changes the
SDK execution location, not these wire formats or cleanup requirements. Native
facades use opaque registrations. See
[runtime source review](docs/parity/react-native-runtime.md).

This reference covers the App-facing GATT allocation, provisioning and settings,
status, recording control, legacy and encrypted recording transfer, customer BYO
storage, diagnostics, factory reset, BLE firmware upload, recording markers and
nearby find. It describes current SDK source contracts; it is not a manufacturing
specification or proof that every firmware build or SDK package enables them.

## BLE link security

The secure React Native runtime and the Swift and Kotlin SDKs, including
Flutter through its native adapters, require OS pairing and current link
encryption before initialization or sensitive GATT. This source contract
requires firmware implementation and joint acceptance before release; it does
not establish support in existing device images. Business binding and HPKE
credential envelopes keep their existing ordering and formats.

`SERVICE_BOTA_AUTH` (`B07A0005-0000-1000-8000-00805F9B34FB`) adds read-only
`CHAR_LINK_SECURITY` (`B07A0005-0005-1000-8000-00805F9B34FB`). Its exact 4-byte v1
value is `01 01 10 00`: version 1, flags bit 0 = current link encrypted (all other
bits zero), current encryption key size 16 bytes, reserved zero. Allocations,
layout and constants are owned by [the manifest](protocol/manifest/device-protocol.yaml).
The Rust validator rejects every other length, version, flag, key size or
reserved value. The probe contains no secrets and changes no business state.

Firmware must:

1. Enable SMP pairing and bonding, accept a central-initiated pairing request,
   negotiate a 16-byte key and persist the protocol stack's bond database across
   restart. Peripheral-initiated Security Request remains optional; App behavior
   does not depend on it. LTK handling stays in the phone/firmware Bluetooth stack.
2. Mark LINK_SECURITY as requiring an encrypted read with a 16-byte key in the
   ATT/GATT security permissions. Return the stack's appropriate insufficient
   authentication/encryption/key-size ATT error until satisfied, so iOS can
   trigger security. A plain-readable constant success value is forbidden.
3. Build the value from the actual request's connection handle and the stack's
   encryption-change/key-size state. Reset that state on disconnect and key
   failure; never infer it from a stored bond, business PAIRED or another link.
4. Independently enforce equivalent protection for sensitive authentication,
   credential, Wi-Fi, control, recording, streaming, log and OTA reads/writes,
   notification subscriptions/CCCD and outgoing notifications. App checks are not
   a substitute for server permissions. Public discovery and `180A/2A25` serial
   may remain accessible before admission.
5. Preserve existing ownership/grant/HPKE checks. Reset and one-sided bond loss
   need a documented, explicit recovery path; the App does not silently erase
   bonds or reset a device. Report stack capabilities and the actual pairing
   mode before release. Just Works does not supply MITM protection, and a
   16-byte key alone does not prove LE Secure Connections Only. To qualify
   protection against capture of first pairing, verify LE Secure Connections;
   Legacy Just Works cannot meet that passive-eavesdropping claim. This probe
   does not report pairing mode, so firmware configuration and capture evidence
   are separate release gates. See the
   [Bluetooth security properties](https://www.bluetooth.com/wp-content/uploads/Files/Specification/HTML/Core_v6.3/out/en/host/security-manager-specification.html).

Android waits for system bonding then reads the probe; iOS triggers security by
reading the protected probe. Every connection, including reconnect and post-OTA,
needs a fresh read. The App deadline is 60 seconds by default; cancellation joins
submitted work, and failure disconnects without a plaintext fallback. Scanning
and public identity verification occur before this gate. Time sync, provisioning
context, prepare → HPKE install → durable PAIRED → cloud confirm occur after it.
See [sequence diagrams and joint acceptance](docs/parity/ble-link-security.md).

## Contents

- [Protocol authority and notation](#protocol-authority-and-notation)
- [Online factory proof and certificate storage](#online-factory-proof-and-certificate-storage-unreleased)
- [GATT services](#gatt-services)
- [Provisioning, WiFi and device settings](#provisioning-wifi-and-device-settings)
- [Device status](#device-status)
- [Recording list and legacy transfer](#recording-list-and-legacy-transfer)
- [Encrypted upload v2](#encrypted-upload-v2)
  - [BLE resume replies and durable checkpoints](#ble-resume-replies-and-durable-checkpoints)
- [Ordinary direct WS encryption](#ordinary-direct-ws-encryption)
- [BYO customer storage](#byo-customer-storage)
- [Authenticated factory reset](#authenticated-factory-reset)
- [Device diagnostics](#device-diagnostics)
- [Firmware upload](#firmware-upload)
- [Recording control and status](#recording-control-and-status)
  - [Recording activity and pause](#recording-activity-and-pause-unreleased)
  - [Manual BLE Pause and Resume](#manual-ble-pause-and-resume)
  - [Signed cloud commands over BLE](#signed-cloud-commands-over-ble-command-grant-v1)
- [Recording markers](#recording-markers)
- [Nearby find (historical revision 1)](#nearby-find-over-ble-development-contract-october-16)
- [Nearby Find revision 2](#nearby-find-revision-2-unreleased-october-19)
- [Direct-cloud Find revision 2](#direct-cloud-use-of-find-revision-2-unreleased)
- [BLE advertising name](#ble-advertising-name)
- [Device credential envelope](#unreleased-device-credential-envelope)
- [Cloud-initiated enterprise WiFi](#cloud-initiated-enterprise-wifi-unreleased)

## Protocol Authority and Notation

The [protocol manifest](protocol/manifest/device-protocol.yaml) owns UUIDs,
constants, layouts and limits. [Rust codecs](core/device-sdk-core/src/protocol/)
and [workflows](core/device-sdk-core/src/workflow/) implement parsing, admission
and ordering. [Generated constants](core/device-sdk-core/src/generated/protocol.rs)
are checked with `cargo xtask protocol generate --check`; this Markdown reference
is maintained alongside them, not emitted by that command.

Offsets are zero-based and lengths are bytes. `u16LE`, `u32LE` and `u64LE` mean
unsigned little-endian integers; `BE` explicitly denotes big-endian. UUID[16]
means the exact UUID bytes, not a string or four-byte legacy file identifier.
Packet types are scoped to their characteristic and protocol version: the same
numeric opcode in another family does not have the same meaning. Respect the
actual ATT-value capacity; a requested MTU is not proof of negotiated capacity.

The retired React Native SDK reference supplied the topic checklist, not current
authority. In particular, its reset grant, release status and optional transfer
behavior must not override this repository's current implementation.

## Integration Documents

Read this entry point for behavior, BLE allocation and SDK/App boundaries, then:

- [Marker security and binary format](docs/firmware/recording-markers-security.md): context, marker bodies, encryption, signature domains, BATCH HTTP and durable recovery.
- [Protected direct STREAMING](docs/firmware/protected-streaming.md): device admission, key grant, audio/marker ACKs, all HTTP endpoints, retry/expiry and final proofs.
- [Interoperability fixtures](docs/firmware/vectors/README.md): downloadable test-only bytes, verification command and required rejection cases.
- [BYO integration](docs/parity/byo-storage.md) and [customer envelopes](docs/parity/byo-upload-encryption.md): storage ownership, recipient selection and recovery.
- [Upload recovery](docs/parity/upload-recovery.md): cloud completion, local durability and cleanup boundaries.

These appendices are part of this contract and keep transport delivery, durable
marker acceptance, final publication and local deletion as separate outcomes.

## Availability and Compatibility

Support is specific to the protocol, SDK execution path and target firmware.
The [beta.19 publication record](release/evidence/2.0.0-beta.19-publication.md)
records that release's artifacts; it does not qualify later source or every
physical device. Marker/status capability history is recorded in the
[marker review](docs/parity/recording-markers.md). Nearby find remains a separate
development contract below. Integrators need matching qualified firmware,
backend and SDK/App builds; service discovery alone must not enable a transfer.

Reference coverage does not publish a package, enable a firmware profile or
establish hardware qualification. Feature-specific unreleased protocol revisions
are identified below and require coordinated implementation and release.

Ordinary unmarked v2 messages remain unchanged. Protected STREAMING is disabled
by default and has no new BLE audio relay in this scope. A device can perform
protected direct capture with existing App start/stop controls when firmware and
backend admission permit it; that does not make old SDKs marked-BATCH capable.

## GATT Services

Custom service UUIDs are `B07Axxxx-0000-1000-8000-00805F9B34FB`.
Characteristic shorthand `xxxx/yyyy` expands to
`B07Axxxx-yyyy-1000-8000-00805F9B34FB`. The complete name/UUID mapping is in the
[manifest](protocol/manifest/device-protocol.yaml).

| Service | Allocation | App-facing use |
| --- | --- | --- |
| Device Information | Standard `180A` | Manufacturer `2A29`, model `2A24`, serial `2A25`, hardware `2A27`, firmware `2A26` |
| Battery | Standard `180F` / `2A19` | Battery level |
| AUDIO | `0001` | Data `0001`, codec `0002`, control `0003`; allocation alone does not enable a recording relay |
| CONTROL | `0002` | Device status `0001`, recording control `0002`, recording status `0003`, time sync `0004`, device command `0005`, optional recording capabilities `0006` |
| PROVISIONING | `0003` | Pairing state `0001`, plaintext Token `0002` (compatibility mode), API endpoint `0003`, WiFi config `0004`, result `0005`, settings `0006` |
| STORAGE | `0004` | Storage info `0001`, legacy list `0002`, legacy transfer `0003`, legacy control `0004`, legacy status `0005`; v2 allocation `0006` through `000C` below |
| AUTH | `0005` | Device public key `0001`, nonce `0002`, historical backend public key `0003`, device certificate `0004`, link security `0005`, unreleased challenge/signature/receipt `0006–0008` |
| WIFI_CONFIG | `0006` | Grant `0001`, credential `0002`, status `0003`, scan `0004` |
| DIAGNOSTICS | `0007` | Control `0001`, data `0002` |
| IDENTITY | `0008` | Manufacturing serial alias `0001` for Web Bluetooth, which blocks standard `2A25`; native clients retain standard identity reads |
| FIND | `0009` | Capabilities `0001`, control `0002`, status `0003`, grant `0004`; revision 2 appends Find challenge `0005`, binding challenge `0006`, confirmation `0007` and ACK `0008` |
| CREDENTIAL (unreleased) | `000A` | Encrypted token envelope `0001`, write with response; existing provisioning result is reused |

An advertised name is not authenticated device identity. Discover the required
characteristics and read the actual capability before choosing an upload path.
Subscribe before issuing commands that can reply immediately. Scope ownership
to the account, physical device and connection generation; late callbacks from
a retired connection cannot complete a replacement operation.

## Online factory proof and certificate storage (unreleased)

These optional AUTH characteristics require the current encrypted connection
and a 16-byte key. A qualified project selects the proof flow before binding.
Keep the existing device token envelope and the connection certificate separate.
The factory private key stays on the device.

1. Write two 18-byte frames with response to `0005/0006`. Each carries
   `purpose:u8 | index:u8 | data:16`. Indices 0 and 1 carry the 32-byte server
   challenge in order. Purpose 1 signs ASCII `BOTA-ONLINE-BIND-V1` followed
   by the challenge. Purpose 2 uses `BOTA-CERT-RECOVERY-V1` for a device
   with a live binding. Use ECDSA P-256 with SHA-256 and low-S normalization.
2. For each page 0 through 3 write `03 | page` to `0005/0006` with response
   and read `0005/0007`. Require `page:u8 | 04 | data:16` in order. The four
   pages form a 64-byte IEEE P1363 signature. The signature expires on
   disconnect or after 30 seconds. The server validates the proof against
   the registered FactoryCert and consumes the scoped challenge.
3. A first install follows token installation and binding confirmation.
   On reconnect verify the current device and its registered public key again.
   Probe `0005/0008` before receiving any credential bytes. Then write
   `0005/0004` with the existing ordered `index:u8 | count:u8 | data` frames
   and write responses. The payload is UTF-8 of the trimmed certificate,
   LF, trimmed private key and a final LF. Each trimmed field is at most
   2,046 bytes. Require 1–255 frames within 120 seconds. The existing
   React Native provisioning encoder uses up to `MTU - 7` data bytes per
   frame. At MTU 23 the combined limit is 4,080 bytes including both LFs.
   An oversized pair fails before the first credential write. MTU 24 or
   greater accommodates the full 4,094-byte pair.
4. Read the 18-byte storage receipt on `0005/0008`. Require version 1, status
   and the first 16 bytes of SHA-256 of the reassembled payload, including the
   final LF and excluding the fragment headers. Poll status 0 every 250 ms for
   up to 8 seconds. Status 1 requires a matching digest. Status 2, malformed
   replies, timeouts and lost links require a fresh recovery decision.
   Never retry through an older write path after a failed proof or receipt.

A receipt only confirms staging. The subsequent authenticated connection trial
and server confirmation govern cutover. Qualify firmware and both board models
before rollout. The [synthetic transport vectors](protocol/vectors/online-factory-proof-v1.json)
contain no live credentials.

## Provisioning, WiFi and Device Settings

Provisioning reads `AUTH_NONCE` and `PK_D` (the workflow requires a 64-byte
device public key), obtains authorized host material and subscribes to
`PROVISIONING_RESULT` before writes. In the unreleased SDK, first pairing
and pairing after a completed reset both omit the reserved `0003/0003`
selector. The host material retains the one-byte field for ABI compatibility.
Firmware selects its environment from the signed build profile. Integrators
must check that the backend and device environments match before binding.
Older clients may still write this field. Firmware should acknowledge and
ignore it without changing the environment.

**Encrypted delivery (unreleased candidate):** the existing bind request adds
`credential_delivery: "hpke_v1"`; its response carries `credential_envelope`
and omits `device_token`. The backend pins the explicit `PK_D` at first authorized
bind using TOFU, or checks an existing pin. This does not attest factory identity;
later key replacement is rejected. The App/SDK forwards the
opaque envelope to `000A/0001` without decrypting it. RN uses
`DeviceManager.provisionEnvelope` with canonical unpadded base64url; native,
Web and Flutter provisioning material carries bytes. For encrypted delivery, supply the envelope and leave the raw-token slot empty. See [device token envelope v1](protocol/device-token-v1.md)
for the complete crypto, payload, SDK and rollout contract.

Encrypted writes use `index:u8 || count:u8 || data`, zero-based, ordered,
with at most 64 fragments and 768 reassembled bytes. The unreleased SDK uses
up to `min(MTU - 7, 178)` data bytes per credential fragment (minimum MTU 23).
The two-byte header brings the maximum GATT value to 180 bytes. This limit
does not change link negotiation or recording transfers. Only the immediately
repeated identical fragment is idempotent;
index0 starts a new assembly. Disconnect clears partial state; a partial assembly
older than 30 seconds is cleared on the next write. Initial BLE installation
accepts purpose1; purpose2 belongs to a refresh consumer and cannot be relayed
through this initial-bind path. Firmware verifies/decrypts, persists and reads
back the token before reporting the existing result. The SDK requires both
the final write acknowledgement and a one-byte `00` provisioning success.
A three-byte factory-reset success on the same characteristic is ignored
during provisioning. Missing encrypted support or validation failure must
never trigger a fallback to `DEVICE_TOKEN`.

**Encrypted-only policy:** new binding and refresh return only
`credential_envelope`. The retired `DEVICE_TOKEN_ENCRYPTION_ENABLED` variable
cannot enable plaintext, including when false or absent. SDK material requires
an envelope and an empty raw-token slot; raw or mixed material is rejected before
credential writes. The legacy `0003/0002` handle is reserved, not a supported new
token installer. Firmware must reject plaintext installation without changing the
existing token. Completed historical bindings retain their valid installed token;
after decryption, firmware still uses the original token for HTTPS Bearer auth.

Encrypted delivery retains bind → provision → confirm/abort and existing result values;
no additional user action or application request round trip is introduced.
A write acknowledgement alone is not provisioning success.
Pairing states are 0 unpaired, 1 pairing, 2 paired and 3 error; provisioning
results are 0 success, 1 invalid token, 2 storage error, 3 chunk error and
4 already paired. See the [provisioning workflow](core/device-sdk-core/src/workflow/provisioning.rs).

Time sync on `0002/0004` is eight bytes: Unix seconds u32LE, milliseconds
within the second u16LE, then timezone offset in minutes i16LE.
This write alone cannot establish trusted UTC. For negotiated SoftAP handover,
use the [clock and continuity rules](protocol/local-wifi-handover-v1.md#trusted-utc).

WiFi configuration uses versioned [secure personal WiFi v2/v3](protocol/wifi-config-v2.md)
on `0006/0001` (capability and signed HPKE grant), `0006/0002` (one-use AEAD
credentials), and `0006/0003` (authenticated result and ordinary status).
V3 verifies the active installed credential commitment independently of token
delivery format; v2 retains its signed token-envelope prerequisite.
The shared legacy plaintext credential encoder is disabled. Disconnect also
requires fresh signed authority; there is no plaintext fallback. Success
acknowledges encrypted persistence and connection scheduling, not DHCP.

The authenticated set and disconnect results contain one encrypted status byte.
Both a new join and a switch to a saved network can report a rejected password.

| Byte | Constant | Meaning |
| --- | --- | --- |
| `0x00` | `WIFI_CONFIG_SUCCESS` | Request accepted |
| `0x01` | `WIFI_CONFIG_INVALID_GRANT` | Invalid grant or other connection failure |
| `0x02` | `WIFI_CONFIG_GRANT_EXPIRED` | Grant expired |
| `0x03` | `WIFI_CONFIG_DECRYPTION_ERROR` | Credential decryption failed |
| `0x04` | `WIFI_CONFIG_STORAGE_ERROR` | Storage error or unavailable saved profile |
| `0x05` | `WIFI_CONFIG_AUTH_FAILED` | Incorrect WiFi password (`auth_failed`) |

Use `0x05` as the single result for a rejected password. The SDK closes the
request after the first authenticated result. A later error cannot replace an
earlier success. A retry with a new password requires a fresh `set` grant.

Scan starts with `01` on `0006/0004`. Ordinary connection status values remain
0 idle, 1 connecting, 2 connected, 3 failed and 4 disconnected.

`DEVICE_SETTINGS` (`0003/0006`) writes use a 12-byte version-2 packet:

| Offset | Field | Encoding |
| --- | --- | --- |
| 0 | Version | `02` |
| 1 | Enabled connections | Bit0 WiFi, bit1 cellular |
| 2..4 | Upload priority | 1 WiFi, 2 BLE, 3 cellular in priority order; 0 terminates |
| 5 | Cellular idle timeout | 10-second units |
| 6 | WiFi idle timeout | 10-second units |
| 7 | Streaming enabled | Boolean byte |
| 8 | Streaming flush interval | Seconds; encoder caps at 128 |
| 9 | Heartbeat mask | Bit7 explicit, bit0 WiFi, bit1 cellular |
| 10 | Reserved on BES1700 | The SDK writes zero |
| 11 | Recording format on READ | Bit0 advertises selection, bit1 is the current connection's selection. Ordinary settings writes send zero here. |

Idle timeout 0 is immediate, 1..254 means 10..2540 seconds, and 255 means
always on. A positive input below ten seconds encodes as 1. Without heartbeat
bit7, the decoder uses the legacy both-enabled default. It accepts version 1/2
with at least eight bytes and reports unsupported layouts separately from the
fallback settings. Model normalization can disable unsupported cellular options.
The archived SDK's explicit `recording_mode` byte10 is not exposed by this
shared settings model; do not claim that API from the historical document.
See [settings codec](core/device-sdk-core/src/protocol/settings.rs).

### Device-saved WiFi networks (unreleased)

A scan-complete notification on `0006/0004` is `02 | count:u8 | entries…`.
Each entry is `ssid_length:u8 | ssid:utf8 | quality:u8 | flags:u8`. The count
is the number of complete entries sent. The SSID length is in bytes (up to 32).

| Flags bit | Mask | Meaning |
| --- | --- | --- |
| 0 | `0x01` | The device is currently connected to this network. |
| 1 | `0x02` | The network is open. |
| 2 | `0x04` | The device has a reusable profile for this SSID and supports the saved-profile request below. |

Set bit 2 only when the device can select a matching profile in its current
binding and the profile is compatible with the scanned network's security. Leave bit 2
clear if the SSID alone cannot identify a unique eligible profile.
Never derive it from connection history or the current SSID alone. The flags
are independent. Receivers ignore reserved bits. Older senders leave bit 2
clear and older receivers can read the same entry length.

For example, the saved, secured, currently disconnected network `GT-CS` with
quality 80 is reported as `02 01 05 47 54 2D 43 53 50 04`. The React Native
SDK exposes bit 2 as `WiFiScanNetwork.isSaved`. On selection the App calls
`connectSavedWiFi(deviceId, ssid, grant)` using the exact scanned SSID and a
fresh `set` grant. The firmware must implement the
[saved-profile selector](protocol/wifi-config-v2.md#reconnect-using-a-device-saved-profile)
before advertising the bit. Only a connected status for the requested SSID
confirms the switch.

Run these acceptance checks with matching firmware, SDK and App builds.

- [ ] Scan a current network, a saved secured network and a new secured network
  together. Verify their independent flags and the App's saved labels.
- [ ] Tap the saved secured network. Verify the device receives the exact SSID,
  reuses its own credentials, and the App moves the checkmark only after the
  device reports the new SSID.
- [ ] Remove the profile between scan and selection. Verify an authenticated
  failure and explicit credential entry. Check that a new secured network, an
  open network and a device with the saved bit clear still follow their usual
  join flows.

### Saved profile management (proposed)

The [wire contract and test cases](protocol/wifi-config-v2.md#saved-profile-management-proposal-v1)
extend the existing service without changing the v2/v3 capability bytes.
Serialize the `02 01` probe with scans on `0006/0004`. A `04 01 03` response
advertises signed actions `0x04 list_saved` and `0x03 forget`. Return a
complete authenticated list, including offline networks. Delete only the
confirmed personal entry from the latest snapshot. All other profiles survive.
Management errors `0x06`, `0x07` and `0x08` respectively indicate a stale
selection, a protected profile and a busy device.

- [ ] Check old-peer scanning and read-only listing with no delete command.
- [ ] Test fragmented and empty lists, duplicate names and expired references.
- [ ] Forget an offline profile and verify that the active connection survives.
- [ ] Forget the active profile, verify the separate radio status and reboot
  to verify durable removal. Drop the receipt and check that no delete repeats.

## Device Status

`DEVICE_STATUS` (`0002/0001`) has a minimum 14-byte payload, with optional fields:

| Offset | Field | Encoding |
| --- | --- | --- |
| 0 | Battery level | u8 percent |
| 1 | LTE status | u8 |
| 2 | Device state | u8 |
| 3 | Pending recordings | u8 |
| 4..7 | Last time sync | Unix seconds u32LE |
| 8 | Flags | Charging, low battery, storage full, WiFi connected, LTE connected, sync active in bits0..5. Bit6 carries WiFi no-Internet evidence only with bit3 set and connected WiFi status at byte14. Bit7 (`0x80`) advertises support for device-direct batch upload. |
| 9..10 | Total storage | u16LE MB |
| 11..12 | Used storage | u16LE MB |
| 13 | LTE signal quality | u8; 99/255 mean unknown |
| 14 | WiFi status | Optional u8 |
| 15..16 | Battery voltage | Optional u16LE mV; zero means unavailable |
| 17.. | Modem information | Optional UTF-8 `KEY=value` lines |

Byte 2 uses `00` idle, `01` recording, `02` syncing, `03` uploading, `04`
charging, `05` low battery, `06` storage full, `07` error, `08` paused
and `09` OTA (firmware update in progress, unreleased). Preserve concurrent
flags in byte 8. For example, a paused device
that is charging reports `08` with bit 0 set. Keep Find on `B07A0009/0003`.
A device with only Find active can still report `00`. Check Find activity,
upload ownership and operation admission independently of this byte.
Find and sleep have no dedicated codes in this field.

Report `09` only while the **device** is updating its firmware. Set it when
the device enters the update and publish the transition through the usual
status read and notification. Keep independent flags such as charging.
A queued assignment, an available release or a download on the phone alone
does not qualify. Clear OTA when the update ends, fails or is cancelled and
report the current mode. After reconnect, read fresh status. Disconnection
alone establishes neither the current mode nor installation success.

This optional report lets another observer see a device update. Continue to
use the [firmware workflow](#firmware-upload) for progress, recovery and
installed-version confirmation. The separate STORAGE verify opcode also
uses `09` on a different characteristic. Device status supplies no new
authorization or command. Upgrade readers before enabling this report on
firmware. Older React Native decoders can display the value as idle.

`STORAGE_INFO` (`0004/0001`) is at least 12 bytes: total KiB u32LE, used KiB
u32LE, total recordings u16LE, pending-sync count u16LE. Storage-info KiB and
device-status MB are different units. Recording activity/result notifications
on `0002/0003` have their own [layouts below](#recording-control-and-status).
See [status decoder](core/device-sdk-core/src/protocol/status.rs).

## Recording List and Legacy Transfer

LIST is `01` on `0004/0004`. Entries on `0004/0002` are 24 bytes:

| Offset | Field | Encoding |
| --- | --- | --- |
| 0..3 | File ID | Four bytes |
| 4 | Flags | Bit0 encrypted at rest |
| 5..15 | Reserved | Not part of the ID |
| 16..19 | Started at | Unix seconds u32LE |
| 20..21 | Duration | Seconds u16LE |
| 22..23 | Size | KiB u16LE |

The SDK represents this file ID as four bytes plus twelve zero bytes in a
UUID-shaped identifier. It is not a full capture UUID. The decoder accepts
packed entries and the historical one-byte-prefixed entry batch; do not invent
full recording identity from filename, catalog order or padding.

```text
SDK -> device  CONTROL: 02 || legacy_file_id[4] || zero[12]
device -> SDK  TRANSFER: DATA ... DATA ... EOF
SDK -> device  CONTROL: ACK/NACK || sequence:u16LE
SDK -> backend: upload and durable completion
SDK -> device  CONTROL: 07 || same_legacy_file_id[4] || zero[12]
```

Control is `0004/0004`; transfer notifications are `0004/0003`.

| Type | Transfer frame |
| --- | --- |
| `01` DATA | Type, sequence u16LE, length u16LE, payload |
| `02` EOF | Type, sequence u16LE, CRC32 u32LE |
| `03` PAUSED | Type, sequence u16LE, optional bytes-sent u32LE; live capture has caught up |
| `04` SHA256 | Type, digest[32]; historical firmware may append a file reference |
| `05` E2E_START | Type, ephemeral public key[32], salt[4] |
| `81` ENCRYPTED_DATA | Type, sequence u16LE, length u16LE, encrypted chunk |
| `82` ENCRYPTED_EOF | Type, sequence u16LE; CRC is not content verification for this profile |
| `FF` ERROR | Type, sequence u16LE, numeric error code |

Final ACK is `10`, NACK `11`, abort `12`, each followed by sequence u16LE.
DATA does not require an ACK per notification. Keep sequence/size/integrity and
durable-file checks in the selected workflow. The shared SHA256 decoder returns
the 32-byte digest; it does not authenticate an appended recording reference.
The historical encrypted relay is distinct from canonical encrypted-v2 storage.
See [packet parsing](core/device-sdk-core/src/protocol/recordings.rs),
[encoding](core/device-sdk-core/src/protocol/transfer.rs) and
[upload recovery](docs/parity/upload-recovery.md).

### Confirm Delete and Direct Upload Trigger

Legacy `07` confirmation is allowed only after the host's durable cloud-complete
step, never immediately after BLE EOF or HTTP PUT. Retain failed/pending work
for recovery. A local transport ACK does not authorize deletion.

`03` on legacy transfer control requests device-direct upload. Its response is
`03 || result:u8`: 0 accepted, 1 no network, 2 busy, 3 no token. Accepted means
the device admitted work, not that cloud verification or cleanup finished.

## Recording access v1 (source-only proposal)

The Android, Apple, Web and generated React Native hosts support this extension. Firmware support
and hardware qualification are pending. Keep the capability absent until the
entire storage subsystem enforces it. This is independent of upload transport.

1. Read `B07A000D-0002-1000-8000-00805F9B34FB` on the upload extension service
   after checking the physical serial and before any legacy or v2 catalog.
   The challenge is byte 1 followed by 16 fresh nonzero random bytes, used once
   on this connection. A newer challenge cancels the previous one. Only an
   exact missing characteristic or service before observing support permits the
   legacy path. Errors, malformed values and refusals must stop access.
2. Relay the challenge to the authenticated host. Return its opaque 657-byte
   envelope on the existing signed-blob V2 characteristic, kind 10, using the
   existing BEGIN, chunk, END, result and abort rules. Require ATT MTU >= 67.
   Enforce the same serial, environment, project, device, active credential,
   EndUser, challenge, final binding generation and lifetime at the device.
   Persist and read back the confirmed binding before a successful result.
3. The next read of the challenge characteristic returns a 64-byte low-S P-256
   IEEE P1363 signature over ASCII `bota-recording-access-ack-v1` followed by
   SHA-256 of the entire envelope, signed with SHA-256 by the enrolled device.
   The host must submit it for server verification before LIST. An identical
   ACK may be retried until expiry. A new link requires a new challenge.
4. Expire access at the earlier of 60 seconds and disconnect, restart, account
   change, revocation or credential replacement. The host reuses the result
   for at most 45 seconds from challenge read. Do not persist link access.
   Check local provenance again at listing, lookup by ID, metadata, marker,
   read, resume, confirmation and deletion. Filter before sending any bytes.
   Require matching authenticated file identity and recording generation.
   Unknown ownership stays on the device and is indistinguishable from absence.
   Direct device uploads need the same local check under device authentication.

### Envelope and successor

Use the signed device credential envelope with HPKE info
`bota-recording-access-v1`, KEM 0x0010, KDF 1 and AEAD 3. The 52-byte
authenticated header consists of `BOTARAC1`, the three big-endian u16 suite
IDs, environment byte (dev 0, production 1, gamma 2), version byte 1,
first four bytes of SHA-256 of the raw signing public key and the 32-byte
SHA-256 of the recipient public key. Raw keys are X || Y. A 65-byte
encapsulation precedes the encrypted payload, low-S 64-byte P1363 signature
over header and payload, and 16-byte tag. Reject unknown purposes and
nonzero padding. Offsets below are in the 460-byte payload, big-endian.

| Offset | Field |
| --- | --- |
| 0, 8 | u64 current generation and earliest continuous generation |
| 16, 24 | u64 issuance and expiry in Unix seconds |
| 32, 48 | challenge (16 bytes) and current credential commitment (32 bytes) |
| 80 | serial, device ID, project ID, EndUser ID, each u16 byte length followed by UTF-8, zero-pad the combined field to 232 bytes |
| 312, 313 | u8 credential count, u8 purpose, two reserved bytes |
| 316 | For purpose 0, up to four most recent u32 generation and 32-byte credential commitment pairs, newest first, then zero padding |

Compute the existing local owner digest over the four length-prefixed fields
without padding. Require a continuous authorized generation range as well as
matching ownership. A legacy file with only a credential commitment needs an
exact authenticated generation and commitment match. Never export the owner
digest, a provenance file, a catalog of hidden entries or a token.

Purpose 1 is a separate successor decision sent before the ordinary new upload
authorization. It cannot open a directory. Offset 8 is the source generation,
offset 32 is the first 16 bytes of the acknowledged access digest, count is 0.
Offset 316 holds the u32 successor owner revision. Offsets 320, 352 and 384
hold SHA-256 of the parent authorization, successor authorization and
acknowledged connection envelope respectively. Remaining bytes are zero.
Verify the live connection, current binding, local file, parent and exact new
signed authorization before activating the successor. Accept a missing parent
only for a provably never-authorized original. Retain ambiguous or torn state.
An identical decision is idempotent. Never import a prefix from another binding.
Neither purpose permits deletion or WSS takeover. Existing receipt rules apply.

### Confirmation and marker-only recovery

Only after a successful purpose 0 exchange, the host can ask the authenticated
backend to resolve one visible file by UUID, generation, exact ciphertext length
and SHA-256. An ordinary upload uses its existing prepare flow. A pending
publication requires no device write or audio transfer. For a dedicated action
relay one more sealed kind 10 document on that same live link. Require explicit
success for that purpose. An unsupported firmware operation fails closed.

For purposes 2 and 3, use purpose 1's source generation and link digest prefix,
zero credential count and the original owner revision at offset 316. Byte 314
is one when markers are required, zero otherwise. Byte 315 and bytes 448–459
are zero. Each digest below is SHA-256 of the exact bytes, without encoding.

| Offset | Purpose 2, confirm only | Purpose 3, markers only |
| --- | --- | --- |
| 320 | Original upload authorization | Original upload authorization |
| 352 | Accepted manifest | Accepted manifest |
| 384 | Verified audio receipt | Original marker context |
| 416 | Verified marker receipt or 32 zero bytes for unmarked audio | Original marker authorization |

For either, verify the signature, recipient, live grant, owner, commitment,
expiry and exact original file, authorization, revision and manifest. Require
a unique local match. Purpose 2 attests publication and receipt verification
by the server. Check the local marker requirement. Persist the confirmation
and a retryable result before applying normal cleanup policy. Never treat an
old receipt, purpose 3, an upload ACK or a generic success as confirmation.

Read the challenge characteristic for a 64-byte low-S P1363 signature over
ASCII `bota-recording-recovery-ack-v1` followed by SHA-256 of this entire
sealed decision. Use the same device key and signature algorithm as purpose 0.
Relay this ACK for server verification. An identical retry must be safe.

Purpose 3 requires a local sealed marker original and matching context and
authorization. After the ACK, read the same characteristic repeatedly.
Each read returns a little-endian u32 sequence starting at zero followed by
1–508 bytes of the encrypted document stream. A sequence-only read ends the
stream. Allow up to 4096 nonempty reads, bounded by the actual ATT payload.
Concatenate the payloads in order. The stream contains a 200-byte seal followed
by one or more encrypted pages, each document prefixed with its little-endian
u32 length. Reject gaps, excess, incomplete or empty streams. Send the framed
stream and ACK together. An accepted marker submission still leaves the file
pending until publication and a separate confirmation. Never send audio
or provenance files in this exchange. No purpose permits a streaming takeover.

## Encrypted Upload v2

Canonical encrypted storage keeps audio ciphertext and authenticated manifests
unchanged through the SDK. It is independent of legacy plaintext and P10 relay.

The environment byte in upload-context challenges/results, audio authorization
and completion receipts is `DEV=0`, `PROD=1`, `GAMMA=2`, matching BOTATOK1
and Highlight. Use the matching backend and device implementation. The
separate Find binding confirmation retains its existing encoding.

| STORAGE characteristic | Suffix | Use |
| --- | --- | --- |
| CAPABILITIES_V2 | `0006` | Fresh 24-byte capability read |
| SIGNED_BLOB_V2 | `0007` | Framed opaque signed documents |
| CONTROL_V2 | `0008` | LIST, START/RESUME, WINDOW_ACK, CONFIRM, ABORT |
| TRANSFER_V2 | `0009` | Data, manifests and errors |
| STATUS_V2 | `000A` | Transfer/completion status |
| LIST_V2 | `000B` | Full-UUID catalog entries and END |
| UPLOAD_CONTEXT_V2 | `000C` | Attempt-bound context read/write/notify |

1. Discover characteristics and read capabilities. Absent capability means
   unsupported; a failed read/discovery is an error, not permission to downgrade.
2. Establish the upload-only physical context. BEGIN is `65 02 00 00 ||
   attempt_id:u32LE`, nonzero. Snapshot reads start with `66 02 state 00 ||
   attempt_id:u32LE || result:u16LE || length:u16LE`, then payload. States are
   0 pending, 1 nonce[16], 2 proof[116..366], 3 accepted, 4 failed. Notifications
   are read hints; polling does not renew the independent 30-second deadline.
3. Deliver signed-blob kind3 challenge (196 bytes) and kind4 result (264 bytes).
   Device acceptance, not fragment delivery, establishes context. Context does
   not reuse pairing/grant nonce authority.
4. LIST uses `25` on CONTROL_V2. Subscribe to LIST_V2 and TRANSFER_V2 first;
   correlate ENTRY/END/errors to the transport session. Validate full UUID,
   generation, count and catalog digest before selecting a recording.
5. Admit the exact authorization, owner revision, recording identity and file
   evidence before START/RESUME. Ordinary `BOTAAUT2` uses document version 2,
   transport profile 3 and storage format 3. X25519 uses 408 bytes. See
   [BYO Customer Storage](#byo-customer-storage) for extended ordinary lengths.
   SDK structural validation
   does not replace firmware signature/time checks. Marked extensions below
   have their own lengths and proof requirements.
6. Persist the exact received prefix before WINDOW_ACK. Validate the full
   ciphertext and manifest, then perform the selected backend completion flow.
7. Deliver the exact signed receipt and CONFIRM. Preserve uncertain completion
   for recovery; neither PUT success nor cancelled monitors prove device cleanup.

Context admission requires mask `0x17f`; expired-session recovery requires
`0x37f`. A replacement must advance owner revision, change session and retain
the immutable recording/ciphertext identity. Do not silently start a legacy
transfer after v2 admission fails. `BACKEND_PUBKEY` presence does not select v2.
Use the actual ATT capacity for the 140-byte ordinary START_ACK (MTU at least
143) and advertised limits for other frames.

See [context/catalog contracts](docs/parity/v2-demo-protocol.md),
[managed backend integration](docs/parity/v2-managed-backend.md),
[wire codecs](core/device-sdk-core/src/protocol/encrypted_upload_v2.rs), and
[completion recovery](docs/parity/upload-recovery.md). Protected direct
STREAMING below is a separate device HTTP contract, not an implicit BLE relay.

### BLE resume replies and durable checkpoints

A live BLE transfer uses CONTROL_V2 `ABORT` (`0x24`, 16 bytes) with reason
`0x000E` to release the transfer and keep its last durable checkpoint. Reason
`0x00FF` is reserved on this frame for explicitly abandoning the checkpoint.
The reason occupies bytes 12–13 (little-endian) and bytes 14–15 are zero.

The App sends `RESUME_REQUEST` (`0x22`) on CONTROL_V2. The device replies on
TRANSFER_V2. Both replies carry the request's transport session ID. Each starts
with a 12-byte header containing the opcode at byte 0, version `0x02` at byte 1,
zero flags at bytes 2–3 and the transport session ID at bytes 4–11. Integers
are little-endian. UUIDs use RFC byte order. The offset counts the ciphertext
bytes in the durable prefix. Its digest is
`SHA256(ciphertext[0:next_ciphertext_offset])`, with the end offset excluded.

| Reply | Offset | Field | Value supplied by the device |
|---|---:|---|---|
| `RESUME_ACCEPT` (`0x45`, 96 bytes) | 12, 28, 44 | Upload session UUID (16 bytes), recording UUID (16 bytes), recording generation (u32) | The admitted upload and recording from the request |
| | 48, 52, 60 | Checkpoint revision (u32), next ciphertext offset (u64), prefix SHA-256 (32 bytes) | The requested checkpoint, after matching it against the device's durable checkpoint and verifying the prefix |
| | 92, 94 | Window packets (u16), DATA payload bytes (u16) | The requested values after validating both against the device limits |
| `RESUME_REJECT` (`0x46`, 60 bytes) | 12, 14 | Reason (u16), reserved (u16) | A nonzero rejection reason and two zero bytes. Use `0x000F` for checkpoint or prefix mismatch. |
| | 16, 20, 28 | Checkpoint revision (u32), next ciphertext offset (u64), prefix SHA-256 (32 bytes) | The **device's last durable checkpoint**. With no saved checkpoint, send revision 0, offset 0 and `SHA256(empty)`. |

**Lost WINDOW_ACK example.** The App has persisted revision 8 at offset 8192.
The device still has revision 7 at offset 7168 when it receives the App's
`0x22` for revision 8. It sends `0x46` with reason `0x000F`, revision 7,
offset 7168 and `SHA256(ciphertext[0:7168])`.

For automatic recovery, the native Android and Apple hosts require the same
transport session ID, reason `0x000F`, and **both** a lower revision and a
lower offset than the App has saved. Zero revision and zero offset must occur
together. The App rehashes its retained ciphertext through the reported offset and compares the
digest before persisting the reconciled checkpoint and truncating its local
copy. It retries once in the same session with `RESUME_REQUEST` for a nonempty
prefix, or `START` (`0x20`) for the empty prefix. A failed check or a second
rejection ends automatic recovery. The device always reports its own checkpoint
on rejection, including when the App cannot recover automatically.

See the [wire layout](docs/superpowers/specs/2026-09-03-encrypted-upload-v2-protocol-contract-design.md)
and the [Android](docs/parity/android-lost-ack-recovery.md) and
[Apple](docs/parity/apple-lost-ack-recovery.md) recovery rules.

### Managed BLE successor checkpoint admission (integration opt-in)

Both the integration build and the authenticated managed relay must opt in.
Use a paired firmware build. No existing capability or reserved bits change.
Legacy devices retain their existing START behavior. During a same-owner
cloud renewal, keep the accepted grant, transport and window state unchanged.
The device always enforces the signed lifetime. A cloud lease response is
never a signed device authorization.

After admitting a signed REPLACEMENT (flag 0x0008) for the same capture, the
device can receive 0x22 for the successor UUID on a fresh transport. Admit
this only for a strictly newer authorized owner and an exact predecessor
checkpoint bound to the same tenant, device, binding, configuration, recording
UUID and generation, ciphertext size and digest. Recheck the durable prefix
and original window and payload parameters. Fence old writers, commit the
migration atomically, then acknowledge with 0x45 for the new transport. An
exact retry after a lost reply may use a fresh transport. Preserve the prior
durable evidence on failed admission. Reject unrelated owners, old frames,
corrupt journals, parameter drift and unverified prefixes. Never silently
discard evidence or claim an empty checkpoint to force a restart.

For an authenticated matching predecessor with an older durable prefix use
the 0x46 reconciliation rules above. New DATA begins at the accepted offset
with sequence one. Retain the accepted revision until the next clean window
commits. At exact EOF regenerate the successor-bound manifest and EOF with
final sequence zero. Generate fresh completion evidence. A previous receipt
or a completed HTTP request never permits deletion under the new owner.

### Local Wi-Fi prefix proposal on BES (qualification only)

This optional behavior uses the existing frames on a paired integration
build. It has no advertised capability bit. Keep it disabled until the
specific firmware build has passed qualification. Lease support and ordinary
BLE checkpoint migration do not establish support for this behavior.

After admitting the signed BLE replacement for the same sealed recording,
the device may receive a 0x22 with a verified, partial Wi-Fi ciphertext
prefix. The offset P counts exact bytes and can fall between BLE windows.
The App uses the revision of a proven BLE point at P when available.
Otherwise the first proposal uses revision 1 with no acknowledged packets.
The proposal carries SHA-256 over bytes [0, P) and the new BLE parameters.

* Admit the signed authorization before opening, including after reboot.
  Check its lifetime, BLE channel, binding, recording, generation, sealed
  length and digest, and upload session. For a marked successor require
  kind 5 bound to the successor's audio authorization. The host waits for
  SIGNED_BLOB_V2 RESULT with the same kind and write ID and result 0 before
  0x22. The device must use the matching admitted authorization for 0x22,
  which carries no authorization digest. With no prior checkpoint, verify the bounds
  and prefix and persist the accepted nonzero point before returning 0x45.
  Echo all fields including the revision.
* Existing builds with a device checkpoint require an exact match or
  report the actual durable tuple in 0x46. For this proposal only, the App may retry once
  after a 0x000F reply on the active transport. Require a different tuple
  with a usable positive revision, offset D in (0, P] and a locally verified
  digest. A device revision can exceed the proposal revision. Require 0x45
  for the second request before changing the sink.
* Proposed BES forward resume needs no source-channel indicator. Require
  a valid signed BLE REPLACEMENT for the same binding and immutable
  recording, a higher owner revision and a new upload session matching
  the request. Compare against the owner of the stored checkpoint. For
  D < P < ciphertext length, verify the exact prefix from the sealed file,
  fence the old writer and persist the new owner, P, digest and revision 1
  atomically before echoing 0x45. The first clean window advances to 2.
  The legacy 80-byte checkpoint has a session UUID but no owner revision.
  Never infer it from the checkpoint revision or assume zero. Without
  trusted predecessor evidence forbid forward movement. Reconcile at D
  only if the current owner is authorized for that exact point. Never
  reset the cloud owner revision.
* At P = D keep the device revision, including across an owner change.
  Report a revision mismatch in 0x46. A lease extension, reconnect or
  duplicate request never starts a new sequence. After a lost reply,
  replaying the exact accepted point on a fresh transport under the same
  owner must return the same revision until another window commits.
  The App reuses the saved window and payload sizes for this replay.
  If either exceeds the current link limits, keep the checkpoint and stop.
  A late request cannot rewind a newer checkpoint. Failed admission
  preserves D, including file-open and storage failures. Report a checkpoint
  only for the authorized recording selected by this request.
* Start DATA at the accepted offset with sequence 1 and window index 0.
  For a nonzero resume, load the echoed revision R and propose R+1 for
  the first window. The generated React Native receiver also accepts
  the earlier BES R+2 proposal. Commit only a complete WINDOW_ACK that
  matches the outstanding transport, window, sequence boundary, offset,
  revision and prefix digest. Repeated acknowledgements cannot advance it.
  Validate the active session on ABORT and CONFIRM as well as WINDOW_ACK.
  Reject stale work before committing a delayed prefix verification.
* For this trial, reject START at zero when a nonempty D exists. Preserve D
  and its owner. A 0x46 in response to START ends the current App attempt.
  A phone missing its local prefix cannot use D. This blocks general rollout
  until authorized full rereads can preserve the prior durable evidence.
* Stop on zero, a conflicting or repeated rejection, a lost response or
  invalid proof. Preserve recovery evidence. Never use destructive ABORT
  to force acceptance. Ordinary BLE lost-ACK recovery remains unchanged.

The generated React Native host allows 90 seconds after a successful GATT
write for each Wi-Fi prefix proposal and for ordinary BLE RESUME when
ciphertext length is at least 16 MiB. Smaller ordinary resumes, START and
mid-transfer idle waits keep 30 seconds. The 90-second first-manifest wait
at EOF is independent. Measure GATT write latency, cold and warm prefix
verification and first DATA separately before finalizing the size threshold.

## Ordinary direct WS encryption

This is an unreleased device-to-cloud firmware contract. It does not add an App
SDK relay API or change BLE framing, SDK versions or published package support.
It retains an encrypted local source and is independent of the source-free
protected STREAMING appendix. The backend requires migration
`146_coordinated_upload_encryption.sql`; `RECORDING_UPLOAD_ENCRYPTED_ENABLED`
defaults off, alongside the existing upload/device admission gates. Firmware,
backend deployment and physical qualification remain separate.

1. Generate the recording data key locally and encrypt encoded audio once into
   BOTAENC2 before persistence/transmission. Negotiate only `botaenc2.v1` on
   `/v1/recordings/ws` using `bota.stream.v1`; an unavailable profile is an error,
   never permission to offer `plain.v1`. Retain the original ciphertext source.
2. Send its exact bytes through ordinary WS descriptors/DATA. The first logical
   segment includes the complete 128-byte header, durable-source flags `1` and
   matching UUID/generation. Offsets, lengths, hashes and checkpoints refer to
   ciphertext; `sample_start: "0"`, `sample_count: 0` and `total_samples: "0"`.
3. After stop/trailer/seal, reconcile recording/current task. If initial START
   was unavailable or uncertain, use existing `POST /v1/recordings/upload-tasks`
   with the same UUID/generation, encrypted profile digest and `mode: "http_full"`.
   Respect the returned current authority before any task selection.
4. Request `POST /v1/recordings/{id}/upload-encryption` with ciphertext
   `source_size` (decimal string), `source_sha256` (lowercase hex), canonical
   Base64 `auth_nonce_base64` (16 decoded bytes), and `channel` (`wifi` or
   `cellular`). Both material routes require the bound device token. Response
   `data` contains `profile_digest`, `session_id`, `owner_revision`,
   `authorization_base64`, `authorization_sha256`, `staging_object_digest`,
   `expires_at` and `manifest_accepted`.
5. Validate the existing signed 408-byte UploadAuthorizationV2, including its
   recipient PK and source/identity/nonce/expiry bindings. HPKE-wrap the existing
   recording key, then POST its exact 580-byte `manifest_base64` to
   `/v1/recordings/{id}/upload-encryption/manifest`. Response `data` is
   `{state: "accepted", session_id, idempotent}`. Preserve the exact manifest
   for uncertain-response replay; acceptance is not completion.
6. Complete WS or the current coordinated HTTP task. The common
   `upload_receipt.encrypted_completion_receipt_base64` carries the existing
   336-byte signed V2 proof. Source size/hash describes ciphertext; final object
   size/hash describes verified plaintext. Verify the proof against retained
   authorization/source, persist and read back terminal state, then allow source
   cleanup. DURABLE_ACK and PUT success do not authorize deletion.

The nested historical WS `session.receipt` is not ciphertext completion proof:
its `content_sha256` is verified plaintext, `total_bytes` is ciphertext size and
`total_samples` is `"0"`. Use the common receipt's separate source/object fields
and signed proof. Recording generation and binding generation are independent;
verify both, never substitute one counter for the other.

Live WS can persist ciphertext before PK export because capture uses the local
data key. Material expires after 15 minutes; only expired/unaccepted material
may be replaced, up to eight total generations. Replacement retains the source
and selected Wi-Fi/cellular channel. An accepted exact manifest remains
processable after material expiry, subject to current ownership/policy checks.

WS recovery allows three additional reconnects per recording at 1/2/4 seconds;
success does not reset the budget. Preserve UUID/generation, handoff/epoch and
checkpoint; replay original bytes. Initial failure or exhausted retries retains
capture to seal and selects `http_full` under current task/revision, PUTting the
same complete ciphertext from byte zero. `http_stream`, plaintext fallback and
HTTP-to-WS return are forbidden; URL renewal is not HTTP range resume. Restore
persisted source/identity after reboot, fence late writers and keep modem
close/quarantine ordering. Marked recordings retain their separate dual proofs.

## BYO Customer Storage

Storage selection is cloud-owned. Both destinations use ordinary encrypted-v2
sessions, BOTAENC2 and the 336-byte receipt. The recipient profile determines
the ordinary batch authorization and manifest lengths. No customer JSON, BOTABYO1 footer or independent BLE v3 RPC is emitted.
The unpublished BYO RPC and native/public SDK workflow are retired; their
allocated ABI identifiers stay reserved.

`CAPABILITIES_V2.flags & 0x0400` advertises `generic_target_v1`. Only those
clients may receive authorization flag `0x0010`, whose staging digest binds a
provider-independent immutable target. Receipt result `2` confirms durable
target ciphertext verification and material delivery. Result `1` records Bota
verification of the decrypted recording.

| Ordinary batch recipient | BOTAAUT2 bytes | BOTAMNF2 bytes |
| --- | ---: | ---: |
| X25519 | 408 | 580 |
| P-256 | 441 | 613 |
| P-384 | 473 | 645 |
| RSA-2048 OAEP-SHA256 | 670 | 692 |

Keep the original storage characteristic unchanged. Advertise all three extra
profiles together using `0x0800` alongside `0x0400` on the optional extended
24-byte capability read (`B07A000D-0001`). Fall back to the old read only on
explicit absence. Both maximum_signed_blob_bytes and maximum_manifest_bytes
(LE16 at offsets 8 and 10) must fit the selected pair. These profiles apply to
ordinary external batch authorizations only. Marked and streaming formats keep
their own contracts.

For BLE and local Wi-Fi, validate each MANIFEST_CHUNK total against the admitted
profile and the device maximum before buffering. Reject changes of total, session
or digest, conflicting bytes, incomplete coverage and an invalid final digest.
Validate the document's own total, suite and authorization binding. Preserve
all bytes through submission. The public key begins at offset 152 in BOTAAUT2.
Its length shifts the five trailing digests. The signature covers everything
before the final 64 bytes. BOTAMNF2 carries the envelope at offset 404 followed
by the final 32-byte HMAC. See the [profile table and verification examples](protocol/vectors/byo-recipient-envelopes/README.md).

Result `2` requires the accepted generic authorization and the completion digest
SHA256(`bota/enc-v2/target-completion/v1` || target_digest[32] ||
manifest_sha256[32] || ciphertext_sha256[32]). A downgrade to result `1` for that
owner is rejected. Persist and reread the signed receipt before cleanup.

The target grant supports bounded HTTPS PUT or raw-body POST and provider headers, including
its own Authorization token. Do not forward the Bota control token to the
target. Whole-file PUT retry does not establish target range-resume support.
See [ordinary integration](docs/parity/v2-managed-backend.md#generic-target-extension-unreleased)
for release and verification boundaries.

## Authenticated Factory Reset

Remove-only deprovision (`05`) is not destructive-reset authorization.

### Enrolled devices

[PROTO-001 section 6](https://app.notion.com/p/3f3fb1290ea0816d93c8d3b1193bdffb) specifies
`reset-https-v1`. The React Native JS host uses service `B07A000E-0000` and
characteristic `B07A000E-0001` with the common Bluetooth base suffix. Verify
the secure connection, full serial and four-byte capability on every attempt.
Read state 00 for a user-confirmed claim, or 03 for device-only ACK recovery.
States 01, 02 and 04 cannot open either stream. A missing service leaves
delivery to the device's own network. Never retry a signed-lifecycle 409 with
a different grant or treat a link event as proof of erasure.

The device initiates TLS after READY. The phone carries opaque bytes via a
restricted TCP port and acknowledged GATT writes and indications. Rust owns
OPEN, READY, DATA and CLOSE encoding, limits, direction offsets and session
IDs. Drop partial streams on cancellation, malformed frames, link change or
30 seconds without progress. Reconnect with a fresh stream and re-read state.
Only the device may submit the authenticated completion for the original
command. Never forward credentials or a completion token as an app request.

### Local devices (opt-in Rust source)

Use the [Local interop profile](protocol/manifest/local-mode-v1-interop.json)
only on a board qualified for verified retirement. The authenticated capability
bit `0x0010` gates the one-time owner submission `0x54`. A fresh protected
link can query the durable outcome with `0x55` after the old key is gone.
Use the [signed result format](docs/parity/factory-reset-modes.md#local-wire-contract).
Report erased only after verifying a complete wipe. Preserve the factory identity
and the operation commitment across power loss. A revocation can leave user data.
This profile has no default production assignment or shipping mobile facade.

### Unenrolled devices and legacy receipt recovery

Use the current nonce, exact backend reset command and binding generation to
obtain the dedicated 179-byte reset envelope. It contains a generation u32BE
prefix, HPKE P-256 encapsulation[65], and authenticated ciphertext[110]. The
signed plaintext has version2 and reset-only scope `10` hex. Reject the old
171-byte deprovision grant and any generation mismatch.

1. Subscribe to `PROVISIONING_RESULT` (`0003/0005`). Deliver the reset grant to
   `DEVICE_COMMAND` (`0002/0005`), then `06 || binding_generation:u32BE`.
2. Firmware verifies authorization and performs the durable local wipe. Success
   is exactly `00 || local_recordings_deleted:u16LE` (three bytes). An empty
   reply or an incorrectly sized success is malformed. A nonzero first byte
   rejects the wipe regardless of trailing bytes. Goer firmware reports busy as
   `05 00 00` and invalid token as `01 00 00`; older firmware can send a single
   rejection byte. A refusal ends the attempt before persistence or receipt.
3. Persist that result before sending explicit delivery receipt `0A` on
   DEVICE_COMMAND. Removing a subscription is not a receipt.
4. On reconnect, recover the saved/replayed result and receipt without replaying
   the destructive grant/opcode. The application separately finalizes the exact
   authenticated backend command.

Remove-only deprovision requires exactly one result byte. On Goer, `05` means
busy for deprovision and authenticated reset, and `06`/`07` are reserved in
replies to these commands. After authorization, both commands use
`goerapp_state_hub_can_factory_reset` and require `STANDBY` with `uploading_on == 0`.
These firmware-local fields describe execution admission. They do not add fields
to the BLE device-status packet.

Ordinary token provisioning uses the same characteristic. Its SDK error for a
`05` result is a provisioning rejection with the original status. Firmware
baseline [27477bb3](https://github.com/bota-dev/firmware/blob/27477bb36a6264d193dd12f803a159177d554cf7/sdk/apps/common/ble/le_trans_data.c#L346-L355)
names `05` TIMEOUT; that source declares the constant without a send site.
It sends `06` during token installation when reset is already pending and
`07` after the reset receipt when finalization succeeds. In this baseline the
reset executor can stop recording and abort transfers during the wipe.

The reset deletion boundary excludes cloud recordings and lifetime manufacturing
identity. See the [reset authorization contract](docs/parity/factory-reset-authorization.md)
and [durable workflow](core/device-sdk-core/src/workflow/factory_reset.rs).

## Device Diagnostics

Diagnostics uses control `0007/0001` and notification data `0007/0002`.
Raw debug logging and production fault history are separate operations and
cannot concurrently own the same subscription. Raw logging depends on the
firmware debug build gate; service presence does not enable it in production.

Raw log START/STOP are `01`/`00`. Notifications are sequence u16LE, flags u8,
then UTF-8 bytes. Bit0 marks backlog and bit1 dropped bytes. Lines may span
notifications; a sequence gap/drop clears the buffered partial line. Subscribe
before START and quiesce callbacks during teardown.

Production fault LIST is `10`; ACK is `11 || event_id:u64LE`; capability request
is `12`. ACK only exact events accepted by the backend.

| Frame | Bytes | Payload after opcode |
| --- | --- | --- |
| `90` META | 17 | Index u8, type u8, reason u16LE, uptime u32LE, event ID u64LE |
| `91` SIGNATURE | 10 | Index u8, signature u64LE |
| `92` END | 2 | Count u8 |
| `93` ACK result | 10 | Status u8, acknowledged event ID u64LE |
| `94` Capabilities | 3 | Version u8, maximum batch u8 |
| `95` DETAIL | 7..20 | Index u8, offset u16LE, total u16LE, 1..14 detail bytes |

Version1 detail is exactly 176 bytes. Reject incomplete/reordered/conflicting
detail; emit a complete batch only at END. Preserve event IDs/signatures as
16 lowercase hex characters rather than floating-point numbers. Reset the
assembler between reads and fence old subscription callbacks; there is no wire
read ID. The shared report decoder ignores ACK/capability frames instead of
treating them as report completion. See the [complete detail and ABI contract](docs/parity/diagnostics-codec.md)
and [native integration](docs/parity/native-diagnostics.md).

### Nonfatal fault reasons (unreleased)

[DES-003](https://app.notion.com/p/DES-003-Heartbeat-3defb1290ea080f692e8ca5f307b9ab9)
uses the existing type and u16LE reason fields. This additive mapping keeps
META, SIGNATURE and the 176-byte V1 DETAIL layout unchanged:

| Reason | Code | Event type |
| --- | --- | --- |
| `storage_read_failed` | 13 | storage |
| `storage_write_failed` | 14 | storage |
| `radio_init_failed` | 15 | radio |
| `security_check_failed` | 16 | security |
| `abnormal_reset` | 17 | reset |
| `unknown_storage_fault` | 18 | storage |
| `unknown_power_fault` | 19 | power |
| `unknown_radio_fault` | 20 | radio |
| `unknown_security_fault` | 21 | security |

Codes 1–12 and 255 retain their previous meanings. A supported reason does not
establish that a particular board collects it. Nonfatal events omit the crash
report. Runtime mask bit 1 admits `task_stack_remaining_bytes` only when measured
for the named task; allocated stack size is not a remaining-space measurement.
`fault_address`, `access_type` and breadcrumb `arg1` have no V1 wire position.

Firmware may retain an acknowledged event locally. Legacy LIST still returns
only pending events, and ACK still requires exact durable backend acceptance.
Reading or exporting local history must never generate ACK.

### User-initiated diagnostics (DES-005, candidate)

The React Native runtime implements the candidate
[DES-005](https://app.notion.com/p/DES-005-42ffb1290ea081d8b6a4f3375c425a2c)
request and indication pair in the diagnostics service. The candidate service
is `B07A0007-0000-1000-8000-00805F9B34FB`, with `0003` for requests and
`0004` for responses in the second UUID group. The host checks both properties
before subscribing and writing. A board without the pair can still provide
previously authorized basic status.

Active sessions require diagnostic authorization independent of recording, Find
and reset credentials. Reading or exporting a report leaves fault acknowledgement
to the existing delivery flow. Production UUIDs and the proof format still
require confirmation. The [active diagnostics contract and qualification checklist](docs/parity/active-diagnostics.md)
covers framing, report generation and App rollout. The
[firmware completion checklist](https://github.com/bota-dev/firmware/blob/main/docs/device-active-diagnostics.md)
tracks GATT registration, DSNP mapping, self-test adapters and Note/Pin validation.

### Firmware log ZIP export (v1)

Firmware log export adds two optional characteristics under
`B07A0007-0000-1000-8000-00805F9B34FB`.
Use `0005` in the second group for Write With Response and `0006` for Notify.
Keep existing streaming logs and diagnostic events independent. After a user
request on the secured, bound connection, enabling notifications triggers
START or NACK. Install the receiver first. Unsubscribe to cancel.

Each frame starts with `0xA7`, then a one-byte opcode. All integers are
unsigned little-endian. The device chooses the session ID (`sid`).

| Frame | Opcode | Bytes | Fields after opcode |
| --- | --- | --- | --- |
| START | `01` | 20 | sid u32, zip_size u32, block_size u16, block_count u32, crc32 u32 |
| BLOCK | `02` | 12 + len | sid u32, seq u32, len u16, data[len] |
| END | `03` | 10 | sid u32, block_count u32 |
| NACK | `04` | 3 | reason u8 (1 no logs, 2 packing failed, 3 session mismatch) |
| REQUEST | `11` | 10 | sid u32, seq u32 |
| END-ACK | `12` | 7 | sid u32, status u8 (1 verified, 0 verification failed) |

- Freeze one complete ZIP for all requests. Prefer the newest logs within
  1 MiB by default. The receiver admits 1 to 4,194,304 bytes inclusive and
  checks free space before requesting data. Never truncate the ZIP.
- Use `block_size = min(ATT_MTU - 3, 484) - 12` and
  `block_count = ceil(zip_size / block_size)`. Sequence numbers start at 0.
  Only the last block may be short. Respond with at most 16 blocks from the
  requested sequence. Send END after the last block even on a full window.
- Commit only a contiguous prefix before requesting another window. At a gap
  on a window tail or END, request the first missing block. After 10 seconds
  without progress retry that position up to three times. Replay the last
  block if only END is missing. Ignore duplicates and foreign sessions.
- Within one export, resume on a fresh START only for the same binding and
  device, with matching size, block size and CRC. Reuse only the written
  prefix and adopt the new sid. Otherwise restart at zero.
- Check END count, disk length and CRC-32/ISO-HDLC over the complete file
  before END-ACK(1). On checksum mismatch send END-ACK(0) and discard the
  file. Only success releases the device's temporary ZIP. Original logs and
  diagnostic event acknowledgements are unaffected.

The [MTU 23 vector](protocol/vectors/firmware-logs-v1.json) contains the
133-byte ZIP, 17 blocks, both requests and the final acknowledgement.

## Firmware Upload

BLE firmware upload uses legacy STORAGE control `0004/0004`, transfer
`0004/0003` and status `0004/0005`. Keep the status subscription for the entire
operation, including acknowledgements arriving before the host begins waiting.

```text
SDK -> device  CONTROL: 08 || file_size:u32LE
device -> SDK  STATUS:  08 || result:u8
SDK -> device  TRANSFER: 20 || sequence:u16LE || firmware_bytes
device -> SDK  STATUS:  10 || acknowledged_sequence:u16LE
SDK -> device  CONTROL: 09 || crc32:u32LE
device -> SDK  STATUS:  09 || result:u8
```

The manifest sets maximum firmware payload to 500 bytes and ACK window to
eight packets. Enforce transport capacity before transfer. Nonzero start/verify
results and missing required ACKs fail the operation; never claim successful
update from bytes sent alone. The packet decoder retains numeric status;
board-specific file/application errors are firmware evidence, not invented
success. This describes the BLE file-transfer protocol, not release selection,
signature policy or proof that an update booted. See the
[OTA codec](core/device-sdk-core/src/protocol/ota.rs) and
[firmware-update workflow](core/device-sdk-core/src/workflow/firmware_update.rs).

### Windowed BLE firmware upload (unreleased)

The published beta.27 client accepts the prefix of an extended READY and sends
legacy DATA. On legacy DATA, confirm the highest contiguous sequence after
every eight successful writes (7, 15, …). Also acknowledge a short last group.
Legacy senders may proceed directly to VERIFY on a short group. Never require
them to wait for a larger window.

The candidate Rust workflow and generated RN host negotiate on the same three
characteristics. START and VERIFY stay unchanged. CONTROL uses writes with
response. DATA and END use writes without response. Bytes below are hexadecimal.

```text
device -> SDK  STATUS:   08 00 57 02 || max_window:u8 || payload:u16LE
SDK -> device  TRANSFER: 21 || sequence:u16LE || firmware_bytes
SDK -> device  TRANSFER: 22 || base:u16LE || count:u8
device -> SDK  STATUS:   11 || base:u16LE || missing:u32LE
device -> SDK  STATUS:   10 || last_committed:u16LE || next_max:u8
```

1. Offer only a reserved buffer for 8, 16 or 32 packets. Payload is 1 through
   min(500, ATT_MTU − 6). Allow at most 65535 packets, numbered from zero.
   An ordinary or unrecognized successful READY selects legacy transfer. Select
   window mode only on the exact seven-byte offer. On the device, first DATA
   20 selects legacy even after an offer. First 21 or 22 selects window mode.
   Never change modes within a transfer.
2. Start at min(16, max_window). All packets except the final image fragment
   have the negotiated payload length. Cache one window. Send END with its
   actual count, including the final partial window. Handle END even if the
   entire window went missing. Bit i requests packet base + i. For example,
   END `22 00 00 08` with packets 2 and 5 absent yields `11 00 00 24 00 00 00`.
   Repair only those packets, then repeat the same END. Ignore responses for
   other windows, empty or out-of-range bitmaps, and invalid credits.
3. Commit complete data once, in order. Update the CRC and authorized image
   digest before acknowledging the final contiguous sequence. For the example
   above a valid response is `10 07 00 08`. Credit must be 8, 16 or 32 and
   at most the initial offer. The sender doubles a clean window or halves a
   retried one, with a floor of 8 and capped by the new credit. Only advance
   progress and save a transfer checkpoint after a matching ACK. A response
   racing the local END completion must wait for successful completion.
4. After five seconds without a matching response, repeat END only. A repeated
   committed END replays its prior ACK without another file write. Repairs and
   timeouts share three retries per window. Keep pending notifications through
   queue backpressure. Abort on protocol or storage failures (`08 01`, `08 02`).
   On disconnect discard unverified data. A new START begins at zero.
5. Require final ACK before VERIFY. Reject wrong length, open windows, CRC or
   authorization failures. Existing integrity, rollback and reboot identity
   checks still apply. The released SDK and target boards require separate
   qualification before rollout.

## Recording Markers

### Recording Marker Behavior

1. Start one logical recording through the device button or authorized App control. The device owns its UUID, generation and media clock.
2. During recording, each valid short press creates one marker. Nominal short press is 40ms ≤ duration < 750ms, dispatched on qualified release; long press starts/stops according to device state. Separate short presses remain distinct even at the same media time. There is no App command to create/edit a marker in this scope.
3. Record the marker ID, sequence and original-audio media offset. Successful marker feedback is a 100ms white flash with no vibration. BATCH confirms after local persistence/read-back; protected STREAMING confirms only after verifying the exact backend durable marker ACK. Queue/capacity rejection does not invent a marker or damage an already persisted BATCH prefix. A late ACK after stop does not start another white flash.
4. Stop capture promptly, seal the audio and the complete marker set, including an explicit zero-marker set. Network completion is asynchronous.
5. The backend verifies and publishes the audio and marker snapshot together. Playback seeks the original audio; AI freezes the sealed revision/hash and transcript version for annotations and summary attention hints.
6. BATCH deletes local payload only after exact audio + marker completion proofs and authenticated durable local terminal read-back. Protected STREAMING has no durable local recording to delete; pending RAM is not a power-loss backup.

| Mode | Capture/storage | Upload owner | Marker-success evidence | Completion |
| --- | --- | --- | --- | --- |
| BATCH | Encrypted local audio and protected marker journal | Firmware Wi-Fi/4G or native SDK BLE relay under one authorized owner | Verified local persistence | Backend dual proofs plus local terminal persistence before deletion |
| Protected STREAMING | Bounded encrypted RAM; no durable recording copy | Firmware Wi-Fi/4G direct worker | Exact signed backend marker ACK | Verify final audio proof, marker proof and exact snapshot; App JSON is informational |

The thresholds describe recording-marker input, not a new remote marker command.
Device state and authorization still decide whether a start/stop request is
allowed.

### Recording Control and Status

Connection alone grants no recording or upload permission. The SDK owns GATT
operations. Apps pass signed material unchanged.

Each manual Start, Stop, Pause or Resume requires its own grant, even within
one recording. On the secure, bound link, read a fresh nonzero `AUTH_NONCE`
and send its hex value as `nonce_d` to the recording grant API. If the phone
cannot obtain authorization, send no control byte.
The 300-second validity window limits when a grant can authorize one attempt.
Expiry never stops an ongoing recording.

Firmware verifies the signature, recording scope (`0x01`), nonce and expiry.
Retire the nonce when accepting the grant so replay cannot reinstall it. The
signature omits the opcode and UUID. Bind the challenge and pending grant to
the current link, binding and recording UUID (idle for Start). Clear both on
disconnect, binding change or session change. Under the same lock as button
and remote controls, consume the grant on the next manual control attempt,
recheck expiry, session and source state, and apply only a valid transition.
Even a rejected attempt needs a fresh grant to retry. Remote commands retain
their [signed delivery path](#signed-cloud-commands-over-ble-command-grant-v1).

UUIDs below are complete: replace `xxxx` in
`B07A0002-xxxx-1000-8000-00805F9B34FB`, `B07A0004-xxxx-1000-8000-00805F9B34FB` or
`B07A0005-xxxx-1000-8000-00805F9B34FB` with the listed four hex digits.

| Service / characteristic | Direction / use |
| --- | --- |
| `B07A0002 / 0001` DEVICE_STATUS | Device status; native `getStatus().flags.syncActive` reports upload ownership |
| `B07A0002 / 0002` RECORDING_CONTROL | App → device: one byte in hex after ordinary recording grant admission. Start `10`, Stop `11`, optional Pause `12` or Resume `13` |
| `B07A0002 / 0003` RECORDING_STATUS | Device → App: read/notify activity snapshot or result notification |
| `B07A0002 / 0005` DEVICE_COMMAND | App → device, decoded recording grant bytes |
| `B07A0002 / 0006` RECORDING_CAPABILITIES | Optional device → App read for [manual Pause/Resume](#manual-ble-pause-and-resume) |
| `B07A0005 / 0002` AUTH_NONCE | Device → App, fresh 16-byte nonce |
| `B07A0004 / 0006` CAPABILITIES_V2 | Read existing 24-byte transfer capability document and enforce resource ceilings |
| `B07A0004 / 0007` SIGNED_BLOB_V2 | App → device signed opaque bundle transport; receive result through the existing characteristic mechanism |
| `B07A0004 / 0008` CONTROL_V2 | App → device transfer commands |
| `B07A0004 / 0009` TRANSFER_V2 | Device → App audio, manifest, marker chunks and EOF |
| `B07A0004 / 000A` STATUS_V2 | Existing transfer status |
| `B07A0004 / 000B` LIST_V2 | Recording directory results |
| `B07A0004 / 000C` UPLOAD_CONTEXT_V2 | Existing authenticated upload-context exchange |

The compatibility API uses `requestStartRecording` / `requestStopRecording`.
Device dispatch goes through `ble_recording_control → orchestrator → recorder`;
enabled protected mode enters the direct worker after admission. Protected
ownership is established before recording=true is notified.

RECORDING_STATUS uses these exact packet lengths.

| Length | Bytes | Meaning |
| --- | --- | --- |
| 18 | active u8@0; initiated_by u8@1; UUID[16]@2 | Activity/recording identity. Current firmware writes initiated_by=0, so do not use it to infer actual button versus App origin. |
| 22 | Same 18-byte prefix followed by media_duration_ms u32LE@18 | Extended activity snapshot. |
| 23 | Same 22-byte prefix followed by paused u8@22 | Atomic session snapshot. See [field and compatibility rules](#atomic-recording-snapshot-23-bytes-unreleased). |
| 6 | active u8@0, zero bytes@1..4, result u8@5 | Command result. Byte 5 of each snapshot belongs to its UUID. |

Result values: `00` success, `01` error, `02` already recording, `03` not
recording, `04` invalid grant, `05` grant expired, `06` invalid state. These are
recording-control results, not marker persistence or upload completion proofs. A
successful control ATT write alone is not confirmation that capture
started/stopped.

### Recording Start rejections (unreleased)

When firmware refuses Start (`0x10`) from idle, notify the six-byte
`RECORDING_STATUS` result before any activity update. Use byte 5 (zero-based)
for the specific reason. Keep `06` for invalid state.

| Reason | Idle result (hex) | SDK error | App action |
| --- | --- | --- | --- |
| Battery too low to record | `00 00 00 00 00 07` | `low_battery` | Ask the user to charge the recorder. |
| Recorder storage full | `00 00 00 00 00 08` | `storage_full` | Ask the user to free space on the recorder. |

Firmware owns the recording cutoff and charging policy. Neither rejection
requires a new grant or an automatic retry. These values only apply to
command results. They do not change `DEVICE_STATUS` states or the UUID in
18-, 22- or 23-byte snapshots. Older firmware may still return `06`, which
does not identify a specific cause. Firmware integration and device testing
are pending.

### Recording activity and pause (unreleased)

Read activity from the existing control service. Reporting a pause works
independently of the optional [manual controls](#manual-ble-pause-and-resume).

| Condition | DEVICE_STATUS byte 2 | RECORDING_STATUS active | UUID | Extended duration |
| --- | --- | --- | --- | --- |
| No recording session | Applicable non-recording state | 0 | All zero | 0 |
| Capturing | 01 | 1 | Current session | Accumulating |
| Paused | 08 | 1 | Same session | Frozen |
| Resumed | 01 | 1 | Same session | Continues |

Keep the capture session and Stop available throughout a pause. A pause never
seals the file, starts a second session or makes the device available for a
second Start. Count captured media milliseconds only, excluding every pause.
Use unsigned little-endian bytes 18..21. Legacy 18-byte reads have unknown
duration. Do not infer zero from absence. Only Stop ends the session.

Commit both readable snapshots before notifying on Start, Pause, Resume and
Stop. Send a command's unchanged **six-byte result first**, including failures.
Older clients may complete a pending command on the first notification. The
updated SDK ignores 22- and 23-byte frames for command completion. It still accepts a
matching 18-byte legacy acknowledgment for Start or Stop only. Avoid
interleaving unrelated snapshots ahead of a result. A command result never
supplies a session UUID or elapsed time.

Earlier firmware using the fixed 22-byte format exposes a coherent read, including ATT Read
Blob at nonzero offsets. Latch one snapshot for the sequence. At negotiated
ATT MTU 25 or higher, notify the full 22 bytes. At MTU 23 or 24, notify the
18-byte prefix and let the host read the full value. Never send 19–21 bytes.
The six-byte result fits every supported link. Notify both characteristics
on pause and resume, even when the prefix and rounded duration are unchanged.

With the 18- and 22-byte formats, the generated RN runtime uses notifications as refresh hints. It brackets
a fresh DEVICE_STATUS read with two RECORDING_STATUS reads. Both snapshots
must agree on active, initiator and UUID, with a nonzero UUID for an active
session. Paused duration must stay fixed across that read. Reject regressions
within a session and contradictions between the two characteristics. No
sequence number exists on the wire, so a read cannot prove that no intermediate
transition occurred. Refresh after reconnect, missed notifications or a
conflict. Scope callbacks to the physical link and the selected account,
project and binding. A fresh read supersedes delayed notification payloads.

Verify old firmware with the updated client and older clients with the planned
firmware, including the handling of unknown device state 08 and 22-byte
notifications. Some older clients display unknown states as idle or inspect
UUID bytes as command outcomes. Qualify each supported client before enabling
pause on boards. The SDK changes alone do not establish firmware support.
See the [React Native API](frameworks/react-native/README.md#optional-recording-activity).

#### Atomic recording snapshot (23 bytes, unreleased)

Reuse `RECORDING_STATUS` (`B07A0002 / 0003`). A complete 23-byte READ identifies
the atomic layout. Bytes 0 through 21 retain their existing field definitions.

| Offset | Field | Encoding |
| --- | --- | --- |
| 0 | active | u8, 0 idle or 1 active; pause keeps it at 1 |
| 1 | initiated_by | u8, 0 local or 1 remote |
| 2..17 | recording_uuid | Existing 16-byte session identity in wire order |
| 18..21 | media_duration_ms | u32 little-endian, accumulated captured media time |
| 22 | paused | u8, 0 or 1; meaningful together with active |

| active | paused | State | Identity and clock |
| --- | --- | --- | --- |
| 0 | 0 | Idle | Zero UUID and zero duration |
| 1 | 0 | Recording | Nonzero UUID, accumulating duration |
| 1 | 1 | Paused | Same nonzero UUID, duration frozen until resume |
| 0 | 1 | Invalid | Reject the snapshot |

The audio owner publishes active, paused, initiator, UUID and capture-clock data
at one state transition. Sample the running media clock against that same
session. The BLE encoder copies the published observation, serializes each
field explicitly, and latches the bytes across an ATT long read. Commit the
snapshot before sending the existing six-byte command result. Reject invalid
booleans, an inconsistent UUID or clock, and a duration regression across
observations of the same recording. A failed confirmation leaves the outcome
unconfirmed.

The SDK discovers manual control through the separate read-only
`RECORDING_CAPABILITIES` characteristic once per physical connection. A replacement
connection, including one to the same device, obtains its own capability.
Each subsequent checkpoint needs one fresh recording READ. A device can publish
the atomic format with manual control disabled.

#### Recording format selection on BES1700

Start every physical connection in legacy format. In a complete 12-byte v2
`DEVICE_SETTINGS` READ, byte 11 is `00` for firmware without selection,
`01` for selectable legacy, or `03` for selected atomic format. Bit1 requires
bit0. Reserve all other bits and ignore them when reading. A valid v1 packet
or confirmed absence of the settings characteristic uses the legacy reader.
A malformed v2 value, permission failure or timeout cannot establish support.

On a provisioned, protected connection with actual ATT MTU ≥25, the SDK
selects on first recording use. Read settings, then on `01` write exactly
`03 01` with response to `DEVICE_SETTINGS` (PROVISIONING `0003/0006`).
Read settings again on the same connection. `03` enables atomic reads.
`01` retains legacy for this connection. Writing `03 00` restores legacy.
Both selections are idempotent. The independent CONTROL characteristic
`0002/0006` advertises manual recording commands.

The BES public stack may acknowledge a write before dispatching its business
callback. Serialize each selector with subsequent settings reads. Return `03`
only after the recording service can serve 23 bytes. A read returning `01`
must observe the final disposition of every preceding write. Ignore invalid
values, malformed selection frames and enable requests below MTU 25. Dispatch
the selector only for exactly two bytes starting with `03`. Keep the choice
in the connection context. Overlay byte 11 on reads and exclude it from
persistent settings, including after ordinary configuration writes.

| Actual ATT MTU | Unselected READ / notification | Selected READ / notification |
| --- | --- | --- |
| 23 | 18 / 18 | Unavailable |
| 24 | 22 / 18 | Unavailable |
| 25 | 22 / 22 | 23 / 22 |
| ≥26 | 22 / 22 | 23 / 23 |

Each BES read in this table fits one response without a Read Blob terminator.
An activity notification requests a fresh READ. On a short READ after verified
selection, check settings once. If it reports `01`, discard those bytes and
take a fresh legacy observation. A contradictory or missing confirmation
leaves the format uncertain until reconnect. A write whose ATT completion
cannot be established also requires a fresh connection. Disconnect releases
the selection. A recording active across disconnect retains its UUID and
media clock, including a frozen clock while paused.

### Manual BLE Pause and Resume

Read the optional `RECORDING_CAPABILITIES` characteristic
(`B07A0002-0006-1000-8000-00805F9B34FB`) over the same protected connection.
Version 1 begins with two bytes: version `01`, then capability flags. Bit 0 of
the flags covers Pause and Resume together. Return `01 01` when both commands,
session checks, six-byte results and coherent 22- or 23-byte recording reads work.
Otherwise return `01 00` or omit the characteristic. Readers ignore other flag
bits and appended flag bytes. Unknown versions and short values grant no controls.
A successful v1 read or confirmed absence is stable for that physical connection.
A generated RN client enables manual controls only when the link can also
write the complete 171-byte grant (ATT MTU ≥174). It can display a verified
pause below that threshold. A lost command receipt on an issued write
requires a fresh connection before another recording command can use a receipt.
A reconnect discovers capabilities again. Keep `DEVICE_STATUS[8] & 0x80`
exclusively for device-direct batch upload; status reports cannot grant recording controls.
Old firmware keeps its existing Start and Stop behavior. Clients can still
display Paused and offer Stop when support is absent. Never probe support by
writing a command.

| Operation | Single byte (hex) | Required source | Successful target |
| --- | --- | --- | --- |
| Pause | `12` | Recording `01` | Paused `08`, media time frozen |
| Resume | `13` | Paused `08` | Recording `01`, media time continues |

1. Serialize the attempt on the current BLE link. Read the coherent active
   session as described above. Require the capability, snapshots with duration,
   expected source state and the UUID selected by the user.
2. Obtain a [single-use recording grant](#recording-control-and-status).
   Recheck the link, capability, UUID and source after the grant
   returns. Duration cannot regress and must remain frozen while paused.
   Subscribe to `RECORDING_STATUS` before writing. Decode the Base64 grant
   and write its 171 bytes unchanged to `DEVICE_COMMAND`. Ensure the link can
   carry that write. Write exactly the single byte above to `RECORDING_CONTROL`.
   This manual operation requires no heartbeat registration or queued command.
3. Firmware applies the single-use checks above and keeps the active UUID
   unchanged across Pause and Resume.
4. Commit both readable snapshots before reporting success. Send the six-byte
   result first, including on rejection. Success is exactly `01 00 00 00 00 00`.
   Return failures with the current active byte, four zeros and a nonzero
   result code. After a transition notify both status characteristics.
5. The generated React Native runtime accepts results only after starting
   the control write. It ignores activity hints for command completion. After
   success it reads fresh activity again (one atomic snapshot or the legacy
   three-read check) and requires coherent activity
   with the same UUID, capability, target state and nondecreasing duration.
   With the App's current-binding check, only an explicit rejection of an
   active recording's grant (`01 00 00 00 00 04` or `01 00 00 00 00 05`)
   permits one automatic retry. Repeat the checks above on the same link,
   with the same source state, UUID and opcode, a new nonce and a new grant.
   Firmware must never apply the rejected command. Other rejections fail.
   A timeout, lost link or mismatched readback leaves the result unconfirmed.
   Refresh the display without resending. Never overlap attempts because
   six-byte results have no command ID.

### Signed cloud commands over BLE (command-grant-v1)

A bound device can receive the same queued cloud command from its Wi-Fi/4G heartbeat or from a nearby App over BLE. Both paths carry the same original ES256 compact JWS, command ID, action, parameters and expiry. The transport handles all eligible actions as opaque bytes. The cloud action registry selects the allowed delivery paths. The first BLE actions are `start_recording` and `stop_recording`. Pause, resume and trigger-upload use direct heartbeat. Find, OTA and reset keep their existing protocols. For the cloud endpoints and signed claims, see the [server contract](https://github.com/bota-dev/bota/blob/main/docs/protocols/direct-device-commands-v1.md#app-discovery-and-delivery-of-a-signed-command-command-grant-v1).

**Negotiation and relay.** Firmware advertises `direct_commands.version=1`, its current `binding_generation` and `direct_commands.ble_relay_profile="command-grant-v1"` on its own authenticated heartbeat once both the receiver and durable ACK recovery work. A capable App POSTs the relay profile, expected bound user and binding generation to the existing pending URI for non-claiming discovery. It skips discovery on an older server that only supports the legacy GET. It checks its current project, bound owner, device, generation, command ID, profile and expiry against returned metadata. The App calls `devices.relayCloudCommand(device, fetchEnvelope, signal)`. The SDK waits for the connection's authorization turn, reads a fresh, nonzero, 16-byte `AUTH_NONCE` (`B07A0005-0002-1000-8000-00805F9B34FB`) and supplies it and a cancellation signal to `fetchEnvelope`. The App uses them to request the envelope from the existing grant endpoint. After checking the response against the same account, device and binding, it returns the original HTTP `grant_blob` as the SDK's `grantBlob`. The SDK decodes standard Base64 once, sends the fragments and waits for the correlated transport result. Manual recording using the SDK grant-fetcher API shares the same connection's authorization turn. A reconnected device starts a new turn with its own nonce. Discard late grant responses after cancellation, timeout or connection replacement. Exclude both sides of the grant request from network captures and diagnostic logs. The App handles target metadata and the transient opaque string. Firmware opens the envelope and verifies the JWS.

**Transfer.** Allocate kind `0x09` on the existing `SIGNED_BLOB_V2` characteristic, `B07A0004-0007-1000-8000-00805F9B34FB`. Read the device's current signed-blob capacity from its 24-byte `CAPABILITIES_V2` (`B07A0004 / 0006`, u16LE at byte 8). Refuse a decoded blob larger than that capacity or 4096 bytes. Use the actual negotiated write capacity (at least 64 bytes, ATT MTU at least 67, attribute value at most 512 bytes). Subscribe to RESULT before the first write.

| Frame | Wire fields in order |
| --- | --- |
| Common prefix (8 bytes) | opcode u8, version `02`, kind `09`, reserved `00`, nonzero write ID u32LE |
| BEGIN `60` (42 bytes) | Prefix, total blob bytes u16LE, SHA-256 of the exact reassembled envelope (32 bytes) |
| DATA `61` | Prefix, offset u16LE, chunk length u16LE, that many bytes. Payload fits the write capacity minus 12. |
| COMMIT `62` / ABORT `63` (8 bytes) | Prefix only |
| RESULT `64` (10 bytes) | Prefix, result u16LE. Zero means accepted by this transport. |

Scope assembly to this connection, kind and write ID. Validate offsets, bounds, total size and digest before consuming a COMMIT. Retire incomplete assembly and the outstanding nonce on disconnect. Match the kind and write ID of the RESULT. The write ID is local to this transfer; use the signed `command_id` for operation identity. A lost RESULT, write timeout or disconnect can occur after the device received the complete envelope. Retry using discovery and a fresh nonce for the original unexpired command.

**Device verification and dispatch.**

1. Split the envelope into a 65-byte uncompressed P-256 encapsulated key (`04 || X || Y`) and ciphertext with a 16-byte authentication tag. Open with the enrolled device private key using HPKE base mode, DHKEM(P-256, HKDF-SHA256), HKDF-SHA256 and ChaCha20-Poly1305. Both info and AAD are empty.
2. The plaintext is `ASCII("BOTACMD1") || nonce[16] || original_JWS_ASCII || outer_signature[64]`. Verify the outer raw P-256 ECDSA `r || s` with SHA-256 and the environment's pinned `PK_grant` over every preceding plaintext byte. Match the live device nonce, consume it on acceptance and reject reuse. Route the inner JWS to exactly the same verifier as a device heartbeat.
3. Check the three unpadded base64url segments, ES256, protected type `bota-direct-command-v1` and locally trusted `kid=grant-{env}-1`. Verify the raw 64-byte signature over the original ASCII `header.payload`. Reject ambiguous fields and unsupported algorithms or keys. Match the signed environment, device ID, device key digest, current credential commitment and binding generation. The issuing server scopes the command to the current project and bound owner; the existing JWS has no separate project or owner claim. The device uses its provisioned binding and credential for that check. Require trusted Unix time with `iat <= now < exp` and `0 < exp - iat <= 3600` seconds. The App's time and metadata confer no authority. For direct delivery also match the outer command ID, type, complete parameters and deadline to the signed values.
4. After verification, serialize admission through the same journal as direct heartbeat. Look up the signed `command_id` **before** consulting the recorder state. Match the stored authority to the original JWS, independent of the BLE nonce, ciphertext and write ID. Return an existing result for a matching duplicate. Recover an existing execution intent from durable evidence, or report `failed` with `error.code="outcome_unknown"` if its effect cannot be determined. Reject a conflicting authority under the same ID. A second delivery of a completed start must recover the first result even if the recorder is already running.
5. Only for a new ID, find its supported handler and verify its permitted transport, exact parameters and local business preconditions. For start/stop the signed parameters are `{}`. Start requires an idle recorder and stop an active or paused recording. Unknown or disallowed actions produce no physical effect. Journal the verified intent durably before the side effect, then persist the real success or failure. Maintain one admission owner across recovery and execution. The cloud-envelope dispatcher must never fall back to a broad grant or send a manual recording opcode.
6. Once online, the device submits `POST /v1/devices/me/commands/{command_id}/ack` with its current device token and the recorded outcome. For a successful start or stop, include `{"status":"executed","result":{"recording_uuid":"<32 lowercase hex digits>"}}` using the actual recording's UUID. A failure carries `status="failed"` and `error.code`/`error.message`. Preserve unacknowledged results across disconnect and reboot. After a lost ACK response retry the same ID and result. The grant's expiry bars a new execution; the device can still reconcile its previously recorded result on its original binding. The App never sends a terminal ACK. A RESULT of zero, a successful GATT write, and a cloud row in `delivered` each leave the physical outcome open.

Manual Start/Stop (`0x10`/`0x11`) and [optional Pause/Resume](#manual-ble-pause-and-resume) (`0x12`/`0x13`) use the existing 171-byte recording grant and `RECORDING_CONTROL`. Those opcodes cannot identify which App UI or caller wrote them. Cloud-originated operations enter exclusively through the signed envelope on kind 9 or the device heartbeat. BLE capability enrollment must preserve the manual path for existing Apps.

**Offline interoperability.** The [fixed vector](protocol/vectors/command-grant-v1.json) contains public synthetic keys, a frozen test clock, a direct heartbeat item and the matching BLE envelope. Its test recipient scalar is 1. The example's `dev` label uses the vector's disposable signing key. Use these keys only in the offline fixture. DEV, Gamma and production builds must pin their respective environment's Grant public key. Decrypt the 839-byte envelope at the fixture time and recover the identical 670-byte JWS. Run `node --test tools/baseline/command-grant-v1-vector.test.mjs` from the SDK root to check the envelope, both signatures, the wrong recipient and modified inputs independently of the cloud issuer. Each target implementation should run the vector with its own crypto library before device testing.

**Staged qualification.** The backend's `BLE_COMMAND_RELAY_ENABLED` and the Demo build's `EXPO_PUBLIC_BLE_COMMAND_RELAY_ENABLED` default to false. Run the offline vector and local backend/App/SDK integration first. The test App build needs an SDK package that exposes `devices.relayCloudCommand` and its cancellable grant callback. An older package skips this path.

For a separately approved DEV hardware trial, use an opted-in DEV App build and bound test firmware that advertises the relay profile. Enable the server setting within the approved DEV scope. It applies to the environment, so confirm which devices are eligible or isolate the trial. Run the checks below on those actual builds. Broader rollout follows successful physical qualification and separate approval. The action registry continues to control which actions qualify for BLE at each stage.

- After capability enrollment on an authenticated heartbeat, keep the App online and start over BLE with device Internet disconnected. Verify one real recording and the matching UUID, restore Wi-Fi/4G and observe the device's own terminal ACK. Stop through the other path and verify the completed recording. Repeat with the two paths reversed.
- Start one manual authorization while a cloud grant is in flight on the same BLE connection. Verify each receives a fresh nonce and its own result. Repeat with a delayed grant response and a disconnect/reconnect; the late response must produce no write and the next authorization must proceed. With network inspection enabled, confirm the grant nonce and ciphertext are absent from its history.
- Offer one ID through both paths concurrently. Repeat after losing a BLE result, losing an HTTP ACK and rebooting mid-command. Verify one physical operation per ID and recovery of its original result, or an explicit unknown outcome without re-execution.
- Try an expired grant, untrusted time, reused nonce, changed binding/credential, different physical target and a command outside the handler policy. Verify zero physical effects. A legacy App's unfiltered poll must bypass signed commands; its intentional manual start/stop must still work.
- Exercise the lowest supported write capacity, an oversized envelope, invalid fragments or digest and interruption before COMMIT. Confirm that a transfer error creates no App ACK. Capture command ID, build, binding generation and the eventual device status for diagnosis. Exclude nonces, raw grants, credentials and recordings from shared logs.

### Marked BATCH Transfer

Reuse the existing encrypted-upload-v2 transfer. Transport integers in the
tables below are little-endian; this does **not** override endian rules inside
signed/encrypted documents. Keep those bytes opaque. UUIDs use RFC byte order;
never transmit a C struct. JSON u64 values remain decimal strings, not
JavaScript numbers.

Existing CONTROL_V2 message codes: `20` START, `21` WINDOW_ACK, `22`
RESUME_REQUEST, `23` CONFIRM, `24` ABORT, `25` LIST (hex). The common 12-byte
header is message type u8@0, protocol version u8@1, flags u16@2, transport
session ID u64@4. The transport ID is not the backend session UUID.

1. Read capabilities and establish the existing authorized upload context/owner.
2. Send LIST with `request_flags` u32@12 bit0 set to include marked entries; total LIST length is 16 bytes. Legacy flags=0 omits marked recordings.
3. A 96-byte directory entry has `completion_state=2` at byte 33 for marked recordings; native maps this to `markersRequired=true`. This means the audio is locally committed and marker metadata is required, **not** that cloud completion permits deletion.
4. Native provider first GETs saved marker authorization. Only an explicit pre-manifest 404 permits new admission; 403/409/5xx must not open another owner.
5. Send blob kind 5: audio authorization408 + capture context176 + marker authorization280 = **864 bytes**. It must match the exact recording/generation/session/owner and negotiated limits.
6. Transfer encrypted audio/manifest and all marker documents. Marker chunks are emitted before EOF. New START/RESUME replays the metadata; preserve exact documents and request identities.
7. After the audio manifest, submit the encrypted marker seal/pages to the backend. Await both durable final receipts. Send blob kind 6: audio receipt336 + marker receipt296 = **632 bytes**, then the existing CONFIRM flow. Keep existing audio-prefix hash semantics: hash the audio 408/336-byte prefix where required, not the whole marked bundle.
8. During kind6 COMMIT, firmware verifies signatures, context, owner and exact content, then persists/read-backs its authenticated local terminal before successful blob RESULT. CONFIRM separately rechecks identity and that terminal before deleting audio and subsequently sidecars. Incomplete/conflicting proof keeps the payload.

Signed blob wrapper (existing transport): BEGIN `60`, DATA `61`, COMMIT `62`,
ABORT `63`, RESULT `64` (hex). Common prefix: code/version/kind/reserved=0 at
bytes0..3, write_id u32@4. BEGIN length42 adds total_length u16@8 and
SHA256[32]@10; DATA adds offset u16@8, chunk_length u16@10 and bytes@12;
COMMIT/ABORT length8; RESULT length10 adds result u16@8. Enforce
write/session/connection identity, exact length/hash and negotiated MTU.
Fragment reception or blob RESULT is not a backend persistence proof.

### Marked Authorization, START and CONFIRM

All offsets below are absolute byte offsets. Transfer headers use protocol
version `2`; reserved fields and undefined flags are zero. Size checks precede
allocation. Before writing kind5, require maximum_signed_blob_bytes >= 864;
kind6 requires >= 632. Do not send a shortened bundle if the device cannot fit
it. The blob's SHA-256 covers the entire bundle, while START/CONFIRM retain
their original audio-prefix hashes.

| Bundle | Offset | Length | Opaque component |
| --- | ---: | ---: | --- |
| kind5 | 0 | 408 | Original audio authorization |
| kind5 | 408 | 176 | Capture identity/context |
| kind5 | 584 | 280 | Marker authorization, BOTAMRK1 kind `0x1003` |
| kind6 | 0 | 336 | Original audio completion receipt |
| kind6 | 336 | 296 | Marker logical completion, BOTAMRK1 kind `0x1002` |

Native SDKs relay these documents without possessing device/recipient keys.
Marker durable ACK kind `0x1001` is 208 bytes and cannot substitute for kind6.
Metadata document kinds are not CONTROL_V2 opcodes. Preserve the complete
backend-supplied bytes, including the request UUID, context digest and
signature; do not serialize parsed JSON back into a replacement document.

START (`0x20`, 128 bytes) uses the common 12-byte header followed by:

| Offset | Length | Field |
| --- | ---: | --- |
| 12 | 16 | Backend upload_session_uuid |
| 28 | 16 | recording_uuid |
| 44 | 4 | recording_generation u32LE |
| 48 | 32 | SHA-256 of the 408-byte audio authorization prefix |
| 80 | 4 | checkpoint_revision u32LE |
| 84 | 8 | next_ciphertext_offset u64LE |
| 92 | 32 | Persisted ciphertext prefix SHA-256 |
| 124 | 2 | window_packets u16LE |
| 126 | 2 | data_payload_bytes u16LE |

Require the existing exact 140-byte START_ACK and ATT MTU >= 143. A fresh
transfer uses revision/offset zero and SHA-256(empty) for its prefix. Resume
uses the durable checkpoint flow; do not infer a new owner from a transport ID.

CONFIRM (`0x23`, 84 bytes) uses the common header followed by:

| Offset | Length | Field |
| --- | ---: | --- |
| 12 | 16 | Backend upload_session_uuid |
| 28 | 16 | recording_uuid |
| 44 | 4 | recording_generation u32LE |
| 48 | 4 | owner_revision u32LE |
| 52 | 32 | SHA-256 of the 336-byte audio receipt prefix |

Subscribe to completion STATUS_V2 and ERROR on TRANSFER_V2 before CONFIRM.
Storage STATUS_V2 (000A, Read and Notify) returns exactly 24 bytes. After
successful receipt verification and device cleanup, retain the same terminal
snapshot for a read on this connection even after releasing transfer state.
Never relabel an old snapshot for another session. A failed or pending
cleanup cannot publish this successful result.

| Offset | Width | Successful completion |
| --- | ---: | --- |
| 0 | 1 | Version 2 |
| 1 | 1 | Phase 9 (COMPLETE) |
| 2 | 2 | Result 0, u16LE |
| 4 | 8 | Original transport session ID from CONFIRM, u64LE |
| 12 | 8 | Durable ciphertext bytes equal to the full sealed length, u64LE |
| 20 | 1 | Progress 100 |
| 21 | 1 | Transport profile 3 |
| 22 | 2 | Reserved, both zero |

For marked captures over BLE or local Wi-Fi, the generated React Native
host requires phase 9, result 0, profile 3, the active transport ID,
100% progress and the exact durable ciphertext length. After two seconds
without a terminal notification, the host reads STATUS_V2 once on that link.
Uncertain confirmation retains the checkpoint and both receipts for recovery;
never send legacy `0x07`, discard evidence or assume an error proves no deletion
occurred. A changed binding/connection/account invalidates stale callbacks.
Owner replacement is only through an authorized pre-manifest successor, with a
new session and increased owner revision. Marker IDs and content remain fixed.

```text
App/native -> Device: existing upload context; LIST(request_flags=1)
Device -> App/native: marked entry(completion_state=2), list end
App/native <-> Backend: recover/create exact marker authorization
App/native -> Device: signed blob kind5(864), START(128)
Device -> App/native: START_ACK(140), audio windows, manifest
App/native -> Device: durable-checkpoint WINDOW_ACK for each audio window
Device -> App/native: MARKER_CHUNK(0x4A): seal + all pages; EOF
App/native -> Backend: finalize audio manifest and submit exact marker batch
Backend -> App/native: final audio336 + marker296 receipts
App/native -> Device: signed blob kind6(632), COMMIT
Device: verify both receipts -> persist/read-back authenticated local terminal
Device -> App/native: signed-blob RESULT
App/native -> Device: CONFIRM(84)
Device: recheck exact identity + persisted terminal -> cleanup
Device -> App/native: exact-session completion result
```

### Marker Document Fragment (`0x4A`)

Device → native SDK on TRANSFER_V2. Minimum frame61 bytes; fixed header60 plus
at least one payload byte. One exact encrypted document per reassembly slot.

| Offset | Width | Field |
| --- | --- | --- |
| 0 | 1 | message_type=`0x4A` |
| 1 | 1 | protocol_version=`2` |
| 2 | 2 | flags |
| 4 | 8 | transport session_id |
| 12 | 4 | document_index, zero-based; 0 is seal, remaining indices are pages |
| 16 | 4 | document_count including seal; current bounds 2..4097 |
| 20 | 2 | chunk_offset in this document |
| 22 | 2 | document_length; current marked export bounds 200..402 |
| 24 | 2 | chunk_length |
| 26 | 2 | reserved=0 |
| 28 | 32 | SHA-256 of exact complete encrypted document |
| 60 | chunk_length | encrypted bytes |

Validate identity, index/count, offset/length overflow, permitted size,
contiguous coverage and hash; accept only byte-identical duplicate fragments.
Reject missing/changed/foreign fragments and preserve local evidence. Native
cannot decrypt the recipient envelope; successful reassembly does not
authenticate cloud persistence. Do not forward raw signed bundles/pages to JS.

This extension uses the existing v2 directory, kind5/kind6 and `0x4A`. It does
not allocate a separate INFO/READ/CHANGED GATT service or a BLE command to
create/edit markers. Document kinds and transport message codes occupy different
namespaces.

### Protected STREAMING and App Reads

App still uses the existing BLE start/stop commands. The firmware performs HTTP
START/grant verification, audio/marker upload, ACK verification, stop/seal and
finalization/refresh. This scope adds no BLE audio/marker write relay for
protected STREAMING.

Before either legacy App streaming entry point starts a relay, read fresh device
status and require `syncActive === false`. True, missing or failed reads cannot
select legacy relay. Firmware also rejects old BLE transfer starts during
protected ownership (`UPLOAD_BUSY`, hex20). Do not promise later BATCH recovery
for RAM-only capture.

App reads through its authorized Dashboard project context:

- `GET /dashboard/projects/:projectId/recordings/:id/streaming-status?session_id=:sid`: scalar progress. Revision/owner epoch are decimal strings. `open/sealing/sealed/aborted` describe marker metadata; sealed is not audio completion.
- `GET /dashboard/projects/:projectId/recordings/:id/markers`: published marker playback. Keep the returned revision for subsequent pages; seek original audio using exact media offsets. Pending, unsupported and verified-empty are distinct.
- New native SDK `createProtectedStreamingStatusBackend(options).getStatus(identity)` is an optional read facade requiring a matching native binary. Identity contains recordingId, sessionId, recordingGeneration and string writerEpoch. Demo currently uses its Dashboard API instead of importing this unpublished facade.

The device-only direct HTTP profile is separate from the App-facing BLE
protocol and is specified in the [direct STREAMING appendix](docs/firmware/protected-streaming.md).
Apps must not call its write endpoints with application credentials.
Its final response carries an audio296 proof, marker296 proof and exact
canonical snapshot; these are not the BATCH 632-byte receipt bundle. No signed
proof/key is part of the new JS status interface.

### Integration Verification

Verify: marked LIST negotiation; 864-byte admission; interrupted/replayed `0x4A`
and missing EOF documents; exact 632-byte receipts; wrong-owner rejection;
durable-terminal-before-delete; ordinary unmarked compatibility; 6/18/22/23-byte
recording status distinction; protected direct versus legacy BLE ownership;
pending versus final playback; account/project/binding changes cancelling stale
results.

This source contract was checked against the #201 firmware control/status/transfer
implementations and SDK protocol manifest/native providers. Integration acceptance
requires matching firmware/backend/native SDK builds, known-good wire fixtures
and negative cases. The implementation and release gates remain separate from
this documentation-only change.

Remaining delivery: target firmware/mobile builds and joint runtime validation;
WRGB board driver requires LED part, pins, polarity/control and calibration
facts. The logical marker feedback and protocol do not establish physical LED
operation. No deployment or feature activation is authorized by this document.

## Nearby Find over BLE (development contract, October 16)

Historical revision 1: the unreleased revision-2 section below supersedes its
shared nonce, generation baseline and version bytes. Keep this section for
explicit legacy compatibility only.

BRD51-22 / SD51-22 confirms App-initiated start and stop over BLE. This additive
profile requires matching SDK, grant issuer and firmware; existing published
packages and boards without both qualified actuators remain unsupported.

Service `B07A0009-0000-1000-8000-00805F9B34FB` appends to the current GATT table:

| Characteristic suffix | Name | Properties | Size |
| --- | --- | --- | --- |
| 0001 | FIND_CAPABILITIES | Read | 8 |
| 0002 | FIND_CONTROL | Write with response | 20 |
| 0003 | FIND_STATUS | Read, Notify | 24 |
| 0004 | FIND_GRANT | Write with response | 193 |

Capabilities bytes: version=1 at0, flags at1 (bit0 start, bit1 stop; both required),
maximum seconds=30 at2, default seconds=10 at3, reserved zero at4..7. Advertising
support requires both qualified LED and haptic adapters. Service presence alone
is not capability. Grant writes require ATT MTU >=196; no silent fragmentation.

Control bytes: version=1 at0, action at1 (1 start, 2 stop), duration seconds at2
(start1..30, stop0), reserved=0 at3, random nonzero request ID[16] at4..19. No
recording opcode or transfer capability is reused. Generate a fresh ID for each
explicit action; never replay start after uncertain delivery/reconnect.

Status bytes: version=1 at0, active0/1 at1, result at2, reserved=0 at3,
request ID[16] at4..19, remaining milliseconds u32LE at20..23 (0 when inactive).
Result: 0 success, 1 unsupported, 2 busy, 3 invalid authorization, 4 expired,
5 invalid request, 6 actuator failure, 7 interrupted. Start success means both
actuators have begun, not that the full duration completed; timeout later reports
inactive with the start ID. Stop success means inactive, including a no-op, and
uses the stop ID. Subscribe before writing and match the exact request ID.
Reads reconcile the current indication; disconnected or lost reports are unknown.

`POST /v1/devices/:id/find-grant` (or the project Dashboard equivalent) takes
`nonce_d` (32 hex), `request_id` (32 nonzero hex), `action` (start/stop) and
`duration_seconds` (start1..30/default10; stop0). It requires a currently bound,
enrolled device and project write authority, but no recent cloud heartbeat.
The application backend supplies its authenticated `expected_end_user_id`; the
issuer compares it and optional `expected_binding_generation` under the device
lock. Never trust a client-supplied owner.

The returned 193-byte blob is HPKE enc65 + ciphertext112 + tag16 using the
existing P-256/HKDF-SHA256/ChaCha20-Poly1305 grant cipher suite. Signed plaintext
is48 bytes: version3@0, find-only scope0x20@1, AUTH_NONCE[16]@2, iat u32BE@18,
exp u32BE@22, current backend binding generation u32BE@26, request ID[16]@30,
action@46 and duration@47. ECDSA-P256/SHA256 raw r||s64 follows plaintext inside
the encryption. TTL is60 seconds; signature covers all48 bytes. It is distinct
from recording/reset/OTA grants. Devices require valid time and the exact fresh
connection nonce, retire authority on credential changes, and consume an accepted
grant for only the exact action/ID/duration. Firmware fences queued execution to
the local credential revision; backend generation is signed issuer context, not
an independently stored firmware generation. Stop also requires authorization.

One nonblocking device controller owns both channels. Historical revision 1
rejects recording, upload, reset, OTA and unsafe power states; stop is admitted
during recording. Current completed-file behavior is defined under revision 2.
A local timer stops after the bounded duration despite disconnect/background.
Stop cancels already-queued starts and only removes find feedback. Recording and
safety preemption stop finding before higher-priority effects. LED white200/200ms
and haptic300/700ms follow Device Feedback Design; absent board mapping must
return unsupported instead of synthesizing success. No new sound is introduced.


## Nearby Find revision 2 (unreleased, October 19)


Keep the 193-byte encrypted Grant and 20-byte Control layouts. Revision 2 uses
signed Grant version 4, Control/Status version 2 and capability version 2.
Legacy version 3 Grants are issued only for explicit legacy clients; revision 2
firmware rejects them. No fallback from revision 2 to legacy authorization.
Status result values 0–7 retain their meanings. Only version 2 uses byte 3 for
reason: 0 none, 1 low_battery, 2 battery_unavailable, 3 recording,
4 upload, 5 reset, 6 ota, 7 binding_changed, 8 authorization_expired.

Append B07A0009 characteristic suffixes 0005 (Find challenge, read 16),
0006 (binding challenge, read 16), 0007 (binding confirmation, write 184),
0008 (binding ACK, read 104). Existing handles remain unchanged.
Capabilities: byte 0 = 2; byte 1 bits 0/1 START/STOP require both real actuators,
bits 2/3/4 isolated challenge/trusted binding/reasons; byte 2 = 30, byte 3 = 10,
byte 4 = binding ready (0/1); bytes 5–7 zero.

Each challenge has an original 60-second monotonic lifetime. Reading an unexpired
challenge returns the same value. Reading after consumption or expiry obtains a
new challenge and invalidates the previous Find slot. Every Grant attempt consumes
its challenge, including rejection. Control consumes its exact-action slot before
queueing. Execution must still precede both original monotonic deadline and signed
expiry. Disconnect and credential changes invalidate Find state; other authorization
flows neither consume nor clear it. START is never replayed after uncertain delivery.

## Trusted current binding

After existing binding commit, the server signs a separate confirmation against
the current active token and binding transaction. New tokens store the existing
domain-separated SHA-256 credential commitment, never a recoverable token.
Legacy tokens without that commitment require rebind; absence never means generation 0.

Confirmation bytes: magic `BOTABND1` at 0–7; version 1 at 8; environment at 9
(0 dev, 1 gamma, 2 prod); reserved zero 10–11; generation u32BE at 12;
issued/expiry u32BE at 16/20; device binding challenge 16 bytes at 24;
credential commitment 32 bytes at 40; SHA-256(raw PK_D x||y) at 72;
first 16 bytes of SHA-256(UTF-8 binding-attempt ID) at 104; backend ECDSA-P256
raw r||s signature over bytes 0–119 at 120. Expiry = issued + 60 seconds.
The commitment uses `bota/enc-v2/credential/v1\0` + u16LE token length + token.

Device verifies signature, device/environment/challenge/time and current credential
commitment, then saves the complete signed confirmation in a separate VM record,
reads it back and compares it before acknowledging. Existing provisioning storage
is unchanged. Repeated exact confirmation produces the same acknowledgement body;
failed/partial writes fail closed. Reboot revalidates signature and current credential
commitment; install expiry does not revoke an already durably accepted binding.
ACK: `BOTABAK1` (8), SHA-256(confirmation) (32), device ECDSA-P256 signature (64)
over the first 40 bytes. The backend verifies ACK against the current locked binding
and token. Retry ACK without replaying Control; an expired delivery starts a fresh
binding challenge/confirmation. A newer generation cannot be overwritten by an older
one for the same credential. Find acceptance and execution compare confirmed
generation, current credential commitment and local credential epoch.

Offline devices cannot instantly detect cloud unbind. Authorization expires within
60 seconds and active indication is bounded to 30 seconds. No claim of immediate
offline revocation is made.

## Safety and compatibility

START requires a valid battery sample younger than 60 seconds and battery >20%,
including while charging. Low/unknown battery stops active indication. Valid STOP
bypasses all START-only busy/power checks. Completed-file transfer alone must
never reject or preempt Find. Keep the legacy upload reason readable for older
firmware. An active or paused recording (including live streaming), Reset, and
OTA take priority. Starting a new recording ends any active Find indication. Unsupported actuator hooks remain unsupported until board integration is
verified; no fake success and no invented GPIO allocation.

SDK serializes Find transactions per connection, bounds authorization waiting,
rejects connection replacement, negotiates revision 2 and transports confirmation
and ACK after normal bind or before first Find. Failure of this additional handshake
does not roll back a successful normal binding. Old firmware remains on the explicit
legacy path; old SDKs reject revision 2 without writes. Apps use real SDK capability
and reasons, with no result-8 guessing or unverified package-version upgrade.

## Required evidence

- Fixed 193/20-byte vectors across server, Rust SDK and firmware.
- Challenge ages 59/60/61 and 90 seconds, delayed HTTP/queue, interleaved recording,
  Reset and upload authorization, wrong action, duplicate and failed attempts.
- Battery 19/20/21, charging, invalid/stale samples, and STOP under each START block.
- Rebinding, stale generation, repeated confirmation, lost ACK, interrupted save,
  reboot and legacy storage; no execution using an unconfirmed baseline.
- Compatibility, actual published SDK installation, target build, physical light
  and vibration start/stop/preemption, and cloud command controller/ACK delivery.
### Direct-cloud use of Find revision 2 (unreleased)

Direct firmware may offer `find_authorization: {protocol_version: 2, nonce_d}`
in an authenticated heartbeat only when both actuators and current binding are
available. The server returns at most one atomically claimed Find command with
`find_grant_blob` (Base64, 193 bytes), retaining the same Grant/Control layout.
Its request ID is SHA-256(ASCII `bota/find/cloud/v1` + NUL + UTF-8 command ID)[0:16].
The Grant expires at the earlier of command expiry and issuance +60 seconds.
STOP has priority and cancels still-pending START; delivered START is not replayed.

The device verifies that authority then queues the same controller, fenced by
credential epoch, trusted binding and original deadline. An additional eight-second
queue deadline prevents late activation after the heartbeat worker gives up.
Cloud processing leases the Find transaction against BLE replacement; a connected
BLE session suppresses cloud offers. Normal recording/Reset/upload slots remain
independent. START ACK confirms dual-actuator activation, like BLE active status;
STOP confirms inactive. Neither HTTP delivery nor idle heartbeat proves success.
Nearby SDK BLE Find remains a separate user action; do not use cloud as automatic
fallback after an uncertain BLE START. Legacy relay-pending clients do not consume
these cloud Find commands. Physical board support and coordinated release remain
required; the weak unsupported adapter does not advertise cloud Find.

## BLE Advertising Name

The approved Complete Local Name is `<model name> <SN suffix>`: the canonical
model name, one ASCII space (`0x20`), then the last four characters of the stored
manufacturing serial, preserving case. For serial `EVFXXW67KP`:

| Manufacturing model | Complete Local Name |
| --- | --- |
| Bota Pin | `Bota Pin 67KP` |
| Bota Note | `Bota Note 67KP` |
| Bota Pin Pro | `Bota Pin Pro 67KP` |

Missing, fewer-than-four-character, invalid or unterminated manufacturing serials
use the model name only. The optional stored display-name override is no longer
used for this standard name. Names are resolved during BLE initialization;
manufacturing changes require the existing restart/reinitialization path.
These names fit the normal scan response alongside existing manufacturer data.
No GATT UUID, manufacturer-data layout, full serial value or wire version changes.

The SDK exposes the advertised name as display metadata. It can probe a cached
model-only name after a suffix is added, or the corresponding unsuffixed name
after rollback. An old custom display name can probe a canonical name carrying
the expected suffix. Candidates with colliding suffixes must still be rejected
unless a fresh GATT read matches the **entire** expected serial. The suffix is
never a binding identifier or authorization proof.

This is an unreleased source contract. See the
[cross-repository checklist and evidence](docs/parity/ble-advertising-name.md)
for generated-runtime, firmware and physical qualification status.

## Project country synchronization

The [external firmware design](docs/firmware/regulatory-country-integration.md)
replaces the earlier integration direction with versioned Project country settings,
one readable server-signed document, existing SIGNED_BLOB_V2 and heartbeat delivery.
It preserves two-stage binding and encrypted BOTATOK1. Confirm selects the latest
Project country; later changes synchronize without rebinding. The target has no
new BLE service, country nonce, device-signed ACK or permanent country lock.

Read the [country-config v1 wire contract](protocol/country-config-v1.md) and
[shared vector](protocol/vectors/country-config-v1.json). Rust validates the fixed
264-byte package. The generated-JS control facade in beta.28 and the
[unreleased mobile setup sessions](docs/secure-wifi.md) send kind 8
through the existing transport and require ATT MTU >=67 plus an exact
firmware-version match.
The old B07A000C facade rejects before I/O; its UUIDs remain reserved and old
BOTAREG1/BOTARAK1 bytes are not reinterpreted. Publication, paired backend/App
adoption and external BES qualification remain separate.
New token installation stays encrypted-only; historical completed bindings are
not forced to rebind. Country failure after confirm does not undo ownership.

## Cloud-initiated enterprise WiFi (unreleased)

The [managed WiFi v2 contract](protocol/managed-wifi-v2.md) defines direct-cloud
configuration delivery without a firmware capability or nonce in the first
heartbeat. Supporting firmware validates and persists the encrypted snapshot,
then confirms durable storage even if WiFi cannot connect; unsupported firmware ignores the
optional extension. Enterprise WiFi uses only v2; the retired v1 nonce path is
not supported.

After confirmation, ordinary heartbeats omit WiFi state and the cloud stops
repeating the snapshot. Configuration changes or explicit journal-loss recovery
restart delivery. This path is firmware-to-cloud HTTPS. It adds no SDK operation, GATT service or
BLE relay of enterprise credentials, and does not change personal WiFi setup.
Delivery, durable storage and successful connection are distinct outcomes.
The external firmware team owns receiver integration and physical acceptance;
this reference and its synthetic vector do not establish installed support.

## Unreleased device credential envelope

The encrypted-token candidate uses the append-only B07A000A service and existing
provisioning result notification. See [the canonical v1 wire contract](protocol/device-token-v1.md)
for cryptography, bounds, trusted enrollment and rollout prerequisites. This is
source documentation, not a published-runtime or physical-device qualification.

## Local WiFi encrypted-v2 source preview

Profile 2 (2026-10-29) is mandatory. Read [Minimal Control Security](protocol/local-wifi-control-v1.md)
for the exact signed HPKE grant, existing nonce ordering, kind 7 allocation,
509-byte envelope, direction-separated AEAD and expiry checks. Earlier profile-1
capabilities and assumed secure-BLE callbacks are superseded; original payload
fields, recording identity and receipt authority retain their meanings.

The [optional HTTPS handover contract](protocol/local-wifi-handover-v1.md)
covers a negotiated pilot for one ordinary BATCH recording. Only after a
committed takeover may the transfer continue without BLE and beyond the
current cloud lease. Keep kind 7 at 300 seconds for admission. The separate
signed deadline is bounded by the recording grant and two hours from N2.
The SDK's 240/270-second schedule never triggers firmware shutdown.
Before LINK_OPEN, the coordinated app and backend must durably register the exact
managed manifest. Seven days without progress suspends periodic retries. This
does not extend device access or permit firmware to remove the source.
Only the matching persisted receipt and accepted CONFIRM authorize cleanup.
Existing profile 2 peers still require BLE. See the
[integration checklist](docs/parity/local-wifi.md#https-handover-integration-checklist).

Unreleased allocation: `B07A000B-0000-1000-8000-00805F9B34FB`.
Append capabilities `0001` (read, 16 bytes), control `0002` (write with response)
and event `0003` (indicate), using the same UUID suffix. Existing handles and
24-byte v2 capabilities do not change. The service is not yet wired into the
reference GATT runtime and must not be advertised before secure BLE/AP/TLS
integration is qualified.

| Message | Code | Bytes |
| --- | --- | --- |
| LOCAL_LINK_OPEN / QUERY / CLOSE | 0x10 / 0x11 / 0x12 | 12 |
| LOCAL_PREPARE | 0x30 | 84 |
| LOCAL_FINISH | 0x31 | 124 |
| LOCAL_LINK_STATE | 0x90 | 16, or up to 159 when ready |
| LOCAL_PREPARED / EOF | 0xB0 / 0xB1 | 128 |

The canonical manifest defines layouts. All frames reuse the original v2
header and nonzero transport `session_id`; original upload/recording UUIDs,
generation, owner revision and hashes keep their original meanings.
MANIFEST_CHUNK 0x43 remains on the original v2 transfer characteristic.
Channel `local_wifi` is signed value 4 / authorization bit 0x08; channels 1..3
remain unchanged. Ordinary BATCH uses the original authorization and receipt.
The optional marked path below requires an independent firmware capability.

The reference admission helpers require the original exclusive recording owner.
Open channel 4 durably before PREPARE; replay manifest metadata from offset zero.
Join the HTTP reader before FINISH. FINISH neither deletes nor advances BLE
checkpoints. Only validated, persisted original receipt plus CONFIRM permits
cleanup. Clear the volatile admission on control lifetime change and reopen the
same durable owner using a fresh transport ID. Link credentials, authorization,
Range, expiry and radio cleanup still require target integration; these helpers
do not establish a secure BLE session or provide a network server.

The SDK source now has a shared local receiver and JS host branch inside the
original v2 workflow. It validates Range/ETag and durable file recovery before
FINISH, waits for OFF after CLOSE, and preserves the original cloud receipt gate.
Explicit SDK/managed-provider selection is available in source. Composed tests
use simulated OS/device effects. Native join/TLS IO and the optional JS/OS bridge
are implemented in source; actual secure BLE, App permission/UI integration and
phone/firmware acceptance remain pending. Production firmware is externally owned.

### Optional Highlight relay for local WiFi

Proposed read-only characteristic `B07A000B-0004-1000-8000-00805F9B34FB`,
exactly one byte `01`. Confirm this allocation with firmware before rollout.
Keep the 16-byte profile-2 value and existing handles unchanged. Only check the
extension for marked local transfers (`completion_state=2`). Absent, malformed
or unknown versions leave BLE available. Never send marked audio as ordinary.

1. Reuse the marked BATCH identity and 864-byte kind 5 bundle with signed
   channel mask `0x08`. Wait for success, then read a fresh nonce and install
   kind 7. Keep the original control proof and `LOCAL_PREPARE`.
2. On the existing storage transfer characteristic push `0x43` manifest then
   `0x4A` seal and all pages for the same transport ID, in order, from zero.
   Each frame is at most 182 bytes (60-byte marker header, up to 122 data
   bytes). Pace the burst for up to 32 early frames. Once the host verifies
   the manifest it can buffer up to 1024 marker frames while writing to disk.
   The control indication `LOCAL_PREPARED` can reach the host after early storage frames.
   There is no marker request opcode or marker HTTP resource.
3. The host checks all offsets, hashes and document counts (seal plus 1–4096
   pages), flushes and reads back each document before `LINK_OPEN`. On failure
   stop and replay the entire metadata set on the next PREPARE. Only verified
   audio prefixes may resume by Range. Keep TLS, FINISH/EOF and CLOSE/OFF.
4. After leaving the hotspot, the host publishes the audio and manifest then
   sends the marker batch. Reuse the marked 632-byte kind 6 and CONFIRM rules
   above. Firmware must verify and durably record both final receipts for
   this owner before accepting CONFIRM for deletion. Retain audio and sidecars
   on partial proof, mismatch or interruption. An audio receipt alone, a
   marker ACK, FINISH or OFF never permits deletion of a marked recording.
5. On successful cleanup, report `STATUS_V2` on the storage service (000A).
   For marked local transfers the host waits for phase 9, result 0, profile 3,
   the same transport ID, 100% progress and the exact durable audio length.
   A missing notification allows one status read on the same link. An absent
   or conflicting terminal leaves the local checkpoint and marker files intact.

See [source conformance](docs/parity/local-wifi.md) and the
[complete field/security contract](../internal-docs/device/App-Local-WiFi-Protocol-Contract.md).
