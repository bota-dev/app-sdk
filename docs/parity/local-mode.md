# Offline binding in the Rust core

Enable `local-mode` only for integration with a matching test device. No production profile ships here. Existing Online discovery, provisioning and upload remain unchanged. Mobile and JavaScript packages do not expose this path.

The [experimental wire profile](../../protocol/manifest/local-mode-v1.json) describes the protected control frame and plain binding replies. Only a two-byte bind poll reply with the matching command and status 17 means pending. A successful poll carries a 76-byte offer. The [compatibility matrix](../../protocol/compatibility/firmware-compatibility.json) records the opt-in Rust feature. Use the [RC1 assignments](../../protocol/local-mode-v1-interop.md) for both boards. The integration supplies the agreed command IDs and its trusted certificate policy.

## Native host integration

Use the [Rust entry and compiling example](../../core/device-sdk-core/src/protocol/local_mode/mod.rs). Keep one worker per operation. Allow Bluetooth callbacks and cancellation to run while the worker waits.

1. Select an approved board profile locally. Supply its discovery and control characteristics, `Commands`, factory roots, permitted challenge signing purpose, SKU, offline key denylist and trusted time. Never take policy from the peer. Reject unknown hardware, untrusted time and missing policy. An offline client knows only the revocations in its installed policy.
2. Implement [Gatt](../../core/device-sdk-core/src/protocol/local_mode/transport.rs) on one exclusive connection. Use the existing [link security policy](../../FIRMWARE_PROTOCOL.md#ble-link-security). Android waits for bonding. The protected read can trigger pairing on Apple. Scope queued operations to that generation. Allow 60 seconds for the initial probe. Confirm indications and write with response. Report the smaller of ATT MTU minus three and the platform limit. The core fragments control messages, allows 10 seconds of inactivity per operation and caps chain retrieval at two minutes. Cancel promptly on link or permission loss. Firmware must independently enforce access on every path.
3. Back [SecureSlots](../../core/device-sdk-core/src/protocol/local_mode/storage.rs) with installation-only storage. Serialize conditional writes across all writers and return success only after durable commit. Keep values native. Exclude them from backups, generic effects, diagnostics and plugin settings. On Apple isolate non-synchronizing ThisDeviceOnly Keychain entries by installation, including reinstall. On Android bind Keystore encryption to the slot name and use atomic files in no-backup storage. A locked or damaged slot must return an error. Refuse hosts without isolation.
4. Call `LocalTransport::connect` with `Intent::Bind` for a clean device chosen by the user. Compare the full serial if supplied. Show the four presses only after verification. Firmware checks the physical input and grants one attempt. Four binary inputs have only 16 patterns. Concurrent pairing and the OS pairing method need physical evaluation before enabling user data.
5. On success, retain the serial for reconnect. Use `refresh_state` for current permissions and `list_recordings` for one complete verified catalog. An empty catalog also requires an authenticated end event. Dropping the handle closes this link. No recording bytes are transferred or deleted. Keep Local out of Online startup, recovery and upload queues.

## Read-only diagnosis

Call `transport.inspect_protection(&policy, commands, expected_serial)` on a fresh
encrypted connection. It accepts only legacy state 3 plus Local v1, no active
owner, phase 3 and reason 1–4. The SDK checks the public factory chain and exact
serial and rereads discovery before returning. No prompt or secure slot is used.
A report cannot establish live possession of the factory private key, authorize
a new claim or clear an old credential. Reject all-zero IDs and secrets on both
the offer and stored-record paths. A damaged record must never appear absent.

## Trust and recovery

The core validates the pinned ECDSA P-256/SHA-256 factory path and exact leaf identity, then verifies possession over a fresh transcript during binding.

For a qualified board and batch, set `FactoryPolicy.signing_purpose` to `DEVICE_IDENTITY_SIGNING_OID`. This is the only accepted value. Hosts using a placeholder OID must update their policy. The leaf must contain only the device identity signing EKU (`2.25.23724691111113583587961337807395349098`). The verifier checks the full DER value, including its 128-bit UUID arc. A CA may omit EKU. If present it must declare the same single use. A legacy `clientAuth` certificate (profile 1), a mixed-use leaf or a missing leaf EKU stops binding before the physical prompt.

Provisioned HTTPS credentials have no role here. The device creates a separate random binding credential. Possession of a copied credential would grant the same access, so the native host and its storage are trusted.

| Observation | Host action |
| --- | --- |
| Secure save or readback fails | Report failure. The SDK withholds confirmation. Preserve any pending record. |
| Confirmation response, process or promotion is lost | Open a fresh link and use `Intent::Reconnect` with the exact serial. An authenticated owner and state read promotes a pending record. Never repeat the old confirmation. |
| Previous attempt expired and the device is still clean | After explicit user action, `RetryPendingBind` requires the same identity, a fresh physical offer and an atomic replacement of the exact pending record. |
| Different leaf, committed slot, conflicting ownership or uncertain reset | Preserve the record and stop. A clean discovery read cannot authorize clearing an active slot. Use the [separate retirement workflow](local-reset.md) for a pending authorized operation. |
| Session expires, a frame is corrupt or a catalog is incomplete | Discard the session and partial results. Reconnect explicitly. Never switch to Online as a recovery step. |

## Factory identity acceptance

- [x] Verify the manufacturing encoding offline. The [binding test](../../core/device-sdk-core/src/protocol/local_mode/workflow/tests.rs) uses a single in-memory test CA and the simulated device key. The [test runner](../../tools/test-factory-cert.mjs) generates ephemeral certificates with `buildAuthorityCertificate` and `buildDeviceCertificate` in [Manufacturing #255](https://github.com/bota-dev/manufacturing/blob/d93e0394af106828b94f2db9a4db9cc823de9e9a/amplify/functions/shared/factory-identity.ts) and the [previous issuer](https://github.com/bota-dev/manufacturing/blob/656fb419ae9eaa64e24e94ac73af438c732dbbb4/amplify/functions/shared/factory-identity.ts). The test binds `TEST000001` with `NOTE` and `PIN-C-US` separately. A wrong SKU, invalid proof or the old leaf fails before prompting or storing a credential.
- [x] Reject a wrong root, revoked key, untrusted time, serial mismatch, and missing, malformed, mixed or duplicate signing purposes. See the [chain tests](../../core/device-sdk-core/src/protocol/local_mode/identity/tests.rs).
- [ ] Qualify each Note and Pin board, build and batch with the pinned production root, signed station readback, offline time policy, private key isolation and physical pairing evidence. Track [Manufacturing #248](https://github.com/bota-dev/manufacturing/issues/248) and [Bota #797](https://github.com/bota-dev/bota/issues/797).
- [ ] Independently verify the factory chain and signing use in the Online activation service for profile 2. The Local SDK only verifies offline binding.

Run the cross-repository test with Node 22.13+ and a Manufacturing checkout containing both issuer revisions. The runner reads the pinned Git objects, generates a fresh test CA, runs the opt-in Rust workflow test, and removes the temporary directory. It requires no KMS access or production configuration.

```sh
node tools/test-factory-cert.mjs /path/to/manufacturing
```

## Verification boundary

The [Apple qualification host](local-apple.md) exercises the native callbacks
without adding a shipping entry point.

Run `cargo test -p bota-device-sdk-core --features local-mode --lib local_mode` and `cargo test -p bota-device-sdk-core --features local-mode --doc`.
The [simulated peripheral](../../core/device-sdk-core/src/protocol/local_mode/workflow/tests/transport.rs) exercises the public adapter at MTU 23, lost confirmation, store reopen, a second installation and authenticated catalog delivery. It cannot establish board entropy, physical button behavior, OS storage durability or device-side denial of direct and legacy requests.

Before exposing this in a shipping facade, qualify the board and factory profile, freeze wire assignments, qualify native Bluetooth and protected storage on the intended OS, and exercise competing clients and interrupted commits on hardware. Keep secrets out of serialized bridge payloads. No production certificate, default command mapping or mobile ABI change is included.
