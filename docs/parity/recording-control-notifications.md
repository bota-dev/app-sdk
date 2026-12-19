# Recording-control notification correction — October 6, 2026

The legacy RecordingStatus characteristic carries two different messages: a
six-byte command result and an 18-byte `[active, initiator, uuid[16]]` snapshot.
The previous core decoder interpreted byte 5 of every long message as a result
code. For an 18-byte snapshot that byte belongs to the UUID, so valid activity
could produce an arbitrary recording-control error.

The shared Rust decoder now distinguishes the 18-byte snapshot before reading
result codes. Its activity flag must be 0 or 1. Six-byte known errors remain
errors, and an unknown explicit result fails instead of falling back to activity.
Android waits for a snapshot matching the requested Start/Stop activity, or an
explicit result; an unrelated snapshot cannot finish the request. Subscription
ordering, Stop pacing, timeout and subscription cleanup remain unchanged.

## Requirement review

| Requirement | Evidence | Status |
|---|---|---|
| Interpret released bytes by message layout | Rust tests cover both activity values and every UUID byte-5 value, plus explicit errors and invalid activity | Matched in exact-source main CI |
| Unrelated state cannot complete Android Start/Stop | Native tests send opposite activity before matching activity and before an explicit rejection | Matched in exact-source main CI |
| Retain released opcodes and authorization transport | Existing opcode, subscription/pacing and grant-error tests remain required | No public API or grant-format change |
| Physical device owns acceptance | An Android HCI trace observes Start followed about 49 ms later by a six-byte `already_recording` result with active=0; firmware separately repairs stale recording admission | Reproduced on installed Demo; corrected hardware acceptance pending |
| Durable exact-command result required by the target Remote Device Control design | Legacy record-scope grant and state snapshots remain compatibility behavior | Not implemented by this correction |

The 0.0.65 reference, its frozen comparison and existing canonical fixtures are
unchanged. This is an intentional decoder bug correction, not evidence that the
new edge cases match the old reference implementation. Android action filtering
does not establish equivalent host behavior on Apple or Web.

Source and hosted builds do not update the published beta.12 native libraries
inside the installed Demo. A new SDK publication, consuming app binary and
firmware installation are separate steps. An early active snapshot still does
not prove recorder-file creation or finalization; hardware acceptance must check
Start, Stop, a subsequent Start and the resulting valid recording file.

