# Baselines, fixtures, and the migration rule

Read this before you change a protocol fixture, a workflow trace, a pinned
revision, or the frozen React Native public API.

## Migration rule

- The existing React Native SDK at revision `44ac1221cb71` is the initial
  behavioral baseline. It remains authoritative until the monorepo
  implementation passes the relevant fixture, workflow, native, application, and
  physical-device acceptance gates.
- [`@bota.dev/react-native-sdk`](https://github.com/bota-dev/react-native-sdk)
  remains the production behavioral reference until migration gates pass. The
  Bota workspace normally checks it out at `../react-native-sdk`.
- Capture reference behavior in language-neutral fixtures and compare bytes; do
  not silently reinterpret protocol behavior.
- Standalone React Native maintenance has ended. The
  [retirement decision](../migrations/react-native-sdk-sunset.md) covers that
  package only. Preserve its published bytes and dist-tags, and do not send new
  work to that repository.
- Do not switch Demo or Bota One to this repository before the plan's app
  acceptance milestone.

## Frozen public API

- Keep the frozen public API authority in `reactNativeBaseline` at maintenance
  SDK `0.0.65`. Executable workflow evidence uses the separate
  `reactNativeWorkflowBaseline` pinned to maintenance SDK `0.0.67`; CI must
  check out that exact revision and run its referenced tests. Tag promotion
  requires that exact successful main CI run.
- The semantic TypeScript authority is
  `protocol/baseline/react-native-public-api-0.0.65.json`.
- The semantic contract records 80 exports, expanded type aliases, class static
  APIs, and every reachable public member, including inherited EventEmitter and
  Error instance and static APIs. It excludes private, protected, and
  internal-only declarations. Contract extraction requires dependency
  declarations installed from the npm lockfile, permits only npm's lock-marked
  platform-optional omissions, and validates the baseline package, version,
  source revision, normalized path, and digest as one identity. Protocol parity
  is necessary but does not satisfy React Native compatibility unless the target
  package also matches this surface digest.
- A replacement must match its exported symbols and reachable public members,
  including inherited EventEmitter and Error instance and static APIs, not only
  wire bytes. Capture and verification require the reference SDK's declaration
  dependencies to be installed from `package-lock.json` with `npm ci`;
  unresolved modules, missing required packages, extras, and version drift are
  hard failures. npm may omit packages that the lock marks optional for the
  current platform.
- React Native compatibility requires the frozen public API surface digest in
  addition to protocol fixtures and workflow traces. Internal legacy modules
  outside `src/index.ts` are not part of that public contract.
- React Native baseline metadata must match the contract's package, version,
  source revision, normalized path, and surface digest.
- The React Native baseline comparator must route every operation present in
  `protocol/fixtures`; target-core error codes do not replace frozen JavaScript
  parser messages in those comparison expectations.
- The newer maintenance additions have a separate explicit contract, rather than
  weakening the frozen surface check.
- Native modern presence uses `BotaClientPresenceContext`; compatibility
  `SdkClientContext` is snake_case. See
  [the maintenance baseline](../parity/maintenance-baseline.md).

## Pinned revisions

- Public API baseline: `0.0.65` at `44ac1221cb71`.
- Workflow and maintenance baseline: `0.0.67` at
  `a894a8437d2a09df5841e609ac46170a84d998c7`. The pins are in
  `protocol/compatibility/firmware-compatibility.json`.
- Keep that checkout under the ignored `.ci/` scratch directory, never Cargo's
  `target/`, because the Rust cache action cleans `target/` on a cache mismatch.
- Native migration inputs are pinned separately in
  `protocol/baseline/native-sdks.json`. Apple revision `cd15e545cabb8` and
  Android revision `0f06d2a22c55` provided package shape, public models, and
  idiomatic async conventions as incomplete transport scaffolds. The monorepo
  Apple migration target now passes automated facade and packaging gates, and
  the release coordinator accepted its supervised physical-device matrix for
  `1.1.0`. The pinned Apple repository therefore remains a migration input
  rather than being replaced as accepted authority. Neither native input
  supersedes the React Native behavioral baseline or the Rust workflow
  conformance matrix.
- `npm run baseline:native` verifies exact revisions and refuses unaudited dirty
  checkouts before native source is imported.

## Fixtures

- Language-neutral protocol fixtures live under `protocol/fixtures/`. The
  baseline record under `protocol/baseline/` pins the SDK and firmware
  revisions, source digests, fixture digest, public API digest, and passing test
  counts.
- `npm run baseline:react-native` builds and tests an explicit SDK checkout
  before comparing every applicable fixture and the semantic public API. It
  refuses dirty checkouts unless the audit flag is supplied. The narrower
  `baseline:react-native:api` command verifies only the public API contract.
- Apple `ProtocolFixtures` and `WorkflowFixtures` and Android `ProtocolFixtures`
  are generated. Do not edit these resources by hand.
  `npm run sync:apple-fixtures` and `npm run sync:android-fixtures` only check
  for drift. To write them, run `node tools/apple/sync-protocol-fixtures.mjs`,
  `node tools/apple/sync-workflow-fixtures.mjs`, and
  `node tools/android/sync-protocol-fixtures.mjs` without `--check`.
  `node tools/android/sync-workflow-fixtures.mjs` does the same for Android
  workflows.
- Verified feature coverage and known gaps are recorded in
  `protocol/compatibility/firmware-compatibility.json`. A feature is marked
  supported only when it has both positive and malformed, rejected, or recovery
  fixture coverage. The current matrix proves protocol behavior at the frozen
  firmware `1.0.17` baseline; it does not claim native or physical-device
  support.
