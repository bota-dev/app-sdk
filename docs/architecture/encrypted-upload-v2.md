# Encrypted Upload v2

Read this before you change v2 selection, transfer, staging, receipts, CONFIRM,
cancellation, or checkpoints. The managed HTTP adapter has its own
[contract](../parity/v2-managed-backend.md). Bota's private Encrypted Upload v2
design is the normative cross-system source.

## Profiles and gates

- There are three separate profiles: plaintext v1, historical P10, and v2. V2
  selection must be explicit and capability-gated. Bytes and manifests stay
  opaque, and a failed v2 session never silently downgrades.
- Keep `encryptedUploadV2` compatibility metadata at `contract_only` with
  `runtimeWorkflow` and `firmwareAdvertised` false until the remaining firmware,
  published-release, and hardware gates are complete. React Native Codegen must
  not carry ciphertext, manifests, authorizations, or receipts.
- `core/device-sdk-core/src/model/upload_profile.rs` is a side-effect-free
  policy/capability validator only. Its presence does not authorize a v2 START
  or change `runtimeWorkflow`; historical P10 requires an observed header.
- The core also exposes a side-effect-free three-profile selection validator: it
  requires every batch capability bit, usable advertised bounds, and an
  immutable recording generation in `bota_enc_v2` storage before accepting v2;
  rejects either legacy profile under `v2_required`; and accepts historical P10
  only after its header was observed. This validator emits no BLE, file,
  network, delete, or fallback effect.
- Capability decoding recognizes the upload-context and recovery bits (8/9,
  observed batch flags `0x37f`) and rejects unknown bits. Recognition does not
  authorize a workflow and is not physical upload acceptance.
- When adding v2 vectors, update the Android instrumentation case count and
  pinned digest before releasing.
- Do not enable device rollout gates implicitly.

## Targets

