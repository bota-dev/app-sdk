# Contributing

## Before You Start

Read [AGENTS.md](AGENTS.md), [ARCHITECTURE.md](ARCHITECTURE.md), and the active
implementation plan. Protocol and security changes require maintainer review
against Bota's private normative specifications before merge; contributors do
not need access to those documents to open an issue or propose a change.

## Development Workflow

1. Write a focused failing test.
2. Run it and confirm the expected failure.
3. Implement the minimum behavior needed to pass.
4. Run formatting, linting, license, and affected test suites.
5. Update fixtures, compatibility data, and documentation.
6. Commit one coherent behavior change.

## Post-Implementation Design Review

Before reporting completion, compare the result with the current authoritative
design and acceptance criteria. Use the shared `bota-skills:compound-engineering`
skill when available; otherwise perform the comparison directly.

Record each requirement, implementation evidence, verification result, status,
and remaining check in the relevant review or conformance document. Distinguish
source tests from publication, application integration, and physical-device
acceptance. Fix discrepancies within scope and report unavailable checks without
claiming full conformance.

## Documentation

Structure the root README for an application developer: features, platform
selection, installation, a short working example, backend integration, and
links to detailed guides. Verify examples against the public API and keep
install pins aligned with a verified published release.

- Record user-facing version changes in [CHANGELOG.md](CHANGELOG.md), with
  unpublished behavior under **Unreleased**.
- Put detailed API and integration contracts in the platform guides or `docs/`.
- Keep CI runs, artifact hashes, publication retries and physical acceptance
  evidence in `release/evidence/` or the relevant `docs/parity/` review.
- Keep architecture in [ARCHITECTURE.md](ARCHITECTURE.md) and maintainer
  publication procedures in [docs/releasing.md](docs/releasing.md).

## Release maintenance

Follow [the release procedure](docs/releasing.md) before tagging or publishing.
`1.2.0-beta.0` is occupied by an immutable non-Flutter tag and must not be reused.
Historical tags and package artifacts stay immutable.

## CI build time

CI and the dependency license gate run on pull requests and main-branch pushes.
Superseded pull-request CI runs are cancelled, while every main-branch release
candidate run finishes. Tag-triggered release automation remains enabled.

Every CI run ends in the `pr-gate` job, which reports on every pull request.
`Rust and tooling`, `React Native package foundation` and `Web SDK package and
Vite consumer` run on every pull request. The JavaScript runtime, Android,
Apple, React Native Apple, Flutter and Bota Specs jobs run on a pull request
only when a file in their input lists changed. The lists are in the `Select
changed areas` job of `.github/workflows/ci.yml`; a changed path that is in no
list, or a file list that cannot be read completely, selects every job.
`pr-gate` fails when a selected job fails, is cancelled or is skipped.
Main-branch pushes and manual runs always run every job, so use the manual
dispatch for a full run on a branch. When a job starts to read a new path, add
the path to its list in the same change.

Rust jobs cache dependencies using the pinned toolchain and save the cache even
when a later check fails. Caches remain scoped by job. Android's npm cache key
includes both the repository and React Native lockfiles. Apple XCFramework
packaging still compiles in an isolated temporary directory; the Rust cache does
not reuse those temporary build outputs. The maintenance React Native workflow
baseline is checked out under `.ci/`, outside Cargo's `target/`, so Rust cache
cleanup cannot remove it before the tooling checks run. Compare completed Actions
job timings and cache hits after rollout before claiming a measured speedup.
PR and main CI generate commit-specific Apple evidence with
`tools/apple/package-release.sh --evidence-only`; protected release tags retain
the exact root Swift package checksum gate.

## Required Checks

The `Semgrep` workflow's `Scan` check analyzes the eligible repository tree on pull
requests for every target branch, including forks and drafts, and in merge
queues. It uses a pinned OSS scanner without a Semgrep token and retains the
exact commit, scanner identity, rule snapshots, findings and analysis errors.
Findings, analysis errors and zero scanned files fail the check. CodeQL default
setup continues to provide its existing analysis.

