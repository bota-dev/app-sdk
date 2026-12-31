# Native encrypted recording transport

The optional `LOCAL_WIFI` boolean field (246) on `COMMAND_TRANSFER_ENCRYPTED_RECORDING`
selects encrypted-v2 local transfer with BLE control.
Omitting it preserves BLE. Require a matching native host, verified secure link,
exclusive upload ownership and a supported OS port. The native manager
uses a separate entry point for deferred delivery so a successful download
cannot complete a normal sync.
The native SDK must reject unavailable routes before installing any grant. Use
the existing START effect, completion evidence, staging, receipt and confirmation
path. Never pass ciphertext, URLs or secrets through a cross-framework bridge.

## ABI v1 native local receiver

Use protocol **encode** kind `PROTOCOL_LOCAL_WIFI` (0x0539) for every call.
Use one engine for this session. Pass `COMMAND` (field 97, text) as below.
Numbers in parentheses identify fields. Unless
otherwise specified, integer fields are unsigned and hashes are 32 bytes.
Each command after begin requires the returned `WIFI_HANDLE` (232).
Preflight is independent and requires no handle.

| COMMAND | Input | Output |
| --- | --- | --- |
| preflight | VALUE (30, binary) local capability and MTU (57) | empty on success |
| begin | GRANT (58, text, control grant response JSON), TRANSPORT_SESSION_ID (128), UPLOAD_SESSION_UUID (132, 16 bytes), RECORDING_UUID (13, 16 bytes), RECORDING_GENERATION (129), AUTHORIZATION_SHA256 (161), OWNER_REVISION (165), CIPHERTEXT_LENGTH (130), CIPHERTEXT_SHA256 (144), MANIFEST_LENGTH (168), VALUE (30 bytes, capability), MTU (57) | WIFI_HANDLE, BLOB_KIND (151), PAYLOAD (33 bytes, signed envelope to deliver first) |
| query | | PAYLOAD (sealed query) |
| off | VALUE (sealed query response) | empty, requires OFF |
| prepare | | PAYLOAD (sealed prepare) |
| prepared | VALUE (sealed PREPARED) | empty |
| manifest | VALUE (one original storage manifest frame) | RESULT (98 bool, true once complete) |
| prefix | optional CHECKPOINT | OFFSET to hash after checking the recording and owner |
| plan | OFFSET (39, actual durable length), PREFIX_SHA256 (143, digest of committed prefix, SHA256(empty) on first use), optional CHECKPOINT (28 bytes) | OFFSET, LOCAL_PATH (247 text), LOCAL_ETAG (248 text), RESULT (bool needs download). Truncate excess and sync before continuing. |
| open | | PAYLOAD (sealed link open) |
| ready | VALUE (sealed link response) | RESULT (bool false while opening), then WIFI_SSID (114 text), WIFI_PASSWORD (119 bytes), LOCAL_IPV4 (249 bytes4), LOCAL_PORT (250), LOCAL_EXPIRY (251 seconds), LOCAL_PIN (252 bytes), LOCAL_TOKEN (253 bytes) |
| response | STATUS_CODE (60), BODY_LENGTH (150), LOCAL_ETAG (248 text), optional LOCAL_RANGE (254 text), optional LOCAL_ENCODING (255 text) | empty |
| chunk | BODY_LENGTH (150, from 1 to 65536) | OFFSET to append |
| flushed | OFFSET (new durable length), PREFIX_SHA256 | CHECKPOINT (28, opaque bytes to persist atomically in the scoped journal) |
| saved | CHECKPOINT (read back) | empty |
| reader_closed | | empty after confirmed end of body and reader close |
| finish | | PAYLOAD (sealed finish) |
| eof | VALUE (sealed EOF) | PAYLOAD (manifest bytes), CIPHERTEXT_LENGTH, CIPHERTEXT_SHA256, MANIFEST_LENGTH, MANIFEST_SHA256 (142), BLOCK_COUNT (145) |
| close | | PAYLOAD (sealed close, including cancellation) |
| closed | VALUE (sealed close response) | RESULT (bool true for OFF, false while closing) |
| cancel | | release session, including after success |

Pass the checkpoint back as opaque bytes, at most 2048 bytes. The engine
rejects repeated control envelopes for the five-minute grant lifetime.
Request a fresh authorization on each retry.

Subscribe to both control events and v2 storage before sending control messages.
Use the phone's OS authorization and pinned network for the GET. Enforce link
expiry. Preserve the original scoped checkpoint on interruption. A completed
prefix skips OPEN through reader_closed. Close the hotspot before staging.
Uncertain cleanup must quarantine the owner. The baseline path keeps BLE control for
the entire session. Only the handover extension allows BLE release. Reject a
cross-owner prefix and retain the source until receipt confirmation.

## Optional local extensions (source preview)

Keep using protocol encode 0x0539. The numbers below identify fields.
Only a single ordinary managed BATCH can negotiate handover v1. A marked
transfer retains BLE control. Do not combine them. Require explicit local selection and check
the catalog and the corresponding independent capability before authorization.
Keep handover opt-in. A visible count of zero does not override the catalog's
marker requirement.

- Add optional MARKER_CAPABILITY (256, bytes) or HANDOVER_CAPABILITY (258, bytes)
  to both preflight and begin. Capability must equal [1]. Marked begin also
  needs MARKER_CONTEXT (257, 32 bytes from verified authorization). Both profiles
  require a 580-byte manifest. Handover begin takes the complete paired grant
  response JSON as GRANT (58 text) instead of a control grant. Extra begin
  outputs are GRANT_ID (23 bytes16) and LOCAL_EXPIRY (251 seconds).
