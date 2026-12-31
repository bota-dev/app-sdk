# Bota SDK for Flutter

Published `bota_app_sdk` `2.0.0-beta.28` supports Wi-Fi status and scanning.
**Automatic country sync, secure Wi-Fi setup, saved-network management,
live pairing and recording activity, nonce-bound commands, diagnostic
acknowledgements, authorized OTA, encrypted v2 transfers and offline Wi-Fi
handover are unreleased.** The package
version in this checkout is unchanged. To use the new calls, build the Dart
plugin with the matching native SDK sources from this checkout. See the
[secure Wi-Fi guide](../../../docs/secure-wifi.md) and the
[Flutter device console](example/lib/main.dart).

## Unpublished speech source preview

`BotaSpeechClient` provides independent input/listening, subscription changes,
captions, recovery and source finish through native `SpeechSession` owners on
iOS/Android. A native App factory must supply scoped authorization, HTTP callbacks
and media integration before `start`; no audio or credentials cross Pigeon/Dart.
Repeated `BotaSpeechClient()` calls share the same engine-isolate owner. Use
`close` between sessions; await terminal `destroy` when retiring that owner.
This API is absent from published
packages and still needs actual Flutter/media/device qualification. See the
[source integration contract](https://github.com/bota-dev/app-sdk/blob/feat/realtime-speech-phase3/docs/parity/flutter-speech-session.md).

## Package Name Migration

The 2.x distribution is `bota_app_sdk`, with `BotaAppSDK` on Apple and
`dev.bota:bota-app-sdk` on Android. Replace the old dependency and Dart imports;
do not install both packages in the same application. Historical 1.x releases
remain under `bota_flutter_sdk`.
Rebuild native applications and reconnect explicitly after connection loss.
Completed-resume and broader hardware acceptance remain separate.

### Client presence

`client.clientPresence.nextReport(deviceId)` returns `SdkClientContext?` for
the native verified connection, using Flutter package/version labels without
changing native session identity or sequence. It returns null after destroy,
does not send a heartbeat, and does not perform a GATT read. The host explicitly
relays it with fresh device status and the current binding scope; see the root
README. No app name or persistent client identifier is collected. This API
supports the same iOS/Android targets as the facade, not Flutter Web or desktop.

The explicit Pigeon `dart_package_name` remains `bota_flutter_sdk`. This is
an internal message-channel identity, not the pub.dev package name; preserving
it keeps native bridge routing unchanged. Plugin classes also remain unchanged.

`bota_app_sdk` is the Flutter facade for the Bota App SDK. It supports
Flutter applications on iOS 15+ and Android API 26+ by delegating Bluetooth,
file, network, and workflow ownership to `BotaAppSDK` and
`dev.bota:bota-app-sdk`.

The source facade is implemented and passes local build and release-consumer
gates. The package was not part of the published synchronized `1.1.0` release.
`1.2.0-beta.0` is occupied by an immutable non-Flutter tag and must not be
reused. `1.2.0-beta.7` was partially published without a CocoaPod or Flutter
package. The renamed `2.0.0-beta.0` archive is published and verified; physical
device acceptance remains separate. See the Android build workaround below
when consuming this immutable first beta.

## Install

Pin the exact prerelease version after its publication:

```yaml
dependencies:
  bota_app_sdk: 2.0.0-beta.19
```

For source development, point at an exact checkout rather than a moving branch:

```yaml
dependencies:
  bota_app_sdk:
    git:
      url: https://github.com/bota-dev/app-sdk.git
      ref: <exact-commit>
      path: frameworks/flutter/bota_app_sdk
```

Every Flutter package version must match the Apple and Android native artifact
version from the same synchronized release. Do not combine independently
versioned facade and native packages.

## Platform Setup

On iOS, set the deployment target to 15.0 or newer and add both Bluetooth usage
descriptions to `ios/Runner/Info.plist`:

```xml
<key>NSBluetoothAlwaysUsageDescription</key>
<string>Connect to and manage your Bota device.</string>
<key>NSBluetoothPeripheralUsageDescription</key>
<string>Connect to and manage your Bota device.</string>
```

On Android, set `minSdk` to 26 or newer and add the API-specific Bluetooth
permissions to `android/app/src/main/AndroidManifest.xml`:

```xml
<uses-permission
    android:name="android.permission.BLUETOOTH"
    android:maxSdkVersion="30" />
<uses-permission
    android:name="android.permission.BLUETOOTH_ADMIN"
    android:maxSdkVersion="30" />
<uses-permission
    android:name="android.permission.ACCESS_FINE_LOCATION"
    android:maxSdkVersion="30" />
<uses-permission
    android:name="android.permission.BLUETOOTH_SCAN"
    android:usesPermissionFlags="neverForLocation" />
<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
```

The SDK reports missing authorization; it never displays a system permission
prompt. The application must request the applicable runtime permissions before
scanning or connecting.

### Android Beta.0 Build Workaround

Published `2.0.0-beta.0` requires the Flutter SDK directory explicitly:

```bash
BOTA_FLUTTER_HOME=/path/to/flutter flutter build apk --release
```

Use the directory containing `bin/flutter`, not the executable itself. The
beta.1 source also reads the application's standard `android/local.properties`
`flutter.sdk` entry (or `FLUTTER_ROOT`), so normal Flutter builds do not require
this Bota-specific variable. This does not
change the already-published beta.0 archive.

## Configure And Destroy

Create one client per Flutter engine and configure it before using a manager.
Application callbacks are the only bridge to your backend. They must return
request-bound provisioning material, reset authority, durable reset-result
acknowledgement, and firmware access without logging those values.

```dart
final BotaDeviceClient bota = BotaDeviceClient();

await bota.configure(
  BotaConfiguration(
    applicationSupportNamespace: 'com.example.my_app.bota',
    callbacks: BotaApplicationCallbacks(
      provisioningMaterial: backend.provisioningMaterial,
      factoryResetGrant: backend.factoryResetGrant,
      persistFactoryResetResult: backend.persistFactoryResetResult,
      firmware: backend.firmwareSource,
    ),
  ),
);
```

Call `await bota.destroy()` when the engine permanently stops using the SDK.
Destroy is terminal and idempotent. Cancel stream subscriptions before
destroying the client so application-owned listeners also finish promptly.

The SDK contains no Bota backend API client. A missing callback or a callback
that cannot verify its request must fail rather than returning cached or
unbound authority. The example deliberately throws from every backend stub.

## Discovery And Reconnect

Manual connection starts from a discovered device handle:

```dart
await for (final device in bota.devices.scan()) {
  // Present the result and connect only after the user selects it.
}

final connected = await bota.devices.connect(selectedDevice);
```

Persist `connected.serialNumber` with any platform reconnect hint. Reconnect is
strictly serial verified; an advertised name is display metadata and is never
identity:

```dart
final connected = await bota.devices.reconnect(
  savedSerial,
  hint: BotaReconnectHint(
    storedPeripheralId: savedApplePeripheralId,
    advertisedAddress: savedAndroidAddress,
  ),
);
```

Use `readStatus()` for a snapshot or `status` for an owned status stream. An
explicit `disconnect()` stops the selected connection.

## Device commands and diagnostics (source only)

Read `bota.controls.readPairingState(connected)` and
`bota.controls.isProvisioned(connected)` before pairing or restoring a binding.
Match the verified serial and current server binding. A cached connection
alone does not prove ownership. Use `readAuthNonce` for a protocol that
requires a standalone nonce. For commands with a grant callback let the
SDK read the nonce under the active operation.

For example, after the user requests a pause:

```dart
final activity = await bota.controls.readRecordingActivity(connected);
final uuid = activity?.recordingUuid;
if (activity?.pauseSupported == true && uuid != null) {
  final result = await bota.controls.requestPauseRecording(
    connected,
    recordingUuid: uuid,
    grant: (nonce) => backend.pauseGrant(connected.serialNumber, uuid, nonce),
  );
  showRecordingResult(result);
}
```

Use `requestStartRecording` with a fresh start grant. Pass the current
recording UUID to `requestResumeRecording` and `requestStopRecording`.
Scope each grant to the correct binding and action, then refresh live activity.
If activity is unavailable, leave pause and resume disabled.

Upload the batch from `bota.logs.readDiagnosticEvents(connected)` to your
authenticated service. Pass only the IDs that the service persisted from
that batch to `bota.logs.acknowledgeDiagnosticEvents(connected, acceptedEventIds: ids)`.
Leave rejected events on the device and keep diagnostics out of application logs.

## Encrypted Batch Handoff

Recording transfer completes into a native file. Keep the device copy until
your backend upload succeeds, consume the transfer metadata, require the
expected encrypted format, and then send the exact confirmation:

```dart
const sinkId = 'application-owned-opaque-id';
String? localPath;

await for (final event in bota.recordings.sync(
  connected,
  recording,
  sinkId: sinkId,
  confirmOnCompletion: false,
)) {
  switch (event) {
    case BotaRecordingSyncProgress(:final progress):
      showProgress(progress.completedBytes, progress.totalBytes);
    case BotaRecordingSyncCompleted(localPath: final path):
      localPath = path;
  }
}

final metadata = await bota.recordings.takeTransferMetadata(sinkId);
if (localPath == null || metadata == null || !metadata.isE2EEncrypted) {
  throw StateError('Encrypted transfer evidence is incomplete');
}
await backend.uploadRecordingFile(localPath!, metadata);
await bota.recordings.confirm(connected, recording.recordingId);
```

Confirmation removes the matching recording from the physical device. Do not
confirm on a failed or uncertain upload. High-volume recording bodies stay in
native files; native live-audio streaming is not supported by this Flutter
release.

### Encrypted Upload v2 (source only)

Require a compatible firmware and upload service. On the registered
`BotaFlutterSdkPlugin` for each engine, install an `uploadAuthorizer` that
checks the `BotaFlutterUploadScope` against the active account and binding,
then returns a `BotaFlutterUploadAuthorization` with a native profile
provider. The provider supplies staging and finalization callbacks. A local
Wi-Fi transfer also needs a native `controlGrant` callback. Keep profile
material, files, manifests and signed receipts inside the native workflow.

```dart
final catalog = await bota.recordings.listEncryptedUploadV2Recordings(connected);
final selected = await selectRecording(catalog);
await bota.recordings.syncEncryptedRecordingV2(
  connected,
  selected,
  deviceId: binding.deviceId,
  bindingGeneration: binding.generation,
  operationId: journal.operationUuid,
  transport: BotaUploadTransport.ble,
);
```

Choose `BotaUploadTransport.localWifi` explicitly for foreground local
transfer. Keep BLE connected. Android requires API 29+ and Wi-Fi permissions.
iOS requires Hotspot Configuration and local network access. Refresh the
catalog after success. V2 handles receipt verification and confirmation
internally. Never use batch confirmation or silently change transports on a
failure. Reconcile an uncertain outcome using the operation journal. Cancel
and drain transfers and remove the engine's authorizer when ownership ends.

For a marked recording, preserve `markersRequired`. Local Wi-Fi requires
the device's marker capability and the corresponding upload authorization.
Supply the native material's `submitMarkers` callback for the exact session
and keep BLE connected. Never pass marker documents to Dart.

### Offline delivery for ordinary recordings (source only)

Offline handover v1 supports an ordinary managed BATCH without markers.
It requires compatible firmware and an authenticated service that accepts
`offline_delivery_v1`. Before starting, stop automatic reconnect, drain
other Bluetooth work and reserve the key in a durable capture journal.

```dart
final key = BotaLocalWifiDelivery(
  deviceId: binding.deviceId,
  serialNumber: connected.serialNumber,
  bindingGeneration: binding.generation,
  operationId: journal.operationUuid,
);
await journal.reserve(key, selected);
final saved = await bota.recordings.startLocalWifiHandover(
  connected, selected, key, onState: showHandoverState,
);
```

Install `deliveryAuthorizer` on the registered plugin instance for this
engine. On start, verify `BotaFlutterDeliveryScope.selection` and store the
exact recording, account, binding and accepted upload materials natively.
On resume or confirm, restore them by the original verified operation key.
Return `BotaFlutterDeliveryAuthorization` with the original recording,
native profile provider and `LocalWiFiHandover`. Its stable scope and
`isCurrent` check must survive BLE loss. Keep handover grants, session
requests, binary parts and receipts native. Stop and drain work before
clearing either authorizer.

During `pending`, BLE may disappear. Only `active` indicates verified
takeover. Native code releases BLE automatically. A `pendingUpload` result
means local evidence is durable. Keep the key after interruption.

```dart
// After restarting, reconfigure the client and restore the original key.
final result = await bota.recordings.resumeLocalWifiDelivery(key);
if (result == BotaDeliveryStatus.pendingConfirmation) {
  final device = await reconnectAndVerifyOriginalBinding(key);
  final confirmation = await bota.recordings.confirmLocalWifiDelivery(device, key);
  if (confirmation == BotaDeliveryStatus.confirmed) await journal.finish(key);
}
```

Resume makes one cloud attempt without a device. Use `wake: true` only
on explicit retry. Reconcile all uncertain results with that same journal.
Confirmation requires a fresh trusted link to the original device. Never
issue a second batch confirmation or create a competing upload.

## WiFi And Firmware

### Automatic Wi-Fi setup (source only)

Create one setup session for each verified Bluetooth connection and authenticated
binding. The SDK synchronizes the signed project country, reports the firmware
result, reads the nonce and obtains a one-use grant. The app supplies its
authenticated backend client and user actions. See [WifiSetupPanel](example/lib/main.dart)
for the complete example.

```dart
final session = await bota.wifi.setupSession(
  connected,
  deviceId: binding['device_id'] as String,
  bindingGeneration: binding['binding_generation'] as int,
  post: (path, body) => appBackend.postJson(path, body),
);

// Forward the complete confirmation after pairing. On a new BLE connection
// to an existing pairing, use the verified lookup and onReconnect instead.
if (confirmation != null) {
  await session.onBound(confirmation);
} else {
  await session.onReconnect();
}

// Forward responses from this binding's existing heartbeat loop.
await session.handleHeartbeat(response);
final networks = await session.scan();
final result = await session.connect(ssid: ssid, password: password);
final status = await session.status();
```

- For the console, inject `DeviceConsoleScreen(wifiRequest: request)`. A null
  body means GET. The app looks up the verified serial with
  `GET /api/devices?serial_number=…`. Only a `yours` binding can start setup.
  For first pairing pass the complete successful app-backend confirmation
  to `WifiSetupPanel.confirmation`. Supply `heartbeats` if the app has a
  scoped heartbeat stream.
- POST the supplied JSON to the relative path on your app backend. Return
  decoded JSON including authorization rejections (403, 404, 409). Throw for
  transport failures. Disable retries, redirects, caching and payload logging.
  Keep the project API key on the server. The app never sends the SSID or
  Wi-Fi password to its backend.
- Serialize operations and stop status subscriptions before changes. Scanning
  attempts synchronization and can still work during a temporary outage.
  Joining requires successful synchronization. Never infer the applied
  country from the scan or Wi-Fi status.
- Use an empty password for an open network or
  `session.connectSaved(ssid: ssid)` to use a saved password. Check the
  returned result and read status until connected. `session.disconnect()`
  requests its own authorization independently of country synchronization.
- Check `session.savedCapabilities()` before `session.listSaved()`. To forget
  a network, require user consent and a forgettable personal entry. Send its
  exact reference and SSID with the matching snapshot ID to `session.forget`.
  Refresh the list after a change or stale selection.
- Preserve pairing on setup failure. Call `await session.close()` on logout,
  unpair, disconnection or screen disposal. Use a new panel key and a new
  session for another account, binding or BLE connection. Ignore responses
  from previous sessions. Do not fall back to a string grant.

### Firmware (source only)

Use the exact UFW metadata for the assigned build. The SDK invokes the
grant callback once after checking the downloaded image. Request a fresh
BLE OTA grant inside that callback and recheck the active assignment there.
The firmware callback resolves the opaque `sourceId` to a presigned URL and
headers. The firmware body stays native.

```dart
await for (final progress in bota.ota.updateAuthorized(
  connected,
  BotaFirmwareImage(
    sourceId: release.sourceId,
    version: release.version,
    sizeBytes: release.sizeBytes,
    crc32: release.crc32,
  ),
  sha256: release.sha256,
  grant: () => backend.otaGrant(connected.serialNumber, release),
)) {
  showFirmwareProgress(progress.phase, progress.completedBytes);
}
```

Reconnect and verify the installed version after reboot before reporting success.

## Remove-Only And Factory Reset

For remove-only deprovision use the source build's nonce callback and
reconcile the result with the backend:

```dart
await bota.provisioning.deprovisionAuthorized(
  connected,
  grant: (nonce) => backend.deprovisionGrant(connected.serialNumber, nonce),
);
```

Deprovision removes the pairing but retains recordings on the physical device.
It must never be presented as factory reset.

Factory reset wipes every recording on the physical device. Obtain the exact
backend command ID and current binding generation, let the configured callback
resolve a nonce-bound grant, and durably persist the device result before the
callback acknowledges it:

```dart
final command = await backend.factoryResetCommand(connected.serialNumber);
final completion = await bota.factoryReset.reset(connected, command);
```

On restart, `resumePending(connected, currentBindingGeneration: generation)`
resumes receipt recovery only. It does not obtain another grant or resend the
reset command, and a newer binding generation must be rejected.

## Errors

SDK failures use `BotaSdkException`. Branch on `code`, `operation`, and
`retryable`; `detail` is diagnostic text and is not a stable API:

```dart
try {
  await bota.devices.readStatus();
} on BotaSdkException catch (error) {
  handleSdkFailure(error.code, error.operation, error.retryable);
}
```

Adapter-only failures, including configuration conflicts, detached engines,
missing engine-local devices, and cross-engine ownership violations, are
projected into the same stable fields. Native bridge codes, messages, and
detail text are not public branching surfaces.

Unknown future enum values are preserved. Treat them as unsupported until the
application has an explicit policy.

## Supported Surface

This beta targets Flutter iOS and Android only. Web, macOS, Windows, and Linux
Flutter targets and native live-audio streaming are unsupported. The
published mobile surface includes
discovery, connection, status, recording control and batch transfer,
provisioning, connection settings, upload ownership, WiFi, OTA, sanitized
device logs, remove-only deprovision, and authenticated factory reset.

Prereleases use exact `2.x.y-beta.n` versions. Applications must opt into each
beta explicitly; no Flutter package from the historical `1.1.0` release should
be inferred or installed.

## Example And Verification

[`example/lib/main.dart`](example/lib/main.dart) is a compact device-management
screen with safe backend stubs. The release consumer gate generates complete,
disposable iOS and Android applications around those maintained example files.

From the repository root:

```bash
tools/flutter/run-flutter.sh test frameworks/flutter/bota_app_sdk/test
tools/flutter/test-consumers.sh
npm run flutter:verify
# Available only after replacing occupied beta.0 across every version authority:
tools/flutter/package-release.sh --check
```

The source conformance suite checks typed Dart routing for all 33 canonical
JSON workflow traces through a fake native bridge, including four v2 outcomes.
These checks do not qualify firmware or a production backend.
Rust remains the only workflow reducer. The package-release command
additionally preserves the exact archive, sorted file inventory, normalized
archive digest, dependency lock and license evidence, dry-run result, consumer
result, and v2 release manifest under `target/flutter-release/`; it performs no
publication.

## Recording-owned realtime speech preview

The current direct recording activity, microphone/archive ownership, native
bridges and consuming examples are documented in the [integration guide](../../../docs/parity/recording-speech.md).
This source preview is unreleased and requires backend and platform qualification.

The explicit public recording surface consists of `BotaRecordingSpeechClient`,
`BotaRecordingSpeechSession`, `BotaRecordingSpeechObserver`,
`BotaRecordingSpeechCaption` and `BotaRecordingSpeechException`. Install the
native recording factory before starting a session; Dart receives controls and
bounded text/status, never microphone samples, grants or archive keys.
