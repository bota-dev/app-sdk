# React Native generated JavaScript runtime and OTA boundary

## OTA recovery

| Contract | Acceptance evidence | Status |
| --- | --- | --- |
| Narrow probes and verify full serial | Generated adapter tests for nearby devices, split packets, changed IDs, address conflicts, suffix collisions and rescan | Matched in source tests |
| Interrupt only the pending attempt and join cleanup | Executor tests for matching ownership, order, late success and foreign IDs | Matched in source tests |
| Reuse only a confirmed clean iOS cancellation | PLX tests for two receipts, still connected, missing, failed or stalled queries and non-iOS behavior | Matched with mocked ports |
| Correlate without exposing identities | Firmware diagnostic and adapter tests for ordinals, match reasons and nested OS codes | Matched in source tests |
| Physical BLE and installed version | Repeat with an iPhone and Android phone, rebooting target and nearby devices | Unverified |

## Other runtime checks

The [Wi-Fi setup session](../architecture/react-native-generated-runtime.md#wi-fi-setup-sessions)
uses explicit device model types. Its standalone TypeScript consumer checks
that the declarations resolve without the native package index and that scan
results reject access to a password field. This covers the source build only.

The [Online factory proof](../../FIRMWARE_PROTOCOL.md#online-factory-proof-and-certificate-storage-unreleased)
uses the public manager's exact connection object, the control queue and
a fresh security admission before challenge or certificate writes. Tests
exercise both purposes, malformed frames, incompatible ports, stale handles,
scope changes, interrupted writes and receipt matching. Mock-clock checks
cover a stalled serial read, security probe, challenge write, page read,
preflight and credential write. The host cancels at the phase deadline,
rejects late replies even before the timer fires and joins the active port
request before a queued command can start. Security admission preserves
the port's pairing deadline with a 120-second host ceiling. Native-only adapters
lack these extension methods and fail before the first write. Publication,
board qualification, protected key storage and a live connection trial
remain independent acceptance checks.

The [BLE link security profile](ble-link-security.md) adds mandatory security
admission for first-party RN Apps, including Android OS bonding. It requires
matching firmware, a new SDK release and native App rebuilds; existing package
pins do not provide this capability.

The unpublished [managed completion handoff](managed-completion-retirement.md)
preserves confirmed journal completion across normal transport retirement.
Cancellation and scoped durable cleanup remain separate gates.

The unpublished [pending-catalog admission correction](catalog-admission.md)
orders the normal app's pre-Sync query in the existing bounded FIFO, retaining
one catalog lease and joined cleanup. Protocol and durable upload policy remain
unchanged.

The unpublished [V2 workflow admission follow-up](v2-workflow-admission.md)
orders explicit encrypted sync behind admitted controls and retains one owner
through preparation and generated transfer. Existing workflow/BYO refusal,
scope fences and joined cleanup remain; no automatic replay or native change is
introduced. New qualification and physical acceptance remain separate.

The unpublished [current-connection ownership correction](current-connection-ownership.md)
retires the old compatibility-manager entry when the single-current generated
runtime replaces its device. Stale status/disconnect targets refuse before IO;
Rust/core and installed native contracts remain unchanged. New source and
physical qualification are separate from occupied beta.19 artifacts.

Published beta.19 includes the dated lifecycle/control/model/admission and
managed-v2 corrections below at accepted source `7a4ff009`. All five package
publications, public generated-runtime/strict-type/native consumers and complete
archives pass; see the [publication review](../../release/evidence/2.0.0-beta.19-publication.md).
Later Find source is unpublished and is not added to occupied beta.19 artifacts.
The dated pending statements below are historical source-development checkpoints;
complete physical recording/cloud cleanup, app OTA and unattended background
acceptance remain separate.

The existing [`backgroundSyncEnabled: false` admission](background-sync-admission.md)
now prevents automatic retained-upload attempts and completed-file release before
initialization. Explicit sync and default true retain their behavior; app-owned
explicit auto-sync calls remain separate. Rust/native contracts are unchanged.

The unpublished [retired diagnostic cleanup correction](retired-log-cleanup.md)
prevents stale log STOP writes and false cleanup uncertainty during scope
retirement. Submitted IO and captured subscription removal stay joined; genuine
cleanup failures remain visible. Fresh source and physical qualification remain
separate from publication.

October 12, 2026 source migration. Shared SDK behavior remains Rust-sourced.

The current [configure-retirement diagnostic follow-up](configure-retirement.md)
keeps expected cancellation of an explicitly retired initialization out of
ERROR while preserving genuine failures, cleanup failures, rejection and error
events. Round 6 bounds normal Demo/One control/reconnect/destruction evidence;
recording/cloud acceptance and fresh successor main qualification stay separate.

The [connection-attempt retirement follow-up](connection-attempt-retirement.md)
corrects a reproduced Rust deadline/late-result race after ordinary-control
qualification. It retains exact identity and joined cleanup; canonical adoption
and 504 local RN tests pass; Apple pins are prepared from exact source artifacts.
Bounded normal Demo reconnect/settings/destruction pass; fresh main checks and
broader recording/cloud acceptance remain pending.

The October 15 [ordinary-control admission correction](ordinary-control-admission.md)
orders existing public controls before executor claim, with one active and at
most 32 pending calls. Workflow/BYO exclusivity, exact connection/scope fences
and joined teardown remain enforced. Rust/generated/native contracts are
unchanged; fresh main/archive and normal phone qualification are pending.

The October 15 [bound-device-model source correction](bound-device-model.md)
adds an optional authenticated host hint for legacy generic-model settings
writes. It changes no installed OS/native contract. Exact candidate `d13b3aa5`
passes all nine branch CI jobs and License, including canonical regeneration,
493 RN tests, 146 Rust/JS comparisons and 768 pinned Hermes checks. Its preserved
49 files, five identities, 500 RN files and 59 Flutter files verify; main,
publication and physical settings acceptance remain separate.

Unpublished beta.19 targets the physical backlog and lifecycle failures below.
Shared Rust batches buffered contiguous legacy DATA within 32 KiB; the JS
executor joins submitted work before terminal cleanup and scan startup before
subscription removal. Rust ignores only matching queued scan callbacks while
awaiting StopScan. New managed transfers also share one opaque queue/sink UUID,
and joined upload cancellation preserves its earlier progress-policy failure.
Existing OS ports, identity fences and confirmation rules remain unchanged.
Exact main `9e7c54d8` passes all nine
[CI jobs](https://github.com/bota-dev/app-sdk/actions/runs/38776953313) and
[License](https://github.com/bota-dev/app-sdk/actions/runs/38776953300), including
490 RN tests, 136 Rust/JS RPC comparisons and 715 pinned Hermes checks. All 49
preserved files, five original identities, 500 RN package files and 59 Flutter
files verify. The latest short normal One transfer passes with 128,603 finalized
bytes, EOF1 and ACK1/NACK0; upload then fails on an app OS-port progress
regression that the SDK strictly rejects. Normal Demo controls pass but its fresh
catalog remains empty. Full cloud/device/app acceptance and beta.19 publication
remain unverified. See the
[preflight](../../release/evidence/2.0.0-beta.19-preflight.md).

Published beta.18 corrects connected BLE PLX MTU observation under the original
package identity. Exact main CI/License, protected release attempt 2, public
generated-runtime/native consumers and all 59 Flutter files pass. A normal
public beta.18 bundle reads identity/status/catalog at MTU 512 in One's existing
Android host. The later controlled capture passes START/STOP but demonstrates a
legacy transfer backlog failure and uncertain SDK teardown; full sync is failing.
The original pending cloud pointer and failed queue remain preserved. See the
[physical follow-up](#october-14-android-physical-follow-up-october-15-utc).
App OTA and full platform/background acceptance remain separate. See
the [publication review](../../release/evidence/2.0.0-beta.18-publication.md).

Published beta.17 adds `isEmptyLegacyAndroidV2CheckpointCatalog(bytes)` on
`/runtime`. Generated Rust admits only the exact 12-byte empty catalog left by
the old Android SDK after successful cleanup. Hosts supply the complete short
file or a complete 13-byte prefix for longer files; every other encoding remains
protected migration evidence. This neither imports pending native state nor
authorizes deletion. Apple successful cleanup removes its sidecar/file; no
empty Apple catalog exists. The BLE manager contract also admits a nullable
disconnect device, matching pinned `react-native-ble-plx` 3.5.1; a strict real
library assignment regression requires no cast. Exact main `b8a31c5`, all nine
CI jobs/License, 715 pinned Hermes checks and all five public package/consumer
gates pass. See the
[beta.17 publication review](../../release/evidence/2.0.0-beta.17-publication.md)
and historical [preflight](../../release/evidence/2.0.0-beta.17-preflight.md).
React Native runs generated executable JavaScript over versioned installed OS
ports. Package publication, app OTA delivery and physical acceptance are separate
gates; published npm execution does not establish installed-app or device acceptance.

October 13 naming decision: release this route through the existing
`@bota.dev/react-native-app-sdk/runtime` entry in beta.16. Its approved public npm
bytes and fresh generated-runtime/declaration consumer are verified. Exact-main
nine-job CI/License and protected release attempt 2 pass all five publications,
public JS/declaration/native consumers and complete Flutter verification. The companion is a
private source fixture; the separate registry/publication plan is withdrawn.
See the [publication review](../../release/evidence/2.0.0-beta.16-publication.md)
and historical [preflight](../../release/evidence/2.0.0-beta.16-preflight.md).

## October 14 Android physical follow-up (October 15 UTC)

Public beta.18's original `/runtime` runs in the unchanged One 1.0.10 Android
host. Fresh scope/binding generation 4, the exact selected Pin, firmware 1.0.18
and MTU 512 were verified. Fresh batch mode (`streaming_enabled=false`), WiFi
unavailable and BLE before cellular admitted one continuous-connection capture;
START and STOP were accepted and stopped state was verified. Its legacy catalog
advertised 207,872 bytes (rounded to KiB) and 48 seconds. The known test clip was
not played, so this provides no audio-quality acceptance.

Standalone transfer received 400 consecutive DATA packets (500-byte payloads,
no gaps, duplicates or length mismatches). 142 appends reported durable completion
(71,000 bytes); one further append was submitted. The remaining 257 packets hit
the Rust receiver's 256-packet backlog bound, below its 128 KiB byte bound,
causing `integrity_failed` before EOF, CRC verification or finalization. This
proves the backlog failure for this capture; the earlier uninstrumented failure
does not establish the same cause. The original failed queue/cloud pointer
remained unchanged, with no app recording create, PUT or device CONFIRM.

Disconnect and destroy reported `operation_in_progress`. Source shows terminal
discard can contend with its own submitted append, and cleanup failure retains
the SDK operation owner. The append had settled by the terminal observation;
retained OS GATT ownership was not observed. A phone Bluetooth cycle allowed one
reconnect, while the next failed with `unexpected_event`; stable reconnection
remains unverified at that published baseline. Full sync fails; cloud commitment
and durable completion remain unverified. The unpublished beta.19 source adds
the bounded batching, same-sink cleanup and scan corrections, with candidate
results below; beta.18's occupied artifacts remain unchanged.
See the [mobile migration review](https://github.com/bota-dev/internal-docs/blob/main/test/2026-10-13-generated-js-mobile-migration.md).

## October 15 unpublished beta.19 Android candidate

The exact packed candidate at `ce087f88` uses the original `/runtime` entry in
One 1.0.10's existing Android host. The app manifest and installed SDK package
remain beta.18; a temporary explicit override selects the reviewed beta.19
archive. No native host rebuild, public beta.19 installation or app OTA is implied.
Two fresh exact-serial connections complete, first for metadata and then capture,
without a phone Bluetooth reset. Both verify current scope/binding generation,
firmware-reported 1.0.18 and MTU 512, and join disconnect/destruction successfully.

Fresh batch/connection policy permits one START and one STOP with fresh nonce
grants; stopped state is verified. A known synthetic input plays twice during
capture, while recorded microphone content and quality remain unverified.
The new post-STOP legacy catalog advertises one 208,896-byte/49-second file.
Transfer receives 29 DATA packets totaling 14,500 payload bytes, with sequences
0–27 followed by 29. The diagnostic port observes the missing sequence 28 before
Rust dispatch, so this is an upstream delivery gap, not evidence that Rust
batching dropped a received packet. Firmware versus Android/native attribution
remains unproven. Seven appends report 14,000 durable bytes and last sequence 27;
no EOF, finalization or CRC verification occurs. Integrity rejection sends
NACK1/ACK0/CONFIRM0. Diagnostic sink discard and checkpoint removal each complete
once; disconnect and destroy now both pass after the failed transfer.

The original failed queue/retry 0 and exact pending cloud pointer remain unchanged
without size/hash. No app recording create, PUT, upload or device CONFIRM occurs.
Private capture correlation is retained; legacy aliasing does not prove exact
cross-channel identity. New source presence and autonomous cloud outcome after
disconnect remain unknown. Normal One home/auth/list/device navigation opens,
but a false disconnect under its busy read loop is identified. Its local guard
fix passes focused tests and strict types; normal UI retesting is pending at
that checkpoint.
Normal Demo's fresh session/cloud list and selected-test-device BLE connection
pass, and normal Start/Stop buttons plus two known input playbacks succeed.
Manual Pending recordings Sync is running at that checkpoint; transfer, captured
content/codec and cloud commitment are not yet verified. These observations do
not establish the requested complete normal-app recording acceptance. See the
[candidate evidence and remaining gates](../../release/evidence/2.0.0-beta.19-preflight.md).

## October 15 exact-main and normal-app checkpoint

The current software qualification is source
`9e7c54d8ea8829f8e569b8ba240555a6e013ef7a`. Its 49-file preserved inventory has
SHA-256 `ea0562e515d80c2269a3c3455b9de4026104ccda15b63f88a94162263b039703`.
This candidate includes the forward shared queue/sink identity correction;
preceding branch and main candidates remain historical evidence. The normal app
manifest and installed SDK remain beta.18, with an explicit local beta.19 archive
override. No native host rebuild, public beta.19 installation or signed app OTA
is established by these checks.

Normal One accepts START at 17:29 UTC and the known input plays twice. At
17:30:37, the first Stop is rejected as busy while the UI misleadingly dismisses.
A second explicit Stop at 17:32:02 is accepted, followed by a fresh device Idle
observation. At 17:32:23, recording transfer fails integrity before it returns a
localPath or starts upload-file HTTP. Normal disconnect succeeds. Captured
microphone content, cloud commitment and device cleanup remain unverified.
The earlier 228,989-byte retained file and its task remain protected, now
pending/retry 4; the forward source fix does not migrate that mismatched task.
The original failed/retry-0 task and cloud pointer remain unchanged.

At that physical checkpoint, both apps' Stop UI corrections have local regression
coverage only. A subsequent updated-UI attempt freezes; Metro is restarted.
The retained 17:41 source-graph proof lists 3,301 sources and bundle SHA-256
`2953b3e30ff1035d15713e6c111a26edb2256cd7899a963aa8af480b2cbca651`.
Compiled Stop markers and a matching served bundle prove code presence. Normal
One's execution marker is then verified at 17:43. No START or transfer is
attempted while fresh Syncing/4G-uploading observations through 17:46 indicate
firmware ownership. Graceful disconnect succeeds and One is force-stopped. The
hotfix's physical Stop behavior and complete recording flow remain unverified at
that checkpoint.

The later normal One attempt at 17:58 executes the actual `9e7c54d8` core and
accepts START/STOP. Fresh Idle at 17:59:39 reports streaming=false, WiFi > BLE >
cellular, no WiFi credentials, LTE connected, syncing=false and pending 1.
Traced transfer receives 258 DATA packets, sequences 0–257, with 128,603 payload
bytes and no gaps, duplicates or length errors. EOF arrives once; all nine
appends complete for 128,603 bytes, finalization returns that size, ACK1/NACK0
and disconnect succeeds. This verifies bounded transfer for this short fresh
capture. Upload then reports app OS-port progress 65,535 → 128,603 → 65,535.
The SDK rejects the regression as `invalid_input` and joins HTTP abort; its
validation is unchanged. The app correction, cloud commitment, device cleanup
and full recording acceptance remain unverified.

Normal Demo's selected device reports firmware 1.0.19 and fresh Idle at 17:54
with BLE > WiFi > cellular, streaming=false, no WiFi credentials and LTE off.
Start/Stop and one known input playback pass. Fresh LIST remains empty through
17:56:50; neither a new cloud recording nor the absence cause is established.

## Source and distribution

`core/device-sdk-core` supplies canonical codecs, reducers and workflows.
`bindings/device-sdk-js` provides the bounded JSON/u32 bridge and Rust host
planners, including managed upload and BYO decisions. The locked generator
compiles Rust 1.98 to an intermediate Wasm module and lowers it with Binaryen
132.0.0 into ordinary JavaScript. Applications execute JS and typed arrays,
without WebAssembly support or a native Rust engine.

The generator preserves numeric compiled function boundaries through
`Object.freeze`. Their bodies and parameter text stay unchanged; initialization
retains hoisting and instance captures. This avoids a pathological Hermes
control-flow optimization while retaining normal `-O` and default parser limits.

`frameworks/react-native/src/jsHost/generated/core.ts` is a committed executable
artifact with source provenance. The generator's `--check` rebuilds exact sources;
`--provenance-only` checks them without a compiler. Regeneration belongs to
maintainers/CI. Bundling the generated JavaScript uses the committed artifact
without Rust regeneration. Initial or changed OS ports and native compatibility
integration still follow the application's normal Gradle/Xcode build process.

Exact generation uses the canonical Rust 1.98.0 compiler host
`x86_64-unknown-linux-gnu`, matching CI. Cargo includes build-host metadata in
target crate identities, and embedded source paths also differ across hosts.
Other hosts use the committed portable JS and `--provenance-only`; they do not
produce a competing artifact. CI always rebuilds and compares the complete
artifact, rather than substituting a source-hash check.

The public route is `@bota.dev/react-native-app-sdk/runtime`, a separately
loadable subpath of the original package. The whole package retains native
adapters, frozen compatibility exports, React Native peers, Codegen and
autolinking. Importing the subpath evaluates without native module imports or
registry access; it does not disable package autolinking.

The private `frameworks/react-native-runtime` fixture compiles the same facade
and generated artifact with structural declarations and Buffer/EventEmitter
dependencies. Its internal identity/version supports source checks only; it is
not an npm publication or application installation target.

The runtime type fixture checks the current structural Wi-Fi spec and a legacy
host that has no HTTPS control methods. Only the current adapter supplies
`post` and `commitHandover`. See the [handover pilot](local-wifi.md#https-handover-integration-checklist)
for admission requirements and hardware checks.

An app choosing generated mode can exclude the bundled Bota native adapters
through its app-side `react-native.config.js` before the app build:

```js
module.exports = {
  dependencies: {
    '@bota.dev/react-native-app-sdk': {
      platforms: { ios: null, android: null },
    },
  },
};
```

Generic host libraries still supply the installed OS ports. The native
compatibility factory requires linked adapters; importing `/runtime` alone does
not disable linking. This is the
[documented CLI option](https://github.com/react-native-community/cli/blob/main/docs/autolinking.md#how-can-i-disable-autolinking-for-unsupported-library),
with installed-app and physical qualification still pending.

Select the generated path with `createBotaReactNativeJsRuntime`. The legacy
`createBotaReactNativeRuntime({ apiVersion: 1, device, ... })` still accepts
installed full-workflow adapters with their existing native responsibilities.
That legacy path does not substitute for the generated path's OS-port contract.

## Installed OS ports, API version 1

Hosts may provide optional `ports.onFirmwareDiagnostic(event)` without changing
the version-1 IO contract. The callback receives bounded firmware evidence before
exceptions are reduced to numeric core events: original allowlisted error/cause
types and codes, effect family/kind, checkpoint presence/phase, and the first
blob's size, offset, requested and returned lengths. Workflow failure categories
distinguish invalid chunks, blob reads, checkpoint IO and device START rejection;
protocol status remains numeric, without assigning device-specific meanings.

`attemptId` combines the owner generation and cancellation identity; `requestId`
identifies the effect. Registration runs under a separate direct owner, so join
registration/read evidence through `downloadId` and, where the host uses a
64-character hexadecimal file identity, `fileId`. No file contents, paths,
scope identities, signed material, URLs, raw messages or stacks are emitted.
Unknown error names/codes become `unknown`; observer throws and rejected promises
are isolated. Successful saves are sampled once per phase and successful blob
metadata/reads at offset zero; failures retain their exact effect boundary.
No additional IO, retries, checkpoint reset, download or cleanup is authorized
by diagnostics. This is unpublished SDK source and requires normal consumer
adoption; it does not establish an installed APK or physical OTA result.

```ts
import {
  createBlePlxPort,
  createBotaReactNativeJsRuntime,
  type BotaJsHostPorts,
} from '@bota.dev/react-native-app-sdk/runtime';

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
  lifecycle: installedLifecycle,
};
const runtime = createBotaReactNativeJsRuntime(ports, {
  backend: { fetch: redirectRefusingHttps },
  uploadFile: uploadOpaqueFile,
  openSocket: openAuthenticatedSocket,
});
await runtime.client.configure({ environment: 'production' });

// On logout, project/device reassignment or teardown:
lifetime.abort();
await runtime.client.destroy();
```

Named host values implement the exported structural interfaces and perform OS
I/O rather than complete Bota workflows. JS can implement them through installed
libraries. Bluetooth, durable files, secure randomness and background execution
use OS facilities installed in the app binary. `createBlePlxPort` adapts a generic
`react-native-ble-plx` manager without the native Bota SDK. The host owns permissions
and manager lifetime.

| Port | Required behavior |
| --- | --- |
| BLE | Scan, connect/discover/disconnect, read/write and notifications; propagate errors; cancel and join submitted I/O; provide ATT capacity and physical disconnect observations for protected workflows |
| Persistence | Capture one account/project/user/environment namespace; atomically save private durable journals with readback; retain that namespace during cancellation |
| Files | Reopen scoped logical files after restart; bounded reads, exact durable append/truncate, metadata and CRC finalization; explicit flush is required for protected/BYO persistence |
| Randomness | Return exactly the requested number of cryptographically secure bytes |
| HTTPS | Refuse redirects before forwarding credentials/data, omit ambient cookies, honor aborts/timeouts, bound responses and preserve exact status/identity |
| File upload | Upload the captured opaque file with validated method/headers; join cancellation and report progress without changing owner |
| WSS | Optional qualified BYO relay; preserve `bota-byo-stream-v1`, authentication/binding headers and bounded messages; close cancels and joins sends/receives |
| Lifecycle | Report foreground/background/suspended state; claim background execution only when the installed host can actually run and settle JS work |

Default React Native XHR-backed fetch does not provide the required pre-redirect
credential fence. `redirect: 'error'` is insufficient when an implementation
ignores it. Supply a conforming installed HTTP transport. Initial unavailable
WSS can use the qualified HTTP segment mode; established socket loss follows
Rust's three-reconnect and fenced full-file recovery policy.

Construction checks API version and primitive shapes before OS effects. Optional
feature absence fails before dependent device work. Method presence does not
prove installed-host durability or cancellation. Each runtime captures its ports
and scope; create a replacement after scope changes rather than mutating active
methods or namespaces.

The generated factory currently supports one configured lifetime. A second
`runtime.client.configure()` releases its manager graph and destroys the core,
then rejects with `runtime_destroyed`; a controlled generated-factory probe
confirms this even for identical configuration. The compatibility facade's
reusable-instance reconfiguration test does not prove generated parity. Apps
must make same-scope configuration idempotent and construct a fresh runtime
after retirement; this is the consuming integration's lifecycle contract for
the current migration. Reusable generated-instance parity remains a separate
SDK limitation rather than an acceptance claim.

## Shared decisions and resource ownership

Generated Rust chooses wire framing, identity/capability admission, transfer
windows, durable checkpoints, repair, backend recovery, retry policy and cleanup.
JS translates the public API, executes effects and joins resources. Source paths
cover discovery/connection, controls/diagnostics, provisioning/reset, recording
and streaming transfers, managed v2/markers, BYO and firmware workflows.

The executor retains one exact operation, cancellation and runtime generation.
GATT uses one ordered lane; timers/persistence can settle independently of blocked
GATT. Cancellation joins work, callbacks, subscriptions and cleanup before a new
owner is admitted. Uncertain cleanup retains ownership. Confirmed retired
connections close captured subscriptions without replaying old commands.

Connection adoption preserves the retired RN setup behavior: a generated UTC
clock write settles before publishing the connection, while settled legacy
firmware rejection remains best effort. Cancellation, scope loss and uncertain
cleanup still fail adoption. The generic BLE driver requests the canonical MTU
and observes the current exact connection for up to ten attempts, 200 ms apart,
using Rust-declared bounds. Stale disconnects and MTU observations cannot mutate
a replacement connection.

Android BLE PLX completes the requested MTU exchange before returning from
`connectToDevice`. During the first MTU observation the secure Android port
reuses this result if service discovery returned the same peripheral and MTU
on that physical link. The value must be an integer above the default and at
most 517. A disconnect or replacement discards it, even for the same OS ID.
This removes one redundant native request on a matching link. Both serial
checks, Android bonding and the protected security read still run.

Unconfirmed values, later observations, iOS and the generic port use the
connected `requestMTUForDevice` transaction with the existing cancellation,
identity, physical-generation and retry checks. Never infer capacity from the
Android `devices()` scan cache, which can omit the negotiated MTU.

Optional `readBluetoothState` and `observeBluetoothState` ports expose the OS
radio and permission state. Generated Rust normalizes those observations for
`runtime.client`; the generic BLE adapter supplies both. A host without state
observations remains `unknown` and cannot satisfy `waitForBluetooth`. Scope loss
and destruction join state reads, observer setup and removal; retired callbacks
cannot revive the client. Failed construction releases every created owner before
disposing the generated core.

Live BYO admits Stop Recording and its required nonce/state reads through Rust's
exact allowlist. Other controls remain exclusive. Stream ACK releases RAM only.
PUT, a legacy `uploaded` flag or reconnect cannot authorize deletion. Cloud
commitment, verified receipt, durable save and device confirmation stay separate.
See [BYO](byo-storage.md), [managed v2](v2-managed-backend.md) and
[upload recovery](upload-recovery.md).

Generated firmware update uses the canonical Rust OTA/reboot-recovery loop.
`firmwareRecovery.timeoutMs` can shorten its shared post-verification budget;
there is no second TypeScript recovery loop. `firmwareRecovery.delayMs` applies
to the legacy full-adapter fallback only. Completion requires fresh exact serial
and installed-version readback. Transfer or CRC failure cannot enter reboot
recovery; an ACK does not prove the installed version.

The generated JS host starts its one monotonic recovery deadline at the first
`rebooting` or `reconnecting` core notification, after successful verification.
Download and transfer duration do not consume this deadline. Repeated progress,
reconnect attempts and final identity/version adoption share the remaining time;
none starts another window. The legacy full-native bridge fallback retains its
separate delayed-event policy.

Long-download and long-transfer regressions advance the pre-verification clock
by 369 seconds, then require verified completion without retransmitting DATA.
The shortened-deadline, joined-cancellation and wrong-identity/version checks
continue to bound recovery. These are controlled-host checks; package delivery,
publication and a physical recovery boot remain separate acceptance gates.

### Generated firmware progress compatibility

The JS host explicitly translates all seven Rust firmware phases to the public
phase values. In particular, `AwaitingDevice` becomes `awaiting_device`, which
the compatibility `OTAManager` exposes as `preparing`. Lowercasing the enum alone
produced `awaitingdevice` and aborted the public update before START. Unknown
core phase values now fail with `invalid_core_result` instead of reaching public
progress callbacks.

| Requirement | Implementation and verification | Status |
| --- | --- | --- |
| Preserve every public firmware phase | Closed mapping in `deviceAdapter.ts`; the generated-runtime regression observes all seven phases through the real public client and `OTAManager` | Verified locally on Node 22 |
| Continue from preparation to a verified update | The same regression writes a grant, asserts the actual START and DATA frames, simulates reboot, and requires fresh target-version readback before completion | Verified with controlled OS ports |
| Reject unsupported core output | An injected unknown phase fails before DATA and is never published | Verified locally |
| Native/generated RPC parity | `npm run react-native:verify-js-core` | Unavailable locally because Cargo is absent; retain the exact-source CI gate |
| Qualify consuming applications | Exact-source CI, package publication and phone/device acceptance | Pending; source tests do not establish rollout |

This is a JS boundary correction; native phase mappings and the public phase
contract remain the compatibility authority.

### Joining compatibility subscription cleanup

`DeviceManager.pauseAutoReconnect()` stops automatic retries, joins submitted
reconnect attempts and drains submitted subscription setup/removal work. The
private lifecycle tracker retains removals after their entries leave the owner
maps, including a removal still awaiting setup. Status callbacks and automatic
reconnect continue sharing one watchdog; pausing does not remove a watchdog
still used by an application callback. Synchronous unsubscribe signatures stay
unchanged.

Applications must close admission to new application BLE work and request their
subscription cancellations before awaiting this pause. The pause is a barrier
for already submitted lifecycle work, not an OTA session reservation. A failed
removal leaves ownership uncertain: subsequent pauses reject rather than
authorizing new work. A settled setup failure that created no subscription does
not permanently poison the manager.

| Requirement | Implementation and verification | Status |
| --- | --- | --- |
| Join hidden setup/removal before OTA | Real generated-runtime regressions hold status, WiFi, recording and log lifecycle ports; pause stays pending until actual removal settles, then Grant/RegisterFirmware can proceed | Verified with controlled OS ports |
| Preserve shared watchdog ownership | The same runtime tests pause with and without a retained application status callback | Verified locally |
| Surface uncertain cleanup | A settled removal failure makes repeated pauses reject; a settled setup failure remains recoverable | Verified locally |
| Qualify consuming applications | Exact-source CI, SDK publication, normal dependency adoption and phone/device acceptance | Pending; deployed beta.22 is not changed by these source tests |

The shared workflow allows 30 seconds for the device's Ready and Verify responses
after the corresponding write settles. An early valid response is retained; a
write acknowledgement alone cannot advance verification. The shared reconnect
budget remains two minutes unless the caller narrows it.

Factory reset similarly preserves an exact successful result received before the
opcode write callback. It saves that result, waits for the original write and
the application's durable acknowledgement to settle, then sends the receipt.
Late write failure cannot discard already proven physical success or authorize a
second reset. Receipt-only recovery uses the retained result and sends no grant.

## Internal transport material and custom providers

Ciphertext and signed authorization/context/manifest/receipt documents can be
bounded internal JS SDK transport values. Public APIs return metadata, progress
and results. V2/BYO private signing/decryption keys remain on the device; host
private-key operations stay behind installed secure handles. JS gains no signing
or decryption authority. The historical caller-supplied private-PEM import API
is a compatibility gap outside the modern non-exportable key target and must
not define new admission or provisioning.

`runtime.createEncryptedUploadV2Backend(options)` supplies managed scoped HTTP
and material integration. Custom providers use an operation-scoped nonce and
JS material registration:

```ts
await runtime.sdk.recordings.syncEncryptedRecordingV2(
  device,
  recording,
  async request => {
    const nonce = await runtime.readEncryptedUploadV2AuthNonce(request.operationId);
    const prepared = await yourBackend.prepare(request, nonce);
    const materialRegistrationId = runtime.registerEncryptedUploadV2Material(
      request.operationId,
      prepared.material,
    );
    return {
      profile: 'encrypted_upload_v2',
      uploadSessionId: prepared.uploadSessionId,
      ownerRevision: prepared.ownerRevision,
      securityPolicy: 'v2_required',
      materialRegistrationId,
    };
  },
);
```

`prepared.material` implements `JsEncryptedUploadV2Material`: authorization,
physical context exchange, scoped staging/manifest/marker submission, verification
and final receipt, plus cancellation/confirmation callbacks. It retains bounded
documents or opaque file handles and calls the authenticated application backend.
It supplies no native Bota workflow or local trust authority. Registrations belong
to the pending operation and captured physical owner; late/foreign material is
rejected. Release unused registrations with `releaseEncryptedUploadV2Material`
and honor captured signals. Use `runtime.createUploadRecoveryProvider` for
generated compatibility recovery policy; the legacy standalone helper retains
older adapter behavior.

## Verification and delivery gates

| Requirement | Check mechanism | Current gate |
| --- | --- | --- |
| Rust produces ordinary executable JS | Canonical beta.17 regeneration, 106 matching inputs, 136 native/generated RPC comparisons and shared Rust tests | Matched in exact-main CI at `b8a31c5` |
| RN engine compatibility | 715 Node VM checks and pinned Hermes execution with normal optimization in exact-main CI | Matched source/compiler/VM gates; installed-app acceptance separate |
| Primitive-only generated mode | Fresh public beta.17 install configures/destroys the original `/runtime` generated client with native imports, registry access and WebAssembly rejected; strict declarations compile | Matched public consumer in protected release attempt 1 |
| Public API and feature/recovery parity | 479 RN tests including frozen contracts, managed root routing, exact legacy-empty admission and real nullable BLE library types | Matched source gate; documented maintenance/security gaps remain |
| Runtime lifetime across scope changes | Real generated A → B → A fresh-factory configure/recovery/destroy cycles; late callbacks remain fenced | Fresh-factory route matched; same-client reconfigure remains partial |
| Preserve unresolved old native work | Exact 12-byte empty catalog classifier is generated Rust; pending/unknown artifacts stay protected | Classifier matched; automatic pending-state migration not implemented |
| Scoped durable receipt cleanup | Requirement/evidence reviews and injected host failures | Installed durability and physical acceptance unverified |
| Published beta.18 Android legacy transfer | Controlled capture and bounded packet/append metadata above | Failed at the 256-packet backlog bound; occupied public artifacts unchanged |
| Unpublished beta.19 source/runtime | Exact main `9e7c54d8`: canonical generation; all nine CI jobs/License; 490 RN tests, 136 RPC comparisons, 715 pinned Hermes checks; 49 preserved files/five identities/500 RN package files/59 Flutter files | Matched exact-main candidate gates; publication and app delivery separate |
| Unpublished beta.19 Android transfer/lifecycle | Earlier receive-gap failures are preserved above; latest actual-core normal One short transfer finalizes 128,603 bytes from 258 consecutive DATA packets, EOF1/ACK1/NACK0; disconnect succeeds; new tasks share their file-sink UUID | Bounded short transfer matched; app OS-port progress regression strictly rejected; older distinct-ID task remains unmigrated at pending/retry 4; Demo fresh LIST remains empty; full cloud commitment/device cleanup and app acceptance remain open |
| Redistribution notices | Exact public RN archive contains all 47 notices and generated runtime/declarations; source license gates and private fixture checks pass | Matched public archive and source checks |
| npm publication and application OTA | Exact approved RN/Web bytes are public; initial OS-port installation and app rollout remain separate | npm matched; app OTA and physical acceptance unverified |

The exact generation provenance, compiler proof and source checks are recorded in
[the migration review](../superpowers/plans/2026-10-12-react-native-generated-js.md).
Beta.17 canonical generation and Apple/Flutter preparation are verified in the
[preflight](../../release/evidence/2.0.0-beta.17-preflight.md), with 106 matching
generator inputs, 479 fresh RN tests, 715 actual Node VM checks and strict source
consumer/declaration checks. Exact-main nine-job CI/License, immutable source/tag,
49-file inventory and public npm/runtime results are recorded in the
[publication review](../../release/evidence/2.0.0-beta.17-publication.md).
Synchronized publication is complete; app and device acceptance remain separate. The
earlier TypeScript-adapter milestone's 227 RN tests remain historical evidence.
Hardware, customer proxy/TLS,
OS background behavior and deployed app OTA require separate acceptance evidence.

## Recording access v1 review

| Requirement | Evidence and status | Remaining work |
| --- | --- | --- |
| Authenticate before either catalog | Generated-host adapter tests exercise a challenged link, signed-blob result, device ACK, denial and failed downgrade. Source covered with a host callback. | Verify firmware refusal on every data path, disconnect and reboot. Android and Apple gate manager operations. Web covers the same exchange in a simulated GATT test. Apple XCTest and physical link timing still require platform validation. |
| Preserve recording identity and replace the upload owner | Managed prepare tests check the acknowledged access ID and delivery of the sealed decision before transfer. | Verify the device's durable parent comparison and retry after power loss. |
| Never mix file checkpoints across bindings | Rust derives different sink and journal keys. Managed host tests leave both old BLE and Wi-Fi entries untouched. | Check interoperability with two phones and retained data on real devices. |
| Confirm published audio only | Generated host and Web tests require the dedicated device ACK and verified host result before completion. | Check persistent device confirmation and retry across a power cycle. |
| Repair markers separately | Generated host and Web tests relay ordered opaque frames and return waiting. Android and Apple expose the same separate operation. | Validate a full original seal and pages from compatible firmware. |
| Preserve all other paths | No WSS takeover or receipt-based deletion path. | Verify old firmware and unsupported purposes on real hardware. |

Install `setRecordingAccessProvider` on each native or Web recording manager
before use. The provider exchanges the serial and raw nonce for the scoped
backend grant. Its `isCurrent` callback must check the active principal,
workspace, device and binding. Its `acknowledge` callback sends the signature
to that backend and returns true only for the matching access ID. Replace the
provider on identity changes. Destroy the old runtime and partition local
storage by workspace, user, device and generation. A positive capability probe
requires a provider even when the host did not install one.

Call `recoverRecording` with the visible file's resolver before choosing a
transport. Capture the exact access ID, file and document ID in the callback.
Submit only the signed ACK and, for markers, the concatenated framed bytes.
Return success only for a matching server action. Only `upload` enters normal
prepare. Keep `waiting` and every failure pending. The generated runtime
supplies the access ID and generation to its resolver directly.

The source-only wire proposal is in [the firmware protocol](../../FIRMWARE_PROTOCOL.md#recording-access-v1-source-only-proposal). A published SDK and hardware acceptance remain separate gates.
