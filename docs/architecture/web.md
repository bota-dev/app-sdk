# Web SDK

Read this before you change `frameworks/web` or `bindings/device-sdk-wasm`.

## Boundary

- `frameworks/web` is the foreground browser facade and publishes as
  `@bota.dev/web-app-sdk`. It is an ESM facade over the private
  `bindings/device-sdk-wasm` bridge.
- The shared Rust workflows run exact connection, provisioning, recording
  transfer, Encrypted Upload v2, firmware update, and device logs. TypeScript
  owns Web Bluetooth, durable browser storage, and application provider
  boundaries.
- The foreground surface also includes exact authorized-device reconnect;
  recording list and legacy or freshly advertised encrypted-upload-v2 sync;
  provisioning and remove-only deprovisioning; connection settings; WiFi scan,
  configuration, disconnect, status, and status subscription; grant-bound
  recording start/stop; and durable OTA and log workflows described below. The
  shared runtime serializes mutating GATT ownership. Recording and firmware
  bodies stay in OPFS, while IndexedDB stores tenant-scoped journals and
  checkpoints. Host providers own provisioning material, object-storage
  destinations and cloud completion, recording-control authority, and firmware
  download resolution. Their credentials and operation material remain
  memory-only.
- The Web SDK is foreground-only and requires a secure-context browser with Web
  Bluetooth. It does not provide automatic or background scan, service-worker or
  closed-tab Bluetooth, live recording streaming, authenticated destructive
  factory reset, Safari/iOS fallback, a Bluetooth polyfill, Flutter Web,
  Windows, or a built-in Bota API client. The host application continues to own
  authentication and every backend API call. Browser permission is not device
  identity or backend authorization, and unsupported optional capabilities fail
  before device mutation.
- Keep backend calls behind configured providers and keep request credentials
  memory-only.
- Every application provider callback receives its operation `AbortSignal`; host
  I/O must honor it, while the SDK stops waiting on cancellation, observes late
  settlement, and ignores late results.

## Client ownership

- `BotaDeviceClient` composes exactly one shared runtime, one operation
  coordinator, and one instance of each public foreground manager. Read-only
  construction needs neither storage nor providers. Durable construction uses a
  non-empty tenant `storageNamespace`; a caller-provided storage adapter must
  report that exact namespace, otherwise creation fails before browser or device
  work. Manager names are root-exported as instance types only: operational
  construction remains client-owned, and applications use `client.devices`,
  `client.recordings`, `client.provisioning`, `client.wifi`, `client.controls`,
  `client.ota`, and `client.logs`.
- If client destruction races an open picker, the eventual picker result is
  rejected as cancelled before it can become the active device or start GATT
  work. If destruction races later connection work, the captured device is
  disconnected and cannot be published by a late workflow completion. Client
  destruction marks every manager terminal before awaiting cleanup. It joins
  non-cancellable picker and verified-device-hint loads before resolving; late
  results cannot publish a connection or start GATT ownership, and a late picker
  device is cleaned up. It then cancels and joins every non-device direct or
  workflow owner and removes passive subscriptions and leases before the one
  final device disconnect. Tenant cleanup runs only through
  `clearPersistedData()`: it requires no active coordinator owner, performs no
  BLE command, and remains safe and repeatable after destroy for logout
  ordering.
- Teardown uses exhaustive joins rather than fail-fast aggregation. Failure
  precedence is deterministic: manager cleanup in client declaration order,
  runtime teardown, then final disconnect. The first failure is normalized to a
  stable public SDK error only after every initiated stage settles. Repeated
  destroy calls return the same terminal promise.
