# Release rules

These rules always apply to a release. The step-by-step procedure, setup, and
history are in [Releasing](releasing.md). Read both before you create or push a
tag.

## Current state

Do not copy the current version into a guide. Read it from:

- `sdk-version.toml` for the source version
- [CHANGELOG.md](../CHANGELOG.md) for behavior by version
- [GitHub Releases](https://github.com/bota-dev/app-sdk/releases) and the
  package registries for what is published
- `release/evidence/` for what was checked

Source on main, a prepared version, a published package, an installed app, and
physical acceptance are five different states. Never report one as another.

## Versions and tags

- Every published App SDK artifact uses the exact semantic version in
  [`sdk-version.toml`](../sdk-version.toml). Release tooling rejects a package
  or manifest with a different version.
- Tags use `vVERSION`. Never push a release tag until
  `cargo xtask release verify-tag vVERSION`, package verification, and all
  quality gates pass.
- Create annotated release tags only from the `release-candidate-<commit>`
  inventory emitted by successful main CI. That inventory binds the Apple,
  Android, React Native, Web, and Flutter candidates. A four-platform inventory
  is not taggable. The tag workflow must retrieve that exact CI inventory, check
  every payload against it, and preserve its digest. Local builds are preflight
  evidence, not release identity.
- Published tags, packages, and evidence are immutable. Never overwrite, move,
  or reuse them, and never advance npm `latest` as part of a beta.
- A version bump must regenerate the Flutter archive inventory in the matching
  release example.
- Tagged packaged documents keep their original candidate wording. Record
  current status in the nonpackaged release evidence, and regenerate the Flutter
  inventory after any packaged document change.

## Occupied versions

- `1.2.0-beta.0` is occupied by immutable non-Flutter source and must not be
  reused. The Flutter gate refuses it.
- `v1.2.0-beta.1` to `v1.2.0-beta.6` were tagged and their releases failed.
  `v1.2.0-beta.1` and `v1.2.0-beta.2` failed in their workflows; beta.2 stopped
  on a candidate-inventory projection that dropped `schemaVersion`. For
  `v1.2.0-beta.3` only Central published; its 30 file hashes are verified, but
  it is not a complete release. `v1.2.0-beta.4`, `v1.2.0-beta.5`, and
  `v1.2.0-beta.6` are unpublished.
- `v1.2.0-beta.7`, `v1.2.0-beta.8`, `v1.2.0-beta.9`, `v1.2.0-beta.10`, and
  `v1.2.0-beta.11` are partially published. See
  [the existing release line](releasing.md#existing-release-line) for the
  causes.
- `2.0.0-beta.2` and `2.0.0-beta.4` are occupied and partially published.
  `2.0.0-beta.3` has an immutable tag. `2.0.0-beta.24` has a tag but no GitHub
  Release and no npm package.
- Before you choose a version, check its Git tag, GitHub Release, and every
  registry.

## Manifests and names

- New release evidence uses manifest version 2 with `sdkFamily` set to
  `bota-app-sdk`; each artifact's `platform` and `packageIdentifier` must match
  the public matrix in `README.md`.
- Customer-facing packages use the public names in `README.md`.
  `bota-device-sdk-core`, `bota-device-sdk-ffi`, `BotaDeviceSDKC`, and
  `bota_device_sdk_v1_*` remain internal implementation names; the Rust crates
  are not published to crates.io by this workflow.
- Release manifest version 2 identifies the public family with
  `sdkFamily: "bota-app-sdk"` and requires every artifact's `platform` and
  `packageIdentifier` to match the public matrix in [README.md](../README.md).
  It also pins the source revision, firmware compatibility range,
  protocol-fixture digest, artifact checksums, and artifact capability sets.
  Version 1 remains accepted for immutable published evidence. An artifact is
  not publishable unless it appears in a validated manifest and its version
  matches `sdk-version.toml`.
- Preserve package names, runtime APIs, native, Codegen, and Pigeon identities,
  and storage namespaces. See
  [the name migration](migrations/app-sdk-package-names.md).
- Add Android to `publishedFacades` only after Central reports `PUBLISHED`,
  every remote byte matches the signed inventory, and both public emulator
  consumers pass.

## Approval

- A person approves each tagged release. With the repository variable
  `SLACK_SDK_PRODUCTION_APPROVAL_ENABLED` set to `true`, a tag push waits for
  the signed Slack approval of the exact preserved candidate. Otherwise the
  `release-approval` environment is the approval.
- The manual recovery jobs in `release.yml` run only while that variable is not
  `true`. They use `release-approval`.
- The `release` environment holds publishing secrets, tag/main restrictions, and
  registry OIDC identity. It has no second reviewer gate.
- See
  [the Slack route](releasing.md#staged-signed-slack-sdk-approval-activation).

## Promotion from CI

- Tagged releases promote all five payloads from the exact successful main CI
  run named by `Candidate-Run-ID`, together with the existing
  `Candidate-Inventory-SHA256`. `tools/release/promote-ci.mjs` validates the
  CI/License identities, unexpired artifact IDs/digests, and every inventory
  file. Never use a different revision, silently rebuild, or choose the latest
  run. Preserve the original CI artifacts through completion. Signing uses
  `tools/android/sign-preserved.mjs`, not a native rebuild; the ephemeral-key
  production signer/normalizer test runs in CI's Android lane.
- The tag workflow downloads the CI inventory, compares its native subset before
  any publication, publishes and verifies the immutable Apple asset and
  CocoaPod, runs clean public SwiftPM, CocoaPods, and Maven consumers, then
  verifies the promoted Flutter subset. Public archive normalization and
  per-file hashes must match before synchronized release completion.

## npm

- The React Native package is packed with the exact npm CLI declared by its
  `packageManager` field. The tarball is uploaded as release evidence, included
  in the annotated tag's candidate inventory, and published only from the
  protected `release.yml` environment through npm OIDC trusted publishing. A
  rerun first compares the registry `dist.shasum` with the candidate tarball, so
  an uncertain publish is recoverable without attempting to replace an immutable
  npm version. The npm package trusts `bota-dev/app-sdk`, `release.yml`, and the
  `release` environment; no long-lived npm write token enters GitHub Actions.
- Never run checkout-free `gh release` commands without an explicit repository.
  Preserve the native manifest by attaching Flutter's as
  `flutter-release-manifest.json`.

## Android signing and Central

- Ordinary CI and local builds hold no signing material. See
  [Android build and packaging](architecture/android-packaging.md).
- The protected Central publication uses only `MAVEN_CENTRAL_USERNAME`,
  `MAVEN_CENTRAL_PASSWORD`, `SIGNING_IN_MEMORY_KEY`, and
  `SIGNING_IN_MEMORY_KEY_PASSWORD`. Persist the deterministic bundle, inventory,
  and `central-portal-state.json` on the draft GitHub Release before upload. A
  missing public POM is never an idempotency signal: resume by the recorded
  deployment UUID and state, and use the protected recovery dispatch after any
  uncertain initial upload.
- PGP signatures include their creation time, so a protected rerun must not
  rebuild or replace the preserved Central ZIP. Uncertain deployments resume by
  UUID without another upload. A confirmed `FAILED` deployment may be superseded
  only through `centralRecoveryMode=retry-failed`, which verifies the failed
  UUID and re-uploads the exact preserved ZIP under a fresh state record
  containing `retryOfDeploymentId`. Recovery also requires the original tag
  workflow `releaseRunId`; it downloads the Apple, Android, React Native, and
  Web platform artifacts, matches their subset of the five-platform candidate
  inventory, then completes npm, the native-bootstrap GitHub prerelease, and the
  public Apple and Android consumer gates. Central recovery never rebuilds or
  publishes Flutter.
- `PENDING`, `VALIDATING`, `VALIDATED`, and `PUBLISHING` resume from that
  record; an uncertain initial upload stops until an explicit protected recovery
  supplies the matching Portal UUID.
- Publication is claimed only after all 30 public Maven file URLs match the
  signed inventory and unrelated API 26 and API 35 consumers run it. When
  Central serves an HTML directory index, the verifier also rejects missing or
  extra entries; an absent index is not evidence that the published files are
  absent.

## CocoaPods

The podspec uses an HTTP source with the archive digest and no
`prepare_command`: Trunk forbids install-time scripts in new pods.

## Flutter publication

Flutter pub.dev publication is a job in `release.yml` after the public native
consumers. Every retry runs `tools/flutter/prepare-publication.mjs`; only a
registry 404 permits upload, and an occupied version must match exactly. Keep
the official pinned Dart OIDC setup action, tag-push event, `release`
environment and checksum-pinned Flutter wrapper. Extract the preserved archive
outside the Git checkout and enforce its dependency lock. Final public archive
verification still gates completion. Historical tags retain their separate
publisher; a newer main workflow does not repair beta.4 automatically.

## Beta.4 recovery

- After the single-approval cutover, only the main-only `recover-beta4.yml`
  controller may resume its two pinned historical runs, following its own
  `release-approval` gate. See `docs/releasing.md`; never directly rerun the old
  publishers or report synchronized publication before both workflows pass.
- GitHub may temporarily omit carried prerequisite jobs after accepting a rerun.
  Poll the pinned attempt and wait for those results; never treat missing gates
  as passed or weaken the strict preflight/completed-run checks.
- The main-only `recover-beta4.yml` controller is the explicit approval-gated
  exception for beta.4's two pre-cutover tag-push runs. It pins their identities
  and artifacts, resumes only failed CocoaPods/Flutter stages, and requires the
  original public-consumer and synchronized-completion checks.
