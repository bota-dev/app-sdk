# Android SDK

Read this before you change `platforms/android/sdk`, its JNI layer, or the
`com.bota.sdk` migration adapter. Build, packaging, and Maven rules are in
[Android build and packaging](android-packaging.md).

## GATT sessions

The Wi-Fi manager captures the GATT generation and transport identity for each
exchange and shares the signed-blob transport for country delivery. See
[secure Wi-Fi setup](../secure-wifi.md).

- Android characteristic writes, including `WRITE_TYPE_NO_RESPONSE`, must await
  the local completion callback before releasing the per-device GATT queue.
  Preserve immediate Android status codes and retire the exact session if an
  issued write is cancelled before completion. Run the API 26/35 framework
  sequencing, rejection and cancellation regressions plus the controlled driver
  suite. See the [review](../parity/android-write-completion.md).
- Android failed connect/MTU handshakes must retire only their captured
  generation and close its native GATT even after the connected callback.
  Preserve the original error and queued replacement work; cancellation before
  queue entry must not touch an existing session. Retire ownership before
  cleanup loss is consumed, and fence late callbacks and MTU publication by
  generation. Run controlled driver and API 26/35 framework regressions. See the
  [review](../parity/android-disconnection-events.md#failed-connect-and-mtu-handshake).
- Handshake loss must not cancel a replacement waiting in the operation queue.
  Established-session loss keeps its existing cancellation behavior.
- Android explicit-disconnect cancellation must retire the captured GATT, not
  only its waiter. Preserve one-shot exact-generation loss delivery after driver
  `finally` removes active ownership; a new generation or close invalidates the
  retired marker. Reuse the runtime loss collector for facade and encrypted
  ownership cleanup. Run API 26/35 framework and controlled driver/facade
  ordering regressions; see the
  [implementation review](../parity/android-disconnection-events.md#explicit-disconnect-without-an-android-callback).
- The driver retains a one-shot retired-generation marker until the native loss
  is consumed, a new generation replaces it, or the driver closes. This lets the
  existing runtime loss collector invalidate facade state and release
  encrypted-upload ownership even after the caller's wait ends. Late old loss
  cannot invalidate a replacement.
- Confirmed connection loss reaches native connection observers and RN without a
  status subscription. Preserve runtime and generation fencing, and do not
  unsubscribe a replacement during loss cleanup. This does not report adapter
  power state or add automatic reconnect. See
  [validation](../parity/android-disconnection-events.md).
- The SDK observes the protected Android adapter broadcast on the GATT handler.
  Retire exact sessions, close their GATT clients and settle pending work even
  without a disconnect callback. Ignore late loss from an old session; delayed
  disconnect completion must not erase a replacement driver's generation. Keep
  receiver registration paired with close and run the framework lifecycle
  regressions (Robolectric API 26/35) as well as driver tests. Explicit
  reconnect is still required after the adapter returns. See the
  [follow-up record](../parity/android-disconnection-events.md#adapter-off-follow-up).
- The separate intermittent GATT 8/133 reconnect issue is not established as
  fixed.

## Bluetooth transport

- Complete or reuse the Android bond after verifying the public serial. Verify
  the protected `LINK_SECURITY` value on this GATT connection before firmware
  readback, including after reconnection and OTA. For signed writes, compare
  notification arrival order with COMMIT submission at the transport boundary.
  A collector can receive buffered notifications after the write.

- Keep Android Bluetooth framework objects and mutable callback state on the
  `bota-bluetooth` HandlerThread. Serialize GATT work per peripheral, preserve
  generation checks, and let disconnect cancel queued work. Advertised names are
  display metadata, never reconnect identity.
- The Android Bluetooth transport confines `BluetoothLeScanner`,
  `BluetoothGatt`, callbacks, and mutable framework state to one named
  HandlerThread. A per-device queue serializes MTU, discovery, read, write, and
  CCCD operations while allowing independent devices to progress. Monotonic GATT
  generations reject callbacks from replaced connections, disconnect cancels
  blocked work, and manual selection preempts background reconnect ownership.
- Scan identity uses peripheral IDs plus advertised manufacturer data; names are
  display metadata only. The host checks location permission through API 30 and
  scan/connect permissions on API 31+ before an effect reaches the platform.
- Apple and Android finish serial-verified connections with a fresh standard
  Device Information firmware revision read (`180A/2A26`). They do not reuse a
  scan-time firmware string after reconnect/OTA. The connected-device MTU is the
  negotiated Android MTU; Apple reports the usable without-response write
  payload plus the three-byte ATT header, not the potentially larger long-write
  limit. These reads remain inside connection ownership, and failure tears down
  the incomplete link before the manager permits a retry.
- Bluetooth permission behavior must remain device-tested on API 26 and API 35:
  location through API 30, then `BLUETOOTH_SCAN` plus `BLUETOOTH_CONNECT` on API
  31+. The SDK reports missing permissions but never prompts.

## JNI

- Keep Android JNI as an ownership adapter only. Pass primitive typed fields and
  raw byte arrays or direct buffers; copy Rust-owned packets and errors before
  exactly one matching free. Test counters belong to debug builds only.
- Inputs are borrowed typed fields, Rust-owned packets and errors are copied
  before exactly one free, and recording or firmware buffers may enter through
  direct `ByteBuffer` values without JSON or base64.
- `CoreModelMapper` converts typed ABI fields but never parses or serializes a
  wire packet in Kotlin.

## Runtime and workflows

- Android workflow calls pass through one closeable `CoreEngineRuntime` and one
  dedicated coroutine dispatcher. Every JNI call stays on that dispatcher; Rust
  owns concurrent-command rejection, and host callbacks preserve the original
  operation, request ID, and both cancellation-ID halves. No Kotlin workflow
  state machine exists.
- Keep Android host effects exhaustive. Each effect routes to one typed native
  port, only declared callback kinds may return, and every callback preserves
  the effect's operation, request ID, and cancellation identity. Bound host
  bytes before dispatch and map platform failures to the effect category.
- The effect executor owns timers, bounds returned bytes, permits multi-event
  streams only where the ABI does, and rejects mismatched callbacks before Rust
  sees them.
- Android `BotaDeviceClient.configure()` is idempotent until `destroy()` and
  retains only the application context. Check Bluetooth authorization before
  starting Rust, learn identity from GATT for a user-selected peripheral,
  preserve exact serial verification when one is supplied, forward reconnect
  hints without name-based selection, decode status through the shared mapper,
  and finish every connection/status observer on destroy.
- Android scan flows acquire workflow ownership only when collected; each
  collection owns a fresh cancellation ID. Bind active work and status cleanup
  to the runtime generation that created it so late callbacks cannot restore
  state after destroy/reconfigure, and disable status notifications only after
  the last collector for that runtime and peripheral leaves.
- Android runtime construction and destroy must attempt every owned close action
  even when one close fails. Preserve the first cleanup failure and add later
  failures as suppressed exceptions.
- Permission checks occur before Rust starts a workflow. Scan cancellation
  preserves the original 128-bit cancellation ID. Manual connection accepts a
  selected peripheral and learns its identity from a fresh GATT serial read;
  callers that already know the serial can require an exact match. Reconnect
  always requires the known serial and only forwards saved
  peripheral/address/name hints to the canonical reducer. A device is published
  only after Rust reports the verified serial. Connection observers complete on
  destroy, while direct status reads and streams use the shared ABI decoder and
  serialized GATT driver.

## Storage, files, and network

- Keep Android checkpoints, reconnect identity, and factory-reset receipts in
  non-secret AtomicFile journals. Reset deletion must match the exact command;
  bind saved results to the registered binding generation.
- Android non-secret checkpoints, reconnect identity, and exact factory-reset
  receipts use AtomicFile journals under application no-backup storage. Secret
  values are AES-GCM ciphertext bound to opaque keys, with the non-exportable
  key held by Android Keystore. Recording sinks and firmware blobs use
  host-registered paths or ParcelFileDescriptors and bounded FileChannel
  operations; Rust receives only opaque IDs and bytes. OkHttp requests and
  application material are one-shot host registrations removed on completion,
  cancellation, failure, replacement, or destroy. The network host tracks and
  cancels only its own calls when sharing an injected client.
- Store secrets only as AES-GCM ciphertext authenticated by the opaque key;
  Android Keystore owns the non-exportable key. Rust must never receive a path,
  URI, URL, header, token, grant, or Keystore material.
- File and network resources are host registrations consumed by opaque IDs.
  Force recording writes before durable progress, bound firmware reads, close
  every response/descriptor path, and cancel only SDK-owned OkHttp calls.

## Provisioning and reset

- A Wi-Fi setup session owns the latest authenticated saved-network snapshot
  on its original BLE generation. Probe capabilities on that connection.
  Only the exact personal SSID, snapshot and reference can authorize removal.
  A list refresh or credential mutation invalidates the prior selection.
  The app backend grants the action without receiving the SSID or password.
- Prefer the nonce callback variant for deprovisioning. It verifies the
  protected link and pairing, checks the nonce again after the callback and
  expects one device result. The host reconciles cloud ownership separately.

- Android provisioning and reset callbacks use random opaque material IDs and
  share one facade operation coordinator with connection and direct-write
  workflows. Registration failure, cancellation, detach, and destroy must
  release every registration and owner; cleanup failure must not hide the
  original operation failure. Deprovision is a separate remove-only workflow; it
  must never send opcode `0x05` without first writing the application grant.
- Android `ProvisioningManager` and `FactoryResetManager` use the same opaque
  material, durable reset, shared-codec, and facade-wide operation contracts as
  Apple. Provisioning tokens, endpoints, nonces, device public keys, and reset
  grants stay in application-memory host registrations. Bota Note settings are
  normalized before encoding, remove-only deprovision writes the grant before
  the shared deprovision command and awaits its result, and authenticated reset
  persists the command-bound result with its binding generation before receipt.
  Restart recovery rejects a stale generation and runs only the exact receipt
  workflow. Registration, failure, cancellation, detach, and destroy paths
  release material and operation ownership without deleting a valid durable
  reset result.

## Recordings, OTA, and logs

- The callback overloads of `requestStartRecording` and `requestStopRecording`
  keep their original nonce reservation and 15-second grant deadline. Discard
  answers after cancellation, replacement or timeout.
- The recording activity reader negotiates a stable snapshot, preserving
  unknown state until it can be observed. `requestStartRecordingWhenIdle`
  and UUID-specific pause, resume and stop share the grant deadline and
  check the phase and target around one nonce-bound grant. They wait for
  the matching command result and verify the new state. Lost results block
  another activity command on that link.
- For approved Bluetooth releases, validate the native HTTPS download's
  length and SHA-256 before requesting and installing the dedicated OTA
  grant. The original firmware reducer retains CRC and version verification.
- Android 10+ uses the [local route](../parity/native-transfer-abi.md) with
  an exclusive recording reservation and a local-only signed authorization.
  The network lease carries pinned HTTPS traffic to the device. Rust validates
  BLE control phases, manifest, ranges, durable prefix and completion evidence.
  Keep private ciphertext and atomic checkpoints scoped by device, binding,
  recording, upload session and owner revision. Resolve existing BLE checkpoints
  before changing transports. Unsupported profiles fail before grant issuance.
- In `syncLocalWiFiRecordingV2`, retain BLE through receipt and CONFIRM.
  Close the reader and prove hotspot OFF before staging. Marked recordings
  require marker capability, a kind 5 authorization pair, durable readback
  of every marker document, native marker submission, a kind 6 receipt pair
  and matching terminal STATUS_V2 before cleanup.
- [Handover v1](../../protocol/local-wifi-handover-v1.md) supports one
  unmarked managed BATCH with explicit opt-in and server support.
  `syncLocalWiFiHandoverV2` registers the manifest before opening the hotspot.
  Keep the paired keys in memory. Persist the offer, acceptance and pending
  intent under a Keystore-protected scope. Dispatching TAKEOVER forbids BLE
  CLOSE. A verified active snapshot permits GET and releases the original GATT
  generation. Join the reader before STOP. Persist verified EOF before CLOSE.
- `resumeLocalWiFiDelivery` authenticates the original owner independently
  from BLE. Reconcile the original delivery before file access. Verify length
  and hash before leasing a writer. Resume from the server offset, fence
  epochs and read back publication. `confirmLocalWiFiDelivery` separately
  verifies publication, saved EOF, fresh BLE QUERY/OFF, history when present,
  the signed receipt on the device and matching terminal STATUS_V2. Expired
  history alone establishes no past outcome. Keep ambiguous operations scoped
  and recover the same capture without issuing another destructive command.

- Android recording, upload-ownership, OTA, and log APIs are cold `Flow`s. Keep
  recording and firmware bytes in native files, return only paths and typed
  progress/ownership/line values, and release the original cancellation ID,
  registration, and shared operation owner on every terminal path.
- Pair each Android OTA download registration with one firmware-blob
  registration over the same native path. The public `FirmwareImage` may carry
  an OkHttp `Request`; URLs and headers must never enter core packets.
- Android `RecordingManager`, `OTAManager`, and `DeviceLogManager` expose cold
  typed flows backed by the same reducer notifications as Apple. Recording sink
  and firmware bytes stay in application no-backup files registered by opaque
  ID; completed recording events return only the native `Path`. OTA registers
  one OkHttp request and one firmware-blob view over the same native file,
  preserving the blob across reducer retry while removing registrations on every
  terminal facade path. Upload handoff emits only device-completed,
  device-preserved, or BLE-fallback ownership values. Log flows emit only
  complete sanitized lines from the shared decoder. Collector termination,
  explicit cancellation, destroy, failure, and success release the original
  cancellation ID, native registration, and facade-wide operation owner.
- Android waits for the requested recording activity or an explicit command
  result. See [recording state](recordings-and-uploads.md#recording-state).

## Migration adapter and public API

- Keep the one-major `com.bota.sdk` adapter descriptor-compatible with pinned
  Android revision `0f06d2a22c55e4976778520cce42230d23ca4226`. Run the frozen
  `javap`, Kotlin API, source-consumer, and precompiled-binary gates after every
  compatibility edit. The checked-in consumer JAR must use the Kotlin metadata
  major/minor derived from the pinned legacy-consumer compiler so that the
  compatibility lane can compile it. Never publish or package a second legacy
  coordinate.
- Kotlin API dumps, source recompilation, and already-compiled bytecode run
  against the replacement AAR on API 26 and API 35. The checked-in binary
  fixture contains only that consumer bytecode and binds the pinned legacy
  revision plus frozen API digest. Its metadata version must match the Kotlin
  2.1 consumer floor; CI verifies that invariant without access to the private
  legacy repository.
- Public Android signatures expose `Flow` and OkHttp `Request`, so coroutines
  and OkHttp remain Maven API dependencies. The clean consumer must compile
  without declaring either dependency itself.
- The compatibility context provider is non-exported and captures only the
  application context. It must never initiate Bluetooth, storage, or network
  work during process startup.