- V2 preparation ownership is in
  [Encrypted Upload v2](encrypted-upload-v2.md#web-preparation). Actions and
  presence are in [Web actions](../testing/web-actions-integration.md) and
  [client presence](../client-presence.md).

## Connection and identity

- Picker connection has two explicit paths. `connect({ expectedSerialNumber })`
  requires an exact match to a known application device record.
  `connectSelected()` opens the same picker synchronously from the caller's
  gesture and uses the Rust `ConnectSelected` workflow to learn a fresh Device
  Information serial before the application registers or binds the device. It
  does not bind or provision.
- The advertised name remains only a picker filter and display value. Both paths
  retain the same lifecycle ownership and persist only a successfully read
  identity; reconnect always requires the expected serial. Every snapshot reads
  and verifies that serial again, then returns optional model, hardware, and
  firmware identity, decoded device status, and a fresh decoded
  encrypted-upload-v2 capability value when characteristic `0406` exists.
- A missing Web Bluetooth implementation must fail as `unsupported_browser`
  before the picker opens.
- The Web transport expands the core's short service/characteristic UUID strings
  before native GATT lookup as well as caching. Chromium treats a string such as
  `2A25` as a name, not a numeric UUID alias; passing it unchanged prevents the
  serial read. In addition, Chrome blocklists the standard `180A/2A25`
  identifier. The Web adapter maps only that logical read to read-only Bota
  Identity service `B07A0008-0000-1000-8000-00805F9B34FB`, characteristic
  `B07A0008-0001-1000-8000-00805F9B34FB`.
- Firmware returns the same manufacturing serial. Picker optional services
  include Identity; old firmware without it fails closed. All shared serial
  verification (connection, reconnect, snapshot and guarded operations) stays
  unchanged, as do native transports.
- Capability bits 8 (upload context) and 9 (expired-session recovery) are
  recognized, including the device value `0x37f`; unknown bits stay rejected.
  This does not implement or authorize those workflows.

## Firmware update

- Foreground firmware update is exposed through the client's `OTAManager`. The
  application resolves stable image identity to a fresh HTTPS request, while the
  browser host streams bounded chunks directly to OPFS and incrementally
  verifies exact length, SHA-256, and CRC32 before Rust may write GATT. Only
  stable image identity and workflow checkpoints are durable; request URLs and
  headers remain memory-only. An update or non-reconnecting active resume from a
  live connection freshly re-verifies the exact active Device Information serial
  before provider, journal mutation, or OTA GATT. Cleanup-only recovery remains
  local and BLE-free. A compatible verified blob can be reused after reload,
  while an incomplete blob restarts from byte zero with a freshly resolved
  request.
- Reboot recovery requires authorized-device enumeration and filters it to the
  exact browser device ID captured by the verified connection. Cancellation
  retains mutation ownership until provider, fetch, OPFS, GATT, subscription,
  and timer work settles, then reconciles the latest durable journal so a
  compatible verified artifact remains recoverable.
- Generic workflow-host operations, including checkpoint load/save/delete, also
  remain joined before ownership release. Fresh-page recovery for download,
  transfer, and verify phases establishes the same exact authorized connection
  and re-verifies serial before OTA GATT. Before Rust's terminal checkpoint
  delete, the persistence host durably advances the optional firmware-journal
  `state` from `active` to the one-way `cleanup_only` value; any reload from
  that state performs only idempotent checkpoint, blob, and journal cleanup.
- OTA active resume phases and passive WiFi status setup must freshly verify the
  exact active serial before provider, mutation, or characteristic work.
- OTA reload recovery must validate compatible durable journal/checkpoint/blob
  state before GATT, use that exact authorized device for every disconnected
  active phase, and persist the one-way journal `cleanup_only` state before
  terminal checkpoint deletion so reload performs cleanup without provider or
  device work.

## Device logs

- Web device logs have one Rust workflow owner and one diagnostics
  characteristic lease. Resolve subscription setup only after Rust reaches its
  running state, expose only typed Rust `DeviceLog` notifications, and join
  pending subscribe/write cleanup before releasing callbacks or ownership.
  Preserve the canonical Rust behavior that ignores undersized packets without
  resetting sequence state, while sanitizing genuine Rust, bridge, and runtime
  failures. Synchronous throws and rejected promise-like listener results must
  disable delivery and cancel the exact workflow.
- `LogManager.subscribe()` starts the Rust `ReadDeviceLogs` workflow and
  resolves only after subscribe-before-START setup reaches a running state. One
  exact workflow owner and diagnostics-characteristic lease cover the stream.
  TypeScript maps only Rust `DeviceLog` notifications to public
  `{ message, isBacklog }` values; raw packets and decoder details never reach
  application callbacks. The manager freshly re-verifies the active Device
  Information serial before it claims the diagnostics lease; it never opens the
  picker or probes by name. Canonical undersized packets are ignored by Rust
  without resetting decoder sequence state, allowing later valid packets to
  decode normally; genuine Rust, bridge, and runtime failures remain sanitized.
  Synchronous listener throws and rejected promise-like listener results both
  disable delivery and cancel the exact workflow. Removal, listener failure,
  disconnect, and client destruction join initiated subscription setup and GATT
  writes before releasing the lease. A stream that completes without
  cancellation is classified as a retryable connection failure.

## Client presence

`client.clientPresence.nextReport(deviceId)` is passive metadata owned by the
existing verified connection. It performs no BLE or HTTP work; connection
completion creates a random session, reconnect rotates it, and
disconnect/destroy invalidate it. Disconnect listener ownership fences late
callbacks from a replaced connection. Reports expose only platform and public
facade package/version plus session/sequence; the host owns any authorized
heartbeat egress and binding scope. The shared lifecycle fixtures live under
`protocol/client-presence/`. The source native getters use actor/lock-confined
session state and check local adapter connection identity before issuing a
report, failing closed on disconnect or a replaced transport. React Native
Codegen and Flutter Pigeon relay native metadata, substituting only generated
facade package/version labels; they do not mint a second session. Native and
framework build evidence is tracked separately from Web and physical tests.
`cargo xtask client-identity generate` derives all facade identity constants
from `sdk-version.toml` and the existing public package matrix; `npm run check`
rejects drift. No BLE wire protocol is added.

## Release gate

- The Web release gate creates one npm tarball and inspects its archive headers
  and bounded regular-file payloads exactly once without extraction. That pass
  creates a checksum-bound inventory. The Vite consumer installs only the same
  local artifact; the browser stage validates the original inventory, source
  revision, tarball hash, and installed regular-file hashes without parsing the
  archive again before the production ESM/WASM Chromium cases run. CI then
  preserves the tarball and inventory unchanged for protected beta publication.
- Keep the gate on npm 12.0.2 and Playwright 1.63.0 with Chromium only. Run it
  with `npm run web:verify`.
- CI builds the WASM bridge with host paths remapped. Package verification
  records per-file hashes plus raw and normalized tarball hashes.
- Preserve `target/web-release` and its hash inventory unchanged through the
  protected `release.yml` npm OIDC publication. The release publishes under npm
  `beta`, verifies the registry `dist.shasum`, and does not move `latest`.
- The Linux test browser enables only Blink `WebBluetooth` so the fake GATT
  boundary uses Chromium's native UUID validator, with a preflight that rejects
  un-normalized string aliases. This is test configuration, not a browser
  permission bypass or a supported-platform expansion.
- The browser fixture must use Chromium's `BluetoothUUID` validation. Packed
  fakes must reject `2A25`, not just invalid UUID syntax.
- The packed Vite/Chromium consumer checks selected-device serial discovery with
  an empty serial input and enforces the picker user-gesture requirement.

## Physical gate

`docs/testing/web-physical-device.md` is a separate supervised release gate.
Automated Chromium cases use deterministic fake Bluetooth and cannot satisfy it.
Web hardware acceptance stays open while any required row is `NOT RUN` or
failed. The release owner authorized beta publication before this matrix, first
for `1.2.0-beta.7` to `1.2.0-beta.12`; publication is not hardware acceptance.
