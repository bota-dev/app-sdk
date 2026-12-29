# Recordings and uploads

Read this before you change recording control, recording state, legacy transfer,
upload recovery, markers, streaming status, local WiFi transfer, or recording
edits. The v2 profile is in [Encrypted Upload v2](encrypted-upload-v2.md).

## Recording state

- RecordingStatus has distinct six-byte results and 18-, 22- or 23-byte
  activity/UUID snapshots. Never decode UUID byte 5 as a result. Android waits
  for the requested activity or an explicit result. See
  [the review](../parity/recording-control-notifications.md).
- Device state `0x08` means paused. The recording snapshot can also carry media
  duration. All four mobile source adapters read phase, UUID and duration
  together on the
  [23-byte atomic profile](../../FIRMWARE_PROTOCOL.md#atomic-recording-snapshot-23-bytes-unreleased).
  On 18- and 22-byte devices they match the session across fresh reads.
  The native grant callbacks verify the requested transition by reading the
  activity again after the receipt. An opposite-state success cannot acknowledge
  a start or stop command. Keep pause and resume on the original UUID.
- Firmware must keep the active flag set during pause and send six-byte command
  results before activity notifications. See the
  [contract](../../FIRMWARE_PROTOCOL.md#recording-activity-and-pause-unreleased).
- The released recording-scope grant with start/stop opcodes is compatibility
  behavior. See [remote commands](device-security.md#remote-commands).

## Legacy batch transfer

- Encrypted batch transfer writes the 32-byte ephemeral public key, 4-byte salt,
  and two-byte plaintext-length-prefixed ciphertext chunks directly to the
  native sink. Reject mixed plaintext/encrypted sessions and encrypted chunks
  received before their session header.
- React Native batch sync retains the device copy and sends the exact native
  confirm only after upload succeeds.
- A missing DATA sequence is an integrity failure: the transfer ends with NACK,
  without ACK or CONFIRM. A full pending-packet queue also fails without
  confirming device deletion.

## Upload recovery

**Upload completion architecture (target; partial implementation):** SDK/native
or browser storage owns App-mediated upload recovery and durable device-cleanup
intent; authenticated backend HTTP stays host-owned. Target phases separate
bytes received, verification, cloud commitment and cleanup, with stable
recording identity across retries/channels. Current facade/profile conformance
is partial. See the [public recovery contract](../parity/upload-recovery.md).

- Review upload work against durable verification and cleanup phases and
  identity recovery. Test exit after PUT, pending 425, worker success while
  offline, reconnect-only cleanup, numeric evidence, and legacy full-UUID
  limits. Do not claim that all installed facades share current source behavior.
- The compatibility queue separates bytes sent (`completionPending`) from
  backend acknowledgement. An exact pending 425 is polled within a two-minute
  budget. It then parks without another PUT and without using a repair retry.
- `completionPending` is not verification proof. Only an authenticated integrity
  failure clears that phase for repair.
- Native journal adapters need a rebuild. Encrypted-v2 receipt handling is
  separate and unchanged.
- An empty deferred plaintext or relay target must refresh through the scoped
  provider after native transfer and before route validation or HTTP.
  Compatibility `NativeUploadQueue` uses the native file length and the
  persisted transfer route. Original recording, account, and route validation
  and durable completion still come before cleanup. See
  [deferred destinations](../parity/upload-recovery.md#october-7-deferred-destination-correction-unpublished-source).
- See
  [pending completion](../parity/upload-recovery.md#october-8-pending-completion-recovery-unpublished-source)
  for the tests.

## Recording markers

- Marker transfers are opaque. They keep authorization recovery, owner and
  channel fences, and dual receipts. Preserve UUID[16] and the 280-byte
  authorization. No marker profile is enabled. See
  [the BATCH integration](../parity/recording-markers.md).
- The marker section of [the firmware protocol](../../FIRMWARE_PROTOCOL.md) is a
  development contract, not proof of released package support.

## Protected streaming status

- The [status provider](../parity/protected-streaming-status.md) is read-only.
  The public RN API calls native HTTPS and parses strict scalar identity and
  state; revision `0` is allowed.
- It does not implement protected START or relay and does not authorize cleanup.
- Demo uses its dashboard read API and existing BLE control for device-direct
  streaming. A new BLE audio relay is outside this scope.

## Local WiFi transfer

Local WiFi is an optional carrier inside the existing encrypted-v2 workflow.
Rust owns control crypto, receive/checkpoint transitions and verified successor
recovery. The mobile hosts sequence durable writes and cloud receipt reconciliation.
Android and iOS own hotspot and pinned TLS IO. Cancellation joins cleanup
before releasing the owner. An offline transfer releases the phone network
and reconciles device shutdown independently of publication. See [the adapter design](../parity/local-wifi.md).

The [native receiver](../parity/native-transfer-abi.md) supports ordinary
and marked recordings with BLE control. Marked transfers require the
authorization context, durable seal and pages, paired receipts and terminal
readback. A separate managed handover permits BLE release after ACTIVE for
an ordinary recording. Resume upload from the original account and device
binding without a BLE connection. Reconnect to confirm the original receipt.
Flutter forwards the selected transport to the native manager.
Keep the control envelope, temporary credentials and scoped file journal on
the native host. A verified download is still subject to staging and receipt
confirmation. See [supported scenarios](../parity/mobile-scenarios.md).

Follow the [integration guide](../parity/local-wifi.md) and Bota's private App
Local WiFi protocol contract.

## Recording edits

The React Native recording edit client is a standalone HTTP/file orchestration
helper. Host Apps own media editing, credentials, durable journals and native
file handles. The backend owns ordered concatenation, full-set publication,
provenance and fresh AI processing. The helper does not reserve BLE or change
firmware protocols. See [the save contract](../recording-editing.md).
