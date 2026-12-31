# Apple SDK

Read this before you change `platforms/apple`, the root `Package.swift`, or the
CocoaPods archive. The React Native Apple adapter is in
[React Native](react-native.md).

## Packages and binary

- Apple facade development uses `platforms/apple/Package.swift` with a local
  binary target assembled by `tools/apple/build-xcframework.sh` from arm64 iOS,
  universal iOS simulator, and universal macOS Rust archives. Public consumers
  use the root `Package.swift`, which compiles the same Swift facade source and
  downloads the matching `BotaDeviceSDKCore.xcframework.zip` from the immutable
  GitHub Release URL declared for that SDK version. SwiftPM verifies that
  archive against the checked-in checksum before exposing product `BotaAppSDK`.
  Release packaging rewrites Xcode-generated XCFramework metadata into one
  canonical plist so archives built by supported Xcode versions have identical
  container metadata and checksums.
- The public Apple package is the root `Package.swift`. Keep the nested
  `platforms/apple/Package.swift` for local development against the generated
  XCFramework.
- The CocoaPods release asset is a separate deterministic, checksummed archive
  containing that XCFramework and the same Swift facade sources. Its podspec
  uses an HTTP source with the archive digest and no `prepare_command`: Trunk
  forbids install-time scripts in new pods.
- Assembly rejects a header digest or Swift package version that differs from
  the frozen repository evidence.
- Release builds remap checkout and Cargo registry paths before compiling Rust,
  then reject binaries that retain either machine-specific prefix. CI archives
  the generated XCFramework with deterministic timestamps and entry order,
  verifies the root package checksum, and publishes the archive, SHA-256 and
  SwiftPM checksums, SPDX 2.3 SBOM, repository license, and schema-validated
  artifact manifest.
- The external package under `tests/conformance/apple-consumer` depends on the
  local Apple package only through its public product and deliberately cannot
  import the internal C target. It runs on macOS and type-checks the complete
  facade; CI separately compiles the package for generic iOS device and
  simulator destinations with code signing disabled.
- After publication, a fresh macOS package resolves the release through the
  public Git URL and imports only `BotaAppSDK`, using bounded compiler
  parallelism on the hosted runner.

## ABI ownership

The Wi-Fi manager captures the verified link, serializes the operation and
routes country frames through the existing signed-blob writer. See [secure
Wi-Fi setup](../secure-wifi.md).

- `CoreAbiClient` is the sole Swift owner of the opaque native engine. It keeps
  every borrowed input buffer alive through the complete C call, immediately
  copies packet and error views into `Sendable` Swift values, and frees each
  native owner exactly once. The ABI function table is injectable only to verify
  those lifetime rules; production calls remain bound to the frozen v1 symbols.
- The Apple facade maps those owned packets into public `Sendable` device,
  recording, connection, progress, and stable-error values. Unknown numeric wire
  states use `WireValue.unknown` rather than legacy fallbacks. Protocol fixtures
  are mirrored into SwiftPM resources by `sync-protocol-fixtures.mjs`, checked
  for drift on every package test, and executed through the Rust decode/encode
  ABI; Swift does not contain a second wire parser.
- Add new ABI effects to the exhaustive `CoreEffect` and `HostEffectExecutor`
  switches. Never route a new kind through a default branch.

## Workflow executor

- Apple workflow calls pass through one `CoreEngineActor`; `run` establishes the
  ABI workflow owner and drains initially queued effects through host
  registration before returning its stream. Host callbacks preserve the effect
  operation, request ID, and cancellation identity exactly.
- The actor continues draining notifications and host effects in order,
  dispatches correlated host completions before polling again, and keeps the
  active cancellation identity until a terminal notification. Cancellation
  reaches that ABI owner before native host cancellation begins, so an immediate
  cancellation cannot be followed by registration of a queued start effect.
  Unexpected stale host events are rejected by Rust without releasing the
  current owner.
- `HostEffectExecutor` converts the ABI boundary into six narrow native host
  ports plus executor-owned timers and progress delivery. `CoreEffect` is an
  exhaustive enum; routing has no catch-all branch. The executor preserves the
  operation, request, and cancellation identity on every callback, rejects
  oversized raw fields and mismatched event kinds, maps thrown host failures to
  the ABI category event, and cancels suspended work by workflow identity. A
  late completion therefore retains its old request identity and cannot satisfy
  a newer operation.
