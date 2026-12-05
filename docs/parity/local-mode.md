# Offline binding in the Rust core

Enable `local-mode` only for integration with a matching test device. No production profile ships here. Existing Online discovery, provisioning and upload remain unchanged. Mobile and JavaScript packages do not expose this path.

## Native host integration

Use the [Rust entry and compiling example](../../core/device-sdk-core/src/protocol/local_mode/mod.rs). Keep one worker per operation. Allow Bluetooth callbacks and cancellation to run while the worker waits.

1. Select an approved board profile locally. Supply its discovery and control characteristics, `Commands`, factory roots, permitted challenge signing purpose, SKU, offline key denylist and trusted time. Never take policy from the peer. Reject unknown hardware, untrusted time and missing policy. An offline client knows only the revocations in its installed policy.
2. Implement [Gatt](../../core/device-sdk-core/src/protocol/local_mode/transport.rs) on one exclusive connection. Use the existing [link security policy](../../FIRMWARE_PROTOCOL.md#ble-link-security). Android waits for bonding. The protected read can trigger pairing on Apple. Scope queued operations to that generation. Allow 60 seconds for the initial probe. Confirm indications and write with response. Report the smaller of ATT MTU minus three and the platform limit. The core fragments control messages, allows 10 seconds of inactivity per operation and caps chain retrieval at two minutes. Cancel promptly on link or permission loss. Firmware must independently enforce access on every path.
3. Back [SecureSlots](../../core/device-sdk-core/src/protocol/local_mode/storage.rs) with installation-only storage. Serialize conditional writes across all writers and return success only after durable commit. Keep values native. Exclude them from backups, generic effects, diagnostics and plugin settings. On Apple isolate non-synchronizing ThisDeviceOnly Keychain entries by installation, including reinstall. On Android bind Keystore encryption to the slot name and use atomic files in no-backup storage. A locked or damaged slot must return an error. Refuse hosts without isolation.
4. Call `LocalTransport::connect` with `Intent::Bind` for a clean device chosen by the user. Compare the full serial if supplied. Show the four presses only after verification. Firmware checks the physical input and grants one attempt. Four binary inputs have only 16 patterns. Concurrent pairing and the OS pairing method need physical evaluation before enabling user data.
5. On success, retain the serial for reconnect. Use `refresh_state` for current permissions and `list_recordings` for one complete verified catalog. An empty catalog also requires an authenticated end event. Dropping the handle closes this link. No recording bytes are transferred or deleted. Keep Local out of Online startup, recovery and upload queues.

## Trust and recovery

The core validates the pinned ECDSA P-256/SHA-256 factory path and exact leaf identity, then verifies possession over a fresh transcript during binding. The leaf must explicitly permit the approved signing use. A TLS client-auth-only certificate is rejected. Provisioned HTTPS credentials have no role here. The device creates a separate random binding credential. Possession of a copied credential would grant the same access, so the native host and its storage are trusted.

| Observation | Host action |
| --- | --- |
| Secure save or readback fails | Report failure. The SDK withholds confirmation. Preserve any pending record. |
| Confirmation response, process or promotion is lost | Open a fresh link and use `Intent::Reconnect` with the exact serial. An authenticated owner and state read promotes a pending record. Never repeat the old confirmation. |
| Previous attempt expired and the device is still clean | After explicit user action, `RetryPendingBind` requires the same identity, a fresh physical offer and an atomic replacement of the exact pending record. |
| Different leaf, committed slot, conflicting ownership or uncertain reset | Preserve the record and stop. A clean discovery read cannot authorize clearing an active slot. Verified reset reconciliation is separate. |
| Session expires, a frame is corrupt or a catalog is incomplete | Discard the session and partial results. Reconnect explicitly. Never switch to Online as a recovery step. |

## Verification boundary

Run `cargo test -p bota-device-sdk-core --features local-mode --lib local_mode` and `cargo test -p bota-device-sdk-core --features local-mode --doc`.
The [simulated peripheral](../../core/device-sdk-core/src/protocol/local_mode/workflow/tests/transport.rs) exercises the public adapter at MTU 23, lost confirmation, store reopen, a second installation and authenticated catalog delivery. It cannot establish board entropy, physical button behavior, OS storage durability or device-side denial of direct and legacy requests.

Before exposing this in a shipping facade, qualify the board and factory profile, freeze wire assignments, connect native Bluetooth and protected storage through the existing host runtime, and exercise competing clients and interrupted commits on hardware. Keep secrets out of serialized bridge payloads. No production certificate, default command mapping or mobile ABI change is included.
