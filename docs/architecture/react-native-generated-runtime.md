# React Native generated runtime

Read this before you change `@bota.dev/react-native-app-sdk/runtime`, its OS
ports, or the generated JavaScript core. The dated reviews and test evidence are
in [the runtime review](../parity/react-native-runtime.md).

## Wi-Fi setup sessions

`createWiFiSetupSession` in the runtime subpath owns one connected device
and binding. It serializes the country and grant sequence, fences asynchronous
callbacks and limits HTTP waits. The host owns authenticated requests, session
invalidation and BLE lifecycle. The SDK keeps only short-lived consumed request
IDs and a pending observation in memory. Existing Rust-generated codecs remain
responsible for wire validation. Firmware authenticates the document and
checks its target. A host with a presence queue can instead use the shared
`createCountrySession` component. See [secure Wi-Fi](../secure-wifi.md).

## Shape

- `createBotaReactNativeJsRuntime` runs the shared Rust codecs and workflows as
  ordinary JavaScript over version 1 OS ports. There is no WebAssembly runtime,
  and this factory uses no complete Bota native SDK.
- Version 1 installed ports perform BLE, scoped durable file/journal IO, HTTP
  and optional sockets. Rust owns wire formats, receivers, managed upload
  recovery and queue policy; handwritten JS maps APIs and executes IO. Bounded
  ciphertext and signed documents may enter internal JS transport buffers;
  signature trust and decryption remain on device/backend.
- Rust owns receivers, managed recovery, and queue decisions. Generic host
  libraries supply BLE, scoped durable files and journals, redirect-refusing
  HTTP, and optional sockets.
- The original package keeps native compatibility and autolinking. Importing
  `/runtime` evaluates without native modules.
- Preflight complete operation, callback, and cancellation support before device
  work. Package-version equality does not prove adapter compatibility.
- The default native protocol and file engines remain. Native fixes still need a
  new app binary.
- Package publication, app OTA delivery, and physical acceptance are separate
  gates. Isolated candidate checks do not establish normal-app acceptance.

## Private fixture

- The private `frameworks/react-native-runtime` fixture has no native or React
  Native dependency. Build it from the authoritative RN source, emit structural
  adapter declarations, and verify its internal identity, types and license
  gate. Keep it private and preserve its internal version; applications use the
  original package's `/runtime` entry. Do not add a separate registry identity
  or publication workflow.
- The fixture pins eventemitter3 5.0.4. Its package contract must match that
  exact dependency and must keep rejecting native imports and autolinking.

## Regenerating the core