- Apple concurrency tests must await explicit callback handshakes; stream
  completion does not order background host-effect bookkeeping. Encrypted-v2
  cancellation cleanup claimed before an actor hop must still run on the
  captured runtime after facade ownership ends; never discard it at an
  active-operation guard or apply it to a replacement runtime.
- The compact SwiftPM workflow resource is generated from all eight canonical
  suites. Package tests reject drift and cover every scenario label.

## CoreBluetooth

- Keep CoreBluetooth objects inside `CoreBluetoothDriver`'s dedicated serial
  queue. The actor host may exchange only value records and must serialize BLE
  work per peripheral while allowing disconnect to fail blocked work.
- The actor host merges peripherals already connected to a Bota service with
  live advertisements, deduplicates by Apple peripheral UUID, serializes
  connect/discovery/read/write/subscription work per peripheral, and allows
  unrelated peripherals to progress independently.
- System connection state alone does not establish local ownership: a retrieved
  peripheral requires this central's connect callback before its connection
  identity becomes usable. `CoreBluetoothConnectionOwnership` retains that
  identity and pending connect continuations on the driver queue, clearing them
  on disconnect, failed connect or Bluetooth loss. See
  [the ownership review](../parity/apple-connection-ownership.md).
- Disconnect bypasses that gate so a broken link can fail pending operations
  exactly once. A manual selection preempts a background reconnect owner, and
  discovery timeout tears down the half-open link before releasing radio
  ownership. Display names are never used as device identity. Direct read/write
  continuations use an exact-once cancellation state machine so task
  cancellation wins safely before or after registration and late delegate
  callbacks cannot resume cancelled callers. A cancelled characteristic key
  rejects new requests until an unambiguous stale callback is discarded or
  disconnect clears its quarantine. When that characteristic also carries
  notifications, callbacks continue to the live subscriber and cannot clear read
  quarantine. Cancellation removes and quarantines a registered request on the
  CoreBluetooth queue before changing its continuation state, eliminating the
  dequeue-to-resolution gap. The per-peripheral serialization gate has an
  explicit pre-registration granted state, so handoff cannot discard a waiter
  during its executor hop; cancellation after handoff is observed by the
  serialized operation and releases that exact ownership without entering the
  driver.
- Apple reports the usable without-response write payload plus the three-byte
  ATT header as MTU, not the possibly larger long-write limit. Android reports
  the negotiated MTU.
- After public serial verification, validate the protected `LINK_SECURITY`
  value for that CoreBluetooth connection, including during OTA recovery.
  For signed writes, subscribe before BEGIN and discard early values on the
  CoreBluetooth queue until the exact COMMIT is submitted. A RESULT may arrive
  while the write acknowledgement is outstanding.
- Finish every serial-verified connection with a fresh firmware revision read
  (`180A/2A26`). Do not reuse a scan-time firmware string after reconnect or
  OTA. The read stays inside connection ownership, and a failure tears down the
  incomplete link before a retry.
- Connection identity lookup, including client-presence lookup, must stay inside
  cancellation and detach cleanup boundaries. A delayed identity read cannot
  restore a detached connection.

## Native resources

- Apple native services keep operating-system resources behind opaque ABI IDs.
  `FilePersistenceHost` atomically replaces the workflow checkpoint and retains
  the exact authenticated-reset result until its matching receipt succeeds;
  device secrets route to `KeychainSecureStorageHost` instead of those files.
  Recording sinks and firmware blobs use registered UUID/download IDs with
  bounded `FileHandle` access, and recording finalization validates the CRC32
  defined by the frozen transfer protocol. `ApplicationMaterialHost` holds
  application callbacks for provisioning/reset grants in memory. Network URLs,
  headers, source files, and destinations are registered with
  `URLSessionNetworkHost`; its delegate emits byte progress and cancellation
  without placing those resources in a core packet or checkpoint.
- Keep Apple URLs, headers, file paths, Keychain values, and material callbacks
  behind native opaque-ID registries. Core checkpoints may contain workflow
  state only; recording integrity uses the protocol's CRC32.

## Client and managers

- `BotaDeviceClient` owns one configured `DeviceRuntime` and one public
  `DeviceManager`. Configuration is idempotent until `destroy()`, which cancels
  the active workflow, stops notification streams, disconnects the current
  peripheral, and finishes observers. Manual connection and reconnect remain
  Rust workflow commands, so Swift cannot introduce name-based selection or a
  second retry policy. The facade forwards exact saved peripheral/address hints
  and publishes a device only after serial verification. One-shot and streaming
  device status bytes are read through the serialized CoreBluetooth host and
  decoded through `CoreModelMapper`; there is no Swift status parser.