This is a tree scan rather than a diff scan; it is not exhaustive all-file or
all-language coverage. Semgrep retains its standard path, Git-ignore, binary
and applicable-language/rule limits, including test/vendor/build/dist defaults
([scope reference](https://docs.semgrep.dev/ignoring-files-folders-code/)).
Ordinary analysis retains a 1,000,000-byte target bound and 30-second rule timeout.
The generated production JavaScript runtime has a separate required component
with a 5,000,000-byte bound and finite 300-second rule timeout. Its exact
source bytes and SHA-256 are recorded, and omission from the analyzed paths or
source drift fails `Scan`. Exceeding that bound requires another scope review;
the generated code is not rewritten to satisfy the analyzer.
One expensive three-positive-clause rule can complete through a same-engine
necessary-clause proof. The exact original rule hash and shape are guarded.
Its mandatory positive clause runs unfiltered with suppression comments disabled
on the complete unchanged runtime. Zero matches prove that conjunction cannot
match; any match retains the original full rule. Errors, skips, missing input,
byte drift or an unrecognized rule block completion. Original/derived/effective
rule bytes, execution profiling and the decision remain in the artifact.
Prerequisite matches are applicability evidence, not vulnerability findings.

Source-specific audit annotations are bound to the exact source hashes in the
inline workflow policy and `.github/sast-reviewed-findings.json`. Changed
annotated source or a missing review ledger fails the guard. Historical source
without these annotations receives an ordinary scan without applying current
audit dispositions.

The canonical `platforms/android/gradlew` uses POSIX syntax the Semgrep parser
does not support. Only that exact file is routed to pinned ShellCheck static
analysis in the same check. Its original SHA-256 is enforced before and after
analysis, and all ShellCheck findings and errors fail. A wrapper update requires
reviewing this exception and its recorded hash; the wrapper is never executed
by either analyzer.

Manual scans may select an immutable 40-character `revision`. Such a scan is
retrospective evidence using the recorded current scanner and rules; it does
not establish that the original pull request passed SAST before merge.
Revisions without the required generated runtime fail scan applicability.

```bash
npm ci
npm run check
cd frameworks/react-native && npm ci && npm run verify
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

The React Native development build overrides glob to 15.0.20 only under
react-native-builder-bob 0.43.0. The lockfile resolves minimatch 11.0.31
and @isaacs/nonrecursive-glob-match 1.1.14. This addresses
[GHSA-w4g8-mp59-hhc3](https://github.com/advisories/GHSA-w4g8-mp59-hhc3)
and [GHSA-p9q2-3w37-w9wr](https://github.com/advisories/GHSA-p9q2-3w37-w9wr)
while retaining the [pattern amplification regression](https://github.com/advisories/GHSA-g3hv-75wg-m249).
Recheck this scoped override when upgrading Bob. Remove it once Bob supports
a patched glob directly and the locked build passes the same checks.
Keep ws and both semver lines within the ranges declared by their parents.
The patched versions are [ws 7.5.16](https://github.com/advisories/GHSA-25qv-j4h4-x525)
and [semver 6.3.2 and 7.8.6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6).
Check nested Babel copies as well as the top-level versions.

The source CI uses the Node 22 installation's npm for frozen installs. Also
check the declared npm 12.0.2 profile without changing either profile's guards.
The build-glob regressions check pattern-amplification bounds, real glob
selection and compiler refusals. The normal build, Codegen, generated-core
provenance and packed-package checks remain required when updating this tooling.

Web facade changes use Node.js 22+, npm 12.0.2 for packing, and Playwright
1.63.0 with only Chromium installed under `target/playwright-browsers`. Run the
single complete local gate rather than testing a source-linked consumer:

```bash
PLAYWRIGHT_BROWSERS_PATH="$PWD/target/playwright-browsers" \
  npm run web:verify
```

That command builds the WASM package, runs the Web unit/type/package suites,
packs one tarball, installs only that artifact into the Vite consumer, and runs
automated Chromium with deterministic fake Bluetooth. It does not prove a real
device. The test-only browser explicitly enables Blink's `WebBluetooth`
feature so Linux exposes the native `BluetoothUUID` validator used at the
fake GATT boundary. A consumer preflight checks that validator; do not replace
it with a permissive UUID mock or change users' browser settings.
Release acceptance separately follows
[`docs/testing/web-physical-device.md`](docs/testing/web-physical-device.md);
never mark a physical row passed from Playwright output, and never run its
state-changing provisioning, settings, WiFi, recording-control, transfer, OTA,
or deprovision cases without the supervised prerequisites in that runbook.

When capability bits become recognized, regenerate the malformed capability
vector with a still-unknown bit. The xtask suite decodes generated negative
capabilities through the shipping Rust decoder to catch stale rejection
expectations. Regenerate Apple/Android vector resources and update their
digest assertions together; historical release evidence remains immutable.

Flutter source changes invalidate the current source candidate's exact package
inventory. After a version is published, keep its `release/examples/VERSION.json`
immutable and use `release/candidates/VERSION.json` for PR/main CI. CI compares
that checked template with the freshly built archive using the same strict
file/hash rules; release `--check` and `--write-example` continue to use the
release example. Before publication, prepare a new unoccupied version and its
release example through the normal release procedure.

For an unpublished synchronized version, source changes also invalidate the
release example's exact package inventory. Regenerate that template from the committed
package source (excluding unrelated working-tree edits), review changed paths
and hashes, and rerun the complete CI candidate gate. Do not loosen template
comparison, reuse an older candidate, or alter a published version's example.

Flutter changes use the repository-local Flutter `3.47.2` and Dart `3.13.2`
toolchain. The wrapper downloads and verifies the official archive under
`target/flutter-sdk`; `BOTA_FLUTTER_HOME` is accepted only when it reports the
same pinned versions. A successful bootstrap removes the downloaded archive
after extraction and verification. Use `tools/flutter/run-dart.sh` for direct
Dart commands and Node `22.23.2` for the package verifier:

```bash
source "$HOME/.nvm/nvm.sh" && nvm use 22.23.2 >/dev/null
tools/flutter/run-flutter.sh pub get --directory frameworks/flutter/bota_flutter_sdk
npm run flutter:verify
tools/flutter/package-release.sh --check
```

The package-release command performs dry-run and local consumer checks only. It
preserves deterministic evidence under `target/flutter-release/` and never
publishes, tags, or creates a release.

The Flutter bridge uses exactly Pigeon `28.0.0`. Regenerate its checked-in
Dart, Swift, and Kotlin outputs only through the pinned toolchain, then run the
drift gate:

```bash
tools/flutter/generate-pigeon.sh
npm run flutter:generate:check
```

React Native Apple changes also require macOS with Xcode 26 and CocoaPods 1.13
or newer. The repository verification environment is locked by the nested
Gemfile:

```bash
cd frameworks/react-native
bundle _4.1.2_ install
npm run test:apple:lifecycle
npm run test:apple:spm-workaround
bundle _4.1.2_ exec npm run test:apple:integration
bundle _4.1.2_ exec npm run test:apple:remote-resolution
```

Android changes require JDK 17, Android SDK 36, build-tools 35.0.0, NDK
28.2.13676358, and CMake 3.22.1.

CI provisions that exact NDK through `tools/android/provision_ndk.py`, records
its revision and resolved compiler, and compiles a small AArch64 object before
using it. A different inherited `ANDROID_NDK_HOME` cannot substitute the runner's
default revision. Normal installation uses `sdkmanager`; its Linux ZipFile
failure alone permits one fresh official r28c download, verified against its exact
size and pinned SHA-256 before CRC validation and unpacking. The SHA-256 pin was
derived from the full official archive after verifying Google's published size,
SHA-1 and every ZIP member CRC. Other installation,
license, checksum and compiler failures remain failures. The original failed
runner archive was not retained, so its specific transport/cache cause is
unproved. Setup logs and identity receipts are retained as CI artifacts.

Run the unpublished package gate with signing credentials absent:

```bash
JAVA_HOME=/path/to/jdk-17 ANDROID_HOME="$HOME/Library/Android/sdk" \
  npm run test:android:foundation
tools/android/package-release.sh --check
tools/android/install-release-repository.sh target/android-release target/android-m2
tools/react-native/test-android-adapter.sh --repository target/android-m2
tools/android/test-emulator-lane.sh --api 26
tools/android/test-emulator-lane.sh --api 35
```

The React Native Android consumer also requires `npm ci` in
`frameworks/react-native`. It checks that the repository AAR is byte-identical
to the packaged release before running Codegen, Kotlin tests, lint, and release
assembly.

The stable compatibility gate uses an API 26 Google APIs `x86` image and an
API 35 Google APIs `x86_64` image. Those exact images require an x86_64 host;
Apple Silicon contributors may run source and package checks locally, but must
use the Ubuntu CI result for the two release emulator claims. Never substitute
an arm64 image and describe it as the stable release lane.

Dependencies with copyleft or source-available licenses are rejected by both
the root and React Native npm checkers and by `cargo-deny`. An exception must
identify the exact observed license and document a completed review; it is not
a general package bypass.
Published Android dependencies additionally require an exact entry in
`protocol/baseline/android-maven-license-policy.json`. Update that review and
the generated SPDX evidence in the same change as any Maven dependency.

Never commit local source links as production dependencies. In particular,
`BOTA_APPLE_SDK_PACKAGE_PATH` is only a source and CI override; the React Native
pod must resolve the exact matching immutable App SDK tag by default. All
released artifacts must match `sdk-version.toml` and the signed release
manifest. Flutter's public Swift package contains no override; its local tests
patch a disposable copy only.