Exact source `444de0791764471b051ff340de7a5f44ce3b3829` passed all eight jobs in
[main CI](https://github.com/bota-dev/app-sdk/actions/runs/37563720995) and the
[main License Gate](https://github.com/bota-dev/app-sdk/actions/runs/37563720976).
The Android AAR SHA-256 is
`31aff068705c82d240e9a03ad962ff7667fa495fbefc545703226f0c9d25f5e0`;
its five SHA-256 sidecars and exact control sources JAR content were checked for
private Android candidate preparation. The same-source React Native archive is
`f54291e3ed79f71ca4f90d7a600b77319ea6562a4a646edc6cf76959b0ef6521`.
These unpublished CI bytes do not replace immutable public beta.12 packages.

## React Native command result and status reads

The compatibility manager returns the Start or Stop result independently of its
follow-up recording-state read. A failed read falls back to the cached snapshot
for state consumers. An explicit device rejection or a transport error from the
command itself is returned to the caller. Overlapping reads share the pending
refresh, and a superseded command or connection cannot overwrite a newer
snapshot.

## Recording activity and pause (unreleased)

The [recording activity contract](../../FIRMWARE_PROTOCOL.md#recording-activity-and-pause-unreleased)
extends the historical two-message layout above. The generated React Native
runtime exposes the [combined activity read and observer](../../frameworks/react-native/README.md#optional-recording-activity).
Other bindings recognize the paused state. Rebuild matching native libraries
before using the new enum value.

| Requirement | Source verification | Remaining device checks |
| --- | --- | --- |
| Keep six-byte results separate from both snapshot lengths | Rust recording and Web control tests passed. React Native tests kept an extended snapshot from completing Start or Stop. | Verify result-first firmware ordering and older clients. |
| Report pause with the active session intact | Rust and generated JavaScript agreed on 141 RPCs. Activity tests rejected mixed sessions and moving paused durations. | Pause, resume and stop one recording. Check that duration excludes pauses and the UUID stays stable. |
| Keep duration unknown on legacy reads | React Native tests passed for 18-byte snapshots and MTU 23 notification hints followed by fresh reads. | Verify legacy boards and full 22-byte reads across ATT offsets. |
| Respect ownership and shared subscriptions | React Native admission, monitor sharing and listener removal tests passed. The public compatibility test passed. | Reconnect during capture and verify that only the current session updates the app. |

These checks cover source behavior. Firmware support, native consumer rollout
and physical interoperability remain unverified.

## Manual BLE Pause and Resume

The [manual recording contract](../../FIRMWARE_PROTOCOL.md#manual-ble-pause-and-resume)
adds two optional operations to the generated React Native runtime. The Rust
core encodes the opcodes, checks the capability on coherent snapshots and
decodes the result. The manager holds the existing authorization turn across
the grant request, command and confirmation. Native-only adapters keep
Start and Stop and return unsupported for these new controls.

| Requirement | Local checks | Device acceptance |
| --- | --- | --- |
| Protect older devices | The manager refuses a missing capability, 18-byte reads and adapters without a compound lease. Start and Stop retain legacy acknowledgments. | Exercise direct-only, pause-only and combined firmware. Read v1 flag bit 0 on `B07A0002/0006` before enabling Pause or Resume. |
| Preserve the current session | Generated runtime tests check the ordinary 171-byte grant write, one-byte command, fresh nonce, source recheck and frozen pause duration. | Invalidate both pending nonces and admitted grants when Stop replaces the session. Race physical controls, disconnect and rebind against a delayed grant. |
| Confirm a real transition | The runtime ignores snapshots for acknowledgment, preserves explicit rejection and requires matching readback. A lost result cannot trigger an automatic resend. | Capture 30 seconds, pause for 10, resume for 20 and stop. Verify one playable recording of about 50 seconds. Separately exercise Stop while paused and lost notifications. |

The Rust and generated JavaScript comparison includes both new opcodes,
strict replies, capability detection and legacy snapshots. These checks
cover software behavior. Firmware implementation and physical qualification
remain separate.

## Atomic recording snapshot qualification

One successful Pause or Resume checks activity before authorization, before the
write and after the result. The 22-byte path makes nine status reads. The
23-byte path makes three. Both paths additionally read `RECORDING_CAPABILITIES`
on first use per physical connection. These counts exclude nonce reads, writes
and independent observer refreshes.

Track the 23-byte rollout against the [firmware contract](../../FIRMWARE_PROTOCOL.md#atomic-recording-snapshot-23-bytes-unreleased).

- [x] Specify the atomic READ, short notification hints, command-result ordering and compatibility policy in the SDK contract and the [firmware integration protocol](https://app.notion.com/p/3f3fb1290ea0816d93c8d3b1193bdffb#430fb1290ea080cd8d57e4079abdf5e4).
- [x] Route generated React Native activity queries, subscriptions and manual control checkpoints through the same reader. Preserve the 18- and 22-byte path and refresh the capability on reconnection.
- [x] Implement connection-scoped settings negotiation in the generated RN host. Check the ordered readback, reset on reconnect, and refuse an ambiguous selection or late recording result. Gate authorization on ordinary grant capacity.
- [ ] Integrate the audio-owned snapshot, independent recording capability and ordered settings readback on BES. Verify one-response reads at MTU 23, 24 and 25 and the full notification at 26. On older fixed-length firmware that uses ATT long reads, verify that fragments share one observation.
- [ ] Compare Start, Pause, Resume and Stop on matched hardware and SDK builds. Record GATT reads, connection MTU, validation times and command-to-confirmation latency. Include Stop while paused, reconnect and small-MTU notification hints.
- [ ] Qualify mixed client versions before a wider firmware rollout. Keep the legacy layout for unselected clients.

## React Native Stop receipt deadline

The JS host marks a timeout with `stopReceiptTimeout: true` only when the
Stop write has completed and the receipt timer expires. The error code stays
`timeout`. Authorization, transport and write failures do not carry this marker.
Applications can read status again on the same connection to determine whether
recording has stopped. An observed idle state cannot acknowledge a command.
Keep the recording command fence until a verified new connection is established.