- `BotaDeviceClient.configure()` is idempotent until `destroy()`. Public device
  observation must finish on destroy, and status bytes must use the shared ABI
  decoder rather than a Swift parser.
- Keep manual connect and reconnect policy in the Rust workflows. A
  user-selected peripheral learns its identity from the fresh GATT serial read;
  an explicitly supplied serial and every reconnect remain exact-match checks.
  The Apple facade never chooses a peripheral by name.
- `ProvisioningManager` and `FactoryResetManager` register application callbacks
  under opaque material IDs; endpoint bytes, device tokens, nonces, public keys,
  and reset grants never enter public workflow notifications or durable reducer
  checkpoints. Note settings pass through the shared encoder, which removes
  every cellular selection before the serialized BLE write. Remove-only
  deprovision is a direct shared-codec command and cannot invoke the
  authenticated reset reducer. Factory reset binds its application grant request
  and durable result to both the backend command ID and binding generation.
  Restart recovery rejects a stale generation before starting the receipt-only
  reducer. A facade-wide operation coordinator prevents direct writes from
  interleaving with any active workflow.
- Apple provisioning, reset, and Encrypted Upload v2 callbacks are registered by
  opaque material ID; do not place callback results in checkpoints, logs, or
  public notifications. V2 terminal cleanup removes the callback before any
  best-effort backend cancellation can fail.
- Persist the reset command ID and binding generation with the exact device
  result. Resume only the receipt workflow and reject a stale generation before
  starting Rust. Remove-only deprovision must never call factory reset.
- `DeviceControlManager` owns Apple and Android remote-recording commands. It
  writes the application-provided grant, subscribes before the shared-core start
  or stop opcode, preserves the two frozen 50 ms stop-command pacing gaps, and
  always releases the temporary notification lease. Recording-state reads and
  streams also use the shared decoder; client destruction closes every active
  observer exactly once on both facades.
- `RecordingManager`, `OTAManager`, and `DeviceLogManager` expose the remaining
  public Apple workflows as typed `AsyncThrowingStream` values. Recording list
  bytes use the shared decoder, transferred recordings complete as native file
  URLs, and upload handoff returns only the reducer's direct, preserved, or BLE
  fallback ownership result for application-supplied opaque IDs. OTA downloads
  use application-provided `URLRequest` values registered behind a numeric ID,
  reuse the native file across reducer recovery, and release host registrations
  on every terminal facade path. Device logs expose only complete sanitized
  lines emitted by the core. All three managers share the facade operation
  coordinator, so destroy, explicit cancellation, and stream termination release
  ownership.
- Apple recording, upload-ownership, OTA, and device-log APIs expose typed
  streams and native file URLs plus bounded transfer-completion metadata only.
  Keep upload destinations opaque, let only the reducer authorize BLE fallback,
  retain batch recordings until the application upload succeeds, and unregister
  OTA host resources on every terminal path.

## Operation coordinator and cancellation

Direct Apple BLE reads/writes and reducer workflows share one facade operation
coordinator. Per-peripheral gate waiters support grant before continuation
registration, and CoreBluetooth cancellation removes queued callbacks before
changing request state; both terminate exactly once without releasing another
task's gate ownership or swallowing a notification. Failed native cancellation
retains category ownership until the original operation ends or shared-client
destruction proves cleanup. A cancelled read characteristic stays quarantined
while notifications remain active; notifications continue to their subscriber,
and only an unambiguous stale response or disconnect clears the read boundary.
Track native stream startup before coordinator acquisition, then cancel and
await that exact task before the post-start stop can prove cleanup. A failed
startup with no stream is terminal, but a returned stream requires successful
stop or final client destruction. Stream collector completion is not
native-terminal proof when the corresponding stop throws. During detach, reject
registered application callbacks and await their exact owning one-shot before
native cancellation; operations whose provider has not registered must still
receive native cancellation first so they can unwind.

## Errors

Apple `BotaSDKError` conforms to `CustomNSError` and `LocalizedError`; retain
the existing domain, ABI error numbers, stable names, retry policy and optional
protocol status through Objective-C bridging. Keep unknown numeric codes and use
a stable code/operation description when detail is empty. See
[the error bridge review](../parity/apple-error-bridge.md).

