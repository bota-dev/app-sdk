# Factory reset and receipt recovery in Rust

Import [`workflow::reset::FactoryReset`](../../core/device-sdk-core/src/workflow/reset.rs).
Choose the mode of the verified binding. Stop conflicting imports, recording,
updates and ownership changes. Warn the user about loss of unread recordings
and obtain confirmation for that device and binding. Keep independent client
files. Never use a failed attempt to switch modes.

| Target | After confirmation | On a fresh link after interruption | When to report success |
| --- | --- | --- | --- |
| Online, enrolled | `online.factory_reset(OnlineClaim { command_id, session_id })` | `online.recover_factory_reset()` for receipt state 03 only | The authenticated result matches the original reset and says `executed` |
| Local, feature `local-mode` | `local.factory_reset(LocalConfirmation::Erase)` | `local.recover_factory_reset()` for the recorded reset only | The original device signs the erased outcome and the secure store commits it |

Both calls consume the target. Only `ResetProgress::Erased` represents
confirmation. Treat a missing or unverifiable result as unresolved. Never
infer erasure from an empty catalog, clean discovery, a missing credential,
transport closure or a timeout.

## Online host

Persist the account, project, device ID, command ID and binding generation.
Use one backend command across direct delivery and the phone relay. Verify
the secure BLE link and serial. Read a fresh capability before each stream.
Use a new stream ID and current transport limits. State 00 admits a confirmed
claim. Recovery takes no claim. States 01, 02 and 04 admit neither operation.
For a missing service, wait for the device network and reconcile the same
command. Leave the existing [unenrolled grant flow](factory-reset-authorization.md)
separate.

Pass the opening frame and stream from `progress.into_relay()?` to the opaque
byte pump. The React Native JS runtime already does this through
`relayResetHttps(device, claim)` or `relayResetHttps(device, null)`. The device
owns TLS, execution authorization and its completion token. The phone needs
network access for the relay.

Fetch the command through the original authenticated account and project.
In Rust, call `expected.reconcile(actual, action, status)` on the persisted
`CloudCommand`. Compare the exact device ID, command ID and binding generation.
Only `factory_reset` is eligible. Pending and delivered commands return
`AwaitingConfirmation`. Reject failures, unknown states and mismatches.
This helper compares data supplied by the host. It cannot authorize execution,
verify an API connection or remove a newer binding.

## Local host

Use the [native host and trusted factory policy](local-mode.md) with a fresh
exclusive BLE link. Supply the original full serial, binding ID, installation
store, commands and board-approved receipt profile. No cloud connection or
cloud credentials are involved. Local remains disabled by default.

The core verifies the factory identity and checks the original active binding
before authenticating. A stale confirmation cannot promote a pending bind.
Only a separate normal reconnect can resolve that bind. Before submitting,
the core refreshes authenticated capabilities. It persists the action and fresh operation ID, reads them back,
then sends one protected request. After interruption, reconstruct the target
with the same store. Recovery revalidates the factory identity and checks
the recorded binding and action before sending a fresh challenge. A revoke-only
record is ineligible, including a terminal protected record.

A crash after persistence but before transmission can leave no device result.
Keep the record and require qualified device-side recovery. A missing journal
or installation cannot be repaired by sending a new reset. Verified erasure
still requires a new physical ceremony and fresh credentials for any new binding.

## Local wire contract

See the [experimental manifest](../../protocol/manifest/local-mode-v1.json).
All IDs and challenges are 16 random bytes. The firmware verifies the session,
current binding, authorization and idle state before recording a request.
Use submit `0x54`, query `0x55` and capability `0x0010`. Enable them only
for the explicitly configured receipt build. The authenticated state must
include both baseline bits plus the receipt bit (`0x0013` at minimum).
Marker-only `0x0007` cannot permit retirement. Never infer success from a
diagnostic report, even when its reason is revoked or erasing.

- Submit under the existing authenticated control framing. The plaintext is
  `action || old_binding_id || operation_id || fresh_challenge`.
- Define `C = SHA256("bota/local/retirement/v1" || u8(SN length) || SN || SHA256(leaf DER) || old_binding_id || operation_id || action)`.
  Each string is UTF-8. The device can preserve the commitment and terminal
  outcome without retaining the old binding secret or identifier.
- Query over protected BLE with `query_command || C || fresh_challenge`.
  Query is read-only. The device must look up its own journal and must never
  sign arbitrary host claims. A missing or unfinished record has no success proof.
- A completed response is `command || 0 || outcome || signature`. Sign
  `SHA256("bota/local/retirement-result/v1" || C || command || action || outcome || fresh_challenge)`
  with the verified factory identity using P-256, fixed-width low-S `r || s`.
  Action 1 accepts only outcome 1 (protected). Action 2 accepts only outcome
  2 (verified erased). Command, action, status and outcome each occupy one byte.
  Recovery uses the query opcode and a new challenge, so replaying an earlier
  successful response cannot retire a slot.

The normal installation record remains 82 bytes. A retirement adds a 16-byte
operation ID in that same protected slot. The original key is inaccessible
to normal workflows until the signed receipt is checked. A terminal record
retains a key digest for reuse detection in place of the key. The exact
98-byte record also supports recovery after a crash before UI notification.
Native stores must support both lengths, atomic conditional replacement,
no backup and no temporary secret logging. Storage conflicts fail closed.

## Source conformance

| Requirement | Evidence and status | Remaining check |
| --- | --- | --- |
| One API, separate authorization and receipt-only recovery | [Online tests](../../core/device-sdk-core/tests/unified_reset.rs) and [Local tests](../../core/device-sdk-core/src/protocol/local_mode/workflow/tests/transport/retirement.rs) pass for explicit submission, interruption and recovery | Qualify direct and relayed delivery races and power loss with production firmware |
| Reject stale or incomplete evidence and cross-action results | The same tests reject mismatched device, command, generation, binding, operation, challenge and revoke-only records. [Crash tests](../../core/device-sdk-core/src/protocol/local_mode/workflow/tests/transport/retirement/persistence.rs) cover pending rebinds and failed journal readbacks. [Store tests](../../core/device-sdk-core/src/protocol/local_mode/storage/tests.rs) pass for conflicting writes | Verify OS-level installation isolation and secure erasure on both boards |
| Preserve existing clients and capability boundaries | [Legacy tests](../../core/device-sdk-core/tests/factory_reset_workflow.rs) and [manifest checks](../../scripts/local-mode-manifest.test.mjs) pass. The [JS bridge](../../bindings/device-sdk-js/src/reset_https.rs) retains its Online request shape | Mobile Local integration, board authorization and publication remain separate |

The simulated peripheral can verify protocol handling. A signed result cannot
demonstrate physical destruction of residual copies. Verify wipe completeness,
old credential rejection and durable journal behavior on hardware separately.
