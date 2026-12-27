# Android build and packaging

Read this before you change the Android build, AAR contents, dependencies,
licenses, emulator lanes, or Maven packaging. Signing, Central upload, and
recovery rules are in [Release rules](../release-rules.md).

## Toolchain and versions

The Android build foundation uses JDK 17, Gradle 8.13, AGP 8.13.2, Kotlin
2.1.20, API 26 minimum with API 36 compile/lint/test targets, NDK 28.2.13676358,
CMake 3.22.1, and Maven Publish Plugin 0.35.0. Kotlin and coroutines are
compatibility pins for the React Native 0.86.3 floor, so Android lint
intentionally disables only dependency-update advice. Linux CI invokes
`sdkmanager` from Android command-line tools under `$ANDROID_HOME` because
GitHub runners do not guarantee it is on `PATH`.
`platforms/android/gradle.properties` must mirror `sdk-version.toml`;
release-readiness tests reject version or plugin drift.

## Dependencies and licenses

- Android dependencies are locked and SHA-256 verified. The wrapper distribution
  checksum and the `sdk-version.toml`/`VERSION_NAME` equality are enforced.
- Verification metadata must include the pinned AAPT2 artifact for both macOS
  and Linux, plus parent/BOM metadata resolved only by a cold Linux graph, so
  local and GitHub Android builds enforce the same dependency gate.
- `protocol/baseline/android-maven-license-policy.json` is the reviewed license
  authority for published Maven dependencies. Package generation must copy those
  licenses into the SPDX document, and the license workflow must reject an
  unreviewed coordinate, version, or SPDX license.
- Runtime Maven dependencies are an exact set governed by
  `android-maven-license-policy.json`; package verification requires the Gradle
  module, reviewed policy, and SPDX licenses to agree.

## AAR contents

- The release-candidate AAR contains exactly `libbota_device_sdk_ffi.so` and
  `libbota_android_jni.so` for all four supported ABIs.
- The API-26 library declares optional BLE hardware and permissions without
  requesting them, locks and verifies dependencies, and produces deterministic
  unsigned local AAR, sources, Dokka Javadoc, POM, and module metadata.
- Rust and CMake native link steps set a 16 KiB page size explicitly, and
  release inspection verifies every 64-bit ELF load segment is aligned to at
  least `0x4000` before an AAR can proceed.

## Unsigned and protected graphs

- Normal builds may publish unsigned artifacts only to `target/android-m2`;
  signing must remain absent unless `botaProtectedSigning=true` is supplied by a
  protected release environment. The opt-in accepts only the exact string `true`
  and requires password-protected in-memory key material before the raw
  repository exists.
- Keep raw Gradle staging, normalized Central Portal files, and release outputs
  in separate `target/` roots; the signed Portal ZIP must contain exactly the
  inventory's 30 files.
- Android release packaging has separate unsigned and protected graphs. Normal
  builds can publish only to `target/android-m2` and do not register a signing
  task. The exact protected opt-in validates both in-memory signing secrets
  before it declares the separately rooted raw repository. Gradle's signed
  55-file output is checked byte-for-byte, reduced to the canonical 30-file
  Central Portal tree, and archived from a separate complete inventory with
  fixed ZIP metadata. The check-only package builds twice, compares the AAR and
  every native library digest, and emits checksums, SPDX 2.3 evidence, the
  repository license, and a manifest-v2 Android artifact bound to reviewed
  facade evidence rather than Rust-only compatibility claims.

## Emulator lanes in CI

- Android CI packages once, reconstructs `target/android-m2` from that exact
  `target/android-release` payload, passes the immutable repository through the
  React Native Codegen/Kotlin consumer, then runs the API 26 x86 and API 35
  x86_64 emulator lanes. `test-emulator-lane.sh` owns AVD creation, boot
  readiness, fresh installs, animation settings, shutdown, and deletion. It
  exports one lane-local `ANDROID_AVD_HOME` for both `avdmanager` and the
  emulator, bounds ADB attachment, detects exited background emulator jobs, and
  prints the captured emulator output on startup failure. Before either emulator
  starts, all source, frozen-binary, and clean Maven consumers must compile
  against the exact installed candidate repository. Android JUnit
  instrumentation methods must return `Unit` explicitly when an expression body
  could infer another return type. Do not cache AVD state or put signing
  material in ordinary CI.
- Non-publishing CI treats the flat `target/android-release` directory as the
  immutable Android input. It reconstructs an exact local Maven repository, then
  runs source, precompiled legacy, and unrelated public consumers against the
  same AAR on an API 26 Google APIs x86 emulator and an API 35 Google APIs
  x86_64 emulator. AVD state is created and deleted per lane.
- The clean consumer resolves only `dev.bota:bota-app-sdk`. The migration
  adapter's source and precompiled consumers run against the same AAR on API 26
  and API 35.
- Keep Android `WorkflowFixtures` generated from all eight canonical workflow
  suites. `preDebugAndroidTestBuild` must reject stale protocol or workflow
  resources before packaged instrumentation runs.