Ordinary encrypted upload owns authorization, opaque manifest transport, target
PUT, completion polling and receipt-gated cleanup for every storage destination.
The cloud selects and pins Bota or external storage. Generic target capability
`0x0400` permits authorization flag `0x0010` and completion result `2`; old
ordinary result `1` retains its plaintext/audio validation meaning. Exact
manifest and target binding are required before generic completion can reach
firmware. Customer hooks, credentials and packaging belong to cloud adapters.
The independent BYO API and workflows are removed; see
[the retirement note](../parity/byo-storage.md) and the
[generic target contract](../parity/v2-managed-backend.md#generic-target-extension-unreleased).

## Order of one upload

```text
fresh 0406 read + matching native checkpoint
  -> application provider returns material for exactly this selection
  -> command 0x010c -> signed authorization on 0407 -> START/RESUME on 0408
  -> DATA windows on 0409 -> protected file -> checkpoint saved -> WINDOW_ACK
  -> EOF + 580-byte manifest verified -> staging PUT -> manifest submitted
  -> finalization -> signed receipt digest matches
  -> local staging state durably removed -> receipt delivered -> CONFIRM
```

Any failure or cancellation before CONFIRM keeps the device copy.

## Capability read and selection

- `RecordingManager.syncEncryptedRecordingV2` reads `0406` again for every
  selection. Rust decodes the exact 24-byte value; the host returns its SHA-256
  with the typed bounds. Never cache it or infer support from firmware or model
  strings. On Apple this is the internal `EncryptedUploadV2CapabilityReader`.
- The manager passes the fresh capability and the matching native checkpoint to
  an application-owned provider before it starts command `0x010c`.
- It owns cancellation before any read or provider await. It records
  cancellation while the Rust engine starts, and cancels that exact owner before
  the owner can consume output or clean up.
- It reuses the checkpoint's exact session, sink, and safe negotiated bounds
  only when the selected material matches. It never infers or retries a legacy
  profile after v2 selection.

## Material registry

- The registry keeps authorization, manifest, receipt, and staging credentials
  out of Rust and persistent state; validates exact document sizes, evidence,
  and bodyless HTTPS PUT requests; and removes providers before terminal
  cancellation callbacks run. Registration generations also reject callbacks
  that complete after removal or replacement.
- The in-memory `EncryptedUploadV2MaterialRegistry` validates the exact
  408/580/336-byte opaque documents (authorization, manifest, receipt), bodyless
  HTTPS staging requests, digest evidence, redacted descriptions, duplicate
  registration, and stale callbacks after a terminal result.
- V2 terminal cleanup removes the callback before any best-effort backend
  cancellation can fail.
- React Native applications register the complete material once in the Apple or
  Android `BotaDeviceSDKEncryptedUploadV2Materials` registry and return only its
  opaque registration ID through JavaScript.

## Framing

- Outbound authorization and receipt blob frames (BEGIN, DATA, COMMIT, ABORT)
  must use the shared Rust encoder through ABI packet kind `0x0523`. Platform
  facades must not reconstruct those authenticated frames.
- Kind `0x0524` encodes only app-originated LIST, START, WINDOW_ACK,
  RESUME_REQUEST, CONFIRM, and ABORT transfer frames. Device-originated messages
  are rejected.
- Both directions keep upload-session UUIDs as exact 16-byte fields, missing
  sequences as one packed little-endian u32 byte field, and CONFIRM
  `owner_revision` under its dedicated field.
- DATA, WINDOW_END, MANIFEST_CHUNK, EOF, and ERROR are decoded by Rust into
  typed values.
- Rust emits byte-free native effects, versioned opaque checkpoint metadata,
  structured `WINDOW_STAGED` evidence, and receipt-gated confirmation. Apple
  maps all twelve v2 effects, typed failures, and the staged notification to one
  native host port.

## Signed document writer (`0407`)

- `EncryptedUploadV2SignedBlobWriter` permits one owner and rejects concurrent
  owners.
- It queries the actual write-with-response limit, capped at the 512-byte
  protocol maximum. It subscribes to `0407` before BEGIN and checks cancellation
  between writes.
- It starts the RESULT timeout only after COMMIT and matches RESULT by exact
  blob kind and `write_id`.
- On local failure it makes a bounded best-effort ABORT and unsubscribe. If
  cleanup cannot be proven, it fails closed with `uploadOwnershipUnknown` until
  a confirmed disconnect.

## Transfer control (`0408`, `0409`)

- `EncryptedUploadV2TransferControl` subscribes to notify-only `0409` before it
  writes START or RESUME_REQUEST to write-only `0408`. The collector is attached
  before START.
- It fails closed on a foreign transport-session ID. It verifies every echoed
  recording, ciphertext, negotiated-bound, and checkpoint field on START_ACK and
  RESUME_ACCEPT. It preserves the device checkpoint reported by RESUME_REJECT or
  ERROR.
- Device START/RESUME rejection keeps `protocol_rejected` and its numeric status
  through the host executor.
- It keeps the live `0409` stream and serialized owner for the rest of the
  transfer, with the same bounded ABORT/unsubscribe cleanup and fail-closed
  reconnect gate.
- START/ABORT races cannot resurrect ownership.
- Apple framed-transfer bounds use the single ATT-value capacity
  (`withoutResponse`), not CoreBluetooth's possible long-write capacity. See
  [the review](../parity/v2-demo-apple.md#october-9-single-att-frame-capacity-unpublished-source).

## Receiver and checkpoints

- `EncryptedUploadV2TransferReceiver` never buffers ciphertext. It writes DATA
  by offset to a protected native file and keeps only bounded packet metadata
  and the fixed 580-byte manifest.
- It verifies prefix hashes, truncates unproved resume tails, requests exact
  missing sequences, and verifies EOF evidence.
- It sends no clean WINDOW_ACK until the matching native checkpoint, including
  its highest contiguous sequence, is reported persisted. Exact EOF validation
  after resume needs that sequence.
- Resume only from mutually proven identity, bounds, offset, sequence, and
  prefix-hash metadata. Historical checkpoints without ciphertext identity
  permit same-owner resume only.
- A complete resume enters manifest intake after a validated `ResumeAccepted`,
  before queued packets are released. Fresh and partial resumes keep the window
  phase. Android and Apple reset an attempt-local packet counter once after a
  validated resumed opening and before pumping notifications. Persisted
  checkpoint sequences remain historical evidence until a verified new window is
  saved. Do not bypass receipt/CONFIRM or relax identity, prefix, revision,
  nonce, or owner checks. See the
  [review](../parity/android-complete-resume-recovery.md).
- Lost-WINDOW_ACK recovery accepts one locally proved older checkpoint and
  rejects foreign, newer, or repeated replies. See
  [Apple](../parity/apple-lost-ack-recovery.md) and
  [Android](../parity/android-lost-ack-recovery.md).
- Checkpoint lookup and metadata are replaced in one catalog. The file and its
  parent directory are flushed before success. On Android this is one
  `AtomicFile` catalog that merges every valid earlier split checkpoint/index
  pair, also when a catalog or only its AtomicFile backup already exists.
- Platform and phase-aware transfer queues share a 1 MiB byte cap. Overflow,
  premature post-window traffic, mixed profiles, and pre-EOF completion fail
  closed.

## Staging, receipt, and CONFIRM

- START is bound to the prepared authorization and its exact
  material-registration lease.
- The host passes only the verified native ciphertext file and fixed manifest to
  the application-owned staging and finalization callbacks. Android's OkHttp
  host streams that file into an application-provided empty HTTPS PUT template.
- The host requires the exact accepted receipt digest. It then durably removes
  local staging state, delivers the receipt, and sends the Rust-encoded CONFIRM.
  A cleanup failure leaves the device copy intact.
- The live control actor writes CONFIRM only for the claimed transport session.
  It releases its `0409` subscription only after that write.

## Cancellation

- Encrypted Upload v2 cancellation remains ordinary until the native host
  atomically begins the canonical CONFIRM write. Only after that real boundary
  do Apple and Android wait for exact completion or code-19 uncertainty without
  invoking host rollback. When cancellation races the return from Apple engine
  startup, only exact Completed or code 19 preserves terminal material; an
  ordinary cancel failure after a pre-CONFIRM claim removes it as cancelled.
  Android records a successful driver write in host state before releasing the
  transfer owner. Confirmed-disconnect reset installs the host replacement
  barrier before it enters the DeviceRuntime mutex to validate the generation
  and remove the exact control/writer owners. It leaves that mutex before it
  waits for confirmation settlement, detaches and fails the exact old channels,
  and joins its opening/pump jobs before admitting a replacement. Android
  validates transfer phase at notification arrival, broadcasts bounded platform
  notifications to every active observer, and resets poisoned ownership on an
  exact peripheral/GATT-generation confirmed disconnect. Its atomic checkpoint
  catalog merges every valid earlier split checkpoint/index pair, including when
  a catalog or only its AtomicFile backup already exists.
- After a successful CONFIRM, later cancellation or uncertain subscription
  cleanup cannot reverse the result or send ABORT. Uncertain cleanup poisons the
  BLE owner until a confirmed disconnect or reset.
- Cancellation ownership is registered before the asynchronous v2 host callback
  starts. Teardown closes owned resume and event channels before it stops
  transfer jobs, also when the pump was created but has not started.
- Host-owned cancellation during an in-flight START opening maps to the stable
  code-16 host error. Direct cancellation of the caller coroutine still
  propagates as coroutine cancellation.
- Cancellation cleanup claimed before an actor hop retains the original runtime
  and executes even when the facade operation finishes first. Late cleanup must
  not cancel or finish a replacement operation. Tests await the cleanup callback
  separately from the cancelled caller's completion.
- Physical power-loss durability is unverified.

## Managed backend adapter for React Native

- `createEncryptedUploadV2Backend` packages customer-proxy HTTP and session
  recovery in the native iOS/Android adapters. Hosts supply authenticated proxy
  routes, fresh app tokens, exact scope, and cancellation. Custom providers stay
  supported and own their own backend HTTP.
- Before another PUT, only the exact 409 `encrypted_upload_v2_staging_missing`
  permits upload.
- Keep opaque documents native. Require the signed receipt and CONFIRM before
  cleanup.
- Root normalizes to `apiBasePath: ''`; omission still means `/v1`.
- Managed Apple's session POST omits `end_user_id` to match the strict session
  schema. Recording creation and the native EndUser/scope fences keep it.
- Managed recording creation sends the exact capture UUID and generation.
  Existing v2 identity conflicts stay a safe refusal. Lost app journals are not
  reconstructed.
- Keep only an allowlisted neutral diagnostic when the adapter's own latest
  provider request becomes an exact structured material rejection. Do not infer
  an HTTP cause from the old material-rejection code.
- Managed completion detaches operation-context abort listeners only after the
  validated receipt/CONFIRM handoff. Explicit cancellation, configured scope,
  and disposal still refuse completion. See
  [the review](../parity/managed-completion-retirement.md).
- Initial unknown-create reconciliation, OS scheduling, and physical
  interruption remain open gates.
- New native application binaries and one-time proxy, auth, scope, and reconnect
  wiring are required.

## React Native surface

- `BotaDeviceSDK.recordings.syncEncryptedRecordingV2` is additive and explicit.
  Codegen carries only fresh capability, recording, checkpoint, session,
  progress, and stable-error metadata.
- Preserve `BotaClient`, legacy manager, and event compatibility. Never add an
  implicit legacy fallback.
- Native integration also covers mixed legacy/v2 catalog discovery, native
  upload-context relay, exact-operation cancellation, scoped native nonce
  access, and structural signed-owner replacement checks. No opaque upload
  material or recording bytes cross RN. Matching native artifacts and a matching
  application binary are required. See `docs/parity/v2-demo-*.md`.

## Web preparation

Web v2 preparation holds the shared runtime's exclusive owner from fresh
identity/context/nonce reads through the provider and durable journal writes. A
one-shot synchronous handoff transfers that ownership to the Rust workflow;
disconnect/destroy abort the provider and competing controls are rejected.
Successor journal replacement checks structural authorization identity using the
existing shared Rust decoder before dropping old checkpoints or bytes. The host
owns backend reconciliation and the device owns signature validation. Validate
successor document identity through Rust before resetting retained progress;
device signature verification remains authoritative.
