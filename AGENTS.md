# AGENTS.md

**Keep this file under 32,768 bytes.** Agents load only the first 32 KB, so any
rule after that is missed. Put detail in the documents below, and status, dates
and run numbers in the record that owns them.

This repository is the source of the **Bota App SDK** family: the libraries that
connect customer apps to Bota devices. The future backend-facing **Bota API
SDK** is a separate family. `CLAUDE.md` is a symlink to this file.

## What to read for a task

Read [ARCHITECTURE.md](ARCHITECTURE.md) and the active plan in
`docs/superpowers/plans/` before an architectural change. Then read the document
for your task before you change anything.

| Task | Read first |
| --- | --- |
| Rust core, protocol manifest, host effects, C ABI, speech policy | [Rust core and native ABI](docs/architecture/core-and-abi.md) |
| GATT services, packet layouts, opcodes, firmware integration | [Firmware protocol](FIRMWARE_PROTOCOL.md) |
| Pairing, tokens, grants, deprovision, factory reset, Find, Local Mode, BLE link security | [Device security](docs/architecture/device-security.md) |
| Encrypted Upload v2, staging, receipts, CONFIRM, managed backend | [Encrypted Upload v2](docs/architecture/encrypted-upload-v2.md) |
| Recording control and state, legacy transfer, upload recovery, markers, local WiFi, edits | [Recordings and uploads](docs/architecture/recordings-and-uploads.md) |
| Swift, CoreBluetooth, XCFramework, SwiftPM, CocoaPods | [Apple SDK](docs/architecture/apple.md) |
| Kotlin, BluetoothGatt, JNI, `com.bota.sdk` adapter | [Android SDK](docs/architecture/android.md) |
| Gradle, AAR, dependency locks, licenses, emulator lanes | [Android build and packaging](docs/architecture/android-packaging.md) |
| React Native API, Codegen, native adapters | [React Native package](docs/architecture/react-native.md) |
| `@bota.dev/react-native-app-sdk/runtime`, OS ports, generated JavaScript | [Generated runtime](docs/architecture/react-native-generated-runtime.md) |
| Flutter, Pigeon, Flutter package gate | [Flutter package](docs/architecture/flutter.md) |
| Web Bluetooth, WASM, browser OTA and logs, client presence | [Web SDK](docs/architecture/web.md) |
| Fixtures, workflow traces, frozen API, pinned revisions | [Baselines and fixtures](docs/architecture/baselines-and-fixtures.md) |
| CI workflows, test timing, dependency locks, regenerating the JavaScript core | [CI and test rules](docs/testing/ci-and-test-rules.md) and [CONTRIBUTING.md](CONTRIBUTING.md) |
| Version bump, tag, publication, recovery | [Release rules](docs/release-rules.md), then [Releasing](docs/releasing.md) |
| Tests with a real device | [Apple](docs/testing/apple-physical-device.md) or [Web](docs/testing/web-physical-device.md) runbook |
| Evidence for one correction or feature | `docs/parity/` |
| What a version contains or how it was checked | [CHANGELOG.md](CHANGELOG.md) and `release/evidence/` |

## Rules that always apply

### Ownership

- Rust owns protocol, wire parsing, and deterministic workflow behavior. Do not
  write a second parser, reducer, or retry policy in Swift, Kotlin, Dart, or
  TypeScript.
- Platform transports and lifecycle use OS facilities. Generated React Native
  code reaches narrow installed capabilities through JavaScript host libraries.
- One workflow owns the core engine at a time. Hosts return every callback with
  its original operation, request ID, and cancellation ID.
- Unsupported platform capabilities fail before device state changes.
- Keep protocol facts in `protocol/manifest/`. Do not edit generated constants,
  fixtures, Codegen contracts, Pigeon output, or the generated JavaScript core
  by hand.
- ABI v1 is frozen. Changes to it are additive only.
- The frozen React Native `0.0.65` public API stays exact.

### Security and device safety

- Never commit credentials, tokens, private keys, certificate bodies, or signing
  material. Never log or put them in checkpoints, events, or public errors.
- App SDK code does not use Bota secret API keys. Host apps own authentication,
  authorization, scope, and backend calls. The optional React Native v2 adapter
  calls the customer's authenticated proxy.
- Never infer device identity from an advertised BLE name. Verify the full
  serial over GATT. Every reconnect needs the expected serial.
- Provisioning material and grants are nonce-bound and one-shot. Never split
  provisioning into read, then provision.
- Device tokens are delivered only in the encrypted envelope. Never add a
  plaintext path or a fallback.
- Deprovision and unbind are not factory reset. Deprovision writes the
  application grant before opcode `0x05` and keeps recordings.
- Factory reset needs the dedicated 179-byte envelope with the exact command ID
  and binding generation. Save the result before receipt opcode `0x0A`. Recovery
  sends only the receipt: never a new grant and never `0x06` again.
- Delete a recording from the device only after the exact cloud or application
  confirmation. Any earlier failure or cancellation keeps the device copy.
- Encrypted Upload v2 selection is explicit. It never falls back to a legacy
  profile. Keep `encryptedUploadV2` metadata at `contract_only`, with
  `runtimeWorkflow` and `firmwareAdvertised` false, until the remaining
  firmware, release, and hardware gates pass.
- Native-facade and Dart distributions keep recording bytes, firmware bytes, and
  raw device-log packets off their bridges. Generated React Native uses bounded
  internal ciphertext buffers over scoped file ports.
- If cleanup cannot be proven, keep ownership blocked until a confirmed
  disconnect. Do not start a replacement owner.
- An ACK, an expected disconnect, or a phone Bluetooth toggle does not prove the
  installed firmware version. Read the version back.
