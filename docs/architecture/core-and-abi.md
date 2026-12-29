# Rust core and native ABI

Read this before you change `core/device-sdk-core`, `bindings/`, the protocol
manifest, or a host effect. The platform documents describe how each host runs
the effects.

## Protocol facts and generated code

- Stable wire facts such as service UUIDs, characteristic UUIDs, opcodes, packet
  types, field layouts, and size limits live in
  `protocol/manifest/device-protocol.yaml`. Rust constants are generated into
  `core/device-sdk-core/src/generated/protocol.rs`, and the GATT service and
  characteristic UUIDs into `ProtocolIdentifiers` for the Android and Apple SDKs
  and `frameworks/web/src/protocolIdentifiers.ts` for the Web SDK; edit the
  manifest and run `cargo xtask protocol generate` rather than editing generated
  code. `scripts/protocol-identifiers.test.mjs` fails when Android, Apple or Web
  source copies one of those UUIDs by hand.
- Keep protocol facts in `protocol/manifest/`. Do not edit generated constants
  by hand.
- Recording-control fixtures freeze both the 18-byte state notification and the
  6-byte command result whose result code is byte 5, including the legacy
  one-byte fallback used by React Native `0.0.65`.

## Models and errors

Core models are owned Rust values with no platform Bluetooth types. Unknown wire
enum values remain representable for forward compatibility, validated device and
recording identifiers cannot be constructed from malformed input, and connection
settings preserve immediate-off (`0`) versus always-on (`-1`). Stable errors
expose a machine code, operation, retryability, optional protocol status, and
diagnostic detail; callers branch on the stable fields rather than platform
error text.

## Wire reads and writes

All untrusted wire reads pass through the bounded cursor in
`core/device-sdk-core/src/protocol/cursor.rs`. Decoders return structured errors
for truncated or unknown packets and are covered by language-neutral fixtures
plus deterministic arbitrary-length input tests. Unknown device states,
connection types, WiFi results, and status bytes remain available as raw values
in the core; compatibility fallbacks belong at the platform facade boundary.

Serializers are typed and capacity checked before producing transport effects.
They normalize model constraints such as removing cellular from Bota Note,
preserve unknown heartbeat-mask bits, and keep the wire distinction between
immediate-off (`0x00`) and always-on (`0xFF`). Positive legacy timeout values
match the React Native baseline by rounding down to 10-second units with a
minimum encoded value of one. Provisioning payload chunking rejects data that
would exceed the one-byte chunk-count limit.

## Workflow engine

- Workflow coordination uses the command/event/effect boundary in
  `core/device-sdk-core/src/engine/`. Commands are authorized against explicit
  host capabilities before effects can be built. `WorkflowEngine` permits one
  active command owner, gives every effect a monotonic request ID, and rejects
  stale callbacks or mismatched cancellation IDs. Platform callbacks enter as
  typed host events carrying the completed request ID, while every requested
  host effect also carries an operation and cancellation ID. Persisted
  checkpoints intentionally cannot contain credentials, presigned URLs, private
  keys, file paths, or recording payloads.
- One workflow owns the core engine at a time; hosts preserve request and
  cancellation IDs when returning callbacks.
- Add new ABI effects to the exhaustive `CoreEffect` and `HostEffectExecutor`
  switches. Never route a new kind through a default branch.

Discovery and connection reducers preserve the React Native reference behavior:
manual selection always verifies serial identity, reconnect prefers an exact
saved peripheral ID or advertised address, and serial fallback probes one Bota
candidate at a time after the scan window. Mismatches are disconnected before
the next probe, and checkpoints retain only stable identity, phase, retry count,
and candidate index.

## Recording transfer

Recording transfer uses an opaque host sink: the core orders truncate, append,
checkpoint, final integrity verification, final ACK, and device delete without
persisting file paths or payload bytes. Firmware restarts a resumed transfer at
sequence zero, so the reducer skips sequence numbers already represented by the
durable checkpoint before appending new data. Notifications arriving during
START completion or durable append wait in a bounded FIFO (256 packets, 128
KiB); overflow fails without confirming device deletion. Final ACK, NACK and
Abort use the writable `TRANSFER_CONTROL` (0404), not the notify-only
`RECORDING_TRANSFER` (0403).

Recording transfer owns sequence/checkpoint decisions; native hosts own the
durable sink and validate the final checksum before device deletion. Encrypted
batch transfer writes the 32-byte ephemeral public key, 4-byte salt, and
two-byte plaintext-length-prefixed ciphertext chunks directly to that sink.
Reject mixed plaintext/encrypted sessions and encrypted chunks received before
their session header.

A generated React Native batch append is bounded: the core may join buffered
contiguous legacy DATA packets into one append of at most 32 KiB.

## Upload ownership

Upload handoff does not carry presigned URLs or credentials. The application
supplies opaque upload-session and destination IDs, while the reducer reads
fresh device status to decide ownership. Busy, detached, and unreadable states
preserve device ownership; only a fresh `sync_active=false` result can emit a
Bluetooth-fallback notification for the application to act on.

