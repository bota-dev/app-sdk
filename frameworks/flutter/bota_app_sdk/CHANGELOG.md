## 2.0.0-beta.28 (candidate)

- Synchronize the Flutter package and native dependencies with SDK beta.28. Compatible devices can negotiate BLE firmware transfer windows and request missing packets through the shared update workflow.
- Fix encrypted first pairing and pairing after a factory reset on devices that reject the reserved endpoint write.

## 2.0.0-beta.27 (candidate)

- Synchronize the Flutter package and native dependencies with SDK beta.27. Surface device-busy results for deprovisioning and factory reset. The new SoftAP takeover flow is specific to React Native.

## 2.0.0-beta.26 (candidate)

- Synchronize the Flutter package and native dependency versions with SDK beta.26. The React Native foreground scan and Stop receipt handling are specific to the React Native host.

## 2.0.0-beta.25 (candidate)

- Synchronize this Flutter package and its native dependencies with SDK beta.25. Includes the reviewed device OTA state and native-owned speech interfaces. Native host integration and device qualification remain separate.

## Unreleased

- Support marked v2 local Wi-Fi transfers with BLE retained. Ordinary
  managed recordings can opt into authenticated offline handover with
  automatic BLE release, durable recovery and separate receipt confirmation.
  Marked offline handover is rejected before dispatch.

- Expose live pairing, nonce and recording activity reads, authorized
  recording commands and deprovision, structured diagnostic reads and
  acknowledgements, saved Wi-Fi list and forget, and authorized BLE OTA.
- Add the v2 recording catalog and native receipt-confirmed upload over BLE
  or local Wi-Fi. The host provides a per-engine native upload authorizer.
  The source conformance suite routes all 33 canonical traces.

- Add `wifi.setupSession` with automatic project country delivery, result
  reporting and secure Wi-Fi v2/v3 grants through a request-bound app backend.
  The console forwards complete pairing and heartbeat responses and supports
  scanning, joining, saved passwords, status and authorized disconnect.

- Expose a device-reported firmware update as `BotaDeviceState.ota` with
  matching native SDKs. Use the firmware workflow to track progress and
  completion. Unknown device states still retain their numeric value.

- Add native-owned speech sessions with typed Dart controls, captions and state,
  independent input/listening, source finish and caption recovery.
- Bound native event delivery and retire sessions on engine teardown; retain
  stable cleanup failures and keep credentials/audio outside Pigeon/Dart.
- Share the public speech client within each engine isolate so repeated
  construction preserves active callbacks and terminal destruction.
- Require native host integration. Published package, actual media and physical
  Flutter App qualification remain separate.

## 2.0.0-beta.24 (candidate)

- Synchronize package and native dependency identities with the current SDK main candidate for Demo Android development delivery.
- The new mandatory BLE admission is implemented in the generated React Native host. This version bump does not claim an equivalent new Flutter pairing API or physical device acceptance.
- Canonical inventories, protected publication and public consumer checks remain required.

## 2.0.0-beta.23 (unreleased)

- Prepare the synchronized SDK release containing connected Pin/Note model normalization and discovered WiFi service capabilities for Android/iOS React Native consumers.
- Preserve existing provisioning, serial verification and connection ownership contracts. Public package and physical acceptance remain pending.

## 2.0.0-beta.22 (candidate)

- Include reviewed PR #51: accept exactly one plaintext or encrypted provisioning credential, preserving the backend-selected representation.
- Reject malformed or mixed material before BLE writes; encrypted failures never retry through the plaintext path.
- Keep package identities and existing confirmation flow. Canonical artifacts, protected publication and physical acceptance remain separate gates.

## 2.0.0-beta.21 (candidate)

- Carry opaque encrypted device-token provisioning through the existing native
  adapters and confirmation flow.
- Synchronize native package pins and archive evidence with the SDK family.
  Publication and device acceptance are pending.

## 2.0.0-beta.20 (candidate)

- Synchronize the SDK family with scoped encrypted-v2 completion/ownership,
  Find revision-2 authorization and BLE naming/model corrections. Flutter
  retains its native facade, Pigeon channels and installed adapter contracts.
  Canonical archives, exact CI, protected publication and device acceptance
  remain separate gates.

## 2.0.0-beta.19 (candidate)

