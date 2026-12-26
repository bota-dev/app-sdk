# React Native package

Read this before you change `frameworks/react-native`: the compatibility API,
Codegen, or the Apple and Android adapters. The `/runtime` entry that runs
generated JavaScript is in
[React Native generated runtime](react-native-generated-runtime.md).

## Package and compatibility contract

- `frameworks/react-native` has its own lockfile, is publishable only after its
  native, compatibility, and local app gates pass, and pins React Native
  `0.86.3` for deterministic Codegen. Its package version still matches
  `sdk-version.toml`. Pack and publish with the exact npm CLI in
  `packageManager`; release publication must use the `release.yml` OIDC trusted
  publisher and must verify the registry `dist.shasum` against the candidate.
- The initial New Architecture floor is React Native 0.86.3, matching Demo and
  Bota One. The Codegen library is `BotaDeviceSDKSpec` and its native module is
  `BotaDeviceSDK`. JavaScript uses optional TurboModule lookup so importing a
  bundle before the native application is rebuilt does not throw; the first
  native operation instead returns stable `native_module_unavailable`.
- The React Native package matches all 80 frozen `0.0.65` exports. Keep their
  structural contract test exact. `BotaClient` serializes native lifecycle
  ownership and composes one compatibility manager graph per ready lifecycle;
  application acceptance and publication gates remain separate. Test local
  consumers from an `npm pack` artifact, not a source symlink: Demo and Bota One
  must each produce release-mode iOS and Android Expo bundles before preview or
  production rollout.
- The exports include every `0.0.65` public type, the runtime error hierarchy,
  `deriveSyncStatus`, `DeviceLogDecoder`, `DeviceManager`, `RecordingManager`,
  `StreamingSession`, `OTAManager`, and the singleton `BotaClient`; a semantic
  test compares each declaration with the frozen contract, and behavior tests
  cover every non-inherited manager method.
- `BotaClient` replaces its compatibility manager graph as one unit during
  reconfiguration.
- `RecordingManager` and `StreamingSession` preserve their frozen object model
  while Rust plus the Apple/Android hosts own recording bytes, live-transfer
  buffering, chunk uploads, finalization ordering, and cancellation. Codegen
  carries only request IDs, destinations, metadata, state, and progress.
- The root React Native `DeviceManager` compatibility export preserves scan,
  selected-device connection, status, settings, logs, WiFi, cache, serialized
  reconnect, and auto-reconnect behavior over the native facades. Keep its
  zero-argument constructor and exact semantic class surface frozen.
- Keep the Codegen names `BotaDeviceSDKSpec` and `BotaDeviceSDK` frozen. Import
  uses optional TurboModule lookup; missing native code fails on invocation as
  `native_module_unavailable`, not while the JavaScript module is imported.
- Keep recording bytes, firmware bytes, and raw device-log packets out of React
  Native Codegen types. Commit only the canonical schema and native artifact
  digests, not generated build directories. Regenerate
  `frameworks/react-native/generated/codegen-contract.json` with the pinned
  React Native version; CI compares it.
- Future workflow methods carry identifiers, progress, errors, and native file
  paths while native hosts own high-volume files and transfer buffers.
- JavaScript `RecordingDataStore` byte callbacks are unsupported by the
  native-file architecture and fail explicitly during configuration.
