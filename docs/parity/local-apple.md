# Offline Apple integration for qualification builds

The [Apple worker](../../platforms/apple/Sources/BotaAppSDK/Core/LocalHost.swift)
uses the [Rust Local adapter](local-mode.md) without an account, HTTP, or an
Online runtime. Only a sandboxed app with an isolated installation directory
and device-only Keychain storage can use this source integration. Unsupported
hosts fail closed. The feature is off in packages and public facades.

Use the [Local v1 interoperability table](../../protocol/local-mode-v1-interop.md)
for the Note and Pin qualification candidate. The host still supplies the
reviewed profile explicitly. Reserved extensions stay disabled.

## Run offline

Cache the locked Cargo dependencies first. On macOS, from the SDK root, run

```sh
export CARGO_NET_OFFLINE=true
tools/ffi-smoke/run-local-apple.sh
BOTA_TEST_LOCAL_APPLE=1 node tools/test-factory-cert.mjs /path/to/manufacturing
```

The first command builds a private module with the Rust feature `local-mode`,
the Swift condition `BOTA_LOCAL_MODE` and the separate C header search path
`bindings/device-sdk-ffi/local/include`. The existing v1 ABI is unchanged.
The second uses the pinned issuer versions from a local checkout. It creates a
temporary CA and test leaves, runs the Rust issuer tests, then drives the same
Swift worker through a synthetic peripheral. It requires no platform credentials.

## Inspect a protected device

Use `.inspectProtection(expectedSerial:)` on its own connection. Read
`snapshot.protection` and `snapshot.serial`. The worker needs no installation
slot. Show revocation, erasure in progress, erasure failure or conflicting
records as advisory states. A report never confirms a wipe or signs in a user.

## Integration

1. Use a user-selected peripheral UUID and an approved local `LocalBoard` with
   `ble: .rc1`, exact SKU, pinned DER root, denied public-key digests, trusted
   time and `commands: LocalBoard.rc1Commands`. The worker rejects older
   assignments that collide with Online AUTH. Never accept configuration from an advertisement.
2. Call `CoreEngineActor.runLocal(peripheralID:board:request:prompt:)` inside the
   integration build with `.bind(expectedSerial:)`. The main-actor callback
   displays four short or long presses and returns promptly. Only the peripheral
   accepts physical input. Cancellation ends this attempt.
3. Save the authenticated serial returned to the caller. After a lost reply or
   restart use `.reconnect(serial:)`. The exact pending slot becomes active
   after the authenticated state read. Only request `.retryPending(serial:)`
   after a clean, expired attempt and explicit user action.
4. Request `.list(serial:)` for a fresh authenticated catalog. Results contain
   recording UUIDs and generations only after the verified end. This operation
   does not import, publish or delete recordings.

Each call owns a fresh driver and connection. Reads start with the protected
security value. The control characteristic requires write with response and
indications. Duplicate UUIDs, simultaneous notify, lost ownership, callback
overflow, changed identity and incomplete state readback all fail closed.
The SDK never silently removes an OS bond. Keychain values bypass JS and
general-purpose effects. All instances lock before exact-value replacement,
write one record and verify the readback. A new container gets a new namespace.

## Evidence and remaining work

| Requirement | Automated check | Still needs hardware |
| --- | --- | --- |
| RC1 assignments | [Interop tests](../../scripts/local-mode-interop.test.mjs) check Local UUIDs, command order in the Rust peer and Apple worker, state bytes, certificate bounds and the first protected reply | Replay the [vectors](../../protocol/vectors/local-mode-v1/README.md) on both boards and confirm the GATT layout |
| Offline bind and restart | Swift worker with temporary Note and Pin identities, lost confirmation, new worker, second installation rejected | Factory readback, protected GATT and four physical presses on both boards |
| Exclusive operation | Cancellation, competing clients, identity replacement and late callbacks in the Apple smoke suite | Service changes and interrupted writes on physical peripherals |
| Durable installation scope | Real file lock and non-backup marker, simulated Keychain backend, concurrent CAS, failed write, missing marker | Signed app entitlements, locked phone, process death, uninstall and restore |
| Only owner can list | Rust MTU 23 catalog tests plus Swift unauthorized request refusal | Direct and legacy device-side denial, protocol assignments |

Neither a new app install nor losing the Keychain item establishes device
erasure. Keep qualification builds separate from shipping binaries.
