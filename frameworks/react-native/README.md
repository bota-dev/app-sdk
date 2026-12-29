# Bota SDK for React Native

Source candidate `2.0.0-beta.23` adds opaque encrypted device-token
provisioning and system-connected BLE discovery to the generated runtime.
It retains `@bota.dev/react-native-app-sdk/runtime` and version 1 installed
OS ports. Canonical artifacts, exact main CI, protected publication and public
consumer checks are required. See the [candidate preflight](../../release/evidence/2.0.0-beta.23-preflight.md).
Device acceptance and application delivery remain separate.

## Online binding and certificate storage (unreleased)

The generated JavaScript runtime requires a secure BLE port and matching
[AUTH characteristics](../../FIRMWARE_PROTOCOL.md#online-factory-proof-and-certificate-storage-unreleased).
Use the current connection object returned by the manager. A previously
connected object, even for the same serial, is rejected.

```ts
const signature = await devices.signFactoryChallenge(device, {
  purpose: 'bind',
  challenge: serverChallengeHex,
})
```

Submit the 128 lowercase hexadecimal signature characters with the original
64-character challenge to the authenticated backend. Use `purpose: 'recover'`
only for a new certificate recovery challenge on an existing binding. The
server verifies the signature.

After device token installation and binding confirmation, verify the current
BLE peer and pinned public key before calling
`devices.writeDeviceCertificateWithReceipt(device, certPem, privkeyPem)`.
Keep both fields in memory, omit them from logs and discard them after the
attempt. If the link or storage acknowledgement fails, request recovery
through the server. Never retry with `deliverCert`. A matching receipt confirms
staging only. The new connection still needs a server trial and confirmation.

The host allows 30 seconds for serial verification and a separate 30 seconds
for the complete proof after pairing. Certificate preflight and the final
receipt each have an eight-second window. All credential writes share a
120-second deadline. Each trimmed field is limited to 2,046 UTF-8 bytes.
At MTU 23, the combined size including both line feeds cannot exceed 4,080
bytes. A timed-out request cancels the port operation and waits for it to
settle before the next command. Custom BLE ports must honor the abort
signal and settle their pending requests.

## First pairing and pairing after reset

The current source keeps the provisioning arguments compatible. Supply the
encrypted envelope and the correct environment. The SDK sends only credential
fragments, including when firmware refuses writes to the reserved endpoint.
Complete the authenticated reset and its receipt before starting a new bind.
Use a fresh envelope for every attempt. Reconnecting an already bound device
requires its full serial number and performs no credential write.

## Removal and reset refusals

On Goer firmware, a device-busy deprovision response resolves to `{ success: false, error: 'device_busy' }`.
A factory-reset refusal rejects the low-level factory-reset request with
`code: 'device_busy'`, `operation: 'factory_reset'`, `protocolStatus: 5` and
`retryable: false`. The compatibility manager's `bleFactoryReset` and
`resumeBleFactoryReset` return `{ success: false, error: 'device_busy' }`
for that refusal. End the attempt when firmware reports busy. A later attempt
requires a fresh user action. Ordinary token provisioning reports a nonzero
status as a provisioning rejection. A timeout alone does not establish device state.

## Automatic Wi-Fi setup (source preview)

Import `createWiFiSetupSession` from `@bota.dev/react-native-app-sdk/runtime`.
Create it with the generated runtime's `client.devices`, the verified device,
backend device ID, binding generation, current-session check and authenticated
POST callback. Call `onBound` with the pairing confirmation, or `onReconnect`
on an existing binding. Use `scan()`, `connect(ssid, password)` or
`connectSaved(ssid)`. The SDK handles signed project country and fresh grants.
Check `status()` for actual association and `close()` the session on retirement.
See [the integration guide](../../docs/secure-wifi.md) for the callback contract
and release status. The individual controls below remain available.

## Device-saved WiFi networks

Use `devices.scanWiFiNetworks(device)` to populate the list. In the generated
React Native runtime, an entry with `isSaved === true` supports one-tap reconnect.
Request a fresh personal WiFi `set` grant, then call
`devices.connectSavedWiFi(device.id, network.ssid, grant)`. Preserve the exact
SSID. A successful receipt means the device scheduled the request. Show the
network as connected after the device reports a connected status for that SSID.
When `isSaved` is false or absent, use the regular join form.

Both `configureSecureWiFi` and `connectSavedWiFi` return
`{ success: false, error: 'auth_failed' }` for an authenticated incorrect-password
result (`0x05`). Prompt for the current password, then submit it through
`configureSecureWiFi` with a fresh grant after confirmation. Keep
`invalid_grant` (`0x01`) separate because it also covers other connection
failures. Never infer a wrong password from an exception or status update. See the
[firmware contract](../../FIRMWARE_PROTOCOL.md#device-saved-wifi-networks-unreleased).

### Listing and forgetting profiles (unreleased)

The generated Android and iOS runtime supports a separate
[management capability](../../protocol/wifi-config-v2.md#saved-profile-management-proposal-v1).
Use `devices.readSavedWiFiCapabilities(device.id)` on each connection. Hide
management without `list`. Call `devices.listSavedWiFi(device.id, grant)`
with a fresh `list_saved` grant to include out-of-range networks. Use the
authenticated `result.list.networks` and retain `result.list.snapshotId` as
a string. Keep failures distinct from an empty list.

Enable removal only with `forget` capability, a personal `canForget` row and
an SSID within `maxForgetSsidBytes` in UTF-8. Confirm the selection and warn
about disconnection for `isCurrent`. Request a new `forget` grant and call
`devices.forgetWiFi(device.id, { snapshotId, ref, ssid }, grant)`. Preserve
the exact returned values locally. Keep these fields out of grant requests,
logs and persistence. Refresh with a fresh list grant and observe radio status
separately. Never replay a deletion after a lost result or stale selection.

## Device firmware update status

A fresh device status can report `state: 'ota'` when firmware advertises
an update in progress (`DEVICE_STATUS[2] = 0x09`). Keep the normal update
progress and installed-version checks. This mode supplies no percentage,
authorization or completion result. Older firmware may omit it. The generated
runtime includes the decoder. Native bridges need matching rebuilt platform
SDKs. Upgrade readers before enabling the code on firmware because older
React Native decoders display unknown device states as idle.

## Recording Start rejections (unreleased)

When `requestStartRecording` returns `success: false`, check `error`.
For `low_battery`, ask the user to charge the recorder. For `storage_full`,
ask them to free space on the recorder. Wait for the user to try again.
Older firmware can return `invalid_state` without identifying either cause.
See the [firmware results](../../FIRMWARE_PROTOCOL.md#recording-start-rejections-unreleased).

## Optional recording activity

The generated JavaScript runtime reads [recording activity](../../FIRMWARE_PROTOCOL.md#recording-activity-and-pause-unreleased)
from the existing status characteristics. Pass the exact connected handle
returned by the manager. A result contains `state` (idle, recording or
paused), `recordingUuid` (32 lowercase hex digits, null when idle),
`mediaDurationMs` (unsigned milliseconds or null for an 18-byte read) and
`pauseSupported`. The flag requires a current 22- or 23-byte snapshot,
explicit firmware support and enough write capacity for the 171-byte grant.
Only offer Pause or Resume for the matching active session. Keep Stop
available while paused, including on devices that only report pause.

```ts
const watch = await devices.subscribeToRecordingActivity(device, onActivity, canRefresh)
const latest = await devices.getRecordingActivity(device)
// On screen teardown or before replacing the connection
await watch?.remove()
```

There is one activity observer per connection. Subscribing replaces it and
reads the initial snapshot. Legacy recording observers and Start/Stop share
the underlying monitor. The SDK reads the optional recording capability on first use per physical connection. A six-byte command result never changes the activity
display. An 18-, 22- or 23-byte snapshot notification triggers a fresh session check.
With the atomic 23-byte format, each check uses one recording read after the SDK
has learned the manual-control capability for this connection. Older devices
use two recording reads around a device-status read. Recording queries,
subscriptions and controls share one format selection per physical connection.
On selectable BES firmware, the SDK writes `03 01` to settings at MTU ≥25
and reads back the choice. At MTU 25 a 22-byte hint triggers a 23-byte read.
At MTU 23 or 24 the link uses legacy reads. The synchronous `canRefresh` gate can suspend notification
reads during exclusive work. Refresh explicitly afterwards.

Discard stale results on a link, binding or account change. Reconnect with a
new handle and resubscribe. The listener receives null after monitor loss.
An inconsistent session yields null. Transport or malformed status reads can
reject. Refresh periodically to recover missed transitions. Keep the current
device status available when duration is unknown. Adapters without these
optional methods return null. Native platform and Flutter enum updates require
matching rebuilt native libraries. This combined read API is currently
implemented by the generated RN runtime.

### Manual Pause and Resume

Pass the same recording grant fetcher as Start or Stop. It receives the
fresh device nonce and an optional abort signal and returns the ordinary
Base64 grant. The SDK holds the BLE authorization turn during the callback.
Keep other BLE operations outside it. Use the UUID the user saw when tapping.

```ts
if (latest?.pauseSupported && latest.recordingUuid && latest.state === 'recording') {
  const result = await devices.requestPauseRecording(
    device, latest.recordingUuid, fetchRecordingGrant, assertCurrentBinding
  )
  if (result.success) onActivity(result.activity)
}
// From the paused state, use requestResumeRecording with the same arguments.
```

The optional fourth argument must synchronously throw if the selected
account, project, binding, connection or intended recording changed. Supplying
it allows one retry when the device explicitly rejects the grant with
`01 00 00 00 00 04` or `01 00 00 00 00 05`. The SDK keeps its BLE turn,
rechecks the session, reads a new nonce and calls the fetcher again. Without
this check the SDK makes one attempt. Start, Stop and remote commands keep
their existing behavior.

Success requires the six-byte success reply and fresh matching activity.
Handle `success: false` and rejected promises. On timeout, disconnect or
missing confirmation, refresh the current recording. Do not add an App retry.
Adapters without the compound BLE lease cannot perform these transitions.

### Optional manual recording timings

In the generated React Native runtime, attach an `onRecordingTiming` callback
to the grant fetcher for one Start, Stop, Pause or Resume call. Keep a separate
collector per call. The observer receives `stage`, `attempt` (1 or 2),
`startMs`, `durationMs`, `outcome` and an optional fixed error `code`.
Times use the caller's `performance.now()` clock, falling back to `Date.now()`.
Observer failures do not cancel commands. No nonce, grant or device identifier
is included. Time the HTTPS request inside the fetcher separately.

The stages distinguish the authorization queue, adapter lease, activity reads,
nonce, subscription, grant write, existing Stop delay, command write and cleanup.
The `receipt` interval starts when the JS host dispatches the opcode and ends at
the first accepted result or failure. It includes Bluetooth and host scheduling
as well as device processing. A reply may arrive during `opcode_write`.
`receipt_wait` measures the remaining wait after that write. These intervals
overlap and must not be summed. A successful wait may still yield a rejection,
which appears on `receipt`. Check the command result for session validation
and use firmware timestamps to isolate processing on the device.

### Firmware log export

The generated JS `/runtime` entry exposes `FIRMWARE_LOG_EXPORT_VERSION = 1`
and `exportFirmwareLogs(device, file, signal)`. Call it for a user-selected,
provisioned connection after checking the active binding. Hardware must expose
the [optional notification pair](../../FIRMWARE_PROTOCOL.md#firmware-log-zip-export-v1).
Streaming logs can stay off.

Implement `FirmwareLogFile` using a private temporary file. On `prepare(size, offset)`
check space and truncate at offset zero, or verify the existing prefix at a
nonzero offset. Append each window synchronously (up to 7,552 bytes), return
the actual disk length from `size()`, and support bounded `read(offset, length)`
for CRC verification. The SDK allows one export and keeps no persistent
checkpoint. It waits up to 30 seconds for the existing connection manager
after a link loss, up to three times per export.
Cancel on binding or account changes. Close the file before sharing its URI
only after the promise resolves. Remove it after sharing, cancellation or error.

### Optional Bluetooth diagnostics

The `/runtime` entry exposes `BLE_DIAGNOSTICS_VERSION = 1`, `BleDiagnostics`
and `BleDiagnosticEvent`. Pass an observer to the generated JS runtime to
collect local evidence. The SDK does not persist or upload these events.

```ts
const runtime = createBotaReactNativeJsRuntime(ports, {
  bleDiagnostics: {
    level: () => settings.bleDetail, // 'off', 'summary' or 'debug'
    onEvent: event => localRingBuffer.add(event),
  },
})
```

Omit the observer to leave the original port in place. Level changes apply at
runtime. Keep both callbacks cheap. Observer exceptions do not retry or cancel
work. Summary includes failures, disconnects, slow operations (at least
500 ms) and transfer totals. Debug also includes ordinary operations.

- `operationId` identifies a local executor owner. `control_queue` measures
  time in the adapter FIFO. `gatt` includes both queueing and execution in
  the shared GATT lane. Its `queueMs` measures enqueue to execution. A
  `previousTurn` identifies the last outstanding entry at enqueue, which can
  itself be queued or later cancelled. Nested port durations overlap.
- The port records discovery, connection, security, MTU, reads, writes,
  subscriptions, disconnect and cleanup. First scan/notification time starts
  at subscription setup and includes waiting for a natural event. Security is
  timed as one host call. Shared listeners retain the installing owner's ID.
- To join manual command logs, set a fresh local `recordingTraceId` on that
  grant fetcher. Only `rec-` plus three hyphen-separated lowercase base36
  fields (1–16, 1–12 and 1–12 characters) is accepted. Never encode device,
  user or media identifiers. Other identifiers stay local to the SDK.
- Both enabled levels aggregate transfer/firmware traffic and notifications.
  Long runs also aggregate repeated reads and writes after 32 ordinary
  accesses in one owner. Counters flush on activity after five seconds and
  on owner completion or unsubscribe. `count` includes failures. `bytes`
  counts observable successful payload bytes, without assuming opaque lengths
  or delivery to storage. `durationMs` spans the first through last observation.
  Use longer windows for approximate rates. `maxMs` is the longest individual
  operation. Queue fields on a summary describe the longest wait. Error fields
  describe the last observed failure. Repeated packets alone cannot prove a retry.
- Characteristic names come from generated protocol metadata. Unknown names,
  addresses, payloads, credentials, native error messages and raw operation
  IDs are never forwarded. Numeric platform codes are included when available.

## Generated JavaScript runtime and app OTA updates

Use `deviceDisconnected` to update connection state after a peripheral reboot.
Await `devices.disconnect(device)` before displaying a manual disconnect as
complete. See [secure BLE disconnect and reconnect](../../docs/parity/ble-link-security.md#disconnect-and-reconnect).
For interrupted V2 uploads, follow the [Bluetooth power-cycle and resume flow](../../docs/parity/background-bound-ble.md#resuming-a-v2-recording-after-a-phone-bluetooth-power-cycle).

Keep the host's [bounded BLE execution window](../../docs/parity/background-bound-ble.md#bounded-execution-for-v2-recording-transfers)
open through cloud publication, receipt verification, device confirmation and
cleanup. During that window, the generated runtime also uses the optional
`lifecycle.waitForBlePoll` clock for managed upload retries, receipt polling
and request deadlines. Without a host clock, these waits use JavaScript timers.

On foreground restart, the first automatic reconnect checks for a retained
system link using the verified peripheral ID saved in the current scope.
Android requires a native rebuild with the updated `BotaBleSession` module.
iOS uses the BLE PLX control-service lookup. Both paths still acquire a local
connection and verify the full serial and link security before adoption.
An unavailable lookup falls back to discovery.

For a bound device, pass `resolveBoundDeviceMac(serialNumber)` to
`createBotaReactNativeJsRuntime`. Return the selected binding's advertised
MAC as twelve hexadecimal digits or six colon-separated bytes, or `null`
when unavailable. The runtime falls back to the address saved for that
serial. With a known address, automatic and explicit reconnect scans wait
for an exact manufacturer MAC. A scan timeout does not trigger same-name
connections. A retained system link is eligible only if its verified
record agrees with the address. Every link still requires a full GATT
serial check and secure adoption.

Without an address, the existing peripheral ID and legacy discovery paths
remain available. A unique matching manufacturer advertisement can shorten
the first foreground automatic scan to 400 ms after it appears. Android
requests BLE PLX LowLatency on this first scan. iOS keeps its Core Bluetooth
options.

Pass `earlyReconnectProbe: false` to `createBotaReactNativeJsRuntime` to
disable the early probe without changing exact matches or Android scan mode.
See [reconnect timing, cache rules and qualification](../../docs/parity/background-bound-ble.md#foreground-automatic-reconnect).

`devices.requestStartRecording` and `devices.requestStopRecording` return the
device's command result as soon as it is available. Successful commands also
refresh the recording-state cache. Use `devices.getRecordingState` or subscribe
to device status when the UI needs the current recording state.

The unpublished [system-connection discovery correction](../../docs/parity/apple-connection-ownership.md#react-native-generated-runtime-system-retrieval)
lets `createBlePlxPort` query an installed manager's optional `connectedDevices`
API during scanning. Retrieved candidates still require a normal local connect
and full serial verification. This source change is not in public beta.20;
publication and physical iPhone recovery remain separate.

The unpublished [managed completion handoff](../../docs/parity/managed-completion-retirement.md)
retains confirmed journal completion across normal transport retirement, while
preserving explicit cancellation and scoped durable cleanup checks.

The unpublished [diagnostic cleanup correction](../../docs/parity/retired-log-cleanup.md)
skips unsubmitted log STOP after retirement, joins submitted writes and captured
monitors, and observes void log-removal rejections. Genuine cleanup failures
remain visible; fresh qualification and phone teardown remain separate.

The unpublished configure-retirement follow-up logs debug only when exact
cancelled initialization belongs to an admitted destroy and cleanup succeeds.
Rejection/error events and genuine failures remain unchanged. See the
[current qualification boundary](../../docs/parity/configure-retirement.md).

The unpublished Rust connection follow-up retires exact late attempt results
while joining Disconnect after a deadline. See the [candidate boundary](../../docs/parity/connection-attempt-retirement.md);
canonical adoption and 504 local RN tests pass; fresh main and normal reconnect
acceptance remain pending.

The unpublished ordinary-control correction orders simultaneous status,
subscription and settings calls before their executor leases. It accepts one
active and up to 32 pending calls, retains exact scope/connection identity and
rejects queued work on teardown. Upload ownership remains exclusive.
See [source qualification](../../docs/parity/ordinary-control-admission.md).

The unpublished bound-model correction adds optional `resolveBoundDeviceModel`
to `createBotaReactNativeJsRuntime`. Supply only an authenticated exact current
binding record `{serialNumber, model, bindingGeneration}`; return `null` when
unavailable and invalidate the runtime on account/project/binding/model changes.
Rust permits this fallback only for legacy GATT model `BOTA_DEV`, rejects
conflicts and preserves Note cellular normalization. See the
[qualification boundary](../../docs/parity/bound-device-model.md).

Published beta.18 corrects Android MTU observation in the BLE PLX OS port using
BLE PLX 3.5.1's existing installed API. Its accepted main qualification,
protected publication and public consumer checks pass; see the
[publication evidence](../../release/evidence/2.0.0-beta.18-publication.md)
and dated [preflight](../../release/evidence/2.0.0-beta.18-preflight.md).

Published beta.17 adds `deriveSyncStatus`, `UPLOAD_RECOVERY_VERSION` and
`readClientPresenceObservation` to `/runtime`. Use the generated runtime's
`createUploadRecoveryProvider` method to retain shared Rust recovery policy.
The pure `isEmptyLegacyAndroidV2CheckpointCatalog(bytes)` helper uses generated
Rust to recognize the exact empty catalog left by successful native Android
cleanup. An OS inventory may supply its complete file or a 13-byte prefix for
longer files. Unknown, truncated, trailing or pending evidence remains blocked;
this helper does not import legacy queues/files or authorize their removal.
Use each generated runtime for one configured lifetime. Make repeated app-level
configuration idempotent, and create a fresh runtime after destruction or a
scope change. Reconfiguring the same `runtime.client` currently destroys its
generated core and rejects with `runtime_destroyed`; the native compatibility
client's reusable-instance behavior is not established for this factory.
Managed encrypted-v2 `baseUrl` accepts HTTPS origin-root routes (for example
`https://your-backend.example/`) and existing path prefixes. Root normalizes to
an explicit empty API prefix; an omitted low-level prefix still defaults to
`/v1`. All beta.17 public package/consumer gates pass; installed-app and physical
qualification remain separate.

Published beta.17 includes `createBotaReactNativeJsRuntime` in the
`@bota.dev/react-native-app-sdk/runtime` entry. Rust supplies the executable JS
protocol/workflow implementation; no WebAssembly or native Rust engine runs in
the application. Its exact public npm archive matches the approved main-CI
inventory. A fresh public install configures and destroys the generated client
with native imports, registry access and WebAssembly rejected; strict declarations
also compile. All five package/public-consumer gates pass; separate app/device
acceptance is tracked in the
[publication review](../../release/evidence/2.0.0-beta.17-publication.md).
The ordinary package retains native adapters, Codegen, autolinking and its
compatibility API. Importing `/runtime` evaluates without native module imports
or registry access; selecting it does not disable package autolinking. The
companion directory is a private verification fixture with no npm publication.

### Optional native autolinking exclusion

An app using the generated factory and installed generic OS ports can exclude
the bundled Bota native adapters in its app-side `react-native.config.js` before
building:

```js
module.exports = {
  dependencies: {
    '@bota.dev/react-native-app-sdk': {
      platforms: { ios: null, android: null },
    },
  },
};
```

Generic BLE, files and other host libraries must still be installed. The native
compatibility factory requires its adapters to remain linked. Importing `/runtime`
alone does not change linking. This follows the
[React Native CLI configuration](https://github.com/react-native-community/cli/blob/main/docs/autolinking.md#how-can-i-disable-autolinking-for-unsupported-library);
installed-app and physical qualification remain pending.

```ts
import { createBlePlxPort, createBotaReactNativeJsRuntime,
  type BotaJsHostPorts } from '@bota.dev/react-native-app-sdk/runtime';

const lifetime = new AbortController();
const ports: BotaJsHostPorts = {
  apiVersion: 1,
  platform: 'ios',
  signal: lifetime.signal,
  checkScope: assertCapturedAccountProjectAndBinding,
  ble: createBlePlxPort(installedBleManager),
  persistence: privateScopedPersistence,
  files: reopenableScopedFiles,
  randomBytes: secureRandomBytes,
  network: registeredNetworkTransfers,
};
const runtime = createBotaReactNativeJsRuntime(ports, {
  backend: { fetch: redirectRefusingHttps },
  uploadFile: uploadOpaqueFile,
});
await runtime.client.configure({ environment: 'production' });
lifetime.abort(); // logout, reassignment or teardown
await runtime.client.destroy();
```

The generic BLE port reports actual radio and permission state through optional
`readBluetoothState`/`observeBluetoothState` ports, normalized by generated Rust.
Without those observations the generated client remains `unknown`, and
`waitForBluetooth` cannot report readiness. Teardown joins state observations.
On Android, the secure BLE PLX port can reuse the MTU negotiated by
`connectToDevice` once when discovery on that link reports the same valid
non-default value. Otherwise it uses the connected `requestMTUForDevice`
operation. Android scan-cache entries can omit the negotiated capacity.
Cancellation joins submitted transactions before releasing the connection.

The named host values implement exported primitive interfaces. Hosts obtain
Bluetooth permissions and own installed libraries. Files support scoped reopen,
bounded reads and durable flush/readback. Journals retain one captured private
namespace. HTTP/file upload refuses redirects before credentials/data are sent
and joins cancellation; RN's default XHR-backed fetch cannot provide that fence.
Shape preflight checks API version 1 before any OS effect.

Generated Rust chooses framing, transfer windows, retries, backend recovery and
receipt-gated cleanup; JS executes OS I/O. Ciphertext and signed documents are
bounded internal SDK transport values, while public APIs return metadata and
progress/results. Recording keys remain on the device or behind installed secure
handles; JS gains no signing/decryption authority. The historical private-PEM
import remains a compatibility gap outside the modern key target.

Generated firmware update uses the canonical Rust OTA/reboot recovery loop.
The unreleased [BLE window extension](../../FIRMWARE_PROTOCOL.md#windowed-ble-firmware-upload-unreleased)
uses bounded receiver credits and selective retries only after a valid READY
offer. Existing devices retain fixed eight-packet pacing. The generated host
replays missing frames from memory, so a firmware file port receives only
sequential reads within the transfer. Keep the verified download immutable
through unregister. Published beta.27 does not include window negotiation.
`firmwareRecovery.timeoutMs` can narrow its budget; `delayMs` is legacy-adapter
behavior only. In generated JS mode, the first verified reboot/reconnect phase
starts one recovery window of up to five minutes. The SDK polls the connected
device and reconnects on a lost link or failed read within the same window. The host persists the verification time, attempt identity and firmware SHA-256 with the device and target version.
On restart, a fresh identity read can confirm the target immediately. A matching verified package can use the remaining
window on the current link. When an expired or legacy record still reports the old version, the SDK returns
`firmware_restart_required`. Passing `true` as the fourth argument of `performUpdateWithRecovery` authorizes a fresh transfer
after that check. A live confirmation window still takes precedence. The generated host writes the device grant
when the core admits the transfer. Repeated scans share exponential backoff across scan failures and failed version reads.
Custom v2 providers use `readEncryptedUploadV2AuthNonce(operationId)` and the
operation-scoped `registerEncryptedUploadV2Material`/`releaseEncryptedUploadV2Material`
registry. Managed v2/BYO/status factories use supplied scoped HTTP effects.
See the [complete port/material contract and review](../../docs/parity/react-native-runtime.md).

Beta.16 retains beta.15's native compatibility corrections: Apple single-ATT
transfer bounds and local connection ownership,
awaitable React Native reconnect pause, and the reviewed main OTA, recording
marker, protected-status and BYO storage changes. Generated-JS npm publication,
consuming-app OTA and physical acceptance remain separate gates. Generic
OS ports must be installed in an initial app binary; compatible generated logic
can subsequently update through the app's OTA mechanism. New OS capabilities or
transport fixes still require an app build.
The managed Apple backend also matches the strict session-create request without
an EndUser override; recording creation and native scope fences retain EndUser.
See [request correction](../../docs/parity/v2-managed-backend.md#october-12-apple-session-request-correction).

Bluetooth device SDK for Bota Pin and Bota Note applications. The 2.x distribution
preserves the public TypeScript API of `@bota.dev/react-native-sdk@0.0.65`
through its existing native adapters. The generated factory is a separate execution
path over primitive OS ports; it does not call those full Bota native workflows.

The setup and native-material examples below describe the bundled root entry.
Generated-mode consumers use the version-1 generic ports above.

## Requirements

App SDK beta.6 and later expose `BotaDeviceSDK.clientPresence.nextReport(deviceId)`.
It returns `BotaClientPresenceContext | null` from the native verified connection,
preserving native session/sequence while identifying this React Native package
and its generated version. It makes no HTTP call or device command. Destroy
discards late metadata results. The host explicitly relays a report alongside
fresh status; see the root README. The frozen compatibility `BotaClient` and
compatibility `DeviceManager` APIs are unchanged. Rebuild native binaries when
adopting changes to that native API.

- React Native `0.86.3` or newer with the New Architecture enabled
- iOS `15.1` or newer
- Android API `26` or newer
- Node.js `22` or newer for installation and application builds

## Install

Published beta.17 includes the generated-JS factory through `/runtime` and retains
the native-adapter path. See the
[publication review](../../release/evidence/2.0.0-beta.17-publication.md).
Rebuild native applications and reconnect explicitly after connection loss.
Physical completed-resume acceptance and wider GATT recovery remain separate.
Remove `@bota.dev/react-native-sdk` before adding the replacement; do not
co-install both. Standalone maintenance ended September 29, 2026; follow the
[retirement and migration notice](../../docs/migrations/react-native-sdk-sunset.md).

```bash
npm install --save-exact @bota.dev/react-native-app-sdk@2.0.0-beta.17
npx pod-install
```

Rebuild the native iOS and Android applications after installation. An Expo Go
runtime cannot load this native module; use a development or production build.

An application-native upload pod may depend on `BotaDeviceSDK`. With static
SwiftPM linkage, the SDK's CocoaPods workaround normalizes the module-map path
in both aggregate and dependent-pod cached build settings. This preserves the
path when Expo later writes macro flags. Do not work around missing module maps
by adding another copy of the Apple SDK.

Expo prebuild and EAS projects must set the Android minimum SDK explicitly. Add
the Expo-compatible `expo-build-properties` package and configure it in the app
config:

```ts
plugins: [
  [
    'expo-build-properties',
    {
      android: {
        minSdkVersion: 26,
      },
    },
  ],
],
```

## Configure

```ts
import { BotaClient } from '@bota.dev/react-native-app-sdk';

await BotaClient.configure({
  environment: 'production',
});

await BotaClient.waitForBluetooth();
```

The `BotaClient.devices`, `BotaClient.recordings`, and `BotaClient.ota`
managers become available after configuration completes.

In unreleased React Native source, `devices.enableAutoReconnect(serial)`
registers a single target. Read `devices.getAutoReconnectState(serial)` and
subscribe with `devices.onAutoReconnectStateChanged((serial, state) => ...)`.
Call `.remove()` on the returned subscription during teardown.

- `idle` means this target has no automatic recovery registration.
- `waiting` means registered with no scheduled attempt.
- `searching` covers the bound system request or a scheduled foreground search.
- `connected` means this target has an adopted connection.

When returning to the foreground, call `devices.retryAutoReconnect(serial)`
after checking the account, device, OTA and manual disconnect guards. It
reconsiders a waiting target without enabling a disabled one. Android hosts
using `createBackgroundBleSession` should also resume their native session.
See [recovery and security boundaries](../../docs/parity/ble-link-security.md#disconnect-and-reconnect).

Published beta.15 workspace coordination adds
`await BotaClient.devices.pauseAutoReconnect()`. Fence new reconnect work and
retry rearming first, then inspect fresh device activity and disconnect idle
connections before changing scope. This method waits for submitted reconnects;
it does not itself disconnect. Existing `disableAutoReconnect(): void` remains
unchanged. Earlier beta.14 does not include the addition; see
[verification and delivery limits](../../docs/parity/workspace-reconnect-quiescence.md).

Discovery exposes the manufacturer-advertised `macAddress` as uppercase,
colon-separated bytes (`AA:BB:CC:DD:EE:FF`), preserving the legacy React Native
registration contract. Compact native addresses are formatted at the RN
boundary; missing or malformed advertised values become `null`. The peripheral
`id` is unchanged and is never substituted for an absent advertised MAC.

## Encrypted upload v2

Current source includes `createEncryptedUploadV2Backend` for iOS/Android. Supply
your authenticated backend URL, fresh-token callback and scoped identity; the
SDK owns native session journaling, manifest replay, verification polling and
signed-receipt delivery. See the [managed integration](../../docs/parity/v2-managed-backend.md)
for the example, backend routes, restart trigger and release limits. Beta.10
does not contain this helper. The low-level provider below remains supported.

In unreleased source, `MANAGED_CAPTURE_RECOVERY_VERSION === 2` identifies
the generated adapter with Dashboard preparation by device recording. Deploy
the matching API first. Retry with the desired `transport` (`ble` or
`local_wifi`). The SDK verifies ownership and requests a signed replacement
when needed. The optional `inspectRecovery` result is a local hint.

When migrating, pass `pendingCreate` only for a known uncertain attempt and
`priorUpload` for a known pointer. Persist `awaiting_device_confirmation` in
the optional asynchronous `onRecoveryState` callback and pass
`allowCreate: false` when retrying published work. Keep the task until sync
completes. A published Wi-Fi owner that still needs a hotspot join can return
`BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED` on a BLE retry. Ask the user to
retry with local Wi-Fi. See the
[Dashboard recovery contract](../../docs/parity/v2-managed-backend.md#dashboard-recovery-by-capture)
for migration, checkpoint reuse and firmware limits.

The target encrypted-upload-v2 runtime is an additive `BotaDeviceSDK` API; it
does not change the legacy `BotaClient` recording providers or events:

```ts
import { BotaDeviceSDK } from '@bota.dev/react-native-app-sdk';

await BotaDeviceSDK.recordings.syncEncryptedRecordingV2(
  device,
  recording,
  async (request) => selectNativeEncryptedUploadV2(request),
  (progress) => updateUploadProgress(progress),
);
```

For the installed native-adapter path, the provider receives a fresh native capability snapshot, immutable recording
identity, and optional versioned checkpoint. It returns only the upload
session, owner revision, security policy, and an opaque native material
registration ID. Before returning that ID, application-native Swift or Kotlin
code must register the complete material once with
`BotaDeviceSDKEncryptedUploadV2Materials.register(...)`. Authorization,
manifest, receipt, staging URL/header/credentials, native file bytes/paths,
keys, nonces, tags, ciphertext, and plaintext must remain in that native
adapter and never cross JavaScript or Codegen. Selection is explicit and never
downgrades to a legacy profile.

Runtime compatibility metadata remains disabled until the separate firmware,
release, and hardware gates pass; this API does not advertise device support.
Its target-facade tests and the maintenance SDK `0.0.67` runtime tests are
cross-referenced by the same canonical v2 workflow evidence in CI and tagged
release verification. The frozen public compatibility surface remains `0.0.65`.

### Native App Integration

This section describes the native-workflow compatibility route. The generated
`/runtime` catalog uses narrow OS ports; its unpublished ordered-admission
follow-up is tracked in [the catalog review](../../docs/parity/catalog-admission.md).

Current source adds `BotaDeviceSDK.recordings.listPendingRecordings(device)`.
It returns legacy recordings and v2 entries tagged by `storageFormat: 3`, with
the full UUID/generation, ciphertext length/hash and catalog metadata. Catalog
errors do not silently downgrade to legacy listing. These changes require
matching native source and a newly built application; beta.1 is insufficient.

The v2 sync method accepts a fifth argument `{ signal, operationId }`. The
optional operation ID is a fresh UUID shared with an application-native
adapter; cancellation stops and awaits that exact operation. Native provider
contexts expose an operation-scoped `readAuthNonce` callback. An RN application's
Swift/Kotlin adapter can call
`BotaDeviceSDKEncryptedUploadV2Materials.readAuthNonce(operationId)` while the
profile request is pending; it must not make a competing public BLE read.

Native material must supply `uploadContext`, which relays opaque challenge/proof
documents through the application backend. The SDK owns the bounded device
handshake before authorization and the first completion receipt. Ordinary v2
requires capability mask `0x17f`; expired-session replacement requires `0x37f`.
Neither the app nor SDK verifies backend signatures or trusts the phone clock
as a substitute for device verification. Cancellation discards late native
material via `cancelPreparation`; it does not delete recoverable recordings.
Historical checkpoints without ciphertext identity may resume the same owner
but cannot authorize replacement. See `docs/parity/v2-demo-*.md` for evidence
and limitations. Hardware and publication gates remain unchanged.

## Native Compatibility Additions

Current source follows the diagnostic and upload-recovery additions from
maintenance SDK commit `318974f925a573cf04b0d624978bee04784af09b`. These additions
are not part of the published `2.0.0-beta.1` package.

- `BotaClient.devices.readDiagnosticEvents(device)` returns a bounded batch.
  Reading does not delete it. After the application durably accepts events,
  call `acknowledgeDiagnosticEvents(device, acceptedEventIds)` with their exact
  16-character lowercase hexadecimal IDs. The native `BotaDeviceSDK.logs` API
  exposes the same methods. Firmware must support the diagnostics service.
- Configure `uploadRecoveryProvider` to refresh upload credentials for the
  original recording and account/project scope after restart. Only non-secret
  queue metadata persists; recording bytes stay in native files. Completion
  acknowledgement is required before releasing recoverable files.
- Legacy `RecordingDataStore` JavaScript byte callbacks are not supported.
  Supplying one fails configuration explicitly. Use the native file store and
  credential/completion callbacks instead; this is a migration adaptation,
  not byte-store API equivalence.

See the repository's `docs/parity/` notes for recovery contracts and test
coverage. This does not enable encrypted-v2 device support or complete the
separate physical-device and application rollout gates.

## Documentation

Published beta.15 exports `createProtectedStreamingStatusBackend` for
read-only protected STREAMING metadata. Configure a scoped HTTPS `baseUrl`,
optional `organizationId`, lifetime `signal` and fresh application
`getAccessToken`; call `getStatus({ recordingId, sessionId,
recordingGeneration, writerEpoch })`. The exact session identity is checked;
`revision` remains a decimal string and may be `"0"`. Cancel the lifetime and
call `dispose()` on workspace or account changes. A matching rebuilt native
binary is required; published beta.14 lacks these methods. `sealed` means
marker metadata only, never audio completion or permission to delete. This
reader does not start protected capture or relay signed documents. The new
generated runtime implements this read facade through its conforming HTTP port.
See `docs/parity/protected-streaming-status.md` in the source repository.

beta.15 已发布上述只读状态接口，原生适配器路径必须使用匹配的原生二进制；beta.14 不包含
这些方法。查询校验精确会话身份，revision 保持字符串且允许 `"0"`；账号或工作空间
变化时取消并释放。`sealed` 仅指标记元数据，不代表音频完成或允许删除；本接口不启动
protected 采集，也不转发签名文档。

See [docs.bota.dev](https://docs.bota.dev) for pairing, provisioning,
recording transfer, WiFi, OTA, and device-management guides.

## License

MIT

Redistribution of the generated SDK must retain
[third-party notices](THIRD_PARTY_NOTICES.md) and their complete license texts.

## Standalone migration additions (beta.6)

`BotaClient.clientPresence.nextReport(deviceId)` and
`BotaClient.devices.clientPresence.nextReport(deviceId)` return the standalone
`SdkClientContext` shape (`schema_version`, `session_id`, `sequence`, `platform`,
`sdk_package`, `sdk_version`) or null. This is passive diagnostic metadata.
The existing modern facade still returns camelCase fields, now typed as
`BotaClientPresenceContext`; callers that imported its former `SdkClientContext`
type should rename that type import. No native wire fields changed.

Use `readClientPresenceObservation` around a fresh status read and an exact host
scope guard, then attach the report and the authorized `binding_generation` to
the existing authenticated BLE heartbeat. Skip during competing work; do not
add timers, replay offline reports, or treat metadata as device authority.

For the native-adapter path, use `createUploadRecoveryProvider` with an authenticated, disposable
`UploadRecoveryBackend` lease. The helper checks identity and evidence, obtains
fresh credentials, and completes the original backend recording before native
cleanup. Supply the initial `recoveryScope` and configure the provider before
starting batch sync. Do not call backend completion only after the sync generator
returns: device confirmation has already happened then.

For legacy completion, preserve a pending response as numeric `status: 425`
with `data.error.code === 'upload_verification_pending'`. The current source
helper retries only that classification with 1–2 second jitter for two minutes;
the queue then retains completion for a later attempt without consuming its
upload-repair budget. The native journal's `completionPending` phase prevents
another PUT after restart while the backend remains pending. This phase never
permits cleanup without the exact completion ACK; only authenticated
`integrity_failure` permits a repair upload. Scope changes and cancellation
remain fenced. The host must honor request aborts and provide HTTP timeouts.
Native implementation fixes require matching rebuilt adapters. Generated-mode
consumers use `runtime.createUploadRecoveryProvider` with Rust policy and scoped
file/HTTP effects. Timers require a live JS runtime; encrypted-v2 receipt recovery
is unchanged. See `docs/parity/upload-recovery.md` for evidence and limits.

Failed pre-upload Bluetooth tasks can be retried through `syncRecording` using the
same recording UUID, device, cloud recording ID and `recoveryScope` when
`RECORDING_TRANSFER_RETRY_VERSION === 1`. The manager keeps the original sink and
checkpoint, rejects conflicting/concurrent owners, and retains the cloud pointer.
Complete local files continue through HTTP recovery without another BLE transfer.
Missing/ambiguous identity or completion-pending evidence must not be discarded.
`BotaJsHostError.reason` exposes only fixed transfer diagnostics (`sequence_gap`,
`receive_buffer_overflow`, `checksum_mismatch`, `encrypted_chunk_too_short`,
`encrypted_header_missing`); the protocol, ACK and durable completion gates are unchanged.

## Automatic retained uploads

New legacy queue entries persist `transferPending` while waiting for a device file.
On restart the manager can retry that exact interrupted transfer with its original
recording ID. Older pending entries without enough evidence remain blocked. Keep
the original queue and its scoped files.

Configure `backgroundSyncEnabled: false` to disable automatic retained-upload
recovery and restored-completed-file release before initialization. Explicit sync
and cleanup remain available. `resumeUploads()` only unpauses operations and does
not override that configuration; omitted/true retains automatic recovery.
Host-owned explicit auto-sync calls remain separate. See the
[admission scope and evidence](../../docs/parity/background-sync-admission.md).

### Unreleased local WiFi OS bridge

Before starting an ordinary encrypted BLE transfer, a generated JS host can
call `runtime.supportsLocalWifiHandoff(device, signal)`. Offer a manual switch
only on `true`. A missing method, false result or rejected read leaves BLE
available. The check reads the current device's signed recovery capabilities
and local WiFi profile without requesting phone permissions, joining a
network or preparing an upload.

For marked encrypted recordings, check `LOCAL_WIFI_MARKERS_VERSION === 1`
and pass `true` as the third argument to `supportsLocalWifiHandoff`. Only
this probe reads the extra marker characteristic. The SDK rechecks it at
admission. The [marked transfer checklist](../../docs/parity/local-wifi.md#highlight-integration-checklist)
covers firmware and backend requirements, pairing of receipts, and retry rules.
Keep Bluetooth available until the device reports completion.

The same transfer progress callback reports new local WiFi bytes after
checkpoint readback. A full byte count still requires cloud and device
confirmation. After a confirmed hotspot failure, wait for cleanup before
requesting managed Bluetooth recovery of the same capture. For a paired
integration build, see [returning to BLE](../../docs/parity/local-wifi.md#returning-to-ble)
for the separate `blePrefixResume` and `wifiPrefixResume` options.
With no eligible checkpoint or pending handoff, Bluetooth can restart at
zero after the SDK verifies a new owner and the device accepts START.
Stop, integrity errors, rejected authorization and uncertain cleanup must
never initiate a fallback.

On the generated React Native BLE path, the opening reply budget after a
successful GATT write is 90 seconds for RESUME on ciphertext files of at
least 16 MiB and for all eligible Wi-Fi prefix proposals. Smaller ordinary
resumes and fresh START keep the 30-second budget. This provisional threshold
is based on total ciphertext length. It does not extend a signed grant.

The device has a separate 90 seconds to prepare its first manifest chunk
after the final durable window ACK or an
accepted resume at the exact ciphertext length. The usual 30-second idle
timeout applies during audio transfer and between manifest chunks. A timeout
retains the checkpoint for recovery of the same capture. Wait for completion
before removing the task, even when transfer progress reaches 100%.
For marked recordings over BLE and local Wi-Fi, the SDK requires both
receipts and an exact device completion status after CONFIRM. A missing
notification permits one status read on the same link. If that fails,
retain the file and checkpoint and reconcile the original recording.

The JS host accepts manifest chunks that arrive on the storage monitor before
the matching PREPARED control notification. It still requires authenticated
PREPARED and a verified manifest before opening the hotspot.

When an Android transfer needs the hotspot and phone Wi-Fi is off, the
rebuilt native module and JS host report `local_wifi_disabled`. Prompt the
user to enable Wi-Fi and retry the same recording. The SDK leaves the switch
under user control. Receipt recovery can still use a verified complete file
without joining the hotspot.

Android hosts that stop transfers on a background event should track
`onSystemNetworkChooserChange(pending)` in the options passed to
`createNativeLocalWifiPort`. While a join is pending, the system Wi-Fi dialog
can pause the visible Activity. Let the native module handle Activity stop and
destruction during that interval. Keep explicit Stop available. This behavior
requires a rebuilt Android app.

The optional `BotaLocalWifiTransport` module and `/runtime` export
`createNativeLocalWifiPort` connect native association/pinned TLS IO to the
existing generated-JS workflow. A rebuilt native App and an actual authenticated
BLE verifier are required; missing capability fails before provider admission.
Generated-JS consumers can select the optional `/native-io` build configuration
to link only network IO. Expo ignores the dependency root override: use Android
`sourceDir: 'native-io/android'`, exclude the full iOS pod and explicitly add the
standalone `BotaLocalWifiTransport` pod, as Bota One's config plugin does.
The actual Android App candidate builds with this configuration; its generated
schema contains only the WiFi IO module. Profile-2 control and App source are
implemented; public release adoption, iOS target compilation and external
firmware acceptance remain pending. See [installation and limitations](../../docs/parity/local-wifi.md#standalone-native-packaging).

### Retired room-based speech preview

The unpublished `/speech`, `/speech/native-media` and `/speech/livekit` entries
have been removed. Use `/speech/recording` and the native recording owner described
below. The generated JavaScript device runtime no longer duplicates native speech
session, capture or recording policy. Grants, PCM and archive keys remain native.
The internal recording companion no longer links LiveKit or its old room bridge.
See the [usage audit and qualification](../../docs/parity/legacy-speech-cleanup.md).

## Saving edited audio

The App owns editing and finished files. `createRecordingEditClient` from the
root or `/runtime` entry coordinates saving, uploads and recovery through an
authenticated host. See the [recording editing contract](../../docs/recording-editing.md).
This helper requires the matching qualified package before consumer enablement.

## Recording-owned realtime speech preview

The current direct recording activity, microphone/archive ownership, native
bridges and consuming examples are documented in the [integration guide](../../docs/parity/recording-speech.md).
This source preview is unreleased and requires backend and platform qualification.

During OTA confirmation the host reports each scan's observation count and whether the stored peripheral ID was seen. Connect, discovery, serial comparison, link security admission and firmware reads carry the same scan attempt (zero denotes the original link), phase and available native BLE error numbers. A selected peripheral ID is a routing hint. The serial comparison identifies the device. Reports omit addresses, serials, packet contents and exception messages. These observations issue no additional BLE requests.

On OTA reconnect the core matches the full public serial first. Before the first protected firmware-version read on each new connection, the host invokes the port’s security admission under the existing recovery deadline. The secure Android port confirms bonding and probes the protected link-security characteristic. Pairing refusal and missing permission return control to the caller. The diagnostic `link_security` includes the phase, scan attempt, stable SDK code and available numeric native errors. Consumers can use `diagnosticFirmwareErrorCode` from the runtime entry point to apply the same code allowlist to their exported journal.
