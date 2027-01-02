# CI and test rules

Read this before you change a workflow, a test's timing, a dependency lock, or a
generated artifact. Job selection and build time are in
[CONTRIBUTING.md](../../CONTRIBUTING.md#ci-build-time).

## CI

- Never add CI-skip markers or bypass required checks. Local verification
  supplements CI; it never replaces it.
- Run CI and License Gate for the exact pushed revision, using their existing
  manual dispatch when a feature-branch push has no automatic trigger. Require
  successful CI before merge or release.
- Pull-request CI always ends in `pr-gate` and runs the slower jobs only when
  their listed inputs changed; main pushes and manual runs run every job. Keep
  the `pr-gate` name, never add a workflow-level path filter to CI, and extend a
  job's input list when it starts to read a new path. See
  [CI build time](../../CONTRIBUTING.md#ci-build-time).
- CI uses the pinned `actions/checkout` 7 and `actions/setup-node` 7 lines. Keep
  `workflow_dispatch` plus automatic pull-request and main-push triggers on the
  CI and license workflows. CI concurrency must preserve every main run and
  cancel only superseded pull-request runs.
- Run Android unit tests separately from parallel lint and APK assembly.
- Do not pass `--refresh-dependencies` to an Android consumer build that reads the
  SDK from a local repository. Gradle reads local files directly, and the flag
  asks Maven Central about every library again, which can hit its rate limit.
  Keep the flag for the published SDK (`test-consumer.sh --public`).
- For the React Native upload recovery tests, set `JAVA_HOME` to JDK 17 and
  `ANDROID_HOME` to an SDK with platform 36. After the Android build has
  populated the Gradle cache, run `node tools/react-native/test-upload-backend-android.mjs`.
  The Kotlin compiler needs the platform classes for the Wi-Fi transport.
  The host tests run without Android stubs on the JVM classpath.
- Generate and verify Flutter candidate inventories with the Node version in
  `.nvmrc`. Different compression libraries can produce different archive
  checksums for identical files. Compare both the file inventory and the
  compressed archive. Keep published release manifests unchanged.
- The xtask manifest uses `toml` 1.x; validate future major changes with the
  full Rust and tooling workflow. Keep root TypeScript on 6.x while
  `tools/baseline/react-native-api-contract.mjs` depends on its stable compiler
  API; TypeScript 7 exposes the replacement compiler API only through
  `typescript/unstable/*` and requires a deliberate contract-extractor
  migration.
- A version bump must regenerate the Flutter archive inventory in the matching
  release example, not only replace version strings. Use the canonical packager
  with LF source bytes; Windows archive export needs `core.autocrlf=false`. CI
  compares all packaged file hashes, including Flutter documentation.
- The shared npm license checker scans whichever package invokes it. Its extra
  Android release-tool pin check belongs only to the root
  `@bota.dev/app-sdk-workspace`; nested React Native verification must not be
  required to install root-only ZIP and XML tooling.
- Main CI always runs the complete Flutter source, package, and fresh-consumer
  verification.

## Async and timing tests

- Async teardown and backpressure tests must wait for explicit actor or
  coroutine signals for each phase, including pump entry before asserting a
  flow's `finally` block and separate core/host cancellation completion, instead
  of sampling scheduling-dependent state. Use five-second test-only settlement
  watchdogs around those signals so loaded CI workers still expose real
  deadlocks without creating one-second scheduling races. Non-timeout
  transfer-control tests use a 30-second fixture cleanup deadline because they
  exercise multi-dispatcher teardown after the release build; dedicated timeout
  tests inject their own short deadline, and production retains its one-second
  cleanup contract.
- Android transfer-host success tests must await normal START-stream closure
  after `TransferCompleted` before closing the host. Receiving the final event
  does not settle its producer; assert a closed channel with no failure under
  the existing five-second real-clock settlement watchdog
  (`withContext(Dispatchers.Default)`); the host pump uses `Dispatchers.IO`, so
  a `runTest` virtual deadline can race it. See
  `docs/parity/android-lost-ack-recovery.md` for the controlled teardown
  regression.
- Apple `FakeCoreHost` discovery tests defer their timer until the collector
  sees `deviceDiscovered`. Scan and timer streams run concurrently; eagerly
  firing the fake timer can legitimately complete discovery before a valid scan
  result after a rejected stale event. Preserve stale-event assertions and the
  five-second settlement watchdog; do not change production scheduling to
  satisfy the fixture.
- CONFIRM cancellation tests must start the competing coroutine undispatched
  while the fake write holds the mutex. Checking `isCompleted` after an ordinary
  async launch does not prove entry; releasing the write can otherwise remove
  the session before the cancellation check starts. This is test ordering, not a
  runtime change.
- Keep mutating Android release-readiness tests in independent temporary
  fixtures. They run in parallel, so a fixture name needs an atomic unique part
  as well as the wall-clock time.

## Generated JavaScript core

- Cargo dependency updates require exact Linux regeneration of the ordinary-JS
  React Native core. Adopt unmodified `core.expected.ts` from exact-source Linux
  CI only after every generator input and the artifact SHA-256 match; never edit
  the provenance header alone. New hosted/native checks remain required.
- The generated React Native core provenance includes the root
  package-lock.json. Even a tooling-only fast-uri lock update requires exact
  Linux regeneration and the existing runtime/native/Hermes checks; never edit
  only the embedded source hash.
- The compiler must run on the required Linux toolchain. Do not take either
  stale generated side of a merge: regenerate the shared JavaScript and the
  Apple checksums after main is merged.
- A synchronized version bump regenerates the canonical JavaScript, the Apple
  metadata, and the complete Flutter inventory.
- `THIRD_PARTY_NOTICES.md` and its license texts in the React Native package
  must match the locked crates, JavaScript dependencies, Binaryen and Terser.
  A lock update that changes one of them renames the texts, compares them with
  the new upstream files and updates the index in the same change. The runtime
  fixture keeps an exact copy.
  `tools/react-native/third-party-notices.test.mjs` fails when they differ.

## Tooling locks

- Tooling locks stay at or above fast-uri 3.1.8, shell-quote 1.11.0, and
  source-map-js 1.2.2, which fix known alerts. See the
  [first](../security/2026-10-07-fast-uri.md) and
  [second](../security/2026-10-07-new-alerts.md) security evidence.
- Run the crafted URI/Ajv and existing schema and vector regressions after a
  change to them, and keep the exact-revision CI and release gates.

## Recorded core qualification

One recorded core update changed only the provenance header, for a fast-uri lock
update. It reused unmodified expected output from CI run `40787109785`,
diagnostic artifact `12860435548`. The complete source hash is
`d7154c1cfc78717155dbc2d16214f471a4700bc1f64d98123b4ae7d6b5f8fc0d` and the
expected file digest is
`0ee6b59f09aa9faeb7985e17cd89a4154e23ecb61a96ef84c4192a8015401a8d`.

## Physical evidence

- CI never creates physical-device evidence. Do not set physical-test variables
  in CI, and do not claim physical verification from skipped tests.
- Never equate an ACK, an expected disconnect, or a phone Bluetooth toggle with
  proof of the installed version.
- Use the supervised runbooks: [Apple](apple-physical-device.md) and
  [Web](web-physical-device.md).