- Synchronize bounded shared-Rust recording transfer batching, joined RN file
  cleanup and scan-stop lifecycle corrections. Flutter retains its existing
  native facade and adapter contracts. Canonical artifacts, publication and
  device acceptance remain separate gates.

## 2.0.0-beta.18 (candidate)

- Synchronize the SDK family with the React Native connected BLE MTU correction.
  Flutter API and installed platform contracts remain unchanged. Publication
  requires the normal canonical artifacts, CI and protected release gates.

## 2.0.0-beta.17 (unreleased)

- Synchronize the SDK family with the managed root-proxy admission correction,
  portable React Native application helpers and Rust-owned legacy-empty-catalog
  admission. Flutter API and installed platform contracts remain unchanged.
  Publication and app/device acceptance require their normal release gates.

## 2.0.0-beta.16 (candidate)

- Synchronize with the React Native generated-JS runtime under the original
  package identity; Flutter retains its native facade and current API.
- Beta.15 remains published. Fresh source, canonical Apple/Flutter artifacts,
  exact main CI, protected publication and public consumers are pending; see the
  [preflight](../../../release/evidence/2.0.0-beta.16-preflight.md).

## 2.0.0-beta.15 (published)

- Synchronize the reviewed Apple/RN connection and transfer corrections with
  main OTA, recording-marker/protected-status and BYO storage source.
- Rebuild native apps; package publication and physical acceptance remain separate.
- Protected publication and public consumers passed; see the
  [publication review](../../../release/evidence/2.0.0-beta.15-publication.md).

## 2.0.0-beta.14 (candidate)

- Synchronize SDK package identities with the React Native completion-recovery fix.
- Flutter workflow support is unchanged; publication and physical acceptance
  remain separate gates.

## 2.0.0-beta.13 (candidate)

- Synchronize native reset authorization, recording-control and Apple error metadata fixes.
- Keep application HTTP authorization and durable completion host-owned.
- Publication and physical acceptance are separate; see the release preflight.

## 2.0.0-beta.12 (candidate)

- Accept manifest/EOF after an exact validated Android encrypted-v2 resume at the full ciphertext boundary, without requesting another data window.
- Keep signed receipt/CONFIRM and scope, owner, nonce, prefix and revision checks before cleanup.
- Include Android failed connect/MTU handshake cleanup already present on main. Public APIs and firmware rollout gates are unchanged; rebuild native applications.
- Focused host regressions pass; candidate physical recovery and publication remain separate gates.

## 2.0.0-beta.11 (candidate)

- Synchronize with the RN managed encrypted-v2 backend adapter release. Flutter integration and firmware gates remain unchanged.

## 2.0.0-beta.10 (candidate)

- Retire the exact Android session when explicit disconnect times out or is cancelled without a native disconnect callback.
- Close its native client and clear facade/registry/presence state without cancelling queued replacement work or applying duplicate/stale loss events.
- Preserve public APIs and explicit reconnect behavior. The intermittent GATT 8/133 reconnect issue remains unverified; simulated regressions are not physical acceptance.

## 2.0.0-beta.9

- Retire Android connections and close GATT clients on adapter-off even when Android omits its disconnect callback.
- Settle pending operations and cancelled connects; protect replacement sessions from delayed callbacks and cleanup.
- Preserve explicit reconnect behavior and existing public APIs.
- Pre-version RN and Flutter phone candidates passed three radio-off/reconnect cycles each; final published package acceptance remains separate.

## 2.0.0-beta.8

- Forward confirmed Android Bluetooth loss through the native connection stream.
- Clear stale verified connection and presence state; preserve newer transport generations.
- Keep explicit reconnect behavior and existing public APIs.

## 2.0.0-beta.7

- Keep package publication pinned to the preserved library lock without requiring an unpublished example lock.
- Verify the extracted candidate publication path in CI before tagging.
- Runtime behavior is unchanged from beta.6.

# Changelog


## 2.0.0-beta.6

- Synchronized release with React Native presence compatibility and scoped upload recovery helpers.

## 2.0.0-beta.5 (unreleased)

- Pin Apple and Android to synchronized `2.0.0-beta.5`.
- Publish the verified CI candidate through the shared release workflow,
  preserving its dependency lock and evidence across publication retries.
