# Rust Local revocation and reset recovery

This is an opt-in integration prototype for [the Local host](local-mode.md).
The [RC1 assignments](../../protocol/local-mode-v1-interop.md) are reserved for integration testing. No product permission or default profile is supplied. A firmware team and security owner must approve the receipt
purpose and test each board before enabling it. Online reset grants, Online
receipt handling and independent client media are outside the Local slot.

## Host sequence

1. Finish or explicitly abandon imports. Block concurrent capture, transfer,
   firmware installation and ownership changes. Check that the board supports
   secure erasure before offering reset. Explain that unread device recordings
   will be lost and obtain explicit user confirmation.
2. For reset use the [shared Rust entry](factory-reset-modes.md) with a
   `Local` target and `LocalConfirmation::Erase`. For revocation use
   `connect_for_retirement` with the same original binding and then
   `owner.retire(&mut store, ops, RetirementAction::RevokeOnly)`. Both
   paths require an active owner before authenticating. Use the current
   installation's store and a trusted `RetirementCommands` profile. The core
   refreshes authenticated state, requires the additional capability, saves
   the action and fresh operation ID atomically, reads them back and submits
   once using the current authenticated control session.
3. After an ambiguous write, lost response or process restart, use
   `local.recover_factory_reset()` for reset or `transport.recover_revoke`
   for revocation on a fresh protected link. Supply the original binding
   and action. Recovery revalidates the same factory identity. The
   only operation after identity checks is a challenge-bound result query.
   A pending slot blocks catalog access, reconnect, promotion and replacement.
4. Only a verified terminal result can retire the exact old credential.
   `Protected` confirms revocation only. Keep reassignment blocked.
   `Erased` records this specific operation's outcome. Another claim still
   requires clean discovery, fresh device proof, physical confirmation and
   fresh credentials. Both leave independently saved recordings untouched.

A missing, unverifiable or in-progress result leaves the operation unresolved.
This includes a crash after local persistence but before submission. Do not
repeat the command or infer success from a disconnect, an empty directory,
a missing key or a discovery flag. Use qualified device-side recovery if the
journal is unavailable. A lost installation or a later physical wipe after
revoke-only requires separate physical recovery evidence. This API cannot
claim success for either case.

## Proposed contract for interop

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

## Acceptance

| Requirement | Evidence | Remaining check |
| --- | --- | --- |
| Authenticated single submission, interruption and fresh query only | [Simulated peripheral at MTU 23](../../core/device-sdk-core/src/protocol/local_mode/workflow/tests/transport/retirement.rs) checks the request AEAD, signed terminal proof and replay rejection | Confirm message IDs, signature purpose, secure journal and power loss on Note and Pin |
| Reject stale binding, changed operation, missing capability, competing replacement or damaged record | [Store tests](../../core/device-sdk-core/src/protocol/local_mode/storage/tests.rs) and the simulated peripheral cover restart and conflicting writes | Exercise installation isolation on physical hosts |
| Preserve factory identity and remove all user data on full reset | SDK requires the original pinned identity and the signed erased outcome | Both boards must verify old credentials, legacy recording wraps and residual copies are unrecoverable after interrupted wipes. A signature alone cannot establish this |
| Preserve Online reset and saved client files | Existing [Online workflow tests](../../core/device-sdk-core/tests/factory_reset_workflow.rs) and the isolated Local slot tests | Confirm application recovery and transfer on real devices |

Run `cargo test -p bota-device-sdk-core --all-features --lib local_mode`
and `cargo test -p bota-device-sdk-core --test factory_reset_workflow`.

## Apple qualification host

The [native worker](local-apple.md) uses the same protected installation
slot through a separate opt-in entry. No release ABI v1 command changes.
Supply a reviewed `LocalRetirementCommands(submit:query:capability:)` from
the trusted board configuration. The standard eleven commands never imply
a retirement assignment.

| Explicit host request | Permitted result |
| --- | --- |
| `.confirmedRevoke(serial:binding:commands:)` | A signed `.protected` receipt. Keep reassignment blocked. |
| `.confirmedReset(serial:binding:commands:)` | A signed `.erased` receipt for this exact owner operation. |
| `.recoverRetirement(serial:binding:action:commands:)` | Only the original action's verified outcome. No destructive retry. |

Use `snapshot.canOfferReset(using:)` with a trusted, qualified board profile
before showing the option. The snapshot uses authenticated state and requires
all three bits in `0x0013`. A discovery value, diagnostic or signed receipt
cannot act as an owner snapshot. Receipt recovery needs no live owner handle.

Capture the 16-byte binding identifier from the authenticated owner snapshot
shown at confirmation. Keep it with the full serial and the requested action
in protected application state. Never substitute a later connection's binding.
The private adapter routes reset through the same Rust workflow as Online with
a Local target. Neither authorization nor completion evidence crosses modes.
An absent binding fails before transport use. A changed binding or action
cannot submit a new operation or query another operation.

Use the first two requests only after the user confirms and transfer work has
settled. A failed call can have committed remotely. After any uncertain result
use only the third request. The original installation keeps the blocked entry
until verified. Terminal storage keeps an identifier and a one-way digest for
reuse checks, never a usable binding key. The encrypted media library has its
own lifetime and is not an input to these requests.

Run both commands under [Apple qualification](local-apple.md#run-offline).
For both temporary SKU profiles the Swift peripheral exercises each action,
loses its initial reply, rejects stale evidence and then supplies a fresh
signed result. The test verifies one submission, restart recovery, terminal
slot contents and rejection of an old catalog request. Clean discovery alone
cannot replace a pending or revoked slot. After verified reset the same
factory identity must pass a new four-press ceremony, deliver a different
binding ID and key, and reconnect. A late query cannot overwrite that new
slot. The fake peripheral does not erase real storage.