Direct-upload fallback requires a fresh inactive device status; busy, detached,
and unreadable ownership never authorize Bluetooth fallback.

## Firmware update

- Firmware images live in a host-owned blob named by an opaque numeric download
  ID. The core sees one bounded chunk at a time and checkpoints only version,
  phase, byte count, sequence, and retry count.
- The reducer keeps one outstanding window. Reply parsing is scoped to the
  current END submission and base sequence. In legacy mode the core checkpoints
  at eight-packet boundaries and the tail. A negotiated transfer checkpoints
  receiver commits. Neither checkpoint permits partial BLE resume. See the
  [window protocol](../../FIRMWARE_PROTOCOL.md#windowed-ble-firmware-upload-unreleased).
- Current firmware recreates `update.ufw` on `UPLOAD_START`, so recovery reuses
  the downloaded blob but restarts BLE delivery at offset zero. After CRC
  acceptance, the expected reboot disconnect enters the existing reconnect
  reducer and the workflow completes only after reading back the requested
  firmware version.
- Firmware retries reuse the host blob but restart BLE delivery at sequence and
  offset zero; current firmware does not support partial Bluetooth OTA resume.
- OTA reboot recovery retries transient discovery/connection failures within one
  two-minute deadline. Transfer-status loss is recoverable only after successful
  image verification; earlier failures remain terminal. Never equate ACK,
  expected disconnect or a phone Bluetooth toggle with installed-version proof.
  See the
  [Android OTA review](../parity/android-write-completion.md#normal-preview-build-and-reboot-recovery--october-9).
- After successful image verification, transient discovery or connection
  failures retry after one second within the same two-minute deadline. Identity
  and target-version read-back remain required.

## Device logs

Device-log streaming has one pending or active owner in the workflow engine. The
reducer subscribes before sending the firmware start command, forwards only
sanitized complete lines from the shared decoder, and sends stop before
unsubscribe on user cancellation. A physical disconnect releases host
subscription state without attempting a BLE stop write. Firmware that rejects
the diagnostics start command returns stable `feature_unavailable`; transport
loss remains a retryable connection error.

Device logs subscribe before start, have one workflow owner, and use the shared
bounded decoder; disconnect cleanup must not attempt a BLE stop write.

## Project country and secure Wi-Fi

ABI v1 protocol packets `0x0531` through `0x0536` validate a country document,
validate Wi-Fi capability, begin, finish or cancel a secure exchange, and
validate link security. Rust reuses the country parser and Wi-Fi v2/v3 codec.
The high-level native sessions supply optional field 233
(`COUNTRY_DEVICE_ID`) to match the captured backend ID against the document.
Low-level callers without that field retain the original metadata checks.
Country delivery returns kind 8 for the existing signed-blob writer. Firmware
owns signature verification and persistence.

Each engine retains at most one pending reply key. Begin returns an opaque
handle, grant chunks and encrypted credentials. Ordinary status notifications
do not complete a request. A protected result consumes the pending operation.
Cancel only clears the matching handle. A bounded 60-second history rejects
reused request IDs in this engine, including reconstructed grants. Firmware
remains authoritative across engine lifetimes. Native adapters own transport
identity, capacity, subscriptions and expiry. See the [integration guide](../secure-wifi.md).

The additive protocol encode packets use the same validated field view.
`0x0537` builds a saved-network probe or decodes capabilities. Secure begin
and finish also carry list and forget. A partial authenticated list keeps its
handle until the final fragment, error or cancellation. `0x0538` distinguishes
recording activity snapshots from command results, checks grant capacity
and negotiates the recording format. Recording command values 3 and 4
request pause and resume. The OTA grant check is command 6.
`0x0539` owns a [local transfer](../parity/native-transfer-abi.md).
Omitting field 246 on encrypted transfer preserves the BLE route.
Fields 256–268 extend the same packet kind for separate marker and handover
capabilities, document readback, scoped delivery journals, authenticated
HTTPS control and fenced cloud recovery. These fields do not change ABI layout.

## C ABI

- Native facades call the Rust reducer through a manually owned C ABI with
  opaque engine handles, borrowed inputs, explicitly freed SDK-owned outputs,
  and stable numeric request/cancellation identity. UniFFI `0.33.0` remains a
  non-shipping comparison spike only. The shipping boundary uses versioned typed
  field-list packets; the JSON smoke envelope remains comparison tooling and is
  not a public serialization contract. See
  [`ADR 0001`](../adr/0001-command-event-host-boundary.md) and the
  [`FFI evaluation`](../spikes/ffi-boundary-evaluation.md).
- The shipping ABI implementation lives in `bindings/device-sdk-ffi` and exports
  only versioned `bota_device_sdk_v1_*` symbols. Its opaque engine lifecycle and
  structured error ownership are frozen. All released core workflow commands,
  plus the contract-only Encrypted Upload v2 command, enter through
  `bota_device_sdk_v1_engine_start`, use stable numeric field and capability
  IDs, reject unknown or duplicate fields, and retain the core's model
  validation. Every current host effect and workflow notification leaves through
  the ordered `bota_device_sdk_v1_engine_poll_output` queue as one explicitly
  freed packet. Durable checkpoints are versioned opaque bytes to native
  storage, not platform-visible reducer models. All current BLE, timer,
  persistence, host-material, recording-sink, firmware-blob, secure-storage, and
  network callbacks return through `bota_device_sdk_v1_engine_dispatch`; the
  additive v2 surface carries only identifiers, bounds, opaque registration IDs,
  checkpoint metadata, and digests—not ciphertext or cryptographic documents.
  Operation, request, and cancellation ownership are checked before the reducer
  advances. The ABI's typed protocol decode/encode entry points delegate status,
  recording-list, recording-state/result, recording-control opcodes, transfer,
  OTA, provisioning, connection-settings, and device-log formats to the shared
  core. Fragmented log state is scoped to the engine handle, and unknown wire
  enum values remain numeric fields rather than being discarded.
- The public header exposes Swift-importable typed numeric constants and a Clang
  module map. Standalone C and Swift programs compile and run against the
  shipping static library in CI. The old generic JSON C workflow exports have
  been removed; BLE workflows retain the typed packet ABI.
- Native facades use the manually owned opaque C ABI selected in ADR 0001;
  UniFFI `0.33.0` exists only in the non-published comparison spike.
- ABI v1 numeric meanings and ownership rules are frozen by
  `release/evidence/1.0.0-alpha.1-native-abi.md`; facade work may add Swift or
  Kotlin types but must not redesign the C boundary.
- ABI v1 is frozen: existing symbol names, packet-kind values, field meanings,
  ownership rules, and status/error values are additive only. The exact tested
  revision and header digest live in
  `release/evidence/1.0.0-alpha.1-native-abi.md`. This freeze is an interface
  milestone, not an Android support claim.

## Speech policy boundary

- The optional speech module has a separate `bota_device_sdk_v1_speech_*` owner.
  It projects the existing Rust `SpeechClient` through bounded UTF-8 JSON
  metadata, using the same configuration/command/update contract as Web/WASM and
  generated React Native JS. It does not occupy the BLE workflow engine. Swift
  and Kotlin/JNI serialize access and terminal close; invalid input or policy
  failure retires the owner, and native hosts must silence media and cancel
  pending IO on any error. Outputs are copied before their independent Rust
  allocation is freed and erased. JNI uses standard UTF-8 byte arrays,
  preserving supplementary characters and NUL. No audio, RTC objects or
  project/provider secrets cross the policy boundary.
- Platform adapters still own capture, permission, playback, actual buffer
  clearing and lifecycle; Flutter must delegate these to native facades through
  Pigeon. The confirmed first speech delivery covers every supported family in
  the [platform matrix](../../README.md#supported-platforms). Native policy
  bindings alone do not expose a complete speech facade or establish published
  media support.
- Apple and Android additionally have source-preview `SpeechSession`
  orchestrators with typed metadata, independent capture/playback owners,
  authenticated host callbacks, caption recovery, source finish and bounded
  terminal cleanup. It executes the same policy through the C ABI / JNI.
  Optional Apple `apple-speech-livekit` and Android `speech-livekit` source
  modules connect microphone capture and authorized remote PCM to native
  playback, with muted built-in playout, bounded buffers and joined cleanup.
  Flutter's optional `BotaSpeechClient` delegates through typed Pigeon channels
  to per-engine native speech owners. Host factories retain grants, HTTP and
  media integration; bounded acknowledged metadata queues and engine retirement
  join native cleanup without putting audio on Dart. External native input,
  actual Flutter media adoption and physical qualification remain pending. See
  [Apple speech ownership](../parity/apple-speech-session.md) and
  [Android speech ownership](../parity/android-speech-session.md), with the
  [Flutter integration contract](../parity/flutter-speech-session.md).
- This is an explicit metadata-only exception to the original workflow ABI's
  no-JSON design: speech already consumes authenticated HTTP/event bodies with
  nested caption pages and one shared validation schema. Reusing that bounded
  projection avoids a second field-ID/schema translation for native clients. It
  does not restore the generic JSON workflow exports or permit BLE packets,
  recording bytes or firmware bytes on the speech boundary. The native ABI tests
  continue enforcing the typed workflow surface separately from this projection.

## Workflow evidence

Workflow release evidence lives under `protocol/workflows/`. Its schema requires
the frozen source anchor, executable Rust test, command, host capabilities,
ordered inputs, ordered effects and notifications, and terminal status.
`npm run test:workflows` rejects duplicate scenarios, sensitive checkpoint
fields, missing source/test anchors, and any `supported` compatibility claim
that lacks positive, rejection, cancellation, and resume or restart-recovery
coverage. The cross-workflow matrix additionally proves that all command
variants reject stale callbacks and second owners without mutating the active
workflow.
