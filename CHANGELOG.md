# Changelog

## Unreleased

- Rust integrations can start a confirmed factory reset and recover its receipt
  through the same interface for Online and opt-in Local devices. Recovery
  cannot resubmit a reset. Local support requires a qualified board profile and
  remains disabled in published packages.
- Android, Apple, Web and React Native recording managers can authorize
  protected catalogs before data access. A separate recovery operation
  confirms published audio or relays sealed markers without uploading audio.
  These extensions require compatible firmware and a scoped backend provider.

- React Native OTA confirmation now filters unrelated BLE advertisements,
  interrupts a pending connection at its attempt deadline and verifies iOS
  cancellation receipts before reusing the radio. Optional diagnostics
  correlate candidates without exporting device identifiers.

- Swift and Kotlin now verify the protected BLE link on each connection,
  reconnect and firmware update recovery. Flutter uses the same native checks.
  Devices must support [LINK_SECURITY](FIRMWARE_PROTOCOL.md#ble-link-security).
  Signed writes, including project country delivery, ignore premature replies
  and require a matching device success from COMMIT submission onward.

- Swift and Kotlin apps can pass a function to `requestStartRecording` and
  `requestStopRecording` instead of a ready grant. The SDK reads the nonce,
  asks the function for the grant and sends the command while it keeps the
  device reserved, so no other operation can use up the nonce. The request ends
  after 15 seconds, on cancellation and on a disconnect. The calls with a ready
  grant stay.

- Android, iOS and Flutter source builds support local Wi-Fi transfer for
  marked recordings with BLE control and paired completion receipts.
  Qualified ordinary recordings can opt into [offline handover](docs/parity/local-wifi.md),
  reconnect to the cloud after a restart and confirm the original recording
  over trusted BLE. Keep handover disabled until the firmware and service qualify.

- The Kotlin, Swift and Flutter previews add saved Wi-Fi listing and removal,
  recording activity with pause and resume, authorized Bluetooth firmware
  updates and local Wi-Fi transfer with BLE control. Flutter also exposes
  fresh pairing state, nonce access, diagnostic events and encrypted v2 sync.
  See the [mobile checklist](docs/parity/mobile-scenarios.md) for platform,
  transport and firmware requirements.

- React Native, Android, Apple and Flutter now offer [Wi-Fi setup sessions](docs/secure-wifi.md).
  Pass a verified binding and authenticated backend callback once. The SDK
  synchronizes signed project country on binding, reconnect and scan, then
  requires matching device success before each new or saved network join.
  Native and Flutter builds require the matching core and compatible firmware.

- On the React Native JavaScript runtime, client presence reports a session ID
  the API accepts. Before, the API rejected the ID, and a device could show
  Offline while the app relayed its heartbeats.

- The license notices in the React Native package name the exact versions of
  the Rust crates and build tools that it ships.

## 2.0.0-beta.28 (candidate)

- React Native apps can start one foreground Bluetooth connection from a
  previously verified binding while checking the account and workspace.
  The connection stays private until the app confirms the same binding and
  the SDK completes its usual security checks.

- React Native on Android avoids requesting MTU before reading the serial
  number when automatic reconnect finds the bound device already connected
  by the system. The SDK still checks the current link capacity.

- On Android and iOS, the React Native SDK starts cancelling a stalled serial
  number read after three seconds during reconnect. After a failed attempt to
  reuse a Bluetooth connection, automatic reconnect scans for the device
  before trying that connection again.

- Fix first pairing and pairing after factory reset on devices that reject the
  reserved API endpoint write. Send only encrypted credential fragments and
  keep each GATT value within 180 bytes, including on large-MTU links.
- Negotiate BLE firmware upload windows with compatible devices and retry missing packets from the current window. Devices that return a legacy READY keep the existing eight-packet acknowledgement cadence.

## 2.0.0-beta.27 (candidate)

- On compatible devices, React Native can take over a SoftAP download over HTTPS and defer delivery until internet access returns. Preserve verified progress when switching from Wi-Fi to BLE and check receipts for marked recordings.
- Allow recording and Find controls during eligible completed-file transfers. Match a bound device by MAC before reconnecting and use the BLE host clock for upload receipt deadlines.
- Manage saved Wi-Fi networks and distinguish password rejection from other connection errors. Surface device-busy refusals during deprovisioning and factory reset.
- Reduce React Native BLE processing time by passing encrypted DATA frames directly to the shared receiver. Keep window verification and durable checkpoints before ACK.
- Support explicit BLE window limits for new transfers, verified duplicate ACK recovery and optional renewable Dashboard staging on qualified hosts.
- Add optional Highlight support to React Native local Wi-Fi transfers on compatible firmware. Verify BLE marker documents before opening the hotspot and retain evidence until the paired receipts and matching device completion are confirmed. Ordinary transfers keep their existing order.
- Add optional React Native firmware log ZIP export with a 4 MiB limit,
  bounded writes, retry and resume, cancellation and disk verification.

## 2.0.0-beta.26 (candidate)

- In React Native, recover retired Android links, shorten discovery for a unique foreground reconnect candidate and retain identity checks. Distinguish a missing Stop receipt, bound slow catalog reads, and preserve resumable transfers. Includes device-reported low battery and storage-full recording errors.

## 2.0.0-beta.25 (candidate)

- Prepare a synchronized release from the reviewed SDK main for iOS and Android Demo native adoption. Includes the already merged saved-Wi-Fi, recording controls and encrypted upload changes. Publication and device qualification are not implied.

## 2.0.0-beta.24 (candidate)

- Prepare the current main SDK for Demo Android development delivery, including mandatory BLE security admission in the generated React Native host.
- Android requests system Bond when needed; Android and iOS both verify the current connection through the protected LINK_SECURITY characteristic before business access. Scan remains available and security failures never downgrade to plaintext.
- Regenerate synchronized version identities, portable Rust-generated JavaScript, native archive checksums and the Flutter inventory. Public publication, Demo native delivery and firmware/device acceptance are separate gates.

## 2.0.0-beta.23 (unreleased)

- Prepare the synchronized SDK release containing connected Pin/Note model normalization and discovered WiFi service capabilities for Android/iOS React Native consumers.
- Retain the merged customer-hooks-v2 BYO upload implementation from main, with regenerated shared JavaScript and native archive checksums for the combined source.
- Preserve existing provisioning, serial verification and connection ownership contracts. Public package and physical acceptance remain pending.

User-facing changes to the Bota App SDK. Entries under **Unreleased** describe
source changes that are not in the published packages. Published versions and
tags are immutable; package publication and application/device acceptance are
tracked separately.

## Unreleased

- Deprovision and authenticated factory reset expose Goer firmware result `0x05` as
  `device_busy`. Factory reset retains the original status and operation on
  rejection and accepts a deletion count only in an exact three-byte success.

- The opt-in Rust [Local Mode adapter](docs/parity/local-mode.md#factory-identity-acceptance)
  verifies FactoryCert profile 2 for offline binding. Set the trusted signing
  purpose to `DEVICE_IDENTITY_SIGNING_OID`. Client-auth-only and mixed-use
  certificates fail before the physical confirmation prompt.

- The generated React Native runtime adds purpose-specific Online factory
  signatures and a separate receipt-checked certificate write. Both require
  a secure BLE port and the [new firmware profile](FIRMWARE_PROTOCOL.md#online-factory-proof-and-certificate-storage-unreleased).

- Decode [device status](FIRMWARE_PROTOCOL.md#device-status) byte 2 value
  `0x09` as OTA across the SDKs. Legacy firmware can still update without
  advertising this mode. Existing transfer and installation checks remain
  in effect. Rebuild the matching native platform SDKs for their bridges.

- The generated React Native runtime supports [manual BLE Pause and Resume](FIRMWARE_PROTOCOL.md#manual-ble-pause-and-resume).
  Recording activity exposes `pauseSupported`. Each operation uses the ordinary
  recording grant and confirms the same session after the device replies.

- The generated React Native Dashboard adapter prepares uploads by device recording, recovers lost responses and supports switching between BLE and local Wi-Fi with a signed replacement owner. Published recordings retain the original receipt for device confirmation. Deploy the matching Dashboard preparation endpoint first. Customer proxy routes remain unchanged.
- The legacy recording queue now distinguishes an interrupted device transfer from an ambiguous pending upload after restart.

- React Native encrypted uploads retry temporary failures when renewing the
  cloud upload URL. Retries keep the original session and stop on cancellation
  or expiry. An uncertain file upload still requires reconciliation.

- Keep Android local Wi-Fi joins active while the system network dialog pauses
  the Activity. React Native hosts can track the join interval and still stop
  explicitly. Cancellation keeps BLE control notifications until the device
  acknowledges shutdown or cleanup times out. Rebuild the Android app to adopt.

- Decode the device-reported Wi-Fi no-Internet flag for connected networks
  in the Android, Apple, React Native and Web SDKs. Older firmware and
  unverified Internet reachability keep existing Wi-Fi connection behavior.

- Recognize paused recordings across SDK bindings. React Native apps using
  the generated JavaScript runtime can read or observe the active session
  and its captured media duration. Legacy snapshots retain an unknown
  duration. See the [recording activity contract](FIRMWARE_PROTOCOL.md#recording-activity-and-pause-unreleased).

- Ordinary encrypted uploads can relay customer P-256, P-384 and RSA-2048
  recording-key envelopes when firmware advertises the profiles and both
  document limits fit. BLE and local Wi-Fi use the selected manifest size.
  Existing X25519 and marked recording formats keep their original sizes.

- React Native hosts can keep a bound BLE connection and request same-device
  recovery during ordinary background and lock-screen use. The SDK verifies
  the serial, retries transient link and status setup failures, and cancels
  pending recovery when the user disconnects or unbinds.

- Unify encrypted uploads on the ordinary managed-upload protocol with generic
  target authorization and completion receipts. Add optional capability discovery
  while preserving legacy ordinary firmware fallback. Remove the unpublished
  BYO factories and independent upload workflows; storage selection and customer
  protocol adaptation belong to the backend. Publication and customer/device
  qualification remain separate.

- Use the native recording owner in the internal React Native App. Remove the
  unpublished room/session JS entries, their generated-core RPC handlers and
  old LiveKit consumer dependencies. Retain caption/target/stop/close controls,
  native capture/archive ownership and default-off server admission. Builds and
  security scans remain separate from real provider/device qualification.

- Add an internal Flutter conversation companion using native-prepared grants
  and Apple/Android LiveKit factories, with paired captions and independent
  input/listening. Engine replacement joins cleanup and rejects late permission
  replies. Credentials and audio stay outside Dart; real RTC, original archival,
  physical qualification and public release remain separate.

- Add an optional Android conversation companion with native Rust/JNI session
  ownership, a bounded loopback HTTP host, A/B roles, paired captions and
  independent input/listening. Its internal debug APK keeps consent and cleanup
  in the App. Production host adoption, physical audio and redistribution
  qualification remain separate.

- Add a native Apple conversation companion source with A/B roles, paired
  captions, independent microphone/listening, explicit permission, source
  finish and joined cleanup. Its loopback host keeps project/provider keys
  outside the App. Xcode builds iOS/macOS consumer Apps; physical/provider
  acceptance, original-audio archival and public distribution remain pending.

- Add a Flutter speech control source preview backed by per-engine native
  sessions, with typed captions/state, independent capture/listening, language
  changes, source finish and recovery. Bounded delivery and engine teardown
  retain native cleanup; audio and credentials stay outside Pigeon/Dart.
  Repeated public-client construction shares the engine-isolate owner and
  cannot replace active callbacks or reopen a destroyed client.
  Actual package/App/media qualification and publication remain pending.

- Add an optional Apple LiveKit microphone media package with independent input
  and listening, bounded native playback, source-finish holds and joined cleanup.
  Host checks run the shipping Rust/Swift policy with the actual adapter and
  controlled RTC/device ports. Packaging, external input and physical audio
  acceptance remain separate from this unpublished source preview.

- Add an optional Android LiveKit microphone media module with independently
  controlled capture/listening, authorized PCM playback, bounded buffering,
  source-finish publication holds and joined resource cleanup. The module is a
  source candidate; external host capture, App/device acceptance and publication
  remain pending.

- Add Apple and Android speech control facades backed by the shared Rust C ABI/JNI policy,
  with independent input/listening, language changes, caption recovery, source
  finish and bounded cancellation/cleanup. This source preview requires a
  qualified native media adapter; full RTC, App and Flutter media adoption remain
  pending. See the [Apple](docs/parity/apple-speech-session.md) and
  [Android](docs/parity/android-speech-session.md) integration contracts.

- Add optional authorized external audio input to Web speech
  adapters, with `setInput` / `finishInput` aliases. Web preserves host mute through
  an owned Web Audio branch; native hosts supply an independent media bridge and
  may coordinate audio ownership through a lease. Host integration, real RTC and
  physical audio coexistence remain unqualified.
- Confirm verified firmware by reading the target version on the original device
  within five minutes. Resume confirmation without resending the image and
  establish link security again before protected reads after reconnect.
- Report bounded firmware checkpoint, file integrity, VERIFY frame, scan and
  link-security diagnostics before host errors are converted.
- Document the new firmware-only ordinary encrypted WS contract, including
  ciphertext replay, byte-zero full HTTP fallback and signed receipt cleanup.
  This reference update adds no SDK runtime API or released package capability.
  See [firmware integration](FIRMWARE_PROTOCOL.md#ordinary-direct-ws-encryption).

- Restore WiFi connection notifications in the generated React Native runtime.
  Authenticated configuration receipts no longer terminate the independent WiFi
  status subscription because of a missing codec dispatch entry. See the
  [integration checks and rollout boundary](docs/parity/wifi-status-notifications.md).

- Retry failed pre-upload React Native transfers with their original scoped cloud
  identity and sink, and expose fixed BLE integrity failure reasons without raw
  native details. HTTP completion and receipt-confirmed cleanup are unchanged.


- Add readable, server-signed country configuration through B07A000C in the
  generated-JS React Native runtime, with minimum-MTU framing and signed-receipt
  recovery. Preserve two-stage binding and BOTATOK1. Requires matching API/App
  adoption and external BES firmware qualification; see
  [review and release boundaries](docs/parity/regulatory-country.md).

- Add explicit personal WiFi v2/v3 capability selection and v3 credential-binding
  proof independent of token delivery format. React Native exposes
  `wifi.readProvisioningVersion` / `DeviceManager.readWiFiProvisioningVersion`
  and rejects mismatched grant versions before writes. Requires coordinated API,
  SDK/App and firmware adoption; publication and physical acceptance are pending.

- Add a Watch HTTP command source product and primary Double Tap helper to the
  root Swift package and release generator, separate from the native core.
  Developers supply their own application UI, authorization headers and business
  lifecycle. Known-command detail lookup is optional for existing backends;
  list recovery remains bounded and read-only. Published package, watchOS build
  and physical Watch acceptance remain pending.

- Prepare CocoaPods distribution through `Specs/` in this same SDK repository,
  retaining package names, exact versions and checksummed release archives.
  Bootstrap/main qualification and signed Slack publication activation are
  pending. See the [Bota source setup](docs/migrations/cocoapods-owned-specs.md).

- Normalize connected Pin/Note model aliases and restore React Native WiFi
  capability from the discovered GATT service on every connection and reconnect.
  Unknown identities never become Pin. The BLE PLX host uses the same inspection
  on Android and iOS; see [qualification](docs/parity/connected-model-wifi.md).

- Retire plaintext token provisioning in shared Rust, React Native and Web.
  Require the existing encrypted envelope before credential writes; mixed or
  plaintext material is rejected without fallback. Historical installed valid
  tokens remain valid. This supersedes the earlier plaintext compatibility fix.

## 2.0.0-beta.22 (candidate)

- Include reviewed PR #51: accept exactly one plaintext or encrypted provisioning credential, preserving the backend-selected representation.
- Reject malformed or mixed material before BLE writes; encrypted failures never retry through the plaintext path.
- Keep package identities and existing confirmation flow. Canonical artifacts, protected publication and physical acceptance remain separate gates.


- Add opaque encrypted device-token provisioning through `credentialEnvelope` and
  React Native `devices.provisionEnvelope`, using the existing confirmation flow.
  Secure firmware requires the new credential service. See
  `docs/parity/device-token-envelope.md` for contract and qualification limits.

- Include peripherals already connected to the system in generated React Native
  BLE discovery when the installed BLE PLX manager supports retrieval. A local
  connection and full GATT serial verification remain required. This fixes the
  advertising-only discovery gap; published-package and iPhone recovery checks
  remain separate. See `docs/parity/apple-connection-ownership.md`.

- Expand the firmware protocol reference with the current GATT map, provisioning
  and settings, status, legacy/v2 transfer, BYO customer-envelope flow, dedicated
  reset authorization, diagnostics and BLE OTA. Retain marker/find contracts and
  distinguish source support from package and physical-device qualification.
  This documentation update changes no SDK runtime or wire format.

- Support reconnect discovery across canonical model-only and SN-suffixed BLE
  names, including migration from stored display overrides. Firmware names use
  `<model> <last four SN characters>`; exact full-SN GATT verification remains
  required. See `docs/parity/ble-advertising-name.md` for qualification status.

- Add direct BLE find/stop to the generated-JS runtime and compatibility device
  manager, using Rust-owned action/grant/status codecs and exact request receipts.
  Requires the dedicated service and qualified light/haptic firmware; native-only
  adapters and published beta.18 remain unavailable. See `docs/parity/ble-find-device.md`.

- Batch contiguous buffered legacy recording DATA into bounded durable writes,
  retaining receive limits, exact sequence validation, checkpoints and final
  integrity/confirmation gates. This avoids the receive backlog failure observed
  with small per-packet Android file writes in the generated RN runtime.
- Join submitted file I/O before terminal discard and release the operation only
  after successful cleanup. Preserve genuine cleanup failures and external file
  ownership guards.
- Join BLE scan startup before stopping its subscription, and accept only matching
  queued scan/timer callbacks while the Rust reconnect workflow awaits scan stop.
  Fresh serial verification remains required. These corrections use existing
  version 1 OS ports; publication and physical acceptance are pending.

## 2.0.0-beta.21 (candidate)

- Include opaque encrypted device-token provisioning from the latest main source.
- Include system-connected BLE discovery in the generated React Native runtime.
- Synchronize the five SDK packages. Publication and device acceptance are pending.

## 2.0.0-beta.20 (candidate)

- Preserve confirmed encrypted-v2 upload completion across runtime retirement,
  serialize pending-catalog admission and reserve one scoped sync owner.
- Negotiate Find authorization revision 2 and isolate its grant/status identity.
  Find still requires qualified device firmware; physical Find is not accepted.
- Decode structured BLE device models and reconnect across model/serial-suffix
  advertising names while retaining exact full-serial verification.
- Retain the five original package identities and React Native `/runtime` entry.
  Publication requires canonical generated artifacts, exact main CI and protected
  approval; application delivery and device acceptance remain separate.

## 2.0.0-beta.17

- Admit HTTPS managed encrypted-v2 proxies whose routes start at the origin root,
  as well as existing path-prefixed proxies. An explicit empty Rust API prefix
  selects root routes; omitting it preserves `/v1`. Scope, origin, authorization,
  exact route and receipt-gated cleanup checks remain enforced.
- Export portable sync status, upload recovery version and presence helpers from
  `/runtime` so generated-JS applications do not import native compatibility code.
- Recognize only the exact successful-clear legacy Android checkpoint catalog
  through a Rust-generated helper; pending, malformed and torn evidence stays
  protected during app migration. Match the BLE port's disconnect nullability
  to the actual pinned `react-native-ble-plx` type without app casts.

All five synchronized packages, exact main CI/License, protected publication,
public consumers and complete archive verification pass. See the
[publication review](release/evidence/2.0.0-beta.17-publication.md). App delivery,
OTA and physical acceptance remain separate.

## 2.0.0-beta.16

- Publish all five beta.16 packages under the existing public package identities.
  React Native uses `@bota.dev/react-native-app-sdk/runtime`; the companion is a
  private verification fixture. The independent namespace/publication plan is
  withdrawn. Exact main CI/License, protected release attempt 2, public
  JS/declaration/native consumers and complete Flutter verification pass; see the
  [publication review](release/evidence/2.0.0-beta.16-publication.md).
- Add a JavaScript runtime generated from the shared Rust core, with versioned
  installed OS ports and generic BLE integration. Device workflows, encrypted-v2
  receivers, managed/BYO uploads and queue policy execute in the OTA bundle.
- Preserve exact scope, cancellation settlement, durable completion and separate
  receipt-gated device cleanup. Firmware success requires verified serial and
  installed version after reboot; compatible JS upgrades do not require rebuilding
  the full Bota native SDK.
- Publication, consuming-app integration/OTA and physical acceptance remain
  separate gates. Existing native factory and frozen compatibility exports remain.

## 2.0.0-beta.15

- Bound Apple framed transfers by single-ATT capacity and preserve numeric device
  rejection details; acquire a system-connected peripheral through the local
  central callback before SDK use.
- Add `pauseAutoReconnect()` so hosts can stop retries and await submitted
  reconnects before changing their scoped workspace.
- Remove the unsupported EndUser field from managed Apple encrypted-v2 session
  creation while retaining it on recording creation and native scope checks.
- Include reviewed main recording-marker/protected-status and BYO live/batch
  storage integrations; firmware and customer rollout gates remain separate.
- All five packages and public consumer gates passed; see the
  [publication review](release/evidence/2.0.0-beta.15-publication.md).

- Firmware OTA treats loss of the transfer-status stream after successful image
  verification as reboot recovery. Reconnect retries short scans within the
  existing two-minute deadline and still requires the same serial and target
  firmware version before success. This source change requires a native app
  rebuild; it does not update installed applications.

- Android waits for local completion of Bluetooth writes without response before
  sending the next GATT operation, preventing overlapping OTA writes. Cancelling
  an issued write retires that connection before retry. Immediate Android write
  errors retain their original code. See the
  [source review](docs/parity/android-write-completion.md).

## 2.0.0-beta.14

- Retry the exact compatibility upload-verification-pending response within the
  existing operation and persist native completion intent across app restarts.
- Accept canonical safe decimal `file_size_bytes` strings from existing backend
  integrations while preserving numeric validation and optional missing values.
- Retain device audio until completion acknowledgement; publication, native app
  delivery and physical qualification remain separate gates.
- See the [source design review](docs/parity/upload-recovery.md#october-8-pending-completion-recovery-unpublished-source)
  and [publication review](release/evidence/2.0.0-beta.14-publication.md).

All five packages, public native consumers and complete Flutter archive
verification passed. New native app binaries and physical acceptance remain
separate.


## 2.0.0-beta.13 (candidate)

- Refresh React Native legacy upload destinations only when native files are ready.
  See the [upload recovery review](docs/parity/upload-recovery.md#october-7-deferred-destination-correction-unpublished-source).
- Update reviewed dependency security patches and parser/Rust tooling pins.

- Preserve Apple error codes, descriptions, operation, retry policy and optional
  protocol status when `BotaSDKError` bridges to `NSError`. See the
  [error bridge review](docs/parity/apple-error-bridge.md).
- Correct recording-control decoding so an activity snapshot's UUID bytes are
  not treated as a command result. Android waits for the requested activity or
  an explicit result. See the [recording-control review](docs/parity/recording-control-notifications.md).
- Require dedicated, generation-bound factory-reset authorization instead of
  accepting remove-only deprovision grants. Receipt recovery does not issue a
  new reset. This needs matching SDK, app, backend and firmware releases; see
  the [reset contract](docs/parity/factory-reset-authorization.md).

Publication remains pending; see the [beta.13 preflight](release/evidence/2.0.0-beta.13-preflight.md).

## 2.0.0-beta.12

- Repair Android encrypted-upload resume at a complete ciphertext checkpoint so
  the validated resume can proceed to manifest and EOF handling.
- Reset Android and Apple packet counters for each accepted resumed attempt,
  while retaining durable checkpoint identity and integrity checks.
- Close incomplete Android connections when connect or MTU negotiation fails,
  times out or is cancelled.

All five packages are published. The [publication and recovery review](release/evidence/2.0.0-beta.12-publication.md)
records the bounded Android recovery result and remaining physical acceptance
limits. These fixes do not establish resolution of every Android GATT 8/133 error.

## 2.0.0-beta.11

- Add the managed encrypted-v2 backend adapter for React Native iOS/Android.
  Applications provide authenticated proxy routes, fresh credentials, exact
  scope and lifecycle hooks; the native adapter handles upload-session recovery.

See the [integration guide](docs/parity/v2-managed-backend.md) and
[publication record](release/evidence/2.0.0-beta.11-publication.md).

## 2.0.0-beta.10

- Retire the exact Android connection when explicit disconnect times out or is
  cancelled without a native callback, while preserving loss notifications.

See the [publication and acceptance review](release/evidence/2.0.0-beta.10-publication.md).

## 2.0.0-beta.9

- Handle Android Bluetooth-adapter shutdown even when the system omits the GATT
  loss callback. Explicit reconnect remains required.

See the [publication and acceptance review](release/evidence/2.0.0-beta.9-preflight.md#publication).

## 2.0.0-beta.8

- Propagate confirmed Android GATT loss to native connection observers and
  React Native without requiring an active status subscription.

See the [release record](release/evidence/2.0.0-beta.8-preflight.md).

## Standalone React Native retirement - September 29, 2026

The standalone `@bota.dev/react-native-sdk` package is retired. New integrations
use `@bota.dev/react-native-app-sdk`; existing versions remain available. Follow
the [migration and retirement notice](docs/migrations/react-native-sdk-sunset.md)
and rebuild native applications.

## 2.0.0-beta.7

- Repair Flutter publication staging and complete the synchronized five-platform
  release. Runtime behavior is unchanged from beta.6; verified beta.6 mobile
  binaries do not need rebuilding solely for this publication fix.

See the [release record](release/evidence/2.0.0-beta.7-preflight.md).

## 2.0.0-beta.6

- Add standalone-compatible client presence, fresh scoped observations and
  shared native upload recovery to the React Native integration.
- Include native encrypted-v2, reconnect and recording-transfer work from the
  maintenance-parity migration.

Apple, Android and npm packages were published; Flutter publication did not
complete. Use beta.7 or later for the synchronized family. See the
[release record](release/evidence/2.0.0-beta.6-preflight.md).

## 2.0.0-beta.1

- Fix Flutter Android SDK discovery through the application's standard build
  configuration, removing beta.0's explicit SDK-path workaround.

All five renamed packages were published and verified. See the
[publication record](release/evidence/2.0.0-beta.1-publication.md).

## 2.0.0-beta.0

- Introduce the current App SDK package names across Apple, Android, React
  Native, Flutter and Web. Historical package names and versions remain intact.

See the [package-name migration guide](docs/migrations/app-sdk-package-names.md)
and [publication record](release/evidence/2.0.0-beta.0-publication.md).

## Earlier releases and incomplete attempts

The [release evidence directory](release/evidence/) retains the 1.x release
records and incomplete 2.x attempts, including beta.2 through beta.5. A tag or
partially published package is not evidence of a complete synchronized release.
Maintainer recovery procedures and publication details belong in
[the release guide](docs/releasing.md), not installation instructions.
