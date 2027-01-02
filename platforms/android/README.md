# Bota SDK for Android

Candidate beta.12 accepts manifest/EOF immediately after a validated RESUME at
the full ciphertext boundary. Fresh/partial transfer openings still require
data windows. Signed receipt and device CONFIRM remain mandatory before cleanup;
see the [regression and acceptance review](../../docs/parity/android-complete-resume-recovery.md).
Native application rebuild and physical interruption acceptance are separate gates.

Published beta.8 connection-loss propagation, beta.9 adapter-off cleanup and
beta.10 explicit-disconnect cleanup are recorded in the
[review](../../docs/parity/android-disconnection-events.md).
Confirmed GATT loss invalidates exact-generation facade state independently of
status reads. Adapter-off cleanup closes sessions when Android shuts down its
adapter without delivering a GATT callback. Current source also closes an
incomplete connect/MTU handshake on failure, timeout or cancellation, preserving
the original error and queued replacement connection. This handshake follow-up
is absent from published beta.10 and beta.11 (`344cd2e`).
These changes do not automatically reconnect or
authorize BLE upload fallback.

This directory contains the Android facade for the Bota App SDK family.
It produces `dev.bota:bota-app-sdk` from the synchronized version in the
repository root. The AAR packages the frozen Rust ABI and a thin internal JNI
ownership adapter. The public facade and one-major `com.bota.sdk` compatibility
contract now pass JVM descriptor, source-consumer, precompiled-binary, API 26,
and API 35 gates. Maven Central publication and supervised physical-device
acceptance remain release gates.

## Project country and secure Wi-Fi (unreleased source)

