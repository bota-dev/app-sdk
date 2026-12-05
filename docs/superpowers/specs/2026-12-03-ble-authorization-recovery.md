# Recover an expired BLE upload after the phone has received the audio

Proposed for ordinary encrypted upload v2. This design adds no wire fields and
claims no device support. The [current firmware contract](../../../FIRMWARE_PROTOCOL.md)
continues to govern deployed clients.

## Start with a complete local file

A device acknowledged the last window of a 13,650,441-byte transfer after about
20 minutes of BLE traffic. About 22 seconds later it reported expiration while
preparing the manifest. The phone may already have every ciphertext byte.
The first milestone is to finish this case with **zero additional BLE audio
DATA bytes**. The phone may still need to upload the file to cloud storage.
Partial transfers are a separate milestone.

Longer grants reduce how often this happens. Read the actual session deadline
at start, on restore and before completion. Check server status to establish
whether it has accepted the manifest.

## Reuse existing recovery decisions

The [managed backend](../../../frameworks/react-native/src/jsHost/uploadBackendV2.ts)
already restores sessions and follows replacements during preparation. The
[transfer host](../../../frameworks/react-native/src/jsHost/encryptedUploadV2.ts)
opens the sink using session-specific checkpoint evidence. In the
[BLE workflow](../../../core/device-sdk-core/src/workflow/encrypted_upload_v2.rs),
an unusable checkpoint can trigger `DeleteCheckpoint` and `TruncateSink(0)`
before `PrepareSession`. Intercept the transition before these actions and
before the host opens a writable sink for the successor. Keep the current
strict checkpoint matching rules for ordinary same-session resume.

Put shared decisions in the [Rust managed upload model](../../../core/device-sdk-core/src/model/managed_upload.rs).
Hosts perform durable writes, BLE and HTTP operations. Keep cancellation and
connection ownership checks around each asynchronous step.

1. Correlate the device error with the active transfer. Confirm the reported
   stage-4 `0x0422` meaning with firmware before mapping it to expiry. Preserve
   the numeric result. Leave unrelated signature, binding and integrity errors
   on their existing paths. Release the live transfer with checkpoint-preserving
   `ABORT 0x000E` when applicable. Join cleanup before starting another attempt.
2. Read the original session under the same authenticated scope. On an
   ambiguous response or app restart, reconcile before taking another action.
   If offline, retain the job. Respect cancellation and the host's sync policy.
3. Apply the first matching action below. Limit automatic replacement to one
   new grant per sync attempt, persisted across process restarts. Following a
   previously created successor does not consume another grant. Keep existing
   hop and cycle limits. An explicit user retry starts a new attempt.

| Server and device evidence | SDK action |
| --- | --- |
| Published | Recover and verify the required receipt set, then finish CONFIRM. |
| Manifest accepted or processing | Poll the original session even after expiry. Resolve uncertain submission using the existing idempotency rules. |
| Terminal rejection or ownership change | Stop and retain evidence. Never replace a session to override the rejection. |
| Authorization valid, only the storage URL expired | Refresh the target in the same session. Preserve existing checks for missing staging data before repeating a PUT. |
| Authorization valid, device reports expiry | Compare device time with the signed deadline and server time. Surface a clock discrepancy. Avoid a replacement loop. |
| Authorization valid, ordinary interruption | Use the existing same-session resume and lost-ACK rules. |
| Expired before acceptance and eligible for replacement | Reuse the existing recovery flow below. |

For replacement, require the existing expired-session capability mask
`(flags & 0x37f) == 0x37f`. Read a fresh device nonce, persist the pending
recovery using the existing journal, and request `/recover` with the current
owner revision and capabilities. Reconcile a lost response using that same
pending operation. A successor must have a different session ID and a higher
owner revision. Firmware must admit its signed authorization. The recovery
mask alone cannot establish that a board can migrate checkpoints.

## Make the transition recoverable

Keep the old file and checkpoint immutable while the transition is pending.
Record the parent, successor, attempt budget and last confirmed step in the
scoped journal. Fence late callbacks from the parent. On restart, resume the
pending transition even if the server has already retired the parent.

Match environment, account, organization, project, device, binding generation,
recording UUID and generation, ciphertext length and expected SHA-256. Keep
all existing authorization and receipt checks. Never relabel an old checkpoint
or replay its manifest under a new recipient key.

| Local evidence | Required device agreement | Next transfer |
| --- | --- | --- |
| Complete file re-read from disk with matching length and SHA-256 | Admit the successor and establish its own durable checkpoint at the file end | Send only fresh completion material. |
| Partial file, in a later milestone | Agree on a durable offset and verify the same prefix digest on both sides under the successor | Send only bytes after that offset. |
| Missing bytes, disagreement or unsupported firmware | No automatic migration | Retain the recording. Explain any necessary restart before falling back to a fresh transfer. Never silently switch to v1. |

Persist the device-confirmed successor checkpoint atomically before releasing
the parent reference. Keep any shared file alive. If either side loses the
reply, reconcile the successor before truncation or another replacement.
Rebuild the manifest for the new authorization and recipient, preserve marker
identity and content, supply any required marker evidence, and finish with EOF.
Use the successor's storage target. Reusing a cloud object across sessions
would require explicit backend support. Delete device data only through the
existing verified receipt and CONFIRM flow, including both receipts for marked
recordings.

## Firmware decisions before implementation

- Confirm the expiry result and the timing of its emission for each supported
  model. Measure the last ACK to first completion frame on large files, including
  runs over 30 seconds. If a wait limit needs adjustment, bound it to completion
  and preserve user cancellation.
- Can firmware retain the source, admit the successor and durably acknowledge
  the end offset after reboot, then regenerate completion material without DATA?
  Agree how the host learns support and which reply proves the new checkpoint.
  If current frames cannot express this, review a protocol extension first.
- Qualify partial migration separately, including a lost final WINDOW_ACK.
  Until a path is agreed and tested, keep deployed resume semantics unchanged.

## Acceptance evidence to collect

Run deterministic host replay and repeat on each supported firmware family.
Record session transitions, offsets, elapsed times, BLE DATA byte counts,
cloud PUT byte counts and receipt verification outcomes. Exclude credentials,
signed documents, storage URLs and audio.

- Force expiry after the last ACK. Require zero additional BLE audio bytes,
  one publication, verified receipts and successful CONFIRM. Repeat with markers.
- Force expiry midway. Verify the first resumed offset and remaining byte count.
- Interrupt before and after every durable transition, lose the recovery reply,
  restart the app and device, and deliver a late parent callback. Assert no
  duplicate replacement, premature truncation or duplicate publication.
- Exercise a short local file, corrupt prefix, changed binding, unsupported
  board, repeated expiry, cancellation, a lost manifest response and an expired
  storage URL. Verify that only the eligible case requests replacement.
