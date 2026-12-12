# AGENTS.md

The unpublished [recording activity update](FIRMWARE_PROTOCOL.md#recording-activity-and-pause-unreleased)
assigns paused to device state `0x08` and extends the existing recording snapshot
with optional media duration. The [React Native generated runtime](frameworks/react-native/README.md#optional-recording-activity)
reads phase, UUID and duration together on the [23-byte atomic profile](FIRMWARE_PROTOCOL.md#atomic-recording-snapshot-23-bytes-unreleased).
On 18- and 22-byte devices it matches the session across fresh reads. Keep the active flag set during pause
and send six-byte command results before activity notifications. Firmware
support, native binary rebuilds and physical acceptance remain pending.

Beta.24 prepares current main BLE security for Demo Android development delivery. Beta.23 is already published and must remain immutable. Regenerate canonical JS, Apple metadata and the complete Flutter inventory; retain independent latest-head approval, exact main CI/inventory and protected publication before Demo registry adoption. See [preflight](release/evidence/2.0.0-beta.24-preflight.md). This synchronized version does not extend the generated-RN security implementation to unmodified Flutter/native facades or claim physical acceptance.

Local WiFi follows the [protocol contract](https://github.com/bota-dev/internal-docs/blob/feat/local-wifi-sync/device/App-Local-WiFi-Protocol-Contract.md) and [SDK integration guide](docs/parity/local-wifi.md).

Beta.23 preparation includes merged model/WiFi PR #58 and current-main BYO PR #56, and targets a standalone Demo dev APK using the published SDK. Regenerate the shared JavaScript and Apple checksums after main integration; do not select either stale generated side of the merge. Retain synchronized versions, independent integration review, exact main CI/inventory and protected publication. See [preflight](release/evidence/2.0.0-beta.23-preflight.md).

Beta.22 preparation includes merged PR #51 and targets the existing synchronized release. Beta.21 is already published; prior preparation paragraphs are historical. Require canonical generated inputs, exact main CI/inventory, independent PR approval and protected release approval. Demo rollout for this request is development OTA only. See [preflight](release/evidence/2.0.0-beta.22-preflight.md).

Unpublished synchronized beta.21 has canonical Linux/Apple/Flutter preparation
and all release-tool checks passing in run `40261663660`. Final PR/main CI,
the required approving review, annotated tag and protected publication remain
pending. See [preflight evidence](release/evidence/2.0.0-beta.21-preflight.md).

Unreleased encrypted token delivery adds an opaque HPKE envelope to existing
provisioning material and a dedicated credential characteristic. Apps retain the
same bind/provision/confirm flow. See [contract and evidence](docs/parity/device-token-envelope.md).
Published package pins and physical qualification remain separate.


Unreleased BLE naming uses canonical model + one space + the final four
manufacturing SN characters. Rust reconnect discovery bridges model-only names
and retired overrides, then requires full GATT serial verification. See the
[single cross-repository checklist](docs/parity/ble-advertising-name.md).

Unpublished managed completion detaches operation-context abort listeners only
after the validated receipt/CONFIRM handoff. Explicit cancellation, configured
scope and disposal still refuse completion; executor retirement is unchanged.
All 563 local RN checks/build/types/license pass; exact archive, hosted and new
physical gates remain separate. See
[requirements and evidence](docs/parity/managed-completion-retirement.md).

Unpublished pending-catalog admission now reserves the existing bounded FIFO
before its one direct lease, preserving captured scope/physical retirement and
catalog cleanup. Rust/protocol/durable state remain unchanged; qualification is
separate. All 557 local RN checks/build/types/license pass; exact hosted,
private-archive and physical checks remain separate. See
[requirements and evidence](docs/parity/catalog-admission.md).

Unpublished explicit V2 sync now reserves the existing bounded control FIFO and
one executor owner through preparation, generated transfer and joined cleanup.
Queued cancellation and exact scope/physical retirement remain fenced; shared
Rust policy, native ports and durable state are unchanged. See
[requirements, durable boundaries and limits](docs/parity/v2-workflow-admission.md).
All 550 local RN checks, build/types, Codegen/provenance, metadata and licenses
pass; fresh exact-source hosted/archive and physical qualification remain open.

Unpublished current-connection bookkeeping correction retires the departed
device after successful generated-runtime replacement. Compatibility status and
disconnect reject stale ID/serial targets, including replacement during awaited
subscription removal. Rust/core, native ports and durable uploads are unchanged;
new hosted and physical qualification remain separate. See
[requirements and evidence](docs/parity/current-connection-ownership.md).

Unreleased BLE find/stop lives in Rust protocol codecs and the generated-JS host.
The compatibility manager serializes nonce/grant/control and fences reconnects;
App callbacks own account/binding scope. The exact generated artifact and 533
RN regressions pass locally. Native-only adapters, public beta.18 and unqualified
actuator boards remain unavailable. See `docs/parity/ble-find-device.md`.


Synchronized beta.19 is published at accepted source `7a4ff009`; protected
release `38832459672` attempt 3, public native/JS consumers and the complete
500-file RN/59-file Flutter readback pass. Later Find source is unpublished;
physical recording/cloud cleanup and app OTA remain separate. See the
[publication review](release/evidence/2.0.0-beta.19-publication.md).

The dated preparation checkpoints below retain their historical status.

## October 16 beta.19 release candidate

- Exact main `7a4ff009` passes all nine CI jobs `38829562105`, License
  `38829561900`, 526 RN tests, 146 Rust/JS RPCs and 777 pinned Hermes checks.
  All 49 preserved files, five original identities, 500 RN files, 59 Flutter
  files and both public Apple checksums verify. See the
  [release checkpoint](release/evidence/2.0.0-beta.19-preflight.md#exact-main-qualification-at-7a4ff009).
- Normal One verifies disabled automatic recovery with its retained queue
  unchanged, followed by exact-device metadata and joined destruction.
  Complete recording/cloud cleanup and app OTA acceptance remain partial;
  beta.19 is unpublished pending the normal protected release.

The existing React Native `backgroundSyncEnabled: false` now gates automatic
retained-upload scheduling and restored-completed release before initialization.
Explicit sync/cleanup and default true remain available; restore/save and Rust
retry/receipt policy are unchanged. `resumeUploads()` only unpauses and does not
override false configuration. Four real public-configure groups, all 526 RN
checks, normal build/types, Codegen/provenance and licenses pass locally; fresh
qualification remains separate. See [admission evidence](docs/parity/background-sync-admission.md).

Managed encrypted-upload preparation preserves only an allowlisted neutral
diagnostic when its own latest provider request becomes an exact structured
material rejection. Cancellation, cleanup failures and ownership stay fenced;
no HTTP cause is inferred from the old material-rejection code. Seven composed
host groups pass; final package/phone qualification remain separate. See
[diagnostic scope](docs/parity/v2-managed-backend.md#october-15-managed-prepare-diagnostic-preservation).

October 15 diagnostic cleanup source correction skips log STOP before submission
when its exact scope or physical connection retires, while joining submitted
STOP and captured monitor release. Real removal/disconnect failures remain
visible and cached. Log-only void callbacks now observe rejections. All 522 RN
checks, normal build/types, Codegen/provenance and licenses pass locally;
successor qualification and normal diagnostic teardown
remain separate. See [requirements and evidence](docs/parity/retired-log-cleanup.md).

October 15 managed-v2 source correction supplies the exact capture UUID and
generation on Rust-planned recording creation. Existing V2 identity conflicts
remain a safe refusal; lost app journals are not reconstructed. Exact Linux Rust
execution/canonical JS, 511 RN tests, 146 Rust/JS RPCs, 777 pinned Hermes checks,
normal build/types and licenses pass. Source-bound Apple pins/checked manifest
are prepared; full main qualification remains pending. See the
[scope and evidence](docs/parity/v2-managed-backend.md#october-15-managed-recording-create-identity-correction).

October 15 current follow-up: exact retired-configure cancellation after an
admitted destroy and successful cleanup logs debug; current/genuine failures
and failed cleanup remain ERROR, with configure rejection/error event retained.
Bounded round 6 Demo/One connections/settings and joined destruction pass;
recording/cloud acceptance and fresh successor qualification remain separate.
See [current requirements and evidence](docs/parity/configure-retirement.md).

October 15 connection-deadline follow-up: a reproduced late host completion can
reach Rust after a timed-out attempt enters Disconnecting. The narrow shared
reducer correction retires only exact pending attempt IO, joins exact Disconnect
effect settlement and preserves foreign-event/uncertain-cleanup refusal. Exact
Linux Rust checks, canonical adoption, 504 local RN tests and source-bound Apple
pin preparation pass; new main and phone qualification remain pending. See [requirements and evidence](docs/parity/connection-attempt-retirement.md).

October 15 ordinary-control source correction orders the existing public JS
controls before executor claim (one active, at most 32 pending). Exact scope,
physical generation and immutable intent remain fenced; workflows/BYO stay
exclusive and teardown rejects queued calls while joining submitted IO. The
actual DeviceManager watchdog startup regression reproduces the preceding busy
failure. Rust/generated/native contracts are unchanged. Fresh qualification and
phone testing remain pending; see [requirements and evidence](docs/parity/ordinary-control-admission.md).

October 15 bound-model source correction: optional JS-runtime
`resolveBoundDeviceModel` supplies exact authenticated serial/model/binding
metadata for settings writes on legacy `BOTA_DEV` firmware. Rust validates the
hint and preserves Note cellular normalization; raw GATT identity is unchanged.
Canonical candidate `d13b3aa5` passes all nine exact branch CI jobs
`38803656173` and License `38803659389`, including 493 RN tests, 146 Rust/JS
RPCs and 768 pinned Hermes checks. All 49 preserved files, five identities,
500 RN package files and 59 Flutter files verify. Main qualification,
publication and physical settings acceptance remain separate. See
[scope and requirements](docs/parity/bound-device-model.md).

October 15 unpublished beta.19 qualification: exact main `9e7c54d8` passes all
nine CI jobs `38776953313` and License `38776953300`, including 490 RN tests,
136 Rust/JS RPCs and 715 pinned Hermes checks. All 49 preserved files, five
original identities, 500 RN package files and 59 Flutter files verify. Publication,
app delivery and complete physical acceptance remain separate; beta.18 stays
the public baseline. See the [exact-source preflight](release/evidence/2.0.0-beta.19-preflight.md).

Normal One using the actual `9e7c54d8` core at 17:58 UTC accepts START/STOP.
Fresh Idle at 17:59:39 reports streaming=false, WiFi > BLE > cellular, no WiFi
credentials, LTE connected, syncing=false and pending 1. Its short transfer
passes: 258 DATA packets, sequences 0–257, 128,603 payload bytes, no gaps,
duplicates or length errors, EOF1, nine completed appends and finalized size
128,603, ACK1/NACK0. Disconnect succeeds. Upload then fails on an app OS-port
progress regression, 65,535 → 128,603 → 65,535; the SDK preserves strict
`invalid_input` evidence and joins the HTTP abort. The app correction and full
cloud commitment/device cleanup remain unverified. Normal Demo on firmware
1.0.19 accepts Start/Stop and one known input playback after fresh Idle with
BLE > WiFi > cellular, streaming=false, no WiFi credentials and LTE off. Fresh
LIST stays empty through 17:56:50; no new cloud recording is verified.

At the earlier 17:29 UTC One checkpoint, START and two known input playbacks
pass. The first Stop at 17:30:37 is rejected as busy, but the UI misleadingly
dismisses. A second
explicit Stop at 17:32:02 is accepted and fresh device Idle is verified. Transfer
then fails integrity at 17:32:23 before returning a localPath or invoking
upload-file HTTP; normal disconnect succeeds. The earlier retained 228,989-byte
task is now pending/retry 4 and remains unmigrated; the original failed/retry-0
task and its cloud pointer remain unchanged. Stop UI corrections in both apps
have local regressions only at that physical checkpoint. After a subsequent
Stop UI freeze, Metro is restarted and compiled-source/bundle markers verify. Normal One's
execution marker is verified at 17:43. No START or transfer is attempted while
fresh Syncing/4G-uploading observations through 17:46 indicate firmware ownership.
Graceful disconnect succeeds, then One is force-stopped. These observations do
not establish cloud commitment, device cleanup or complete normal-app acceptance.
The later short-transfer result above supersedes the pending capture gate;
broader physical and app acceptance remain open.

October 15 restart correction (initial checkpoint): new managed transfers use
the same opaque UUID for their upload task and file sink. Restart lookup can
therefore reopen the exact logical file from its admitted queue task. Previously
those IDs differed; One's normal restart creates an empty task-derived file at
the failed retry checkpoint while the original 228,989-byte file remains intact.
The retained older task is
pending/retry 3 at the 17:16 UTC checkpoint and is not migrated by this forward
correction. Do not infer its missing sink identity from an arbitrary OS path or
rewrite its cloud pointer.
The earlier same-runtime upload cancellation remains a separate open cause.

October 15 initial normal-app testing: the busy-read guard keeps One connected
through normal Start/Stop. Its resulting local file is 228,989 bytes and its
on-phone SHA matches the retained queue. Upload fails with `cancelled`, leaving
that new task pending/retry 2 at that checkpoint; the original failed/retry-0 task remains
unchanged. Demo normal Start/Stop and disconnect pass, but no new synced cloud
file is verified.
`JsRecordingUploads` now preserves a progress-policy/callback error when the
resulting child abort also rejects the joined HTTP port. Two permanent regressions
cover that masking bug and independent cancellation. This restores diagnostics;
the physical upload cause and complete acceptance of both apps remain open.

Unpublished beta.19 source addresses the beta.18 physical transfer failure with
Rust-owned bounded append batching, joined JS terminal cleanup and exact late
scan callback retirement. Linux regressions reproduce both old Rust failures;
canonical regeneration and strict types pass. Candidate `ce087f88` passes all
nine exact branch CI jobs and License, including 486 RN tests, 136 Rust/JS RPCs
and 715 pinned Hermes checks. All 49 preserved files, five identities and 59
Flutter files verify; these branch results precede the main qualification above.
Publication remains separate. Its exact packed original `/runtime` runs in
One's unchanged Android host while the app manifest and installed package remain
beta.18. Two fresh exact-device connections and joined
teardown pass without a Bluetooth reset. A new synthetic START/STOP and two known
input playbacks pass, but microphone content is unverified. Transfer rejects a
missing DATA sequence 28 observed before Rust dispatch: 29 packets/14,500 received
bytes, 14,000 durable bytes, no EOF/CRC, NACK1/ACK0/CONFIRM0. Cleanup now passes;
full recording acceptance remains failing. Preserve the old failed queue/cloud
pointer; the new source's post-disconnect state is unknown. Normal One navigation
opens; its busy-read disconnect guard fix passes local tests/types and awaits UI
retest at that checkpoint. Normal Demo session/cloud list and selected-test-device
connection pass; normal Start/Stop and two known input playbacks succeed. Its
manual pending-file sync is running at that checkpoint; transfer, captured content
and cloud completion remain unverified.
Isolated candidate checks do not establish normal-app acceptance.
Keep beta.18 artifacts immutable and retain the original package identity.
See [beta.19 preparation](release/evidence/2.0.0-beta.19-preflight.md).

Beta.18 is published across all five SDK families at accepted source 0962c8c.
All nine main CI jobs, License, protected release 38632018471 attempt 2 and public
consumers/archives pass. Independent npm/Pod/Central/AAR and all 59 Flutter file
checks match the approved 49-file inventory. The original RN `/runtime` remains
the public route; the companion stays private. October 14 Android follow-up
(October 15 UTC) passes fresh batch START/STOP in One's existing host, but legacy
transfer fails at the 256-packet backlog bound before EOF/CRC. SDK teardown also
reports `operation_in_progress`; actual retained OS ownership is unproven.
Preserve the original failed queue/cloud pointer. Full sync is failing; app OTA,
full Apple and background acceptance remain separate. See the
[physical follow-up](docs/parity/react-native-runtime.md#october-14-android-physical-follow-up-october-15-utc),
[publication review](release/evidence/2.0.0-beta.18-publication.md)
and dated [preflight](release/evidence/2.0.0-beta.18-preflight.md).

October 14 Android app acceptance found beta.17 reconnect rejecting an absent
MTU in BLE PLX's scan-cache `devices()` result after successful negotiation.
The source OS adapter now uses connected `requestMTUForDevice` observations,
joined transaction cancellation and the existing Rust policy/generation fences.
The regression fails before the correction; 480 RN tests, strict types and
package builds pass. Resumed physical acceptance and publication remain separate.

Beta.17 is published across all five SDK platforms for generated-JS Demo/One
integration: explicit root managed-v2 API prefixes and pure `/runtime` helpers.
Root normalizes to `apiBasePath: ''`; omission still means `/v1`. Keep exact
origin/scope, receipt-gated cleanup and shared Rust source ownership. Native
Rust route regression first failed on beta.16, then all 13 managed-upload tests
passed. Final canonical JS generation and repeat checking pass at source
`9c03679`, followed by successful Apple pins and complete Flutter inventory.
The final source passes 479 RN tests, strict types and 715 standalone Node VM
checks. Required legacy-empty-catalog admission is Rust-sourced (all 66
JS-binding Rust tests pass). Exact main `b8a31c5` passes all nine CI jobs,
License Gate, canonical regeneration, 136 Rust/JS RPCs and 715 pinned Hermes
checks. Protected release `38519284564` passes all public consumers and exact
archive gates; app OTA and physical acceptance remain separate. The real BLE PLX 3.5.1 manager satisfies
the corrected nullable-disconnect port under strict types without casts. See
[publication review](release/evidence/2.0.0-beta.17-publication.md) and historical
[preflight](release/evidence/2.0.0-beta.17-preflight.md).

- October 13 beta.16: `@bota.dev/react-native-app-sdk/runtime` is published under
  the original package identity. Exact source `ed8b5d9` passes all nine main CI
  jobs and License Gate. Protected release attempt 2 passes all five publications,
  fresh public JS/declaration/native consumers and complete Flutter verification.
  The 49-file inventory and occupied bytes remain unchanged. App OTA, installed
  OS ports and physical acceptance remain separate. See
  [publication evidence](release/evidence/2.0.0-beta.16-publication.md).

`frameworks/react-native-runtime` is a private source-verification fixture with no
npm publication path. The original package retains native compatibility and
autolinking; importing `/runtime` evaluates without native modules. See the
[beta.16 preflight](release/evidence/2.0.0-beta.16-preflight.md).

October 12 generated-JS migration source: `createBotaReactNativeJsRuntime` runs
shared Rust codecs/workflows as ordinary JS over version 1 OS ports. Generic host
libraries supply BLE, scoped durable files/journals, redirect-refusing HTTP and
optional sockets; no complete Bota native SDK is used by this factory. Receiver,
managed/BYO recovery and queue decisions are Rust sourced. Ciphertext and signed
documents are bounded internal JS transport data; device/backend retain trust
verification and decryption. See [source review](docs/parity/react-native-runtime.md)
and [generation/acceptance](docs/superpowers/plans/2026-10-12-react-native-generated-js.md).
Existing native-facade notes below describe the compatibility distribution.
Package publication, app OTA and physical acceptance remain separate gates;
current publication evidence is linked above.

October 12 RN control-plane amendment: use the independently loadable `/runtime`
entry and version 1 adapter contracts for TypeScript policy and host bindings.
Preflight complete operation/callback/cancellation support before device work;
package-version equality does not establish adapter compatibility. Default native
protocol/file engines remain; native fixes still require an app binary. See the
[runtime design review](docs/parity/react-native-runtime.md).

The private `frameworks/react-native-runtime` fixture has no native or React Native
dependency. Build it from the authoritative RN source, emit structural adapter
declarations, and verify its internal identity, types and license gate. Keep it
private and preserve its internal version; applications use the original package's
`/runtime` entry. Do not add a separate registry identity or publication workflow.

October 12 synchronized beta.15 publication passed, including
reviewed remote-main OTA/marker/BYO changes and the Apple/RN corrections below.
Exact CI, protected publication, all five packages and public consumer gates
passed. Native application delivery and hardware qualification remain separate.
See [publication evidence](release/evidence/2.0.0-beta.15-publication.md).

Managed Apple's session POST omits `end_user_id` to match the strict existing
encrypted-v2 schema; recording creation and native EndUser/scope fences retain
it. The native ten-key regression failed before the one-field correction; all
21 backend suites pass. See [review](docs/parity/v2-managed-backend.md).

External firmware integrations use the all-English [FIRMWARE_PROTOCOL.md](FIRMWARE_PROTOCOL.md) in this active SDK repository. The #201 marker section is a development contract, not proof of released package support; keep protocol facts aligned with the feature implementation/manifest, distinguish source from release availability, and preserve exact owner/completion/deletion semantics. Do not send new SDK work to the retired standalone react-native-sdk repository.

BYO live and whole-file uploads now connect Rust framing/recovery to Apple/Android
BLE, HTTP and WS, private durable journals and receipt-gated cleanup. Native
`streamByoRecording` and RN `stream(device, null, target)` discover the active
physical capture; explicit identities also work. Three WS reconnects precede a
fenced full-file successor; initial WS failure stays on HTTP segments. Stop
Recording can run during a live upload; unrelated device operations stay exclusive.
Only metadata crosses JS in the published native distribution. See [integration and review](docs/parity/byo-storage.md)
for source evidence and separate customer, package and hardware acceptance gates.

Recording markers #201: [native BATCH integration and successor review](docs/parity/recording-markers.md) covers opaque transfers, authorization recovery, owner/channel fences and dual receipts. The [STREAMING scalar status provider](docs/parity/protected-streaming-status.md) is wired through native HTTPS; Demo uses its dashboard read API and existing BLE control for device-direct streaming. A new BLE audio relay is outside this scope. Published beta.15 includes the new marker/status native capabilities; consuming native App delivery and profile/hardware qualification remain separate. No marker profile is enabled; preserve UUID[16] and 280-byte authorization. See [publication evidence](release/evidence/2.0.0-beta.15-publication.md).

Protected STREAMING has a beta.15 [read-only status provider](docs/parity/protected-streaming-status.md): RN public API calls native HTTPS, strict scalar identity/state parsing, revision `0` allowed. This does not implement protected START/relay or authorize cleanup.
October 11 React Native workspace correction (published beta.15): additive
`pauseAutoReconnect(): Promise<void>` stops future retries and awaits submitted
reconnects; preserve frozen `disableAutoReconnect(): void`. Hosts must fence new
work/rearming, inspect and disconnect late connections before changing scope.
189 package tests pass; private Demo project switching passed on SE. Public
beta.15 app delivery and broader hardware acceptance remain separate. See
[the review](docs/parity/workspace-reconnect-quiescence.md).

October 11 Apple connection-ownership correction (published beta.15): a retrieved
system-connected peripheral must acquire this central's local connection before
SDK use. Reuse only a callback-confirmed identity; disconnect/failure/Bluetooth
loss clears ownership. Five regressions pass and the complete Apple suite passes
273 tests with nine physical skips at that checkpoint. Rebuilt apps and physical
acceptance remain separate.
See [the review](docs/parity/apple-connection-ownership.md).

October 9 Apple encrypted-v2 correction (published beta.15): framed transfer bounds use
the single ATT-value capacity (`withoutResponse`), rather than CoreBluetooth's
potential long-write capacity. Device START/RESUME rejection preserves
`protocol_rejected` and its numeric status through the host executor. Two
regressions failed before the fix; the fresh complete Apple suite passes.
Rebuilt consuming apps and broader physical acceptance remain separate. See
[the review](docs/parity/v2-demo-apple.md#october-9-single-att-frame-capacity-unpublished-source).

**Upload completion architecture (target; partial implementation):**
Review upload work against durable verification/cleanup phases and identity recovery. Test exit after PUT, pending 425, worker success while offline, reconnect-only cleanup, numeric evidence and legacy full-UUID limitations; do not claim all installed facades share current source behavior. See the [public recovery contract](docs/parity/upload-recovery.md).

October 8 beta.14 compatibility completion: exact pending 425 is polled
within a two-minute budget; the native `completionPending` journal phase
prevents another PUT while waiting and parks without consuming repair retries.
It is not verification proof. Explicit authenticated integrity failure permits
repair. Exact hosted CI and protected publication passed; native application
delivery and physical acceptance remain separate. See the
[publication evidence](release/evidence/2.0.0-beta.14-publication.md).
See the [design review](docs/parity/upload-recovery.md#october-8-pending-completion-recovery-unpublished-source).

October 7 compatibility upload recovery: empty deferred plaintext/relay targets
must refresh through the scoped provider after native transfer and before route
validation/HTTP. Keep durable completion and original identity fences. See the
[regression and design review](docs/parity/upload-recovery.md#october-7-deferred-destination-correction-unpublished-source).
This source correction does not repair one-byte audio or update published beta.12.

## Post-Implementation Design Review

- Before reporting completion, use `bota-skills:compound-engineering` (1.2.5+) to compare results with the current authoritative design and acceptance criteria. Follow the [review requirements](CONTRIBUTING.md#post-implementation-design-review).
- If the skill is unavailable, record each relevant requirement, implementation evidence, conformance status, and remaining verification directly. Update affected docs and report deviations or unavailable checks without claiming full conformance.

October 7 tooling locks select fast-uri 3.1.8 (High #1/#2), shell-quote
1.11.0 (new Critical #8) and source-map-js 1.2.2 (new High #9).
See [follow-on evidence](docs/security/2026-10-07-new-alerts.md).
Run the crafted URI/Ajv and existing schema/vector regressions; retain exact
revision CI/release gates. See [security evidence](docs/security/2026-10-07-fast-uri.md).

RecordingStatus has distinct six-byte results and 18-, 22- or 23-byte activity/UUID
snapshots. Never decode UUID byte 5 as a result. Android waits for the requested
activity or an explicit result. See [review](docs/parity/recording-control-notifications.md);
publication and physical acceptance remain separate.

Reset authorization source: only a 179-byte dedicated envelope with the exact
requested generation may start reset; reject 171-byte deprovision grants.
Core writes `0x06` plus u32BE generation. Receipt recovery sends no new grant
or reset. See [contract](docs/parity/factory-reset-authorization.md).
Native publication, consuming app binaries and hardware acceptance are separate.

## Managed encrypted-v2 upload adapter

The published native distribution packages customer-proxy HTTP/session recovery in the React Native
SDK's native iOS/Android adapters. `createEncryptedUploadV2Backend` takes fresh
app auth, exact scope and cancellation; custom providers remain supported.
Before another PUT, only the exact 409 `encrypted_upload_v2_staging_missing`
permits upload. Keep opaque documents native and require signed receipt/CONFIRM
before cleanup. See [integration and design review](docs/parity/v2-managed-backend.md).
Publication, OS scheduling, initial unknown-create reconciliation and physical
acceptance remain distinct gates.

## CI policy

OTA reboot recovery retries transient discovery/connection failures within one
two-minute deadline. Transfer-status loss is recoverable only after successful
image verification; earlier failures remain terminal. Never equate ACK, expected
disconnect or a phone Bluetooth toggle with installed-version proof. See the
[Android OTA review](docs/parity/android-write-completion.md#normal-preview-build-and-reboot-recovery--october-9).

Apple `BotaSDKError` conforms to `CustomNSError` and `LocalizedError`; retain
the existing domain, ABI error numbers, stable names, retry policy and optional
protocol status through Objective-C bridging. Keep unknown numeric codes and
use a stable code/operation description when detail is empty. See
[the error bridge review](docs/parity/apple-error-bridge.md).

- Never add CI-skip markers or bypass required checks. Local verification supplements CI; it never replaces it.
- Run CI and License Gate for the exact pushed revision, using their existing manual dispatch when a feature-branch push has no automatic trigger. Require successful CI before merge or release.
- Pull-request CI always ends in `pr-gate` and runs the slower jobs only when their listed inputs changed; main pushes and manual runs run every job. Keep the `pr-gate` name, never add a workflow-level path filter to CI, and extend a job's input list when it starts to read a new path. See [CI build time](CONTRIBUTING.md#ci-build-time).
- A version bump must regenerate the Flutter archive inventory in the matching
  release example, not only replace version strings. Use the canonical packager
  with LF source bytes; Windows archive export needs `core.autocrlf=false`.
  CI compares all packaged file hashes, including Flutter documentation.

CI uses the pinned `actions/checkout` 7 and `actions/setup-node` 7 lines. Keep `workflow_dispatch` plus automatic pull-request and main-push triggers on the CI and license workflows. CI concurrency must preserve every main run and cancel only superseded pull-request runs. Run Android unit tests separately from parallel lint and APK assembly. The xtask manifest uses `toml` 1.x; validate future major changes with the full Rust and tooling workflow. Keep root TypeScript on 6.x while `tools/baseline/react-native-api-contract.mjs` depends on its stable compiler API; TypeScript 7 exposes the replacement compiler API only through `typescript/unstable/*` and requires a deliberate contract-extractor migration. Async teardown and backpressure tests must wait for explicit actor or coroutine signals for each phase, including pump entry before asserting a flow's `finally` block and separate core/host cancellation completion, instead of sampling scheduling-dependent state. Use five-second test-only settlement watchdogs around those signals so loaded CI workers still expose real deadlocks without creating one-second scheduling races. Non-timeout transfer-control tests use a 30-second fixture cleanup deadline because they exercise multi-dispatcher teardown after the release build; dedicated timeout tests inject their own short deadline, and production retains its one-second cleanup contract.

Android transfer-host success tests must await normal START-stream closure after
`TransferCompleted` before closing the host. Receiving the final event does not
settle its producer; assert a closed channel with no failure under the existing
five-second real-clock settlement watchdog (`withContext(Dispatchers.Default)`);
the host pump uses `Dispatchers.IO`, so a `runTest` virtual deadline can race it. See
`docs/parity/android-lost-ack-recovery.md` for the controlled teardown regression.

Apple `FakeCoreHost` discovery tests defer their timer until the collector sees
`deviceDiscovered`. Scan and timer streams run concurrently; eagerly firing the
fake timer can legitimately complete discovery before a valid scan result after
a rejected stale event. Preserve stale-event assertions and the five-second
settlement watchdog; do not change production scheduling to satisfy the fixture.

CONFIRM cancellation tests must start the competing coroutine undispatched while
the fake write holds the mutex. Checking `isCompleted` after an ordinary async
launch does not prove entry; releasing the write can otherwise remove the session
before the cancellation check starts. This is test ordering, not a runtime change.

## Repository Purpose

- `app-sdk` is the source monorepo for the **Bota App SDK** family.
- The future backend-facing **Bota API SDK** is a separate family.
- Read [ARCHITECTURE.md](ARCHITECTURE.md) and the active plan under
  `docs/superpowers/plans/` before architectural changes.

## Repository Context

- `AGENTS.md` is the canonical agent context; `CLAUDE.md` is its symlink.
- Keep public architecture in `ARCHITECTURE.md` and contributor workflow in
  `CONTRIBUTING.md`; do not duplicate them here.
- Do not add private repository links, machine-specific paths, or credentials
  to public files.

## Current Authority

- Published synchronized beta `2.0.0-beta.17` has all five packages and public
  consumer/archive gates verified. The original
  RN `/runtime` executes generated Rust JavaScript; its companion remains private.
  Exact-main nine-job CI/License and protected release attempt 1 pass, including
  generated JS/declarations, SwiftPM, clean CocoaPods, API 26/35 and Flutter.
  npm `beta` is beta.17; `latest` remains beta.0 and retired package tags remain
  unchanged. App OTA, installed-host and physical acceptance remain separate.
  See [publication evidence](release/evidence/2.0.0-beta.17-publication.md).

- Previously published synchronized beta `2.0.0-beta.15` includes Apple single-ATT
  sizing,
  local connection ownership, strict managed session POST and additive RN
  reconnect pause, together with reviewed main OTA/marker/status/BYO integrations.
  Exact main CI/License and normal protected release attempt 2 passed all five
  publications, public native consumers and complete Flutter inventory checks.
  At publication npm `beta` was beta.15; `latest` remained beta.0. New native
  application binaries,
  hardware/profile acceptance and initial unknown-create reconciliation remain
  separate. See [publication evidence](release/evidence/2.0.0-beta.15-publication.md).

- Earlier published synchronized beta `2.0.0-beta.14` adds bounded compatibility
  completion polling, durable native completion intent and canonical safe decimal
  byte-count handling. Exact main CI/License and protected release attempt 2
  passed all five publications, public native consumers and Flutter inventory
  verification. At publication npm `beta` was beta.14; `latest` remained beta.0.
  Native app binaries
  require rebuilding; managed encrypted-v2 receipts and firmware are unchanged.
  See [publication and design review](release/evidence/2.0.0-beta.14-publication.md).

- Published synchronized beta `2.0.0-beta.12` adds the Android completed-resume intake
  transition after validated `ResumeAccepted`, before releasing queued packets.
  Android and Apple also reset an attempt-local packet counter once after a
  validated resumed opening, before pumping notifications. Persisted checkpoint
  sequences remain historical evidence until a verified new window is saved.
  Fresh/partial resumes retain the window phase. Do not bypass receipt/CONFIRM
  or relax identity, prefix, revision, nonce or owner checks. See the
  [regression and acceptance review](docs/parity/android-complete-resume-recovery.md).
  Initial `0e6e9a1`/`72ca200` branch checks passed, but that native phone candidate
  failed with `integrity_failed`; source and regressions isolate the stale
  sequence mismatch, without a physical packet trace. Corrected `07c915e` passed
  all eight CI jobs and License Gate; its verified Apple pins are committed.
  Corrected Android full-checkpoint recovery and settings restoration passed;
  final `5da63b0` branch/main checks, payload equivalence and protected tag
  promotion/approval passed. Release `37112341485` attempt 2 resumed the preserved
  Central deployment after a polling timeout, then passed all five package
  publications, public native consumers and complete Flutter archive verification.
  See the [release evidence](release/evidence/2.0.0-beta.12-publication.md).
  The beta.11 and beta.12 tags remain immutable; no Apple physical or measured
  actual-app PUT-count claim is established by the Android test.

- Earlier published beta `2.0.0-beta.11` added the managed native
  encrypted-v2 backend adapter for React Native. Exact main CI and protected
  publication passed; see [beta.11 evidence](release/evidence/2.0.0-beta.11-publication.md).
  New native app binaries and one-time v2 proxy/auth/scope/reconnect wiring are
  required. Initial unknown-create reconciliation and physical interruption
  qualification remain open; do not enable device rollout gates implicitly.

- Earlier beta.10 added exact-session
  Android cleanup when explicit disconnect times out or is cancelled without
  a native callback. Source `f5c6482ac4378a2f35e902ade172a5cb779dffa6` passed
  exact main CI and protected publication, public native consumers and complete
  Flutter archive verification. See the [release evidence](release/evidence/2.0.0-beta.10-publication.md).
  Preserve the separate GATT 8/133 reconnect limitation; this fix does not
  establish its cause or resolution. Keep public-package phone evidence separate
  from candidate labs and broad physical acceptance. Earlier beta.9 remains
  immutable. Do not overwrite published artifacts/tags or advance npm `latest`.
  Tagged packaged docs retain their original candidate scope; current status is
  recorded in the nonpackaged release evidence. Regenerate the Flutter inventory
  after any future packaged documentation change.

- Beta.8 Android disconnect propagation connects confirmed GATT generations
  to native connection observers and RN without a status subscription. Preserve
  runtime/generation fencing and do not unsubscribe a replacement during loss
  cleanup. See [validation](docs/parity/android-disconnection-events.md).

- The beta.9 adapter-off implementation observes the protected Android adapter
  broadcast on the GATT handler. Retire exact sessions, close their GATT clients
  and settle pending work even without a disconnect callback. Ignore late loss
  from an old session; delayed disconnect completion must not erase a replacement
  driver's generation. Keep receiver registration paired with close and run the
  framework lifecycle regressions (Robolectric API 26/35) as well as driver tests.
  Simulated tests and hosted CI pass. Candidate phone checks passed three
  radio-off/explicit-reconnect cycles each for RN and Flutter on Samsung
  SM-A166U1 / Android 16 / Bota Pin firmware 1.0.19. One initial RN timeout
  recovered with a same-session retry. Keep that limit, exact artifact evidence
  separate from final public-package checks and wider recovery acceptance.

- Standalone React Native maintenance ended September 29, 2026 under the
  owner-authorized [retirement decision](docs/migrations/react-native-sdk-sunset.md).
  This supersedes the old stable-before-deprecation plan for that package only;
  preserve published bytes/dist-tags and retain the beta/physical acceptance limits.
  Earlier release checkpoints below describe their original scope.

- Selected release source for synchronized 2.0.0-beta.7 is e3fd104. Its
  [release evidence](release/evidence/2.0.0-beta.7-preflight.md) distinguishes
  exact source/main CI from protected publication and public consumers.
  Beta.6 native and npm packages are public. Demo 1.0.10 and Bota One 1.0.7
  use that runtime; Android/iOS preview and production builds and store
  submissions passed. Beta.7 repairs Flutter publication, with no runtime
  fix requiring those apps to rebuild. Physical iPhone acceptance remains
  deferred; the standalone package is not deprecated by this rollout.

- Beta.6 adds exact standalone presence compatibility through maintenance source
  `a894a8437d2a09df5841e609ac46170a84d998c7`, fresh scoped observation and shared
  legacy upload recovery. See `docs/parity/maintenance-baseline.md`. Native modern
  presence uses `BotaClientPresenceContext`; compatibility `SdkClientContext` is
  snake_case. The frozen 0.0.65 contract remains unchanged.


- Web actions/client presence implementation and physical limits are in
  `docs/testing/web-actions-integration.md`. Keep one exclusive owner across
  nonce/provider preparation and workflow handoff. Validate successor document
  identity through Rust before resetting retained progress; device signature
  verification remains authoritative. Apple connection identity lookup must
  remain inside cancellation and detach cleanup boundaries.

- Native Demo integration includes mixed legacy/v2 catalog discovery, native
  upload-context relay, exact-operation cancellation, scoped native nonce
  access and structural signed-owner replacement checks. See
  `docs/parity/v2-demo-*.md`. Custom providers own backend HTTP; beta.11 also
  offers the SDK-managed native adapter with host auth/scope callbacks. No opaque upload
  material or recording bytes cross RN. Historical checkpoints without
  ciphertext identity permit same-owner resume only. Matching native artifacts
  and a matching application binary are required. Publication and hardware
  acceptance have separate evidence; v2 compatibility flags remain disabled.

- The earlier maintenance parity checkpoint targeted reference commit
  `318974f925a573cf04b0d624978bee04784af09b`, separately from the immutable
  0.0.65 public API baseline. See [maintenance parity](docs/parity/README.md)
  for diagnostics, native-file upload recovery, lost-WINDOW_ACK reconciliation,
  verification, and explicit byte-store/connection-ownership limits. This does
  not change beta.1, enable v2 runtime metadata, or establish hardware/app
  acceptance.

- The preceding source prepared synchronized `2.0.0-beta.7` for Web actions/client
  presence plus maintenance parity,
  native v2 integration, reconnect and transfer corrections, plus Web selected
  serial discovery. One Android BLE encrypted upload/cloud playback passed with
  a local Demo native identity fix; this is not other-platform or recovery
  acceptance and does not enable v2 metadata. See the beta.3 preflight for the
  inherited native evidence and `docs/testing/web-actions-integration.md` for
  the additional source verification. The occupied beta.3 tag remains immutable.
  Beta.2 is occupied and partially published; never reuse its tag. Publication
  remains gated by exact main CI and the protected release workflow.
  Beta.4's immutable tag is partially published (SwiftPM, Maven and both npm
  packages) and CocoaPods is now public/CDN-ready. The retried Flutter examples
  passed, but attempt 7 failed the rebuilt evidence inventory comparison;
  controller `36479125467` stopped and pub.dev remains pending. The retry
  resolved `built_collection 5.1.2` instead of the original CI lock
  `5.1.1`, changing evidence despite an identical package archive. The owner
  approved beta.5 through CI-artifact promotion; do not resume beta.4 as part
  of this new release. See `release/evidence/2.0.0-beta.5-preflight.md`.
  After the single-approval cutover, only the main-only `recover-beta4.yml`
  controller may resume its two pinned historical runs, following its own
  `release-approval` gate. See `docs/releasing.md`; never directly rerun the old
  publishers or report synchronized publication before both workflows pass.
  GitHub may temporarily omit carried prerequisite jobs after accepting a rerun.
  Poll the pinned attempt and wait for those results; never treat missing gates
  as passed or weaken the strict preflight/completed-run checks.

- Historical synchronized beta.1 publication used Apple `BotaAppSDK`, Android
  `dev.bota:bota-app-sdk`, RN `@bota.dev/react-native-app-sdk`, Web
  `@bota.dev/web-app-sdk`, Flutter `bota_app_sdk`. Apple SwiftPM/CocoaPods,
  Android Maven, both npm artifacts, and Flutter pub.dev are public and verified.
  Both protected release workflows passed, including actual new-name npm and
  pub.dev OIDC uploads. At that checkpoint npm `beta` was beta.1; `latest` stayed beta.0 and all
  old packages/tags remain unchanged. See
  `release/evidence/2.0.0-beta.1-publication.md`.
  Public native consumers and fresh Flutter Android/iOS release builds passed.
  Beta.0's final release attachment was recovered manually; its immutable tagged
  run retains its final-step failure. Beta.1 completed automatic attachment.
  Never run checkout-free `gh release` commands
  without an explicit repository; preserve the native manifest by attaching
  Flutter's as `flutter-release-manifest.json`. See
  `docs/releasing.md` for current release state.
  Published Flutter Android beta.0 requires the explicit SDK-path workaround;
  published beta.1 includes the normal-install lookup fix. See
  `release/evidence/2.0.0-beta.0-public-consumers.md` for the historical finding
  and the beta.1 publication record for the passing hosted consumer checks.
  See `docs/migrations/app-sdk-package-names.md`. Preserve historical releases,
  maintenance RN 0.0.x, runtime APIs, native/Codegen/Pigeon identities and
  storage namespaces. Current recovery must still verify old tagged layouts
  and resume exact preserved artifacts.

- [`@bota.dev/react-native-sdk`](https://github.com/bota-dev/react-native-sdk)
  remains the production behavioral reference until migration gates pass.
- The Bota workspace normally checks it out at `../react-native-sdk`.
- Capture reference behavior in language-neutral fixtures and compare bytes;
  do not silently reinterpret protocol behavior.
- When adding encrypted-upload v2 vectors, update the Android instrumentation
  case count and pinned digest before releasing.
- The target remote-control contract uses one durable, exact `command_id`
  across App/BLE and direct delivery. The released recording-scope Grant plus
  start/stop opcodes is compatibility behavior, not proof of command-bound
  device receipt or completion; see the private Remote Device Control design.
- The semantic TypeScript authority is
  `protocol/baseline/react-native-public-api-0.0.65.json`. A replacement must
  match its exported symbols and reachable public members, including inherited
  EventEmitter and Error instance and static APIs, not only wire bytes. Capture
  and verification require the reference SDK's declaration dependencies to be
  installed from `package-lock.json` with `npm ci`; unresolved modules, missing
  required packages, extras, and version drift are hard failures. npm may omit
  packages that the lock marks optional for the current platform.

## Invariants

- Android characteristic writes, including `WRITE_TYPE_NO_RESPONSE`, must await
  the local completion callback before releasing the per-device GATT queue.
  Preserve immediate Android status codes and retire the exact session if an
  issued write is cancelled before completion. Run the API 26/35 framework
  sequencing, rejection and cancellation regressions plus the controlled driver
  suite. This source correction is absent from published beta.14; see the
  [review](docs/parity/android-write-completion.md).

- Android failed connect/MTU handshakes must retire only their captured generation
  and close its native GATT even after the connected callback. Preserve the
  original error and queued replacement work; cancellation before queue entry
  must not touch an existing session. Retire ownership before cleanup loss is
  consumed, and fence late callbacks and MTU publication by generation. Run
  controlled driver and API 26/35 framework regressions. This source follow-up is
  absent from published beta.10 and beta.11 (`344cd2e`); see the
  [review](docs/parity/android-disconnection-events.md#failed-connect-and-mtu-handshake).

- Android explicit-disconnect cancellation must retire the captured GATT, not
  only its waiter. Preserve one-shot exact-generation loss delivery after driver
  `finally` removes active ownership; a new generation or close invalidates the
  retired marker. Reuse the runtime loss collector for facade and encrypted
  ownership cleanup. Run API 26/35 framework and controlled driver/facade ordering
  regressions; see the [implementation review](docs/parity/android-disconnection-events.md#explicit-disconnect-without-an-android-callback).

- One synchronized SDK version comes from `sdk-version.toml`.
- Rust owns protocol and deterministic workflow behavior.
- Platform transports and lifecycle use OS facilities; generated RN accesses
  narrow installed capabilities through JS host libraries.
- App SDK code does not use Bota secret API keys. The opt-in native RN v2 adapter
  calls the customer's authenticated proxy; hosts own authorization and scope.
- Unsupported platform capabilities fail before device state changes.
- One workflow owns the core engine at a time; hosts preserve request and
  cancellation IDs when returning callbacks.
- Native-facade and Dart distributions keep recording bytes off their bridges.
  Generated RN uses bounded internal ciphertext buffers over scoped file ports.
- The Flutter Dart facade owns one `PigeonBotaPlatform` per engine. It uses
  cryptographically random 32-hex bridge IDs, removes pending operation,
  stream, and callback ownership before completion or cancellation, rejects
  late events and callback responses, and makes destroy terminal and
  idempotent. Dart only maps typed Pigeon values; native facades retain every
  Bluetooth and workflow owner.
- Keep Flutter workflow conformance data-driven from all canonical
  `protocol/workflows/*.json` suites. The fake host may translate a fixture's
  already-decided outcome into typed Dart values, but must not implement a
  second reducer. The current gate discovers all 33 canonical traces, replays
  the 29 Flutter-supported traces, and explicitly classifies the four
  Encrypted Upload v2 traces as unsupported.
- The Flutter example is a real compact device-management screen. Keep scan,
  selected connect, serial-strict reconnect, status, recording list and
  retained encrypted batch handoff, WiFi, OTA, remove-only deprovision, and
  authenticated reset usable without logging credentials, grants, callback
  material, URLs, headers, or recording payloads. Backend stubs fail closed
  until the application integrates them. Do not add native live streaming or
  unsupported Flutter targets.
- The Flutter Android plugin uses the application context and one engine-owned
  `SupervisorJob` on `Dispatchers.Main.immediate`. Its process-wide coordinator
  owns native categories by engine, retains poison after failed native stop,
  and releases ownership only on actual terminal cleanup or final shared-client
  destruction. Keep discovered and connected device handles engine-local. Its
  packaged `android/sdk-version.toml` is resolved from the plugin project and
  must match the root version; package verification rejects drift. Run
  `tools/flutter/test-android-adapter.sh` after changing this bridge.
- A Flutter application owns the Android plugin classpath, so the consumable
  plugin build applies AGP and Kotlin without versions. Standalone plugin and
  adapter-test settings pin AGP 8.13.2 and Kotlin 2.1.20. Keep the build on the
  public `LibraryExtension` and Kotlin compiler-options APIs so generated
  Flutter consumers can compile it with their newer compatible toolchain.
- `tools/flutter/test-consumers.sh` generates disposable full iOS and Android
  applications, validates Bluetooth permission declarations, rebuilds exact
  local Apple and Android artifacts, uses an isolated Gradle cache, and requires
  fresh release outputs. The `dev.bota` Maven group must be exclusive to the
  fresh local repository. Never weaken the gate to accept stale output or a
  remote native substitute. GitHub's pinned macOS runner does not provide
  ripgrep, so this shell gate must use runner-provided tools such as `grep` or
  install any additional command explicitly in the workflow.
- `tools/flutter/package-release.sh --ci` is the automatic PR/main verification
  path. It runs the complete non-publishing Flutter and fresh-consumer gates,
  emits `candidate-ready=false`, and leaves no Flutter release directory only
  for occupied `1.2.0-beta.0`. Selected synchronized `2.0.0-beta.1` emits
  `candidate-ready=true` and preserves the candidate.
  `tools/flutter/package-release.sh --check` is the strict non-publishing
  release gate for beta.1 and later; it must refuse beta.0. It preserves only
  deterministic archive, inventory, lock, license, dry-run, consumer, and
  manifest evidence under
  `target/flutter-release`. Public Flutter Apple metadata has no local override;
  source gates patch only disposable Swift package copies. The archive verifier
  must reject links, traversal, extras, credentials, generated/build output,
  and raw, normalized, or per-file checksum drift.
- Keep `encryptedUploadV2` compatibility metadata at `contract_only` with
  `runtimeWorkflow` and `firmwareAdvertised` false until the remaining
  firmware, published-release, and hardware gates are complete. React Native
  Codegen must not carry ciphertext, manifests, authorizations, or receipts.
- Keep the frozen public API authority in `reactNativeBaseline` at maintenance
  SDK `0.0.65`. Executable workflow evidence uses the separate
  `reactNativeWorkflowBaseline` pinned to maintenance SDK `0.0.67`; CI must
  check out that exact revision and run its referenced tests. Tag promotion
  requires that exact successful main CI run.
  Keep that checkout under the ignored `.ci/` scratch directory, never Cargo's
  `target/`, because the Rust cache action recursively cleans `target/` on a
  cache mismatch.
- `core/device-sdk-core/src/model/upload_profile.rs` is a side-effect-free
  policy/capability validator only. Its presence does not authorize a v2 START
  or change `runtimeWorkflow`; historical P10 requires an observed header.
- `core/device-sdk-core/src/workflow/encrypted_upload_v2.rs` now drives the
  contract-only `WorkflowEngine` and additive C ABI v1 packet surface. It emits
  byte-free native effects, versioned opaque checkpoint metadata, staging
  evidence, and receipt-gated confirmation. The Apple facade maps the additive
  command, all twelve effects, typed failures, and the staged notification to a
  dedicated native host port. Its in-memory `EncryptedUploadV2MaterialRegistry`
  validates the exact 408/580/336-byte opaque documents, bodyless HTTPS staging
  requests, digest evidence, redacted descriptions, duplicate registration,
  stale post-terminal callbacks, and remove-before-cancel terminal cleanup. The
  configured Apple runtime also exposes an internal
  `EncryptedUploadV2CapabilityReader`: every call reads `0406` again, decodes
  the exact 24-byte value through Rust, and returns its SHA-256 with the typed
  bounds. It does not infer support from firmware or model strings. Outbound
  authorization and receipt blob frames must use the shared Rust encoder via
  additive ABI packet kind `0x0523`; platform facades must not reconstruct
  those authenticated frames. Additive kind `0x0524` similarly encodes only
  app-originated v2 LIST, START, WINDOW_ACK, RESUME_REQUEST, CONFIRM, and ABORT
  transfer frames. Transfer decode/encode keeps upload-session UUIDs as exact
  16-byte fields, missing sequences as one packed little-endian u32 byte field,
  and CONFIRM `owner_revision` under its dedicated field. Apple's internal
  mapper exposes Rust-encoded WINDOW_ACK/CONFIRM plus typed Rust-decoded
  DATA, WINDOW_END, MANIFEST_CHUNK, EOF, and ERROR values. The internal
  `EncryptedUploadV2TransferReceiver` builds on that boundary without buffering
  ciphertext: it writes DATA by offset to a protected native file, keeps only
  bounded packet metadata, verifies prefix hashes, truncates unproved resume
  tails, requests exact missing sequences, and will not create a clean
  WINDOW_ACK until the matching native checkpoint, including its highest
  contiguous sequence, is reported persisted. It also
  bounds the manifest to the fixed 580-byte contract and verifies EOF evidence.
  An internal `EncryptedUploadV2TransferHost` now connects that receiver to the
  retained `0409` stream for START/RESUME, DATA/window repair, manifest, EOF,
  abort, protected ciphertext-file writes, and a recoverable native checkpoint
  catalog. It emits structured `WINDOW_STAGED` evidence to Rust and sends only
  Rust-encoded ACK/repair frames through the exact owned transport session. Its
  cancellation teardown closes owned resume and event channels before stopping
  transfer jobs, including when the pump has been created but has not started.
  The platform plus phase-aware transfer queues share a 1 MiB byte cap; overflow,
  premature post-window traffic, mixed profiles, and pre-EOF completion fail
  closed. START/ABORT races cannot resurrect ownership. Host-owned cancellation
  during an in-flight START opening maps to the stable code-16 host error while
  direct caller coroutine cancellation still propagates. Checkpoint lookup
  plus metadata are replaced in one AtomicFile catalog whose file and parent
  directory are flushed before success. Optional internal completion services bind START to the
  prepared authorization and its exact material-registration lease, pass only
  the verified native ciphertext file and fixed manifest to application-owned
  staging/finalization callbacks, require the exact accepted receipt digest,
  durably remove local staging state, deliver the receipt, and then send the
  Rust-encoded CONFIRM. Cancellation ownership is registered before entering
  the asynchronous v2 host callback. The live control actor releases its claimed
  `0409` subscription only after that canonical CONFIRM write. Later
  cancellation or subscription-cleanup uncertainty cannot reverse a successful
  CONFIRM or send ABORT; uncertain cleanup instead poisons the BLE owner until
  confirmed disconnect/reset. Physical power-loss behavior remains unverified. The
  production configuration installs this host with the signed-blob writer,
  transfer-control actor, material registry, and native staging upload service.
  `RecordingManager.syncEncryptedRecordingV2` passes a fresh `0406` capability
  snapshot and matching native checkpoint to an application-owned provider
  before it starts the explicit v2 command. The manager owns cancellation
  before any read or provider await, records cancellation while the Rust engine
  starts and cancels that exact owner before it can consume output or clean up,
  and reuses the checkpoint's exact session, sink, and
  safe negotiated bounds only when its selected material matches. It never
  infers or retries legacy behavior after v2 selection.
  Apple's internal
  `EncryptedUploadV2SignedBlobWriter` permits one owner, queries the actual
  write-with-response limit capped at the 512-byte protocol maximum, subscribes
  to `0407` before BEGIN, checks cancellation between writes, and starts the
  exact kind/`write_id` RESULT timeout only after COMMIT. Cleanup is bounded:
  it best-effort ABORTs plus unsubscribes on local failure, then fails closed
  with `uploadOwnershipUnknown` until a confirmed disconnect if cleanup cannot
  be proven. The internal `EncryptedUploadV2TransferControl` actor similarly
  subscribes to notify-only `0409` before writing canonical START or
  RESUME_REQUEST to `0408`, fails closed on a foreign transport-session ID,
  verifies every echoed
  recording/ciphertext/checkpoint field on START_ACK and RESUME_ACCEPT, and
  preserves the device checkpoint reported by RESUME_REJECT or ERROR. It
  retains the live `0409` stream and serialized owner after acceptance for the
  remaining transfer, and uses bounded ABORT/unsubscribe cleanup with the same
  fail-closed reconnect gate. Android mirrors the same wire ownership through a
  coroutine-serialized signed-document writer and retained `0409` transfer
  control, with every authenticated frame produced by the Rust mapper. Its
  receiver writes bounded DATA windows through `FileChannel`, persists exact
  non-secret resume sidecars with `AtomicFile`, streams only the verified
  ciphertext file through an application-provided empty HTTPS PUT template,
  and gates CONFIRM on manifest submission, finalization, and the exact receipt
  digest. `RecordingManager.syncEncryptedRecordingV2` selects from a fresh
  capability snapshot before command `0x010c`; cancellation owns provider,
  START, staging, and terminal material cleanup without a legacy retry. These
  native implementations do not complete the remaining release or firmware
  gates, so runtime metadata stays false. React Native exposes the same
  explicit selection through additive
  `BotaDeviceSDK.recordings.syncEncryptedRecordingV2`; Codegen carries only
  fresh capability, recording, checkpoint, session, progress, and stable-error
  metadata. Applications register the complete v2 material once in the Apple
  or Android `BotaDeviceSDKEncryptedUploadV2Materials` registry and return only
  its opaque registration ID through JavaScript. Preserve `BotaClient`, legacy
  manager and event compatibility; track newer maintenance additions separately,
  and never add an implicit legacy fallback.
- React Native compatibility requires the frozen public API surface digest in
  addition to protocol fixtures and workflow traces. Internal legacy modules
  outside `src/index.ts` are not part of that public contract.
- React Native baseline metadata must match the contract's package, version,
  source revision, normalized path, and surface digest.
- The React Native baseline comparator must route every operation present in
  `protocol/fixtures`; target-core error codes do not replace frozen JavaScript
  parser messages in those comparison expectations.
- `frameworks/react-native` has its own lockfile, is publishable only after its
  native, compatibility, and local app gates pass, and pins React Native
  `0.86.3` for deterministic Codegen. Its package version still matches
  `sdk-version.toml`. Pack and publish with the exact npm CLI in
  `packageManager`; release publication must use the `release.yml` OIDC trusted
  publisher and must verify the registry `dist.shasum` against the candidate.
- The React Native package matches all 80 frozen `0.0.65` exports. Keep their
  structural contract test exact. `BotaClient` serializes native lifecycle
  ownership and composes one compatibility manager graph per ready lifecycle;
  application acceptance and publication gates remain separate. Test local
  consumers from an `npm pack` artifact, not a source symlink: Demo and Bota
  One must each produce release-mode iOS and Android Expo bundles before
  preview or production rollout.
- `frameworks/web` is the foreground browser facade and publishes as
  `@bota.dev/web-app-sdk`. It uses the shared Rust workflows for exact connection,
  provisioning, recording transfer, encrypted upload v2, firmware update, and
  device logs; TypeScript owns Web Bluetooth, durable browser storage, and
  application provider boundaries. Keep backend calls behind configured
  providers, keep request credentials memory-only, and do not add background or
  closed-tab execution. Every application provider callback receives its
  operation `AbortSignal`; host I/O must honor it, while the SDK stops waiting
  on cancellation, observes late settlement, and ignores late results. A
  `2.0.0-beta.2` candidate `devices.connectSelected()` addition exposes the existing Rust
  `ConnectSelected` workflow for pre-registration SN discovery. It opens the
  picker synchronously from the caller's gesture, learns identity from fresh
  GATT, and does not bind or provision. Known-record `connect` and every
  `reconnect` remain serial-strict. This addition is not in published beta.1.
  The packed Vite/Chromium consumer checks selected-device SN discovery with
  an empty serial input and enforces the picker user-gesture requirement.
  Normalize core 16/32-bit UUID strings to canonical lowercase 128-bit UUIDs
  at both native GATT lookup calls, not only cache keys. The browser fixture
  must use Chromium's `BluetoothUUID` validation so it cannot hide invalid aliases.
  Web Bluetooth blocks standard `180A/2A25`: real Web serial reads must use the
  read-only B07A0008 identity alias from the manifest. Keep the Rust exact-SN
  workflow and native transports unchanged; missing firmware support fails
  closed. Packed browser fakes must reject `2A25`, not just invalid UUID syntax.
  Capability decoding must recognize the existing firmware upload-context and
  recovery bits (8/9, observed batch flags `0x37f`) while rejecting unknown bits.
  Recognition is not workflow authorization or physical upload acceptance.
  A missing Web Bluetooth implementation must fail as
  `unsupported_browser` before opening the picker, snapshots must re-verify the
  serial, and OTA reboot recovery may enumerate only the previously verified
  exact browser device ID. OTA reload recovery must validate compatible durable
  journal/checkpoint/blob state before GATT, use that exact authorized device for
  every disconnected active phase, and persist the one-way journal
  `cleanup_only` state before terminal checkpoint deletion so reload performs
  cleanup without provider or device work. One public Web client owns one
  runtime/coordinator and one instance of each manager. Read-only construction
  needs no storage or provider; durable workflows require a non-empty tenant
  namespace, and custom storage must match it exactly. Client destruction is
  terminal, joins picker and reconnect-hint startup work, and joins every
  non-device owner and passive subscription before the one final disconnect.
  Teardown must exhaustively settle all manager cleanup in declaration order,
  runtime destruction, and final disconnect even after an earlier failure;
  reject only afterward with the first normalized cleanup error, and keep
  repeated destroy calls on the same terminal promise.
  OTA active resume phases and passive WiFi status setup must freshly verify
  the exact active serial before provider, mutation, or characteristic work.
  Root manager names are instance types only; applications obtain managers
  from `BotaDeviceClient`, not constructors. Tenant cleanup is BLE-free,
  requires no active owner, and remains available after destroy for logout
  ordering. Keep the release gate on npm 12.0.2 and Playwright 1.63.0 with
  Chromium only. `npm run web:verify` must pack once, reject unsafe package
  headers and contents without extracting it, and produce the checksum-bound
  inventory in that single archive verification. Install only that tarball
  into the Vite consumer; the browser stage must not parse the archive again,
  and instead validates the original inventory checksum, source revision,
  tarball identity, and installed regular-file hashes before testing the
  production ESM/WASM copy. Preserve `target/web-release` and its hash
  inventory unchanged through protected `release.yml` npm OIDC publication.
  Treat `docs/testing/web-physical-device.md` as a separate supervised release
  gate: fake Bluetooth in automated Chromium is never physical evidence. The
  Web hardware acceptance remains open while any required row is `NOT RUN` or
  failed. `1.2.0-beta.7` and its CocoaPods repairs `1.2.0-beta.8` and
  `1.2.0-beta.9`, `1.2.0-beta.10`, `1.2.0-beta.11`, and `1.2.0-beta.12` have
  release-owner authorization to publish as a
  beta before this matrix; do not treat publication as hardware acceptance.
  Do not advertise background or closed-tab work, live streaming,
  authenticated factory reset, Safari/iOS fallback, Flutter Web, or Windows as
  Web capabilities.
- Web device logs have one Rust workflow owner and one diagnostics
  characteristic lease. Resolve subscription setup only after Rust reaches its
  running state, expose only typed Rust `DeviceLog` notifications, and join
  pending subscribe/write cleanup before releasing callbacks or ownership.
  Preserve the canonical Rust behavior that ignores undersized packets without
  resetting sequence state, while sanitizing genuine Rust, bridge, and runtime
  failures. Synchronous throws and rejected promise-like listener results must
  disable delivery and cancel the exact workflow.
- `RecordingManager` and `StreamingSession` preserve their frozen object model
  while Rust plus the Apple/Android hosts own recording bytes, live-transfer
  buffering, chunk uploads, finalization ordering, and cancellation. Codegen
  carries only request IDs, destinations, metadata, state, and progress.
- The root React Native `DeviceManager` compatibility export preserves scan,
  selected-device connection, status, settings, logs, WiFi, cache, serialized
  reconnect, and auto-reconnect behavior over the native facades. Keep its
  zero-argument constructor and exact semantic class surface frozen.
- `BotaDeviceSDK.controls` and the internal `DeviceManager` now delegate
  provisioning-state, device-public-key, auth-nonce, API-endpoint,
  certificate, backend-public-key, recording-grant, and time-sync commands to
  native `DeviceControlManager` facades. The controls facade also delegates
  grant-gated recording start/stop, recording-state reads, and one owned
  recording-state stream; Codegen carries only typed results and state. Keep
  public keys as typed native bytes below Codegen and keep certificate chunk
  framing plus recording-control BLE sequencing native. The compatibility
  owner preserves the frozen grant-fetcher overloads, pending-state precedence,
  state cache fallback, and synchronous subscription removal. Authenticated
  reset and reinstall-safe receipt recovery are native-backed, and the exact
  class surface passes as a root export.
- The React Native package also exposes the native-backed
  `BotaDeviceSDK.devices` discovery, connection, and device-status slice.
  JavaScript preserves the frozen scan filters and status date mapping; Apple
  and Android own scan/status cancellation and delegate selected-device
  connect, serial-strict reconnect, disconnect, status reads, and status
  subscriptions to their public native facades. A private disconnect event from
  the native status stream drives the compatibility owner's single serialized
  reconnect loop; explicit user disconnect pauses it. Preserve frozen
  unknown-value fallbacks at both bridge boundaries: pairing state is
  `unpaired`, device state is `idle`, and LTE/WiFi status is `off`.
- `BotaDeviceSDK.provisioning` is the native-backed provisioning slice.
  Provisioning material stays nonce-bound: native emits a one-shot request ID,
  serial, nonce, and public device key while the workflow is active; JavaScript
  resolves that request with the API endpoint, device token, and MTU or rejects
  it with an application error. Never split this into a read-then-provision
  sequence. Deprovision is remove-only and must remain separate from factory
  reset, but it is still authenticated: native code writes the decoded
  nonce-bound grant, subscribes to the provisioning result, then writes opcode
  `0x05` and returns the typed firmware result. Destroy and invalidation must
  reject pending material requests and cancel the native provisioning
  operation.
- `BotaDeviceSDK.provisioning.writeConnectionSettings` accepts the frozen
  `DeviceConnectionSettings` shape. JavaScript expands omitted heartbeat,
  power-management, streaming, and flush-interval defaults before Codegen;
  the frozen heartbeat default enables both WiFi and cellular independently of
  `enabled_connections`.
  Apple and Android then normalize the complete settings for the device model
  and own serialization plus the BLE write. Keep encoded settings bytes out of
  Codegen, and preserve heartbeat channel selection independently from upload
  preference.
- `BotaDeviceSDK.provisioning.readConnectionSettings` performs the
  characteristic read and shared decoding in the native facade. Codegen carries
  only the complete typed settings value; JavaScript restores the frozen
  snake-case field names and filters unknown future connection types.
- `BotaDeviceSDK.factoryReset` delegates the authenticated reset reducer to the
  native facades. JavaScript resolves a one-shot request containing the fresh
  nonce, command ID, and binding generation with the backend's encoded grant;
  native code decodes the grant and owns all BLE bytes. Resume accepts the
  current binding generation and runs only native receipt recovery. Destroy and
  invalidation reject pending grants and cancel the active reset operation.
- Reinstall-safe reset resume may begin without a native journal. It waits for
  the exact successful firmware replay, durably re-persists that result through
  the application hook, and only then sends receipt opcode `0x0A`; it never
  requests another grant or resends reset opcode `0x06`.
- `BotaDeviceSDK.recordings` delegates recording list, transfer, and upload
  ownership to the native facades. Codegen carries metadata, opaque upload
  identifiers, progress, and the native ownership decision only; completed
  audio remains in native storage and JavaScript receives a file path. Only
  the native reducer may authorize Bluetooth fallback. Destroy and invalidation
  cancel the active native recording operation. Preserve the frozen `opus_16k`
  fallback for unknown codec values.
- `BotaDeviceSDK.ota` accepts a presigned firmware URL plus version and byte
  size. Apple and Android generate the opaque download registration ID,
  calculate CRC32 from the native download bytes after durable storage, and run
  the native OTA workflow. Codegen emits only phase and byte progress; firmware
  bodies never cross JavaScript. Destroy and invalidation cancel the active
  native OTA operation.
- `BotaDeviceSDK.logs` delegates device-log subscription to the native facades.
  Apple and Android own BLE packet framing, sequence recovery, UTF-8 assembly,
  and cancellation. Codegen emits only complete sanitized `message` and
  `isBacklog` values, which JavaScript maps to the frozen `DeviceLogEvent`
  shape. Subscribe before starting native logs, and stop native ownership
  exactly once when the asynchronous subscription is removed.
- `BotaDeviceSDK.wifi` delegates configuration, disconnect, status reads,
  status subscriptions, and device-side scans to the native facades. JavaScript
  carries typed credentials and the encoded application grant but never BLE
  packet bytes. Apple and Android subscribe before result-producing writes,
  share the Rust status and scan decoders, preserve unknown status as frozen
  `idle`, and stop each owned notification stream exactly once.
- Keep the Codegen names `BotaDeviceSDKSpec` and `BotaDeviceSDK` frozen. Import
  uses optional TurboModule lookup; missing native code fails on invocation as
  `native_module_unavailable`, not while the JavaScript module is imported.
- Keep recording bytes, firmware bytes, and raw device-log packets out of React
  Native Codegen types. Commit only the canonical schema and native artifact
  digests, not generated build directories.
- The React Native Apple pod uses the React Native 0.86 iOS 15.1 floor and
  requires CocoaPods 1.13 or newer. It resolves the exact matching
  `BotaAppSDK` release by default; `BOTA_APPLE_SDK_PACKAGE_PATH` is only for
  local source and CI verification.
- React Native Apple CI selects Xcode 26.3, explicitly installs Ruby 3.3.13
  independently of the runner image, and uses
  `frameworks/react-native/Gemfile.lock` for Bundler 2.6.9, CocoaPods 1.16.2,
  and xcodeproj 1.27.0. Main-branch lifecycle and linked-consumer gates use the
  nested local package at `platforms/apple/Package.swift` because the
  repository-root package resolves a release binary URL that does not exist
  before publication. `test:apple:lifecycle` builds that package's XCFramework
  first, so it also works in a clean checkout. The tag release must run the
  remote exact-version consumer only after the GitHub Release is public.
- React Native 0.86.3 duplicates binary Swift-package module maps for static
  pods under Xcode 26.3. The packaged `bota_device_sdk_spm_workaround.rb`
  flattens only `BotaDeviceSDK` and rewrites its aggregate module-map flags.
  Remove it only after the React Native floor includes upstream commit
  `4a6620703c30b3f53917812720528684838d3bbf` and the pinned Xcode gate passes.
- Keep React Native lifecycle serialization in the Swift actor. Concurrent
  configure calls coalesce, destroy waits for an in-flight configure, and the
  device actor owns its scan and status tasks and waits for those collectors to
  finish during teardown. `BotaDeviceSDKAppleLogs` owns the single native log
  stream and waits for its collector during explicit stop or destruction.
  `BotaDeviceSDKAppleSecurity` owns one-shot
  provisioning continuations and cancels them during teardown. Objective-C++
  translates generated-spec promises and must subclass
  `NativeBotaDeviceSDKSpecBase` before emitting Codegen events.
- Keep React Native Android lifecycle serialization in
  `BotaDeviceSDKAndroidLifecycle`. Its mutex orders configure and destroy,
  retries a failed configure, and delegates only to `BotaDeviceClient.shared`;
  the generated-spec module translates maps and promises without calling JNI.
- Keep React Native Android device serialization in
  `BotaDeviceSDKAndroidDevices`. It owns scan and status coroutines, contains
  asynchronous stream failures, and cancels affected work before connect,
  reconnect, disconnect, destroy, or React Native invalidation.
- Keep React Native recording stream ownership in
  `BotaDeviceSDKAndroidRecordings`. Collect the public facade flow natively,
  emit only progress, and return the completed native path plus actual
  transfer E2E and optional SHA-256 metadata. Never infer relay ownership from
  the recording-list encryption flag. React Native batch sync retains the
  device copy and sends the exact native confirm only after upload succeeds.
  The future three-profile migration is defined in
  [`Encrypted Upload v2`](../internal-docs/device/Encrypted-Upload-v2.md): v2
  selection must be explicit and capability-gated, bytes and manifests remain
  opaque, and a failed v2 session never silently downgrades.
- Keep React Native device-log stream ownership in
  `BotaDeviceSDKAndroidLogs`. It owns one native collector, contains
  asynchronous stream failures, and stops that collector during explicit
  removal, destroy, or React Native invalidation.
- Keep React Native Android provisioning and factory-reset material ownership
  in `BotaDeviceSDKAndroidSecurity`. Request IDs are one-shot, material is
  copied into the public Android facade, factory-reset result persistence must
  resolve before the native receipt can be written, and destroy/invalidation
  cancels pending deferred values plus both active native workflows.
- The Android build foundation uses JDK 17, Gradle 8.13, AGP 8.13.2, Kotlin
  2.1.20, API 26 minimum with API 36 compile/lint/test targets, NDK
  28.2.13676358, CMake 3.22.1, and Maven Publish Plugin 0.35.0.
  Kotlin and coroutines are compatibility pins for the React Native 0.86.3
  floor, so Android lint intentionally disables only dependency-update advice.
  Linux CI invokes `sdkmanager` from Android command-line tools under
  `$ANDROID_HOME` because GitHub runners do not guarantee it is on `PATH`.
  `platforms/android/gradle.properties` must mirror
  `sdk-version.toml`; release-readiness tests reject version or plugin drift.
- Android dependencies are locked and SHA-256 verified. Normal builds may
  publish unsigned artifacts only to `target/android-m2`; signing must remain
  absent unless `botaProtectedSigning=true` is supplied by a protected release
  environment. The opt-in accepts only the exact string `true` and requires
  password-protected in-memory key material before the raw repository exists.
  Keep raw Gradle staging, normalized Central Portal files, and release outputs
  in separate `target/` roots; the signed Portal ZIP must contain exactly the
  inventory's 30 files. The wrapper distribution checksum and the canonical
  `sdk-version.toml`/`VERSION_NAME` equality are enforced. The release-candidate
  AAR contains exactly `libbota_device_sdk_ffi.so` and
  `libbota_android_jni.so` for all four supported ABIs. Add Android to
  `publishedFacades` only after Central reports `PUBLISHED`, every remote byte
  matches the signed inventory, and both public emulator consumers pass.
  Verification metadata must include the pinned AAPT2 artifact for both macOS
  and Linux, plus parent/BOM metadata resolved only by a cold Linux graph, so
  local and GitHub Android builds enforce the same dependency gate.
- `protocol/baseline/android-maven-license-policy.json` is the reviewed license
  authority for published Maven dependencies. Package generation must copy
  those licenses into the SPDX document, and the license workflow must reject
  an unreviewed coordinate, version, or SPDX license.
- The shared npm license checker scans whichever package invokes it. Its extra
  Android release-tool pin check belongs only to the root
  `@bota.dev/app-sdk-workspace`; nested React Native verification must not be
  required to install root-only ZIP and XML tooling.
- Android CI packages once, reconstructs `target/android-m2` from that exact
  `target/android-release` payload, passes the immutable repository through the
  React Native Codegen/Kotlin consumer, then runs the API 26 x86 and API 35
  x86_64 emulator lanes. `test-emulator-lane.sh` owns AVD creation, boot
  readiness, fresh installs, animation settings, shutdown, and deletion. It
  exports one lane-local `ANDROID_AVD_HOME` for both `avdmanager` and the
  emulator, bounds ADB attachment, detects exited background emulator jobs,
  and prints the captured emulator output on startup failure. Before either
  emulator starts, all source, frozen-binary,
  and clean Maven consumers must compile against the exact installed candidate
  repository. Android JUnit instrumentation methods must return `Unit`
  explicitly when an expression body could infer another return type. Do not
  cache AVD state or put signing material in ordinary CI.
- The protected `v1.1.0` publication uses only
  `MAVEN_CENTRAL_USERNAME`, `MAVEN_CENTRAL_PASSWORD`,
  `SIGNING_IN_MEMORY_KEY`, and `SIGNING_IN_MEMORY_KEY_PASSWORD`. Persist the
  deterministic bundle, inventory, and `central-portal-state.json` on the draft
  GitHub Release before upload. A missing public POM is never an idempotency
  signal: resume by the recorded deployment UUID and state, and use the
  protected recovery dispatch after any uncertain initial upload.
- PGP signatures include their creation time, so a protected rerun must not
  rebuild or replace the preserved Central ZIP. Uncertain deployments resume
  by UUID without another upload. A confirmed `FAILED` deployment may be
  superseded only through `centralRecoveryMode=retry-failed`, which verifies
  the failed UUID and re-uploads the exact preserved ZIP under a fresh state
  record containing `retryOfDeploymentId`. Recovery also requires the original
  tag workflow `releaseRunId`; it downloads the Apple, Android, React Native,
  and Web platform artifacts, matches their subset of the five-platform
  candidate inventory,
  then completes npm, the native-bootstrap GitHub prerelease, and the public
  Apple and Android consumer gates. Central recovery never rebuilds or publishes
  Flutter.
- Create annotated release tags only from the `release-candidate-<commit>`
  inventory emitted by successful main CI. The beta.0 inventory intentionally
  omits Flutter and is not taggable. The selected beta.1 inventory binds Apple,
  Android, React Native, Web, and Flutter candidates. The tag workflow must
  retrieve that exact CI inventory, compare each rebuilt native and Flutter
  subset, and preserve its digest. Local builds are preflight evidence, not
  release identity.
- Keep mutating Android release-readiness tests in independent temporary
  fixtures. They run in parallel, so fixture names require an atomic uniqueness
  component in addition to wall-clock time.
- Keep Android JNI as an ownership adapter only. Pass primitive typed fields
  and raw byte arrays or direct buffers; copy Rust-owned packets and errors
  before exactly one matching free. Test counters belong to debug builds only.
- Keep Android Bluetooth framework objects and mutable callback state on the
  `bota-bluetooth` HandlerThread. Serialize GATT work per peripheral, preserve
  generation checks, and let disconnect cancel queued work. Advertised names
  are display metadata, never reconnect identity.
- Bluetooth permission behavior must remain device-tested on API 26 and API 35:
  location through API 30, then `BLUETOOTH_SCAN` plus `BLUETOOTH_CONNECT` on
  API 31+. The SDK reports missing permissions but never prompts.
- Android workflow calls pass through one closeable `CoreEngineRuntime` and one
  dedicated coroutine dispatcher. Every JNI call stays on that dispatcher;
  Rust owns concurrent-command rejection, and host callbacks preserve the
  original operation, request ID, and both cancellation-ID halves.
- Android `BotaDeviceClient.configure()` is idempotent until `destroy()` and
  retains only the application context. Check Bluetooth authorization before
  starting Rust, learn identity from GATT for a user-selected peripheral,
  preserve exact serial verification when one is supplied, forward reconnect
  hints without name-based selection, decode status through the
  shared mapper, and finish every connection/status observer on destroy.
- Android scan flows acquire workflow ownership only when collected; each
  collection owns a fresh cancellation ID. Bind active work and status cleanup
  to the runtime generation that created it so late callbacks cannot restore
  state after destroy/reconfigure, and disable status notifications only after
  the last collector for that runtime and peripheral leaves.
- Android runtime construction and destroy must attempt every owned close
  action even when one close fails. Preserve the first cleanup failure and add
  later failures as suppressed exceptions.
- Encrypted Upload v2 cancellation remains ordinary until the native host
  atomically begins the canonical CONFIRM write. Only after that real boundary
  do Apple and Android wait for exact completion or code-19 uncertainty without
  invoking host rollback. When cancellation races the return from Apple engine
  startup, only exact Completed or code 19 preserves terminal material; an
  ordinary cancel failure after a pre-CONFIRM claim removes it as cancelled.
  Android records a successful driver write in host state before releasing the
  transfer owner. Confirmed-disconnect reset installs the host replacement
  barrier before it enters the DeviceRuntime mutex to validate the generation
  and remove the exact control/writer owners. It leaves that mutex before it
  waits for confirmation settlement, detaches and fails the exact old channels,
  and joins its opening/pump jobs before admitting a replacement. Android validates
  transfer phase at notification arrival, broadcasts bounded platform
  notifications to every active observer, and resets poisoned ownership on
  an exact peripheral/GATT-generation confirmed disconnect. Its atomic checkpoint
  catalog merges every valid earlier split checkpoint/index pair, including when
  a catalog or only its AtomicFile backup already exists.
- Keep Android `WorkflowFixtures` generated from all eight canonical workflow
  suites. `preDebugAndroidTestBuild` must reject stale protocol or workflow
  resources before packaged instrumentation runs.
- Keep Android host effects exhaustive. Each effect routes to one typed native
  port, only declared callback kinds may return, and every callback preserves
  the effect's operation, request ID, and cancellation identity. Bound host
  bytes before dispatch and map platform failures to the effect category.
- Keep Android checkpoints, reconnect identity, and factory-reset receipts in
  non-secret AtomicFile journals. Reset deletion must match the exact command;
  bind saved results to the registered binding generation.
- Android provisioning and reset callbacks use random opaque material IDs and
  share one facade operation coordinator with connection and direct-write
  workflows. Registration failure, cancellation, detach, and destroy must
  release every registration and owner; cleanup failure must not hide the
  original operation failure. Deprovision is a separate remove-only workflow;
  it must never send opcode `0x05` without first writing the application grant.
- Store secrets only as AES-GCM ciphertext authenticated by the opaque key;
  Android Keystore owns the non-exportable key. Rust must never receive a path,
  URI, URL, header, token, grant, or Keystore material.
- File and network resources are host registrations consumed by opaque IDs.
  Force recording writes before durable progress, bound firmware reads, close
  every response/descriptor path, and cancel only SDK-owned OkHttp calls.
- Recording transfer owns sequence/checkpoint decisions; native hosts own the
  durable sink and validate the final checksum before device deletion.
  Encrypted batch transfer writes the 32-byte ephemeral public key, 4-byte
  salt, and two-byte plaintext-length-prefixed ciphertext chunks directly to
  that sink. Reject mixed plaintext/encrypted sessions and encrypted chunks
  received before their session header.
- Android recording, upload-ownership, OTA, and log APIs are cold `Flow`s.
  Keep recording and firmware bytes in native files, return only paths and
  typed progress/ownership/line values, and release the original cancellation
  ID, registration, and shared operation owner on every terminal path.
- Pair each Android OTA download registration with one firmware-blob
  registration over the same native path. The public `FirmwareImage` may carry
  an OkHttp `Request`; URLs and headers must never enter core packets.
- Direct-upload fallback requires a fresh inactive device status; busy,
  detached, and unreadable ownership never authorize Bluetooth fallback.
- Firmware retries reuse the host blob but restart BLE delivery at sequence and
  offset zero; current firmware does not support partial Bluetooth OTA resume.
- Device logs subscribe before start, have one workflow owner, and use the
  shared bounded decoder; disconnect cleanup must not attempt a BLE stop write.
- Keep the one-major `com.bota.sdk` adapter descriptor-compatible with pinned
  Android revision `0f06d2a22c55e4976778520cce42230d23ca4226`. Run the frozen
  `javap`, Kotlin API, source-consumer, and precompiled-binary gates after every
  compatibility edit. The checked-in consumer JAR must use the Kotlin metadata
  major/minor derived from the pinned legacy-consumer compiler so that the
  compatibility lane can compile it. Never publish or package a second legacy
  coordinate.
- Public Android signatures expose `Flow` and OkHttp `Request`, so coroutines
  and OkHttp remain Maven API dependencies. The clean consumer must compile
  without declaring either dependency itself.
- The compatibility context provider is non-exported and captures only the
  application context. It must never initiate Bluetooth, storage, or network
  work during process startup.
- Native facades use the manually owned opaque C ABI selected in ADR 0001;
  UniFFI `0.32.2` exists only in the non-published comparison spike.
- ABI v1 numeric meanings and ownership rules are frozen by
  `release/evidence/1.0.0-alpha.1-native-abi.md`; facade work may add Swift or
  Kotlin types but must not redesign the C boundary.
- Apple workflow calls pass through one `CoreEngineActor`; `run` establishes the
  ABI workflow owner and drains initially queued effects through host
  registration before returning its stream. Host callbacks preserve the effect
  operation, request ID, and cancellation identity exactly.
- Apple concurrency tests must await explicit callback handshakes; stream
  completion does not order background host-effect bookkeeping.
  Encrypted-v2 cancellation cleanup claimed before an actor hop must still run
  on the captured runtime after facade ownership ends; never discard it at an
  active-operation guard or apply it to a replacement runtime.
- `BotaDeviceClient.configure()` is idempotent until `destroy()`. Public device
  observation must finish on destroy, and status bytes must use the shared ABI
  decoder rather than a Swift parser.
- Keep manual connect and reconnect policy in the Rust workflows. A
  user-selected peripheral learns its identity from the fresh GATT serial read;
  an explicitly supplied serial and every reconnect remain exact-match checks.
  The Apple facade never chooses a peripheral by name.
- Apple provisioning, reset, and Encrypted Upload v2 callbacks are registered
  by opaque material ID; do not place callback results in checkpoints, logs, or
  public notifications. V2 terminal cleanup removes the callback before any
  best-effort backend cancellation can fail.
- Persist the reset command ID and binding generation with the exact device
  result. Resume only the receipt workflow and reject a stale generation before
  starting Rust. Remove-only deprovision must never call factory reset.
- Direct Apple BLE reads/writes and reducer workflows share one facade operation
  coordinator. Per-peripheral gate waiters support grant before continuation
  registration, and CoreBluetooth cancellation removes queued callbacks before
  changing request state; both terminate exactly once without releasing another
  task's gate ownership or swallowing a notification. Failed native cancellation retains category ownership until
  the original operation ends or shared-client destruction proves cleanup. A
  cancelled read characteristic stays quarantined while notifications remain
  active; notifications continue to their subscriber, and only an unambiguous
  stale response or disconnect clears the read boundary. Track native stream
  startup before coordinator acquisition, then cancel and await that exact task before the
  post-start stop can prove cleanup. A failed startup with no stream is terminal,
  but a returned stream requires successful stop or final client destruction. Stream collector completion is not
  native-terminal proof when the corresponding stop throws. During detach,
  reject registered application callbacks and await their exact owning one-shot
  before native cancellation; operations whose provider has not registered must
  still receive native cancellation first so they can unwind.
- Apple recording, upload-ownership, OTA, and device-log APIs expose typed
  streams and native file URLs plus bounded transfer-completion metadata only.
  Keep upload destinations opaque, let only the reducer authorize BLE fallback,
  retain batch recordings until the application upload succeeds, and unregister
  OTA host resources on every terminal path.
- Add new ABI effects to the exhaustive `CoreEffect` and `HostEffectExecutor`
  switches. Never route a new kind through a default branch.
- Keep CoreBluetooth objects inside `CoreBluetoothDriver`'s dedicated serial
  queue. The actor host may exchange only value records and must serialize BLE
  work per peripheral while allowing disconnect to fail blocked work.
- Keep Apple URLs, headers, file paths, Keychain values, and material callbacks
  behind native opaque-ID registries. Core checkpoints may contain workflow
  state only; recording integrity uses the protocol's CRC32.
- Keep Apple physical tests opt-in and serial verified. The default path must
  skip before configuring `BotaDeviceClient`; feature-changing operations need
  their individual gates, and authenticated reset additionally needs
  `BOTA_ALLOW_FACTORY_RESET=1` plus a command-bound grant.
- Keep Apple `ProtocolFixtures` and `WorkflowFixtures` and Android
  `ProtocolFixtures` generated. Run `npm run sync:apple-fixtures` and
  `npm run sync:android-fixtures` instead of editing resources by hand.
- Never infer identity from an advertised BLE name alone.
- Do not treat deprovision or unbind as factory reset.
- Never commit credentials, tokens, private keys, certificate bodies, or signing
  material.

## Development

- Use npm with Node.js 22: `npm ci`, `npm run check`, `npm run test:tooling`.
- Use Cargo with the toolchain pinned in `rust-toolchain.toml`.

```bash
npm ci
npm run check
npm run test:release
npm run web:verify
npm run baseline:react-native:api -- --sdk-path ../react-native-sdk
npm run sync:android-fixtures
npm run sync:apple-fixtures
npm run test:workflows -- --sdk-path ../react-native-sdk
(cd frameworks/react-native && npm ci && npm run verify)
(cd frameworks/react-native && npm run test:apple:lifecycle)
(cd frameworks/react-native && bundle _2.6.9_ install)
(cd frameworks/react-native && bundle _2.6.9_ exec npm run test:apple:integration)
# Run only after the matching public tag and Apple archive exist:
(cd frameworks/react-native && bundle _2.6.9_ exec npm run test:apple:remote-resolution)
tools/flutter/run-flutter.sh test frameworks/flutter/bota_app_sdk/test
tools/flutter/test-android-adapter.sh
tools/flutter/test-consumers.sh
npm run flutter:verify
tools/flutter/package-release.sh --check
JAVA_HOME=/path/to/jdk-17 ANDROID_HOME="$HOME/Library/Android/sdk" \
  npm run test:android:foundation
tools/android/test-package.sh --api 35 \
  --instrumentation-class dev.bota.sdk.internal.jni.NativeCoreBridgeTest
tools/android/inspect-aar.sh platforms/android/sdk/build/outputs/aar/sdk-release.aar
tools/android/test-publication-graphs.sh
tools/android/package-release.sh --check
tools/android/verify-publication.sh target/android-release
tools/android/install-release-repository.sh target/android-release target/android-m2
tools/android/test-emulator-lane.sh --api 26
tools/android/test-emulator-lane.sh --api 35
cargo xtask protocol generate --check
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace
tools/ffi-smoke/run-native-c-smoke.sh
tools/ffi-smoke/run-native-swift-smoke.sh
tools/apple/test-package.sh
tools/apple/test-consumer.sh
tools/apple/package-release.sh
tools/apple/test-pod-archive.sh
```

Use `docs/testing/apple-physical-device.md` only for supervised lab runs. Do not
set physical-test variables in CI or claim physical verification from skipped
tests.

Some commands become available in later milestones. Run all commands applicable
to the files currently present.

## Commit Attribution

AI commits MUST include:

```text
Co-Authored-By: OpenAI Codex <noreply@openai.com>
```

## Releases

- Stable `1.0.0` is the first public Apple package release. It does not claim
  React Native, Android, Flutter, Web, or Windows facade availability. Tags use
  `vVERSION`.
- The private React Native foundation is not a release artifact and must not be
  added to a release manifest or published to npm before Milestone 4 exits.
- Read `docs/releasing.md` before creating or pushing a release tag.
- Prepared `1.2.0-beta.0` metadata and evidence do not claim publication. That
  identity is occupied by immutable non-Flutter source and must not be reused.
  Immutable `v1.2.0-beta.1` and `v1.2.0-beta.2` were tagged but their release
  workflows failed; never move or reuse them. Beta.2 stopped before publication
  on a candidate-inventory projection that dropped `schemaVersion`.
  `v1.2.0-beta.3` is also immutable: Central published, but npm and Apple did
  not after the HTML-index timeout and a signed-bundle mismatch on retry.
  `v1.2.0-beta.4` is immutable and unpublished: the tagged Android unit suite
  failed twice before the protected publish job.
  `v1.2.0-beta.5` is immutable and unpublished: the tagged Android unit suite
  stalled and the run was cancelled before publication.
  `v1.2.0-beta.6` is immutable and unpublished: tagged Android unit tests
  failed before the protected publish job.
  `v1.2.0-beta.7` is immutable and partially published: Apple SwiftPM, Android
  Maven, React Native npm, and Web npm are public, but the first CocoaPod was
  rejected and Flutter publication was held. The beta.7 podspec used
  `prepare_command`, which Trunk rejects for a new pod. `v1.2.0-beta.8` is
  immutable and partially published: its Apple SwiftPM, CocoaPods, Android,
  React Native, and Web artifacts are public, but the pod workflow failed after
  Trunk registered the pod and Flutter was held. `v1.2.0-beta.9` is also
  immutable and partially published: its native and npm artifacts are public,
  but Flutter was skipped after all public consumers passed because the skipped
  recovery job propagated through the release graph. `v1.2.0-beta.10` is also
  immutable and partially published: native and npm artifacts are public, but
  Flutter failed because its consumer gate did not locate the installed
  CocoaPods 1.16.2 executable. `v1.2.0-beta.11` is also immutable and
  partially published: its native, npm, and CocoaPods packages are public,
  but the Flutter job selected a different Ruby/CocoaPods installation and
  failed its exact-version gate. `1.2.0-beta.12` is the
  selected synchronized candidate. Its script-free CocoaPods archive contains
  the Swift facade and XCFramework, and its podspec pins that archive's SHA-256.
  Its publication
  requires green automated gates and protected approval. It and later betas
  use the protected release workflows and verify occupied versions instead of
  attempting to replace them.
  Beta.3 Central is `PUBLISHED` with all 30 file hashes verified, but its tagged
  workflow stopped before npm and Apple publication on a missing HTML directory
  index. Do not mistake this partial Maven publication for a complete release.
- The public Apple package is the root `Package.swift`; keep the nested
  `platforms/apple/Package.swift` for local development against the generated
  XCFramework.
- New release evidence uses manifest version 2 with `sdkFamily` set to
  `bota-app-sdk`; each artifact's `platform` and `packageIdentifier` must match
  the public matrix in `README.md`.
- Customer-facing packages use the public names in `README.md`.
  `bota-device-sdk-core`, `bota-device-sdk-ffi`, `BotaDeviceSDKC`, and
  `bota_device_sdk_v1_*` remain internal implementation names; the Rust crates
  are not published to crates.io by this workflow.
- `release-approval` is the single human approval environment for a tagged
  synchronized release (or a separately dispatched recovery). The `release`
  environment retains publishing secrets, tag/main restrictions, and registry
  OIDC identity without another reviewer gate. See `docs/releasing.md` for the
  ordered settings migration; do not remove the existing review rule before
  the replacement gate is configured and merged. CI never manufactures
  physical-device evidence.
- Future tagged releases promote all five payloads from the exact successful
  main CI run named by `Candidate-Run-ID`, together with the existing
  `Candidate-Inventory-SHA256`. `tools/release/promote-ci.mjs` validates the
  CI/License identities, unexpired artifact IDs/digests, and every inventory file.
  Never use a different revision, silently rebuild, or choose the latest run.
  Preserve the original CI artifacts through completion. Signing uses
  `tools/android/sign-preserved.mjs`, not a native rebuild; the ephemeral-key
  production signer/normalizer test runs in CI's Android lane.
- Flutter pub.dev publication is a job in `release.yml` after the public native
  consumers. Every retry runs `tools/flutter/prepare-publication.mjs`; only a
  registry 404 permits upload, and an occupied version must match exactly.
  Keep the official pinned Dart OIDC setup action, tag-push event, `release`
  environment and checksum-pinned Flutter wrapper. Extract the preserved archive
  outside the Git checkout and enforce its dependency lock. Final public archive
  verification still gates completion. Historical tags retain their separate
  publisher; a newer main workflow does not repair beta.4 automatically.
- Never push a release tag until `cargo xtask release verify-tag vVERSION`,
  package verification, and all quality gates pass.

## Change Discipline

- Write a failing test before production behavior.
- Keep protocol facts in `protocol/manifest/`; generated constants are not
  hand-edited.
- Every behavior change updates fixtures, compatibility data, architecture or
  feature documentation, and the relevant public docs in the same change.
- Keep commits focused by protocol family or workflow.
- Do not switch Demo or Bota One to this repository before the plan's app
  acceptance milestone.


## October 19 Find authorization revision

The local `find-authorization-isolation` candidate follows BRD51-22 / SD51-22
and `internal-docs/device/Find-Authorization-Revision-2.md`. Keep normal
bind/confirm and recording/Reset/upload authorization independent. Revision-2
Find uses a dedicated challenge/slot, original monotonic expiry, signed current
binding confirmation plus device ACK, and versioned battery reasons. Legacy
bytes/result codes are not silently reinterpreted. Migration 116 precedes backend
writers; the actual SDK runtime must be regenerated from Rust on the required
Linux toolchain before consuming it. Both apps remain on the published package
until a qualified release is adopted. Source checks, deployment, board integration,
cloud controller/ACK and physical acceptance are separate; the shared completion
checklist is `bota/docs/reviews/find-device-command.md`.


October 19 Find/main integration preserves canonical model/SN-suffix reconnect
migration and the complete protocol reference. The combined generated runtime
comes from Linux CI 39260313375; 239 Rust core, 69 binding and 570 RN checks pass,
with 146-RPC native/JS parity. Release and physical Find remain unqualified.
See docs/parity/ble-find-device.md and the shared Bota completion checklist.


October22 token delivery cutover removes plaintext issuers/installers and firmware
opt-outs for every device. Only credential_envelope is delivered; decrypted
device_token storage/HTTPS auth is unchanged. Retired UUID/ABI slots reject old
callers. See ../internal-docs/device/Device-Token-Envelope.md for the contract,
verification and separate release/physical gates.


Encrypted refresh recovery now retains one ciphertext successor for 15 minutes
on the exact same-device refresh route; the predecessor never regains ordinary
access. Migration125 precedes backend rollout; firmware HTTP retry/durable
replacement and local encrypted storage remain separate. See
[the recovery contract and verification](../internal-docs/device/Device-Token-Envelope.md).


Customer-hooks-v2 package order, header bounds and transfer-only ACK validation
belong in `core/device-sdk-core/src/model/byo_customer.rs`; native ABI and generated
JS consume that implementation. Preserve the fixed backend/C/Rust package vector,
BLE v3 original-ciphertext reads and receipt-only cleanup. See
[the owning review](docs/parity/byo-storage.md#customer-hooks-v2-source-implementation).


## October 28 dependency maintenance

Cargo dependency updates require exact Linux regeneration of the ordinary-JS
React Native core. Adopt unmodified `core.expected.ts` from exact-source Linux CI
only after every generator input and the artifact SHA-256 match; never edit the
provenance header alone. New hosted/native checks remain required.

The internal JavaScript runtime fixture now pins eventemitter3 5.0.4. Its package
contract must match that exact dependency while continuing to reject native imports and autolinking.

The generated React Native core provenance includes the root package-lock.json.
Even a tooling-only fast-uri lock update requires exact Linux regeneration and the
existing runtime/native/Hermes checks; never edit only the embedded source hash.

The exact October 28 fast-uri qualification reuses unmodified expected output
from CI40787109785, diagnostic artifact12860435548. Its complete source hash is
`d7154c1cfc78717155dbc2d16214f471a4700bc1f64d98123b4ae7d6b5f8fc0d`;
the expected file digest is `0ee6b59f09aa9faeb7985e17cd89a4154e23ecb61a96ef84c4192a8015401a8d`.
Only the provenance header changes; executable payload bytes match main.