- Runtime APIs and Flutter encrypted-upload-v2 availability are unchanged.

## 2.0.0-beta.4 (unreleased)

- Add passive client-presence metadata with the synchronized SDK identity.
- Pin Apple and Android to synchronized `2.0.0-beta.4`, including cancellation
  protection during Apple connection-identity lookup.
- Flutter encrypted-upload-v2 runtime support remains unavailable.

## 2.0.0-beta.3

- Pin Apple and Android to synchronized `2.0.0-beta.3`, including native
  reconnect, recording-transfer and maintenance-parity fixes.
- Flutter encrypted-upload-v2 runtime support remains unavailable; the native
  and React Native integration does not change Flutter capability claims.

## 2.0.0-beta.2

- Pin Apple and Android dependencies to synchronized `2.0.0-beta.2` alongside
  the Web selected-device discovery addition. Flutter runtime APIs are unchanged.

## 2.0.0-beta.1

- Resolve the Android Flutter SDK from the consumer's standard
  `local.properties` configuration, with `FLUTTER_ROOT` as a fallback.
  Normal applications no longer need the `BOTA_FLUTTER_HOME` workaround.
- Pin Apple and Android dependencies to synchronized `2.0.0-beta.1`.

## 2.0.0-beta.0

- Rename the public package and Dart library to `bota_app_sdk` as part of the
  Bota App SDK family. Replace the old facade dependency and imports; do not
  install both names together.
- Depend on the synchronized `BotaAppSDK` Apple product and
  `dev.bota:bota-app-sdk` Android artifact. Native applications must be rebuilt.
- Preserve runtime APIs, internal Pigeon channels and persistence identities.
  Existing releases and production React Native 0.0.x remain unchanged.
- Publication and physical-device acceptance remain pending.

## 1.2.0-beta.12 (unreleased)

- Replaced the partially published beta.11 tag after the macOS runner selected
  a different Ruby/CocoaPods installation despite installing the pinned gem.
- Installed CocoaPods into an isolated gem directory, and added a public
  beta.11 CocoaPods consumer check to main CI before another tag is cut.
- Selected a new synchronized Flutter-bearing candidate after immutable
  non-Flutter `v1.2.0-beta.0` and unpublished `v1.2.0-beta.1` occupied their
  identities.
- Synchronized Apple, Android, React Native, Flutter, Web, Rust, protocol, and
  release metadata for local candidate verification. This entry does not claim
  publication on pub.dev or any other registry.

## 1.2.0-beta.11 (partially published)

- Published Apple SwiftPM, CocoaPods, Android Maven, React Native npm, and Web
  npm, but the Flutter candidate gate stopped at its exact CocoaPods version
  check before pub.dev publication.

## 1.2.0-beta.10 (partially published)

- Published the native and npm packages, but the Flutter candidate gate failed
  before pub.dev publication because it could not locate CocoaPods 1.16.2.

## 1.2.0-beta.0 (historical unpublished Flutter metadata)

- Projected adapter-only bridge failures into sanitized stable Dart error codes
  while preserving the public operation; added `operationNotOwned` for
  cross-engine ownership rejection.
- Marked this version identity occupied by immutable non-Flutter source. The
  package must receive a new synchronized version before release packaging.
- Added the initial iOS and Android Flutter facade for discovery, connection,
  status, recording control and batch transfer, provisioning, connection
  settings, upload ownership, WiFi, OTA, sanitized logs, remove-only
  deprovision, and authenticated factory reset.
- Added generated Pigeon bindings backed by the public Apple and Android native
  facades. Recording bodies, firmware bodies, raw Bluetooth packets, and
  device-private material remain outside Dart event channels.
- Added all 29 Flutter-supported canonical workflow conformance traces;
  explicitly classified the four Encrypted Upload v2 traces as unsupported;
  and added disposable Android and iOS release consumers.
- Added a device-management example whose backend callbacks fail closed until
  the application supplies request-bound material.
- Added deterministic package/archive inventory, dependency-license evidence,
  publication verification, and clean Android/iOS release-consumer gates.

The synchronized `1.1.0` release did not publish a Flutter package. Preparing
this changelog entry does not claim that `1.2.0-beta.0` exists on pub.dev.