Follow the [mobile setup guide](../../docs/secure-wifi.md) for the end-to-end sequence.
[WiFiSetupExample.kt](sdk/src/test/kotlin/dev/bota/sdk/examples/WiFiSetupExample.kt)
shows how to create a session for the [device-binding backend](https://github.com/bota-dev/examples/tree/main/end-to-end/device-binding).

```kotlin
val setup = client.wifi.setupSession(device, deviceId, bindingGeneration, post, isCurrent)
setup.onReconnect() // For a new pairing, use setup.onBound(confirmationJson) instead.
val networks = setup.scan().networks
val result = setup.connect(ssid, password)
val status = setup.status()
```

Use the verified connection and the signed-in user's binding. The `post` callback
receives a relative path and JSON. Route it through your authenticated HTTPS
client. Return the response JSON, including access or binding errors. Throw on
transport failure. Disable retries, redirects, caching and payload logging.
Make `isCurrent` a thread-safe check of the captured account and binding.
Call `close()` on disconnect, logout or a binding change. Create a new session
on each verified connection. A new session invalidates the previous one.

Forward scoped heartbeat replies to `handleHeartbeat(responseJson)`. The SDK
reports actual device results and retries an unacknowledged report on a later
sync in the same session. Serialize calls and stop collecting `statusUpdates`
before changing networks. Scanning attempts country delivery and lets firmware
decide whether it can scan offline. Both `connect` and `connectSaved(ssid)`
require successful signed delivery before requesting a fresh grant.
`disconnect()` needs its own grant and leaves Bluetooth connected.
`WiFiConfigResult.Success` acknowledges submission. Check `status()` to confirm
association. Never store credentials or grants.

Run `./gradlew :sdk:testDebugUnitTest --tests dev.bota.sdk.SecureWiFiManagerTest`
from this directory. The [tests](sdk/src/test/kotlin/dev/bota/sdk/SecureWiFiManagerTest.kt)
use the real Rust/JNI codec and simulated Bluetooth. These APIs are absent from
the published beta.28 AAR. Physical device verification is pending.

## Toolchain

- JDK 17
- Gradle 8.13
- Android Gradle Plugin 8.13.2
- Kotlin 2.1.20
- Android API 26 minimum and API 36 compile, lint, and test target
- Android NDK 28.2.13676358
- CMake 3.22.1

Applications request Bluetooth runtime permissions. The library declares the
required permissions, including location for BLE scanning through API 30, and
the optional BLE hardware feature but never prompts the user itself.

## Client lifecycle

Phase 3 source now includes the optional `dev.bota.sdk.speech.SpeechSession`
control facade for independent capture/listening, language changes, caption
recovery and source finish. It executes shared Rust policy through JNI and
requires host-authenticated control callbacks and a qualified native media
adapter. The optional source module `speech-livekit` supplies a LiveKit microphone
adapter with native bounded playback. External host input, consuming-app/physical
acceptance and publication are still pending. See the
[ownership, integration and regression review](../../docs/parity/android-speech-session.md).

Unreleased source adds `bota.clientPresence.nextReport(deviceId)` returning
`SDKClientContext?`. It is local-only and requires a verified connection whose
transport generation still matches. Disconnect, reconnect and destroy scope
the random session and sequence. The host explicitly maps the metadata into
its authenticated heartbeat; see the root README's client-presence contract.
No application identifier is inferred and no command routing changes.

`BotaDeviceClient` owns one configured Android runtime. Configuration retains
the application context, is idempotent until `destroy()`, and may receive an
application-owned `OkHttpClient` or storage directory. Applications remain
responsible for requesting the permissions reported by
`BotaSDKError.AuthorizationRequired`.

```kotlin
val bota = BotaDeviceClient.shared
bota.configure(BotaConfiguration(applicationContext))

val scan = bota.devices.startScan()
val connected = bota.devices.connect(selectedDevice)

bota.destroy()
```

Discovery, manual connection, and reconnect are Rust-owned workflows. A manual
connection reads the selected peripheral's serial over GATT; callers that
already know the serial may use `connect(serialNumber, selectedDevice)` to
require an exact match. Reconnect always requires the serial and accepts saved
peripheral and advertised-address hints. Display names are never identity.
Connection and device-status observations are Kotlin
`Flow`s, and status payloads use the shared Rust decoder. Destroy cancels the
active workflow, ends status subscriptions, disconnects the verified device,
closes observers, and releases the native engine and Android Bluetooth thread.
Scan flows are cold: creating one does not reserve the engine, and every
collection owns a fresh command and cancellation ID. Late callbacks from a
destroyed or replaced runtime cannot publish connection state. Multiple status
collectors share device notification ownership, so one collector stopping does
not disable notifications for the others.

In the unreleased source, both `connect` overloads and `reconnect` first verify
the serial and then start or join Android system pairing when necessary.
Allow up to 60 seconds for pairing and the protected `LINK_SECURITY` read.
Each connection requires fresh proof, including connections with a retained
bond and the internal OTA reconnect. Missing firmware support, rejected
pairing, an invalid proof, timeout or link replacement prevents admission.
The SDK then reads the Device Information firmware revision (`180A/2A26`)
on that same connection and reports the negotiated MTU. Starting a new
connection retires the previous verified session.

For country delivery, the SDK subscribes before writing the signed document.
Only a matching kind and write ID with a successful device `RESULT` from the
current COMMIT completes delivery. A GATT write acknowledgement alone cannot
confirm country delivery.

## Secure device lifecycle

`ProvisioningManager` resolves tokens and endpoint bytes through an
application callback registered under a random opaque ID. Connection settings
use the shared Rust encoder and always remove cellular configuration for Bota
Note. `deprovision` is remove-only and never invokes factory reset.

`FactoryResetManager` requires an application-supplied command ID, current
binding generation, and grant callback. The physical reset result is persisted
with that exact command ID and generation before receipt; the persistence
callback receives both values with the local recording-deletion count.
`FactoryResetPersistenceResult` retains `localRecordingsDeleted` as its sole
data-class component for binary and source compatibility. Manager-produced
callback values initialize `commandId` and `bindingGeneration` before
publication; accessing those properties on a legacy app-constructed or copied
value fails closed. After restart, `resumePendingFactoryReset` rejects a
different generation and sends only the saved command's receipt workflow.
Material callbacks are memory-only, and all secure operations share the
facade-wide operation owner with discovery and connection workflows.

`DeviceControlManager` writes application-provided recording grants, subscribes
before shared-core start/stop opcodes, preserves the two 50 ms stop-command
pacing gaps, and exposes shared-decoder recording-state reads and `Flow`
updates. Temporary and long-lived subscriptions are released exactly once.
Prefer the overloads that take a grant function: they keep the device reserved
from the nonce read to the command.

```kotlin
client.controls.requestStartRecording(device) { nonce -> backend.recordingGrant(nonce) }
```

In the source preview, use `requestStartRecordingWhenIdle(device, grant)`
for a start that verifies idle activity, the protected connection and the
device's current state before and after fetching the grant. Use a fresh
callback for each command and finish it within 15 seconds. Keep the operation
on the same device and avoid SDK calls from inside the callback.
Read `readRecordingActivity(device)` and use its `recordingUuid` for
`requestPauseRecording`, `requestResumeRecording` and the UUID-specific
`requestStopRecording`. Check `pauseSupported` before offering pause or resume.
An unknown activity or lost command result calls for a fresh status check.
Reconnect before retrying an uncertain command.

## Recording, OTA, and logs

`RecordingManager` lists recordings through subscribe-before-write BLE access,
using Storage `0002` for recording-list notifications and `0004` for transfer
control. Both `listRecordings` and the legacy branch of `listPendingRecordings`
use these same protocol-manifest UUIDs. Missing v2 capability (`0406`) permits
legacy catalog discovery only; it is not permission to downgrade a v2 upload.
The manager
syncs encrypted or plaintext recording bytes into a native no-backup file, and
returns its `Path` only after the reducer completes durable finalization.
Upload ownership emits only device-completed, device-preserved, or authorized
Bluetooth-fallback identifiers; applications still own backend destination
resolution.

`RecordingManager.syncEncryptedRecordingV2` is a separate, explicit profile.
It reads the dedicated `0406` capability immediately before invoking the
application provider, loads only exact non-secret resume metadata, and starts
only Rust command `0x010c`; it never falls back to the legacy transfer after
selection. The application provides opaque authorization, an empty HTTPS PUT
request template, fixed-manifest submission, finalization, and receipt
callbacks. Native code keeps those documents and credentials out of Rust,
checkpoints, logs, and bridges. Rust encodes every authenticated `0407` and
`0408` frame.

The retained `0409` receiver writes ciphertext directly by offset into a
bounded native `FileChannel`, repairs exact missing sequences, forces a clean
window before persisting its `AtomicFile` checkpoint, and verifies manifest and
EOF evidence before staging. OkHttp replaces the empty request body with a
stream over that verified native file and makes no Bota control-plane call.
Only the exact application receipt permits canonical CONFIRM; every earlier
failure or cancellation retains the device copy and removes the opaque
material registration exactly once. This runtime does not change the
`contract_only`, `runtimeWorkflow=false`, or `firmwareAdvertised=false`
compatibility metadata and does not claim physical-device support.

`OTAManager` accepts a `FirmwareImage` containing an OkHttp `Request`. The URL,
headers, downloaded image, and blob path remain in Android hosts; Rust receives
only the opaque download ID, the CRC32 calculated from the durable native file,
and bounded bytes. Repeated cancellation of a settled ordinary workflow is
idempotent; a cancelled log stream is not an uncertain upload confirmation.
Actual upload CONFIRM settlement retains its exact-completion requirement.
Concurrent stop paths join serialized cancellation; the runtime cancels old
effect collectors but waits for the STOP/unsubscribe effects emitted by the
core before returning, so a following GATT operation cannot overtake cleanup.
`DeviceLogManager` emits complete
sanitized `DeviceLogLine` values. These APIs are cold Kotlin `Flow`s, and
collector termination, explicit cancellation, failure, success, and client
destroy all release their native registrations and shared operation owner.

## Verify

```bash
JAVA_HOME=/path/to/jdk-17 \
ANDROID_HOME="$HOME/Library/Android/sdk" \
npm --prefix ../.. run test:android:foundation
```

The foundation gate cross-compiles `libbota_device_sdk_ffi.so` and compiles
`libbota_android_jni.so` for `arm64-v8a`, `armeabi-v7a`, `x86_64`, and `x86`.
Both native link steps set the 16 KiB maximum and common page size explicitly.
Release inspection requires exactly those two libraries under every AAR ABI
and rejects 64-bit ELF load segments aligned below `0x4000`:

```bash
tools/android/build-native.sh
tools/android/inspect-aar.sh platforms/android/sdk/build/outputs/aar/sdk-release.aar
```

JNI ownership tests require one running Android target. On an API 35 emulator:

```bash
tools/android/test-package.sh --api 35 \
  --instrumentation-class dev.bota.sdk.internal.jni.NativeCoreBridgeTest
```

The instrumentation test loads both packaged libraries, drives ABI v1 codecs
and one workflow output through Rust, and checks exact-once engine, packet, and
error frees. Those counters are compiled into debug tests only.

Public Kotlin value models preserve unknown wire values and expose stable error
codes independently of diagnostics. Protocol serialization and parsing remain
in Rust; Android's mapper only converts typed ABI fields. The 64 canonical
protocol cases are mirrored into Android test assets; instrumentation exercises
all 39 applicable decode cases and 24 applicable encode cases byte-for-byte:

```bash
npm run sync:android-fixtures
tools/android/test-package.sh --api 35 \
  --instrumentation-class dev.bota.sdk.internal.core.ProtocolCodecTest
```

Do not edit `src/androidTest/assets/ProtocolFixtures` directly. Run
`node tools/android/sync-protocol-fixtures.mjs` after changing a canonical
fixture, then rerun the check above.

One closeable, single-thread coroutine runtime owns every JNI engine call. It
preserves 128-bit cancellation IDs, lets Rust reject concurrent commands, and
converts the additive command set, 47 host effects, 51 host events, and 16
notification kinds without a Kotlin workflow implementation. The 29 canonical workflow scenarios
are mirrored into Android instrumentation assets:

```bash
npm run sync:android-workflows
tools/android/test-package.sh --api 35 \
  --instrumentation-class dev.bota.sdk.internal.core.WorkflowConformanceTest
```

Do not edit `src/androidTest/assets/WorkflowFixtures` directly. Regenerate it
with `node tools/android/sync-workflow-fixtures.mjs` after changing a canonical
workflow suite.

`HostEffectExecutor` routes every effect through typed Bluetooth, persistence,
secure-storage, network, application-material, recording-sink, firmware-blob,
or Encrypted Upload v2 ports. It owns timers, bounds returned bytes, allows
multi-event streams only for scan, subscribe, download, upload, and v2 START,
and converts platform failures to correlated ABI events. Additions to ABI effect
or event kinds must extend its exhaustive tests before a host implementation
changes.

Encrypted Upload v2 subscribes to `0409` before START and keeps the combined
platform/transfer backlog within one MiB. Overflow, traffic from a later phase,
mixed-profile frames, and completion before EOF fail closed. Resume metadata is
stored as one atomic checkpoint catalog with parent-directory sync. Bounded
ABORT/unsubscribe cleanup and CONFIRM-attempt state retain ownership when the
outcome is uncertain; only a confirmed disconnect/reset admits a replacement.
Physical power-loss durability is not verified by JVM or Android host tests.
Phase validation happens when each notification arrives, and the platform
delivers a bounded copy to every active observer instead of load-balancing one
channel between collectors. The catalog migrates the retired split
checkpoint/index pairs into an existing catalog, recovers backup-only AtomicFile
state, and retains an empty atomic record as the delete marker. CONFIRM effect
emission and local cleanup remain cancellable; only the actual write attempt
waits for exact completion or code 19. A successful driver write is latched in
host state before the control owner can be released. Explicit and spontaneous
disconnects carry exact peripheral/GATT generation. Reset installs the host
replacement barrier, removes the exact control/writer owners under the
DeviceRuntime mutex, releases that mutex before awaiting any CONFIRM settlement,
fails the exact old effect channels, and joins old opening/pump jobs before it
clears poison or admits replacement ownership.
Pre-CONFIRM material is failed rather than reported completed.

`BluetoothGattHost` implements the Bluetooth port with one HandlerThread-owned
Android platform adapter. GATT operations are serialized per peripheral, not
globally; disconnect bypasses queued work, and a monotonic generation prevents
callbacks from a replaced GATT from satisfying current operations. Connect
negotiates MTU 517, while the following Rust-requested discovery effect verifies
that a Bota service exists. API 33+ uses value-bearing write APIs and older
versions use the legacy characteristic and descriptor fields. CCCD writes occur
only after local notification state changes.

Unreleased source waits for `onCharacteristicWrite` for both write modes before
releasing the per-device queue. A write without response still has an Android
completion callback; accepting the request does not mean the local GATT command
is finished. Immediate rejection and callback status codes are preserved. Cancelling
an issued write before completion closes that exact GATT session, requiring a
reconnect before retry. See the [write sequencing review](../../docs/parity/android-write-completion.md).
Published beta.14 and existing application binaries do not include this correction.

The host expands the core's 16-bit and 32-bit Bluetooth UUIDs to Android's
128-bit base UUID before GATT access, including Device Information `180A` and
Serial Number `2A25`. Subscription callbacks retain the core's original UUID
string instead of Java's lowercase rendering, so workflow event matching does
not change at the platform boundary. These fixes are local source changes,
not a claim about already published beta artifacts.

The SDK filters scans by Bota service UUID or manufacturer ID and never uses an
advertised name as identity. It merges system-connected peripherals with live
scan results and honors the workflow's duplicate-delivery flag. Permission
checks return `BotaSDKError.AuthorizationRequired`; applications remain
responsible for prompts. Verify both permission contracts with:

```bash
tools/android/test-package.sh --api 26 \
  --instrumentation-class dev.bota.sdk.internal.bluetooth.BluetoothPermissionTest
tools/android/test-package.sh --api 35 \
  --instrumentation-class dev.bota.sdk.internal.bluetooth.BluetoothPermissionTest
```

Android durable hosts keep non-secret workflow journals in AtomicFile entries
under `noBackupFilesDir/bota-app-sdk/`. Factory-reset receipts bind the exact
command ID and registered binding generation. Secure-storage values are
AES-GCM ciphertext files whose non-exportable key remains in Android Keystore;
opaque key names are SHA-256-derived filenames and are also authenticated data.

Recording destinations and firmware sources are registered as opaque IDs backed
by a host path or ParcelFileDescriptor. Recording append progress is emitted
only after FileChannel force, finalization validates protocol CRC32, and firmware
reads reject zero-length or oversized chunks. Presigned OkHttp requests are also
registered outside Rust and consumed once. Response bodies and file resources
close on every terminal path; destroying the host cancels only its owned calls,
not unrelated requests on an injected OkHttpClient.

After a recording stream completes, `RecordingManager.transferMetadata(sinkId)`
returns and consumes whether that transfer used E2E framing and the optional
device SHA-256. Use this completion metadata for upload routing; the list entry's
`isEncrypted` value is not evidence of the bytes delivered in that session.

Run the JVM contracts plus real framework tests on both supported compatibility
targets:

```bash
platforms/android/gradlew -p platforms/android :sdk:testDebugUnitTest \
  --tests '*JournalStoreContractTest' \
  --tests '*FileHostContractTest' \
  --tests '*NetworkHostTest'
for api in 26 35; do
  tools/android/test-package.sh --api "$api" \
    --instrumentation-class dev.bota.sdk.internal.host.AtomicFilePersistenceHostTest
  tools/android/test-package.sh --api "$api" \
    --instrumentation-class dev.bota.sdk.internal.host.AndroidFileHostTest
  tools/android/test-package.sh --api "$api" \
    --instrumentation-class dev.bota.sdk.internal.host.KeystoreHostTest
done
```

Normal builds can publish unsigned artifacts only to the `Local` repository at
`target/android-m2`. Remote publication and signing require the exact
`botaProtectedSigning=true` Gradle property and release-environment credentials.
`VERSION_NAME` must match the root `sdk-version.toml`; Gradle rejects an
override rather than producing a differently versioned artifact.

CI creates `target/android-release` once, verifies its checksums and SPDX
document, and reconstructs `target/android-m2` from those files. Both emulator
lanes consume that repository and verify its AAR digest before and after the
lane. The helper creates a fresh CLI AVD, waits for `sys.boot_completed`,
disables animations, removes prior test packages, and always stops and deletes
the AVD:

```bash
tools/android/install-release-repository.sh target/android-release target/android-m2
tools/android/test-emulator-lane.sh --api 26
tools/android/test-emulator-lane.sh --api 35
```

API 26 uses `system-images;android-26;google_apis;x86`; API 35 uses
`system-images;android-35;google_apis;x86_64`. They are x86_64-host release
lanes and cannot be replaced by Apple Silicon arm64 images. Runtime Maven
coordinates and their approved licenses are frozen in
`protocol/baseline/android-maven-license-policy.json`; package generation and
the license workflow require that policy, Gradle module metadata, and the SPDX
document to match exactly. The published Javadoc archive excludes Dokka's
aggregate `deprecated.html` index because Dokka emits that page in unstable
hash-map order; the per-type documentation remains present, and the archive is
byte-reproducible across clean release runs.

Binary migration testing uses the checksummed
`protocol/baseline/android-legacy-consumer-0f06d2a.jar`. It contains only the
frozen Bota consumer bytecode compiled against the pinned legacy AAR, never the
legacy SDK itself. Normal CI verifies its revision, API-baseline digest, file
inventory, bytecode references, and Kotlin `2.1.0` metadata without access to
the private source repo. Maintainers regenerate it only with
`generate-legacy-consumer-fixture.sh --legacy-path` from the exact clean pinned
checkout.

The clean Maven consumer and legacy migration consumers resolve only from that
repository:

```bash
tools/android/verify-legacy-api.sh --legacy-path /path/to/pinned/legacy-sdk
tools/android/test-legacy-consumer.sh --mode source --compile-only --repository target/android-m2
tools/android/test-legacy-consumer.sh --mode binary --compile-only --repository target/android-m2
tools/android/test-consumer.sh --compile-only --repository target/android-m2
tools/android/test-legacy-consumer.sh --api 26 --mode source
tools/android/test-legacy-consumer.sh --api 26 --mode binary
tools/android/test-consumer.sh --api 26
```

After Maven Central publication is enabled, `test-public-consumer.sh` omits the
local repository entirely. The release workflow currently keeps that smoke
disabled by reporting `android-central-published=false`; physical-device
evidence and protected Central credentials must land before that value changes.

See [`docs/migration/android.md`](../../docs/migration/android.md) before
replacing the old AAR. The old and replacement AARs must never be packaged
together because both define `com.bota.sdk`.