- After marked manifest RESULT true, call marker with VALUE (30 frame).
  Empty means more fragments. Otherwise persist PAYLOAD (33 bytes) with
  MARKER_INDEX (259), MARKER_COUNT (260), MARKER_SHA256 (261 bytes32).
  Call marker_saved with MARKER_INDEX and VALUE (readback of that document).
  RESULT true means proceed to prefix/plan. False means continue marker.
- After handover manifest RESULT true, call register (no extras) for PAYLOAD
  (33 bytes JSON LocalWifiManifestRequest) and VALUE (30 PREPARED bytes).
  Call accepted with VALUE (30 bytes JSON LocalWifiManifestAcceptance),
  TIMESTAMP (68 u64 epoch ms) and optional DELIVERY (262 bytes previous
  journal). Persist returned DELIVERY. Call registered with DELIVERY (exact
  readback). Only then proceed to prefix, plan and open.
- After READY and durable intent, use post with OPERATION_NAME (263 text,
  takeover/status/stop/finish/close), NONCE (41 bytes16 unique request ID,
  omit for takeover). Output LOCAL_PATH (247 text), PAYLOAD (33 POST body).
  Keep the same mutation ID for retries. On a lost response probe status
  with a fresh ID and retry the identical mutation only in its prior state.
  A takeover request retires BLE control even when the reply is lost. Then posted with STATUS_CODE (60), VALUE
  (30 response body) and TIMESTAMP (68 epoch ms). Returns LINK_STATE (264),
  PHASE (153), REASON (265), LOCAL_EXPIRY (251 seconds). Only LINK_STATE 2
  PHASE 1 starts GET. After reader_closed use post/finish directly, not BLE
  finish. On verified FINISHED (phase 2), posted includes normal eof fields
  plus updated DELIVERY. Persist exactly before post/close. Always cancel the
  handle in teardown. Never send a BLE close after takeover dispatch.
- Stateless commands below have no WIFI_HANDLE. Use DELIVERY (262 bytes)
  plus the original trusted config from begin (128, 132, 13, 129, 161,
  165, 130, 144 and optionally 168). Scope the journal by account, project,
  device, binding generation, operation and recording. Never accept identity
  fields from the network as a substitute. For delivery_action send TIMESTAMP (68)
  and WAKE (266 bool) returning RESULT (98 text: dormant, needs_device,
  reconcile). For delivery_verify supply OFFSET and PREFIX_SHA256 as for plan,
  returning the five evidence fields and raw EOF in VALUE. For reconcile
  supply VALUE (30 bytes JSON LocalWifiCloudStatus), returning RESULT (98
  snake_case text). For pending_confirmation with a recorded EOF it also
  returns the checked evidence and original EOF. This permits receipt recovery
  after publication even if the local file has already been removed.
  For writer supply VALUE (30 same status), WRITER (267 bytes JSON
  LocalWifiCloudWriter), optional ACK (268 bytes JSON LocalWifiCloudAck).
  Returns OFFSET (39) and BODY_LENGTH (150). For progress send OFFSET (39
  cloud committed bytes) and TIMESTAMP (68) returning updated DELIVERY.
- History: begin a separate control session via history with fresh GRANT (58
  text), fresh TRANSPORT_SESSION_ID (128), old GRANT_ID (23 bytes16),
  VALUE (30 old PREPARED bytes). Returns WIFI_HANDLE, BLOB_KIND and PAYLOAD
  (install fresh kind 7). Use query/off to establish current idle first.
  history_query returns PAYLOAD (sealed). history_result
  accepts VALUE (30 sealed) and returns LINK_STATE, PHASE, REASON,
  LOCAL_EXPIRY, VALUE (30 evidence) or empty if unknown. Finally cancel.

### Marker and terminal checks

The stateless `marker_context` command takes the 864-byte marked authorization
in VALUE. Check the managed channel, authorization flags and marker header.
Use the returned MARKER_CONTEXT with the original signed kind 5 bundle.
The native provider binds the session, owner and recording to the first 408
bytes. Require the seal, all pages and paired kind 6 receipts. A saved audio
prefix cannot bypass marker readback.

Before sending a managed handover or marked receipt, call stateless
`receipt` with the original authorization in GRANT (58, **binary** here)
and the entire receipt in VALUE (30, binary). The accepted pairs are
408/336 bytes for handover or 864/632 bytes for marked recordings.
An empty result means the receipt shape, result, profile, recording,
owner, session and ciphertext digest match the admitted material. The
marked pair also requires a matching marker completion context. The device
still verifies signatures before accepting CONFIRM.

After sending CONFIRM, use stateless `terminal` with VALUE (24-byte status),
TRANSPORT_SESSION_ID and CIPHERTEXT_LENGTH. Only the matching successful
complete state with full durable length and 100% progress yields RESULT true.
Retain local evidence after rejection, interruption or an ambiguous terminal.

### Recovery and admission

Persist the original PREPARED, grant ID and acceptance before takeover.
The receiver requires a separate handover even for a verified complete
prefix. An accepted mutation with link CLOSING proves neither OFF nor
publication. Verify OFF on trusted BLE. A missing historical record is
unknown. It cannot substitute for independent EOF, publication, a valid
receipt or current idle. Keep the same upload owner on recovery.

Send the authenticated server's delivery status to reconcile first. Before
requesting a writer verify the entire local file. Pass each server offset
and writer epoch back to the core, including an ACK after each part.
A zero-length plan permits submit. Reconcile publication again before
device confirmation. Use canonical decimal strings or unsigned integers
for committed_bytes, writer_epoch and previous_offset. Never persist a
writer lease. See the [handover contract](../../protocol/local-wifi-handover-v1.md)
for the time budgets, expiry, recovery and physical acceptance cases.