## Physical tests

- Keep Apple physical tests opt-in and serial verified. The default path must
  skip before configuring `BotaDeviceClient`; feature-changing operations need
  their individual gates, and authenticated reset additionally needs
  `BOTA_ALLOW_FACTORY_RESET=1` plus a command-bound grant.
- The opt-in physical target requires `BOTA_PHYSICAL_TESTS=1`, an exact serial,
  and an explicit device model. It returns `XCTSkip` before client configuration
  when that global gate is absent. Serial identity is verified after connection;
  display names never select a device. Settings, provisioning, recording
  deletion, OTA, and deprovision each require an operation-specific gate, while
  authenticated reset runs separately with a command-bound grant and
  `BOTA_ALLOW_FACTORY_RESET=1`. The accepted status and model matrix live in
  `release/evidence/1.1.0-apple-facade.md`; private device logs and credentials
  remain outside the public repository.
- Run the supervised cases only from the
  [Apple runbook](../testing/apple-physical-device.md).

## Native setup and device operations

These source APIs require the matching native library. The public beta.28
package predates them. Keep the firmware and native library version checks
separate from application authentication.

- Create a `WiFiSetupSession` after checking the serial and server binding.
  Forward the full confirmation through `onBound`, call `onReconnect` on a new
  connection, and forward scoped heartbeat responses to `handleHeartbeat`.
  Scanning can proceed after a transient country-sync failure. New and saved
  joins require a successful device result before requesting a fresh grant.
  Disconnect, list and forget each require their own nonce and grant. Only a
  removable personal entry from the current snapshot can be forgotten. The
  shared v2/v3 codec owns encrypted replies and snapshot fields.
- Use the callback overloads of deprovision and recording control. The verified
  link owns the nonce read, callback and grant write in one operation.
  Use `requestStartRecordingWhenIdle(_:grant:)` to verify idle activity before
  and after authorization and check that a new recording began. The existing
  `requestStartRecording(_:fetchGrant:)` and `requestStopRecording(_:fetchGrant:)`
  reserve the connection through the command without requiring activity support.
  Recording activity uses a negotiated atomic snapshot or two matching
  snapshots around device status. Pause and resume recheck the UUID and
  duration after authorization, require an explicit receipt, then check the
  transition. Reconnect after an uncertain command.
- Use `updateFirmware(_:image:sha256:grant:)` for Bluetooth updates. The host
  checks the exact download length, SHA-256 and CRC before obtaining a fresh
  version-4 grant. Only the native network registry sees the request and
  callback. Confirm the installed version on the verified device after reboot.
- `syncLocalWiFiRecordingV2` retains the verified BLE connection. On iOS,
  enable Hotspot Configuration and local network access. Request only the
  local channel in the authenticated profile provider. The [shared local
  receiver](../parity/native-transfer-abi.md) validates control, manifest,
  Range, checkpoint and EOF. The host waits for OFF before staging. A marked
  recording also requires capability 0004, a managed kind 5 bundle and
  `submitMarkers`. The host saves and reads back every seal and page before
  joining the hotspot. After both kind 6 receipts and CONFIRM, matching
  terminal storage status permits removal of local evidence.
- `syncLocalWiFiHandoverV2` is a separate [handover v1](../../protocol/local-wifi-handover-v1.md)
  pilot for one ordinary managed recording. Require firmware 0.5 timing rules
  or later, capability 0005 and backend `offline_delivery_v1` admission.
  Persist scope, operation, owner and preacceptance before takeover. On an
  authenticated ACTIVE, the SDK disconnects BLE, pins HTTPS to the temporary
  network and replaces the admission deadline. A lost response requires
  bounded STATUS recovery. Never write BLE CLOSE after dispatch.
  `pending_upload` preserves the original EOF for `resumeLocalWiFiDelivery`
  without Bluetooth. Recreate the same scope after restart. Reconciliation
  uses authenticated writer epochs and bounded ciphertext slices. Only after
  publication, reconnect and use `confirmLocalWiFiDelivery` with the original
  provider. Verify current OFF and query trusted history. An expired history
  entry never replaces publication plus the journaled EOF. Reject conflicting
  history or cleanup failure. Require a signed receipt, CONFIRM and exact terminal
  readback. Persist intent before CONFIRM and block duplicate writes on an
  uncertain outcome. A pending BLE checkpoint,
  marked handover or macOS hotspot selection is unavailable.