Regeneration, provenance, and lockfile rules are in
[CI and test rules](../testing/ci-and-test-rules.md#generated-javascript-core).

## Admission and ownership

- Ordinary public controls enter one FIFO before they claim the executor: one
  active and at most 32 pending. Exact scope, physical generation, and immutable
  intent stay fenced. Workflows stay exclusive. Teardown rejects queued calls
  and joins submitted IO. See
  [ordinary controls](../parity/ordinary-control-admission.md).
- Explicit v2 sync reserves the same FIFO and one executor owner through
  preparation, generated transfer, and joined cleanup. See
  [v2 admission](../parity/v2-workflow-admission.md).
- A pending catalog read reserves the FIFO before its one direct lease and keeps
  captured scope and physical retirement. See
  [catalog admission](../parity/catalog-admission.md).
- Recording and Find controls may run during an eligible completed-file
  transfer, as the v2 admission review describes. Other competing controls are
  refused as busy.
- After a successful device replacement the departed device is retired.
  Compatibility status and disconnect reject stale ID or serial targets, also
  when the replacement happens during awaited subscription removal. See
  [current connection](../parity/current-connection-ownership.md).
- A late host result after a timed-out connection attempt retires only that
  attempt's pending IO, joins its Disconnect effect, and keeps refusing foreign
  events and uncertain cleanup. See
  [attempt retirement](../parity/connection-attempt-retirement.md).
- Expected cancellation of a retired configure after an admitted destroy and
  successful cleanup logs at debug level. Current or genuine failures and failed
  cleanup stay ERROR, and the configure rejection and error event remain. See
  [configure retirement](../parity/configure-retirement.md).
- Log STOP is skipped before submission when its exact scope or physical
  connection retires. Submitted STOP and captured monitor release are joined.
  Real removal and disconnect failures stay visible. See
  [log cleanup](../parity/retired-log-cleanup.md).
- While Rust awaits StopScan it ignores only matching queued scan callbacks. The
  executor joins scan startup before it removes the subscription.

## BLE port

- The optional runtime export `startBlePreconnection` overlaps a single
  foreground reconnect with host session validation. Use a previously
  verified full serial and MAC, an opaque binding key including the binding
  generation, and a permission check that does not prompt. On iOS the
  optional session bridge checks CoreBluetooth authorization without
  instantiating a central manager.
- The private executor runs the generated Reconnect workflow through public
  serial verification. It keeps the identity in memory and has no backend,
  protected material, file access or public connection events. After checking
  the account, workspace and binding, supply the handle and matching key to
  the runtime with the same BLE port and storage namespace. Only its first
  automatic foreground reconnect may claim that link. The authorized owner
  saves the verified identity and performs normal secure adoption.
- Call and await `cancel()` on rejection or retirement before replacing the
  BLE manager. Abort, backgrounding, loss and a six-second deadline retire
  unclaimed attempts. Cleanup failure blocks replacement. A consumed handle
  cannot tear down the authorized link.

- The BLE PLX
  [system-connection discovery correction](../parity/apple-connection-ownership.md#react-native-generated-runtime-system-retrieval)
  merges service-filtered system peripherals into scan candidates when the
  installed manager supports retrieval. It preserves local connect, Rust serial
  validation and joined scan retirement; system connection alone never grants
  SDK ownership.
- A foreground automatic reconnect can recheck the saved peripheral on each
  outer attempt after a miss, error or 500 ms lookup timeout. A failed adoption
  leaves one full window for radio discovery. Repeated failures on the same
  retained peripheral leave two, then at most four radio windows. A new loop
  starts fresh. Only the first attempt can use
  Android low-latency scanning or the early observation deadline. Manual
  reconnect, pairing and background retries do not opt into this shortcut.
  The saved identity must still match the binding and the normal serial and
  link-security checks run before publishing a connection.
- On Android and iOS the secure PLX port cancels the public serial read
  during reconnect after 3 seconds. It waits for both the read and cancellation
  to settle before disconnecting. A timeout never authorizes a link. Uncertain
  cleanup blocks reuse. The timeout does not limit pairing or firmware checks.
- On Android, a foreground system lookup hit for the saved peripheral lets
  the selected connect omit its early MTU request. The hint belongs to one
  scan and one connect. A radio retry, a known-device connect and iOS retain
  normal platform behavior. This keeps duplicate MTU callbacks away from
  the first serial read on an existing GATT connection.
- Only matching Android connect and discovery observations on the same
  live link can supply the initial MTU above the default. Otherwise use
  connected `requestMTUForDevice` observations at the normal admission step.
  Never infer packet capacity from a prior owner or the scan cache.
- The port admits a nullable disconnect device, as `react-native-ble-plx` 3.5.1
  declares. Keep the strict real-library assignment free of casts.
- First-party apps must pass the mandatory
  [BLE link security](../parity/ble-link-security.md) admission.

### Firmware confirmation and pending connections

After VERIFY the generated workflow owns one 300-second window. The host
keeps the five-second scan, ten-second attempt and Rust reconnect backoff.
With a bound or verified cached address, only that advertised address or
the same retained OS link is admitted. Incomplete radio fragments wait for
enrichment. Without a trusted address, the original OS identifier or a
canonical model name with the expected four-character serial suffix can
select a probe. Rust still checks the full serial. The host checks link
security and the installed version before reporting success.

A Disconnect for an outstanding Connect signals the matching attempt
immediately. The GATT queue still joins the call and its disconnect before
another probe starts. Late results cannot establish a session. iOS PLX can
reject both the pending connection and its cancellation with OperationCancelled
(2). Accept this pair only after both calls settle, the same attempt still
owns the peripheral and a bounded state query returns false. Uncertain
cleanup blocks reuse. A timer alone cannot release an outstanding native call.

Diagnostics include the per-operation candidate ordinal, match rule, rejected
observation count, elapsed and remaining milliseconds, and cancellation
trigger and result. These fields exclude radio identifiers, serials, names
and exception text. See [recovery checks](../parity/react-native-runtime.md#ota-recovery).

## Settings for legacy firmware

Optional `resolveBoundDeviceModel` supplies the exact authenticated serial,
model, and binding generation for settings writes on legacy `BOTA_DEV` firmware.
Rust validates the hint and keeps Note cellular normalization. The raw GATT
identity is unchanged. See [the review](../parity/bound-device-model.md).

## Uploads

- `backgroundSyncEnabled: false` stops automatic retained-upload scheduling and
  release of restored completed files before initialization. Explicit sync and
  cleanup and the default `true` still work. `resumeUploads()` only unpauses and
  does not override `false`. See
  [admission](../parity/background-sync-admission.md).
- A new managed transfer uses the same opaque UUID for its upload task and file
  sink, so a restart can reopen the exact file from its queue task. Never infer
  a missing sink identity of an older task from an OS path, and never rewrite
  its cloud pointer.
- `JsRecordingUploads` keeps a progress-policy or callback error when the
  resulting child abort also rejects the joined HTTP port. A progress regression
  stays `invalid_input`.
- `isEmptyLegacyAndroidV2CheckpointCatalog(bytes)` admits only the exact empty
  legacy catalog. Every other encoding stays protected migration evidence, and
  the helper does not authorize deletion.

## Compatibility limits

Legacy PEM delivery keeps its documented compatibility limits. Device tokens use
only the encrypted envelope; see
[Device security](device-security.md#device-token-envelope).