- Codegen must not carry ciphertext, manifests, authorizations, or receipts. See
  [Encrypted Upload v2](encrypted-upload-v2.md#react-native-surface).

## Devices and controls

- The React Native package also exposes the native-backed
  `BotaDeviceSDK.devices` discovery, connection, and device-status slice.
  JavaScript preserves the frozen scan filters and status date mapping; Apple
  and Android own scan/status cancellation and delegate selected-device connect,
  serial-strict reconnect, disconnect, status reads, and status subscriptions to
  their public native facades. A private disconnect event from the native status
  stream drives the compatibility owner's single serialized reconnect loop;
  explicit user disconnect pauses it. Preserve frozen unknown-value fallbacks at
  both bridge boundaries: pairing state is `unpaired`, device state is `idle`,
  and LTE/WiFi status is `off`.
- The `BotaDeviceSDK.devices` facade is intentionally smaller than the exported
  compatibility `DeviceManager`: it owns a typed discovery subscription,
  preserves the frozen JavaScript scan filters, connects a selected peripheral
  while the native facade learns its serial identity, reconnects only by an
  expected serial, disconnects, reads current status, and owns a typed status
  subscription. It is an incremental workflow surface, not class parity.
- `BotaDeviceSDK.controls` and the internal `DeviceManager` delegate
  provisioning-state, device-public-key, auth-nonce, API-endpoint, certificate,
  backend-public-key, recording-grant, and time-sync commands to native
  `DeviceControlManager` facades. The controls facade also delegates grant-gated
  recording start/stop, recording-state reads, and one owned recording-state
  stream; Codegen carries only typed results and state. Keep public keys as
  typed native bytes below Codegen and keep certificate chunk framing plus
  recording-control BLE sequencing native. The compatibility owner preserves the
  frozen grant-fetcher overloads, pending-state precedence, state cache
  fallback, and synchronous subscription removal. Authenticated reset and
  reinstall-safe receipt recovery are native-backed, and the exact class surface
  passes as a root export.
- Certificate chunk framing, public-key bytes, grant writes, subscription
  ordering, opcodes, and stop-command pacing remain native; Codegen carries only
  typed text, command results, and recording state. The compatibility owner
  preserves the frozen recording grant-fetcher overloads, pending command
  precedence, state cache fallback, synchronous idempotent subscription removal,
  serialized reconnect ownership, and user-disconnect pause. While
  auto-reconnect is enabled, one native status watchdog reports transport loss
  through a private Codegen event, clears stale connection state, and restarts
  the single serial-strict reconnect loop.

## Reconnect pause

The additive `pauseAutoReconnect(): Promise<void>` stops future retries and
awaits submitted reconnects; preserve frozen `disableAutoReconnect(): void`.
Hosts must fence new work/rearming, inspect and disconnect late connections
before changing scope. See
[the review](../parity/workspace-reconnect-quiescence.md).

## Provisioning and settings

- `BotaDeviceSDK.provisioning` is the native-backed provisioning slice.
  Provisioning material stays nonce-bound: native emits a one-shot request ID,
  serial, nonce, and public device key while the workflow is active; JavaScript
  resolves that request with the API endpoint, device token, and MTU or rejects
  it with an application error. Never split this into a read-then-provision
  sequence. Deprovision is remove-only and must remain separate from factory
  reset, but it is still authenticated: native code writes the decoded
  nonce-bound grant, subscribes to the provisioning result, then writes opcode
  `0x05` and returns the typed firmware result. Destroy and invalidation must
  reject pending material requests and cancel the native provisioning operation.
- The endpoint field and native `API_ENDPOINT` write are retained compatibility
  behavior in the current implementation, not the target environment boundary.
  Firmware treats that characteristic as a no-op; the replacement flow must
  validate the signed firmware/build environment against the Partner backend and
  omit the write. Current conformance is tracked in Bota's private system
  design.
- `BotaDeviceSDK.provisioning.writeConnectionSettings` accepts the frozen
  `DeviceConnectionSettings` shape. JavaScript expands omitted heartbeat,
  power-management, streaming, and flush-interval defaults before Codegen; the
  frozen heartbeat default enables both WiFi and cellular independently of
  `enabled_connections`. Apple and Android then normalize the complete settings
  for the device model and own serialization plus the BLE write. Keep encoded
  settings bytes out of Codegen, and preserve heartbeat channel selection
  independently from upload preference.
- `BotaDeviceSDK.provisioning.readConnectionSettings` performs the
  characteristic read and shared decoding in the native facade. Codegen carries
  only the complete typed settings value; JavaScript restores the frozen
  snake-case field names and filters unknown future connection types.

## Factory reset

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
- The React Native reset broker exposes only the nonce, command ID, binding
  generation, and an encoded grant string. Apple and Android decode the grant
  into native bytes before calling their public `FactoryResetManager`; Codegen
  never carries the destructive payload. Both adapters return the exact command
  and generation completion. When the application supplies a result persister,
  each native host writes its own reset journal, awaits the application
  durable-save callback, and only then reports the save to Rust so receipt
  opcode `0x0A` can be sent. Exact-result replay repeats that application save
  before the receipt. `resumePendingFactoryReset` delegates directly to the
  native receipt-only workflow, which rejects a stale generation before Rust
  starts and cannot request another grant or resend opcode `0x06`.

## Recordings and firmware

- `BotaDeviceSDK.recordings` delegates recording list, transfer, and upload
  ownership to the native facades. Codegen carries metadata, opaque upload
  identifiers, progress, and the native ownership decision only; completed audio
  remains in native storage and JavaScript receives a file path. Only the native
  reducer may authorize Bluetooth fallback. Destroy and invalidation cancel the
  active native recording operation. Preserve the frozen `opus_16k` fallback for
  unknown codec values.
- Upload ownership passes opaque recording, upload, and destination identifiers
  into native code; JavaScript receives progress and the reducer's terminal
  ownership decision but never a destination URL or upload credential.
- Batch recording transfer accepts both plaintext packets and the encrypted
  streaming-AEAD packet family. The shared reducer writes encrypted sessions in
  the backend relay format directly into the native sink and rejects mixed or
  headerless encrypted streams before upload ownership can advance.
- The React Native recording broker maps native recording metadata to the frozen
  JavaScript shape and emits transfer progress as counts only. Apple and Android
  consume their public recording streams behind the TurboModule and return the
  completed native file path together with the actual transfer's E2E-framing
  flag and optional device SHA-256. Relay selection must use that completion
  metadata, not the recording-list encryption flag. The compatibility path asks
  native code to retain the device copy, completes the native file upload, and
  only then sends a typed native confirm for the exact recording. Audio content,
  transfer packets, and sink handles never enter Codegen, and teardown cancels
  the native recording owner.
- `BotaDeviceSDK.ota` accepts a presigned firmware URL plus version and byte
  size. Apple and Android generate the opaque download registration ID,
  calculate CRC32 from the native download bytes after durable storage, and run
  the native OTA workflow. Codegen emits only phase and byte progress; firmware
  bodies never cross JavaScript. Destroy and invalidation cancel the active
  native OTA operation.

## Logs and WiFi

- `BotaDeviceSDK.logs` delegates device-log subscription to the native facades.
  Apple and Android own BLE packet framing, sequence recovery, UTF-8 assembly,
  and cancellation. Codegen emits only complete sanitized `message` and
  `isBacklog` values, which JavaScript maps to the frozen `DeviceLogEvent`
  shape. Subscribe before starting native logs, and stop native ownership
  exactly once when the asynchronous subscription is removed.
- The React Native device-log broker subscribes to the public native log stream
  before starting delivery. Apple and Android retain packet decoding and emit
  only complete sanitized lines through Codegen. JavaScript assigns the frozen
  `debug` level, preserves the backlog marker, and idempotently removes the
  event listener before stopping the native stream.
- `BotaDeviceSDK.wifi` delegates configuration, disconnect, status reads, status
  subscriptions, and device-side scans to the native facades. JavaScript carries
  typed credentials and the encoded application grant but never BLE packet
  bytes. Apple and Android subscribe before result-producing writes, share the
  Rust status and scan decoders, preserve unknown status as frozen `idle`, and
  stop each owned notification stream exactly once.

## Apple adapter

- The React Native Apple pod uses the React Native 0.86 iOS 15.1 floor and
  requires CocoaPods 1.13 or newer. It resolves the exact matching `BotaAppSDK`
  release by default; `BOTA_APPLE_SDK_PACKAGE_PATH` is only for local source and
  CI verification.
- React Native Apple CI selects Xcode 26.3, explicitly installs Ruby 3.3.13
  independently of the runner image, and uses
  `frameworks/react-native/Gemfile.lock` for Bundler 4.1.2, CocoaPods 1.16.2,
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
  `BotaDeviceSDKAppleSecurity` owns one-shot provisioning continuations and
  cancels them during teardown. Objective-C++ translates generated-spec promises
  and must subclass `NativeBotaDeviceSDKSpecBase` before emitting Codegen
  events.
- A separate actor owns scan and status collection and cancels status before a
  connection transition or destruction. Objective-C++ implements only the
  generated TurboModule spec, typed discovery, status, recording-state,
  provisioning, and reset-grant event emission, and promise conversion. The pod
  uses React Native 0.86's iOS 15.1 floor and resolves the exact matching
  `BotaAppSDK` release; the local package-path override exists only for source
  and CI builds. A disposable Objective-C++ and Swift CocoaPods application
  compiles and links the complete native chain.
- A separate remote-resolution gate confirms that the default package URL
  resolves the synchronized immutable release.

## Android adapter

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
  emit only progress, and return the completed native path plus actual transfer
  E2E and optional SHA-256 metadata. Never infer relay ownership from the
  recording-list encryption flag. React Native batch sync retains the device
  copy and sends the exact native confirm only after upload succeeds.
- Keep React Native device-log stream ownership in `BotaDeviceSDKAndroidLogs`.
  It owns one native collector, contains asynchronous stream failures, and stops
  that collector during explicit removal, destroy, or React Native invalidation.
- Keep React Native Android provisioning and factory-reset material ownership in
  `BotaDeviceSDKAndroidSecurity`. Request IDs are one-shot, material is copied
  into the public Android facade, factory-reset result persistence must resolve
  before the native receipt can be written, and destroy/invalidation cancels
  pending deferred values plus both active native workflows.
- A checked-in React Native 0.86.3 Gradle consumer regenerates Codegen, runs
  lifecycle unit tests and lint, and assembles the adapter against the exact AAR
  reconstructed from the immutable local Maven payload.