- Run a test that changes a real device only from its supervised runbook and
  with its own gate. Never set physical-test variables in CI, and never report a
  skipped test as physical proof.
- When you are not sure about a key, a wire format, or a released version, stop
  and check the code or the owning document. Do not guess.

### Tests and CI

- Write a failing test before production behavior.
- Never add CI-skip markers or bypass a required check. Local verification adds
  to CI and never replaces it.
- CI and License Gate must pass for the exact pushed revision before merge or
  release. Use their manual dispatch when a branch push has no automatic
  trigger.
- Keep the `pr-gate` job name. Never add a workflow-level path filter to CI.
  When a job starts to read a new path, add the path to its input list.
- A dependency or lockfile change can require exact Linux regeneration of the
  JavaScript core. Never edit only its provenance header.
- Tests of async teardown wait for explicit signals. They do not sample timing.

### Releases

- `sdk-version.toml` is the one synchronized SDK version.
- Published tags, packages, and evidence are immutable. Never move, overwrite,
  or reuse a version, and never advance npm `latest` with a beta.
- Never push a release tag until `cargo xtask release verify-tag vVERSION`,
  package verification, and all quality gates pass.
- A release promotes the exact payloads of one successful main CI run. Never
  rebuild silently, use another revision, or choose the latest run.
- A person approves each release. CI never approves one and never creates
  physical-device evidence.
- Source on main, a published package, an installed app, and physical acceptance
  are separate states. Never report one as another.
- Do not switch Demo or Bota One to this repository before the plan's app
  acceptance milestone.

### Documents and change size

- Every behavior change updates fixtures, compatibility data, the owning
  document, and the relevant public documents in the same change.
- Package READMEs, changelogs, and the Flutter package's own `AGENTS.md` are
  published. After a packaged Flutter document changes, regenerate the Flutter
  archive inventory.
- Put user-facing changes in `CHANGELOG.md`, architecture in `ARCHITECTURE.md`
  or `docs/architecture/`, contributor workflow in `CONTRIBUTING.md`, and run
  numbers, hashes, and physical results in `release/evidence/` or
  `docs/parity/`. Do not repeat the same text in two places.
- Do not add private repository links, machine-specific paths, or credentials to
  public files.
- Send firmware integrators to the English
  [FIRMWARE_PROTOCOL.md](FIRMWARE_PROTOCOL.md). Keep it aligned with the
  manifest, and say what is source only and what is released.
- Do not send new SDK work to the retired standalone `react-native-sdk`
  repository.
- Keep commits focused by protocol family or workflow.

## Post-Implementation Design Review

- Before reporting completion, use `bota-skills:compound-engineering` (1.2.5+)
  to compare results with the current authoritative design and acceptance
  criteria. Follow the
  [review requirements](CONTRIBUTING.md#post-implementation-design-review).
- If the skill is unavailable, record each relevant requirement, implementation
  evidence, conformance status, and remaining verification directly. Update
  affected docs and report deviations or unavailable checks without claiming
  full conformance.

## Code map

| Path | Content |
| --- | --- |
| `core/device-sdk-core` | Rust protocol codecs, workflow reducers, models |
| `bindings/device-sdk-ffi` | C ABI v1 for Swift and Kotlin/JNI |
| `bindings/device-sdk-wasm` | WebAssembly bridge for the Web SDK |
| `bindings/device-sdk-js` | Bridge for the generated React Native JavaScript |
| `platforms/apple`, `platforms/android`, `platforms/watch` | Native SDKs and the Watch source product |
| `platforms/apple-speech-livekit` | Optional Apple speech media module |
| `frameworks/react-native` | React Native package, including `/runtime` |
| `frameworks/react-native-runtime` | Private verification fixture; never publish it |
| `frameworks/flutter/bota_app_sdk` | Flutter package |
| `frameworks/web` | Web package |
| `protocol/` | Manifest, fixtures, vectors, workflow traces, compatibility data, baselines |
| `tests/` | Conformance and clean-consumer tests |
| `tools/` | Generation, packaging, release, and `xtask` |
| `release/` | Release schemas, manifests, policy, and evidence |

## Development

- Use npm with Node.js 22 and Cargo with the toolchain pinned in
  `rust-toolchain.toml`.
- Run the commands that apply to the files you changed.

```bash
npm ci
npm run check
npm run test:tooling
npm run test:release
cargo xtask protocol generate --check
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace
npm run sync:android-fixtures
npm run sync:apple-fixtures

# Compare with the reference SDK
npm run baseline:react-native:api -- --sdk-path ../react-native-sdk
npm run test:workflows -- --sdk-path ../react-native-sdk

# Native ABI
tools/ffi-smoke/run-native-c-smoke.sh
tools/ffi-smoke/run-native-swift-smoke.sh

# Apple
tools/apple/test-package.sh
tools/apple/test-consumer.sh
tools/apple/package-release.sh
tools/apple/test-pod-archive.sh

# Android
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

# React Native
(cd frameworks/react-native && npm ci && npm run verify)
(cd frameworks/react-native && npm run test:apple:lifecycle)
(cd frameworks/react-native && bundle _4.1.2_ install)
(cd frameworks/react-native && bundle _4.1.2_ exec npm run test:apple:integration)
# Run only after the matching public tag and Apple archive exist:
(cd frameworks/react-native && bundle _4.1.2_ exec npm run test:apple:remote-resolution)

# Flutter
tools/flutter/run-flutter.sh test frameworks/flutter/bota_app_sdk/test
tools/flutter/test-android-adapter.sh
tools/flutter/test-consumers.sh
npm run flutter:verify
tools/flutter/package-release.sh --check

# Web
npm run web:verify
```

## Commit Attribution

AI commits MUST include:

```text
Co-Authored-By: OpenAI Codex <noreply@openai.com>
```
