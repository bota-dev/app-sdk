# Flutter package

Read this before you change `frameworks/flutter/bota_app_sdk`. The package also
ships its own agent guide and README; those files are published, so a change to
them changes the package inventory.

## Dart facade

- The public Flutter package is `frameworks/flutter/bota_app_sdk`. One
  `BotaDeviceClient` and `PigeonBotaPlatform` belong to each Flutter engine.
  Dart exposes immutable device, settings, recording, WiFi, OTA, security, and
  error values through manager APIs; it does not own Bluetooth, network
  requests, recording or firmware bodies, workflow checkpoints, or reducer
  decisions. Pigeon carries bounded commands, typed progress, native file paths,
  and request-bound application callback results. Operation, subscription, and
  callback ownership is removed before terminal completion, and destroy is
  terminal and idempotent.
- The Flutter Dart facade owns one `PigeonBotaPlatform` per engine. It uses
  cryptographically random 32-hex bridge IDs, removes pending operation, stream,
  and callback ownership before completion or cancellation, rejects late events
  and callback responses, and makes destroy terminal and idempotent. Dart only
  maps typed Pigeon values; native facades retain every Bluetooth and workflow
  owner.
- Native SDK failures retain their typed error details. Adapter-only failures
  use an exhaustive sanitized projection from native outer bridge codes to
  stable Dart error codes while preserving the operation selected by the public
  Dart call. Unknown outer codes fail closed and native message/detail text is
  never a public branching surface.
- The application supplies provisioning material, factory-reset grants, durable
  reset-result persistence, and firmware sources through one-shot callbacks.
  WiFi and deprovision grants remain exact command inputs. These values may
  cross their request-bound method but never appear in event streams,
  checkpoints, or logs. Batch recording transfer returns a native file path and
  retains the device copy until application upload succeeds and the exact
  confirmation is sent. Native live-audio streaming and Flutter Web, macOS,
  Windows, and Linux targets are not supported.

## Conformance

- Keep Flutter workflow conformance data-driven from all canonical
  `protocol/workflows/*.json` suites. The fake host may translate a fixture's
  already-decided outcome into typed Dart values, but must not implement a
  second reducer. The current gate discovers all 33 canonical traces, replays
  the 29 Flutter-supported traces, and explicitly classifies the four Encrypted
  Upload v2 traces as unsupported.
- The fake emits only each fixture's already-decided typed outcome; Rust remains
  the sole workflow reducer.

## Example application

The Flutter example is a real compact device-management screen. Keep scan,
selected connect, serial-strict reconnect, status, recording list and retained
encrypted batch handoff, WiFi, OTA, remove-only deprovision, and authenticated
reset usable without logging credentials, grants, callback material, URLs,
headers, or recording payloads. Backend stubs fail closed until the application
integrates them. Do not add native live streaming or unsupported Flutter
targets.

## Android plugin

- The Flutter Android plugin uses the application context and one engine-owned
  `SupervisorJob` on `Dispatchers.Main.immediate`. Its process-wide coordinator
  owns native categories by engine, retains poison after failed native stop, and
  releases ownership only on actual terminal cleanup or final shared-client
  destruction. Keep discovered and connected device handles engine-local. Its
  packaged `android/sdk-version.toml` is resolved from the plugin project and
  must match the root version; package verification rejects drift. Run
  `tools/flutter/test-android-adapter.sh` after changing this bridge.
- The Flutter Android plugin delegates every generated Pigeon host operation,
  stream, and callback to `BotaDeviceClient.shared`; it does not duplicate
  native Bluetooth or workflow behavior. Each engine owns a `SupervisorJob` on
  the Android main dispatcher plus private discovered/connected handle
  registries. A process-wide coordinator serializes shared-client configuration
  and owns each native operation category by engine. One-shot and stream-start
  work is registered before suspension, and detach rejects callbacks once,
  cancels and awaits its work, and clears only that engine's registries. Failed
  native stop keeps the category unavailable until native terminal cleanup or
  destruction of the final shared-client lease; collector completion and a
  returned but uninstalled `Flow` are not cleanup evidence.
- The Android plugin build reads the exact version from its packaged
  `android/sdk-version.toml`, resolved from the plugin project rather than the
  consumer build root. Package verification requires that copy to match the root
  `sdk-version.toml`; the build rejects a different Gradle override, requires
  API 26 or newer, and resolves `dev.bota:bota-app-sdk:<version>`. Local adapter
  tests publish the same native Android artifact into the repository test Maven
  directory and configure the plugin from a temporary consumer root before
  compiling it. The consumable plugin does not declare AGP or Kotlin versions in
  its own project because the Flutter application owns that classpath;
  standalone package and adapter-test settings pin AGP 8.13.2 and Kotlin 2.1.20.
  Its build uses the public Android `LibraryExtension` and Kotlin
  compiler-options APIs so the same source compiles in the pinned toolchain and
  the newer toolchain emitted by the pinned Flutter application template.
- A Flutter application owns the Android plugin classpath, so the consumable
  plugin build applies AGP and Kotlin without versions. Standalone plugin and
  adapter-test settings pin AGP 8.13.2 and Kotlin 2.1.20. Keep the build on the
  public `LibraryExtension` and Kotlin compiler-options APIs so generated
  Flutter consumers can compile it with their newer compatible toolchain.

## Consumer gate

- `tools/flutter/test-consumers.sh` generates disposable full iOS and Android
  applications, validates Bluetooth permission declarations, rebuilds exact
  local Apple and Android artifacts, uses an isolated Gradle cache, and requires
  fresh release outputs. The `dev.bota` Maven group must be exclusive to the
  fresh local repository. Never weaken the gate to accept stale output or a
  remote native substitute. GitHub's pinned macOS runner does not provide
  ripgrep, so this shell gate must use runner-provided tools such as `grep` or
  install any additional command explicitly in the workflow.
- Release-consumer verification generates a complete fresh iOS/Android Flutter
  application, copies in the maintained example and platform permissions,
  rebuilds local native artifacts, reserves the `dev.bota` Maven group for the
  fresh local candidate, resolves the local Apple package, and requires new
  release outputs. The temporary consumer and its isolated Gradle cache are
  deleted after each run, so stale application outputs cannot satisfy the gate.

## Package gate

- `tools/flutter/package-release.sh --ci` is the automatic PR/main verification
  path. It runs the complete non-publishing Flutter and fresh-consumer gates.
  For the occupied `1.2.0-beta.0` it emits `candidate-ready=false` and leaves no
  Flutter release directory. For any later synchronized version it emits
  `candidate-ready=true` and preserves the candidate.
- `tools/flutter/package-release.sh --check` is the strict non-publishing
  release gate. It must refuse the occupied `1.2.0-beta.0`. It preserves only
  deterministic archive, inventory, lock, license, dry-run, consumer, and
  manifest evidence under `target/flutter-release`.
- Public Flutter Apple metadata has no local override; source gates patch only
  disposable Swift package copies. The archive verifier must reject links,
  traversal, extras, credentials, generated/build output, and raw, normalized,
  or per-file checksum drift.
- CI and tagged publication use the same extracted-archive helper with the
  preserved library lock. Excluded example locks are not required.
- Publication rules are in
  [Release rules](../release-rules.md#flutter-publication).
