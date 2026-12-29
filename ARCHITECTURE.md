# Architecture

**Keep this file under 32,768 bytes.** Put the detail of one part in its own
document below, and dated status in `release/evidence/` or `docs/parity/`.

## Purpose

`app-sdk` is the source monorepo for the Bota App SDK family. It shares protocol
and workflow behavior between platforms without hiding their Bluetooth and
lifecycle differences.

This file is the public architecture contract. Maintainers also check protocol,
security, and cross-system changes against Bota's private normative design
before merge. Rules for working in the repository are in [AGENTS.md](AGENTS.md).

## Which document describes what

| Part | Document |
| --- | --- |
| Rust core, wire reads, workflow engine, C ABI, workflow evidence | [Rust core and native ABI](docs/architecture/core-and-abi.md) |
| Native speech policy boundary | [Speech policy boundary](docs/architecture/core-and-abi.md#speech-policy-boundary) |
| Packets, characteristics, opcodes, and limits for firmware | [Firmware protocol](FIRMWARE_PROTOCOL.md) |
| Identity, provisioning, token envelope, reset, Find, Local Mode | [Device security](docs/architecture/device-security.md) |
| Encrypted Upload v2 and the managed backend adapter | [Encrypted Upload v2](docs/architecture/encrypted-upload-v2.md) |
| Recording control, legacy transfer, upload recovery, markers, local WiFi | [Recordings and uploads](docs/architecture/recordings-and-uploads.md) |
| Apple SDK | [Apple SDK](docs/architecture/apple.md) |
| Android SDK | [Android SDK](docs/architecture/android.md) |
| Android build and Maven package | [Android build and packaging](docs/architecture/android-packaging.md) |
| React Native package and native adapters | [React Native package](docs/architecture/react-native.md) |
| Generated JavaScript for React Native | [Generated runtime](docs/architecture/react-native-generated-runtime.md) |
| Flutter package | [Flutter package](docs/architecture/flutter.md) |
| Web SDK | [Web SDK](docs/architecture/web.md) |
| Frozen API, fixtures, and pinned revisions | [Baselines and fixtures](docs/architecture/baselines-and-fixtures.md) |
| Watch source product | [Watch guide](platforms/watch/README.md) |
| Client presence | [Client presence](docs/client-presence.md) |
| Recording edits | [Recording editing](docs/recording-editing.md) |
| CI and test design | [CI and test rules](docs/testing/ci-and-test-rules.md) |
| Release design and procedure | [Release rules](docs/release-rules.md) and [Releasing](docs/releasing.md) |
| Decision on the host boundary | [ADR 0001](docs/adr/0001-command-event-host-boundary.md) |

## The parts

```text
Host application: accounts, authorization, backend calls, screens
      |
Public API   Swift | Kotlin | React Native | Flutter (Dart) | Web (TypeScript)
      |                         |              |
      |            native SDKs or generated JS |
      |                                native SDKs
      |
Hosts        Bluetooth, files, secure storage, network, timers, lifecycle
      |  commands and events in, effects and notifications out
Bridges      C ABI v1 (Swift, Kotlin/JNI) | WASM (Web) | generated JS (RN /runtime)
      |
Rust core    protocol codecs, workflow reducers, retries, checkpoints, errors
```

A Bota device talks to the platform host over Bluetooth. An optional local WiFi
path carries the same encrypted recording transfer.

## Boundaries

- Rust owns wire parsing, serialization, cryptographic envelopes, deterministic
  workflow state, retries, checkpoints, and stable errors.
- Swift/CoreBluetooth, Kotlin/BluetoothGatt, and TypeScript/Web Bluetooth own
  platform integration. C#/WinRT GATT is planned for Windows.
- React Native has two entries. The default entry delegates protocol and file
  operations to the Apple and Android SDKs through Codegen. The `/runtime` entry
  runs JavaScript generated from the Rust core over versioned OS ports and does
  not evaluate native modules.
- Flutter delegates to the Apple and Android SDKs through Pigeon.
- The host application obtains grants, device tokens, and presigned upload
  targets. The SDKs are not a general Bota API client.
- The optional SwiftPM Watch product maps cloud recording commands through
  customer-configured HTTPS routes. It has no binary core and owns no account,
  screen, or business workflow. Customers keep login, authorization, device
  selection, retry decisions, and lifecycle.
- A remote action keeps one backend command identity across every transport. The
  SDK relays opaque authority and device receipt or result evidence. It does not
  create a second identity.
- Public package and module names follow the matrix in [README.md](README.md).
  Internal Rust crates, C ABI artifacts, paths, and symbols keep their
  `device-sdk` names.
- Firmware, Demo, Bota One, Portal, and backend services stay in their own
  repositories.

## Core and platform split

Every workflow has the same shape:

```text
application -> command -> Rust reducer -> effect (request ID, cancellation ID)
                              ^                     |
                              |                     v
                        host event  <----  platform host does the work
                              |
                              v
                 typed notification or terminal result -> application
```

- The core checks host capabilities before it builds an effect.
- One command owns the engine at a time. A stale callback, a second owner, or a
  wrong cancellation ID is rejected.
- A checkpoint holds workflow state only. It never holds credentials, URLs, file
  paths, private keys, or recording data.
- The core names files, downloads, and application material by opaque IDs. The
  host holds the real resources and removes the registration at every terminal
  result.
- Native bridges copy each Rust-owned output and free it exactly once.

## Main flows

### Connect

A user-selected device is connected, and its identity is learned from a fresh
serial read. A known device or a reconnect must match the expected serial. Saved
peripheral IDs, addresses, and names are only hints for finding candidates. A
device is published to the application only after Rust reports the verified
serial.

### Provision

The core reads the connection nonce and the device public key, then asks the
host for material under an opaque ID. The application gets that material from
its backend. The device token travels only in an encrypted envelope. The core
subscribes for the result before it writes, and clears its buffers at the end.

### Transfer a recording

The core orders truncate, append, checkpoint, final integrity check, final ACK,
and device delete. The host owns the durable file. A device copy is deleted only
after the upload is confirmed.

### Encrypted Upload v2

```text
fresh capability -> application selects material -> signed START
  -> windows saved to a protected file, then acknowledged
  -> opaque file and manifest staged by the host
  -> signed backend receipt -> CONFIRM -> device cleanup
```

The core sees identifiers, bounds, digests, and checkpoint metadata, not
ciphertext or signed documents. Bota's cloud chooses the storage destination.
The profile stays contract-only in the compatibility metadata.

### Upload recovery

SDK, native, or browser storage owns App-mediated upload recovery and the
durable intent to clean up the device. Backend HTTP stays host-owned. Bytes
sent, verification, cloud commitment, and cleanup are separate phases. This is
the target; current conformance differs by facade.

### Firmware update

The host downloads the image to native or browser storage and computes its
CRC32. The core sends bounded windows, checks the device result, and follows the
expected reboot. The update completes only after the requested version is read
back from the exact device. BLE delivery always restarts at offset zero.

### Factory reset

[FactoryReset](core/device-sdk-core/src/workflow/reset.rs) separates an explicit
request from receipt recovery. Select the target from the original binding.
Online uses the device's TLS stream and a matching authenticated cloud command.
Opt-in Local uses the installation's protected slot and a signed device result.
The [integration guide](docs/parity/factory-reset-modes.md) describes both.

The existing legacy path still saves the exact result of `0x06` before sending
receipt `0x0A`. Deprovision is a separate command that keeps recordings.

## Repository Shape

```text
core/           Shared Rust protocol and workflow core
bindings/       C ABI, WebAssembly, and generated-JavaScript bridges
platforms/      Apple, Android, and Watch sources
frameworks/     React Native, Flutter, and Web packages
protocol/       Manifest, fixtures, workflow traces, and compatibility data
tests/          Cross-platform conformance and clean consumers
tools/          Code generation, validation, and release tooling
release/        Release schemas, manifests, and verification evidence
Specs/          CocoaPods specifications
docs/           Architecture, decisions, guides, reviews, and plans
```

Directories are added only when their milestone starts.

## Versioning

Every published artifact uses the version in
[`sdk-version.toml`](sdk-version.toml). Release tooling rejects a different one.
A release manifest binds each artifact to its source revision, checksums,
firmware range, protocol-fixture digest, and capabilities. Published versions
are immutable.

`protocol/compatibility/firmware-compatibility.json` records which features have
fixture evidence. It does not claim physical-device support.

## Migration Rule

The standalone React Native SDK is the behavioral baseline until the matching
fixture, workflow, native, application, and physical-device gates pass. Its
public API is frozen at `0.0.65`, and its workflow evidence at `0.0.67`. The
revisions and the rules for changing them are in
[Baselines and fixtures](docs/architecture/baselines-and-fixtures.md).

## Security

The host application owns accounts and authorization, the device enforces grants
and signatures, and the backend holds the decryption private keys. The SDK never
receives those keys. An Online reset ends only when the backend has the
authenticated receipt from the physical device. The rules are in
[AGENTS.md](AGENTS.md#security-and-device-safety) and
[Device security](docs/architecture/device-security.md).
