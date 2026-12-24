# Managed encrypted-v2 backend adapter

## Generic target extension (unreleased)

The ordinary managed backend is the only App upload entry. The server pins
storage at recording creation and supplies its HTTPS target and recipient key.
No Bota/BYO mode is sent to the firmware. Original ordinary clients retain their
existing protocol and verification guarantees.

The original storage capability (`B07A0004-0006`) retains its old flag set.
New Apple, Android, Web and React Native hosts first read the optional
`B07A000D-0000-1000-8000-00805F9B34FB` service's
`B07A000D-0001-1000-8000-00805F9B34FB` characteristic. It contains the complete
24-byte ordinary snapshot plus extension flags. Only explicit discovery absence
falls back to the old characteristic; transport errors, cancellation and malformed
values do not. BLE transport errors preserve the captured peripheral, service
and characteristic so absence is matched to that exact endpoint. Shared Rust
validates and hashes the selected exact bytes. Existing
Apps never see the new bit through their old read, preserving Bota uploads.

The capability manifest allocates `0x0400` (`generic_target_v1`). Authorization
flag `0x0010` binds an immutable generic target. X25519 retains the 408-byte
authorization and 580-byte manifest. Additional ordinary recipient profiles
require both `0x0400` and `0x0800` plus enough space in the signed-blob and
manifest limits at offsets 8 and 10. P-256 uses 441/613 bytes, P-384 uses
473/645 and RSA-2048 uses 670/692. Marked sessions keep their original layout.
See [wire layouts and test vectors](../../protocol/vectors/byo-recipient-envelopes/README.md).

The relay derives the exact manifest size from the admitted authorization.
Every chunk must declare that size, fit its bounds and belong to the same transfer.
For extended profiles the assembled manifest must identify the same suite and
bind the full authorization hash. The target and ciphertext digests follow the
variable public key. Use their shifted positions when checking the receipt.

A result-2 receipt requires the exact generic authorization and manifest.
Its publication digest is SHA256 of
`bota/enc-v2/target-completion/v1`, the 32-byte target digest, manifest digest and
ciphertext digest concatenated in that order. It records target ciphertext
verification and material delivery, not Bota plaintext/audio verification.
Old ordinary owners continue to require result 1. Firmware verifies signatures
and durable receipt readback before any cleanup.

Target headers allow at most 32 unique case-insensitive names, 128 bytes per
name and 2048 total wire bytes including CRLF and the terminating byte. Values
are printable ASCII. Generic capability permits the target's Authorization;
control credentials never flow to target requests. Host, framing, proxy,
cookie and `sec-*` headers are forbidden. Content-Type, when supplied, is
`application/octet-stream`. The cloud matches the firmware's URL/header budget.

Independent unpublished BYO factories, RPCs, package footer and recovery machine
are removed. Recording/session journals and ordinary cancellation, identity,
nonce recovery and receipt-only cleanup remain. No local BYO journal is migrated
or deleted by this change. Actual target segmentation requires storage-authority
progress; whole-file retry and BLE read resumption do not imply that capability.
Canonical generated-JS adoption, native packages and device qualification are
separate release checks; source changes alone do not establish installed support.


The unpublished [managed completion handoff](managed-completion-retirement.md)
separates normal terminal owner retirement from cancellation after the final
validated receipt/CONFIRM callback. Explicit cancellation, scope/disposal and
durable completion checks remain active.

The unpublished [V2 workflow admission correction](v2-workflow-admission.md)
reserves the existing control FIFO and holds one owner through identity/profile
preparation, generated transfer and cleanup. It adds no retry or network replay;
the durable Create boundary and exact physical retry gates remain explicit.

## October 15 managed recording-create identity correction

The shared Rust `ManagedUploadEvent::CreateRecording` plan now supplies
`recording_uuid` and `recording_generation` alongside the exact backend
`device_id`. Previously its create body omitted those fields even though its
session body supplied them. A fresh application namespace could consequently
create another cloud row for a retained physical capture before session setup.
The existing managed input already rejects generation zero and noncanonical
UUIDs; this correction adds no identity inference or validation restriction.

The current Bota API creates idempotently by device/UUID/generation when those
fields are supplied. Its existing HTTP 409 for a previously encrypted-v2 row
remains unchanged. Such a conflict preserves `recording_create_unknown` and
permits neither another create POST for that journal nor session/PUT. This prevents blank-identity
creation; it does not recover an uninstalled application's journals, reconstruct
its cloud pointer or authorize resuming an otherwise unowned V2 session. Legacy
four-byte file IDs must not be expanded into guessed full capture identities.

Backend source review also preserves the first legitimate session: matching
non-null UUID/generation pass `encrypted-upload-v2-session.service.ts` admission,
and `recording.repository.ts` retains them through its guarded `COALESCE` update.
This requires no backend change and is not deployed or physical acceptance.

The Rust regression checks stable capture identity across operation/peripheral
changes and distinguishes different devices, UUIDs and generations. A real
generated-host fixture models the existing backend conflict: it fails against
the preceding generated core because preparation incorrectly succeeds. Shared
Node/native and Hermes conformance checks assert all three identity fields for
root, v1 and dashboard prefixes. The preceding 768-check Hermes result is
historical; the canonical checkpoint below verifies the expanded 777 checks.

The actual Bota One recording-create proxy preserves both fields and forces its
authenticated EndUser after an owned-device read. Its existing 23 tests and
three supplementary actual-handler fixtures pass (exact forwarding, unchanged
409 and foreign-device refusal); this is source verification, not deployed
proxy attestation. The compatibility Android `NativeUpload.kt` and Apple
`UploadOperation.swift` recording-create HTTP bodies also preserve the capture
UUID and generation, allowing the ordinary backend to arbitrate the identity
and reserve the selected destination before session creation. The optional
`recorded_at` remains omitted by these clients; metadata timestamps do not make
it a required replay field. Installed OS ports remain unchanged.

At isolated source `11afdedd`, formatting passes and the new generated-host
fixture is red against the preceding committed core. Offline MSVC compilation
stops at unavailable `link.exe`; no downloaded toolchain or execution-policy
bypass is used.

### Canonical execution checkpoint

Exact build-only branch CI `38820667717` passes Linux Rust/tooling, including
`recording_create_preserves_capture_identity_across_transport_and_operation_changes`.
Its stale committed-core comparison intentionally fails and supplies canonical
diagnostics. The retained artifact's transport digest, all 106 exact source
inputs, Linux Rust 1.98.0 and Binaryen 132 provenance verify before adoption.
The generated core is 3,971,776 bytes, SHA-256 `46760f5c…`, with source digest
`7015d6dc…`; the actual fresh-namespace conflict fixture then passes independently.

All 511 local RN tests, normal module/CommonJS/types build, strict TypeScript,
unchanged Codegen contract, package metadata, compiler-free provenance and the
33-package license gate pass. The first full Windows run passes 510/511 because
automatic CRLF checkout changes the unchanged raw JSON vector digest; restoring
that fixture's exact committed LF bytes produces 511/511 with no tracked fixture
or test change. The older 768-check result does not qualify this new core;
nine added identity checks bring the new canonical run below to 777 checks.

Reviewed against Upload Management §1.1: exact create identity and safe conflict
refusal match source/host regressions. Canonical-branch runtime execution passes
below; actual Apple pin reproduction, complete exact-main CI/License/49-file
preservation, publication and physical acceptance remain separate pending gates.
That historical run did not qualify native compatibility creation; its current
contract is specified above.

### Apple checksum and manifest preparation

Canonical branch `37dcf521` passes Rust/tooling, all 511 RN tests and the
JavaScript runtime job in exact CI `38821729337`; its License Gate
`38821851351` passes. Its fresh logs verify the 3,971,776-byte canonical core,
source digest `7015d6dc…`, 146 Rust/JS RPCs across all 13 commands and the complete
BYO batch trace, plus 777 pinned Hermes 0.17 VM/Node checks at 23:17:05 UTC.
These are exact branch runtime gates, not all-nine main qualification.

Source-only `11afdedd` Apple job `116716205790` passes. Its preserved artifact
transport digest and manifest source/version verify, and its native inputs are
identical to the canonical branch. Actual archive SHA-256 values are
`ad00d21ee48249716b5592689df83e6d7f1846ad2cca313ad3976433543393a7`
(Swift) and `6efc09c0d3e835218e086747826ac16cc167264b4649553c8ed23728f10612f5`
(CocoaPods). Existing generators refresh only the two checksum pins. The
Flutter manifest generator refreshes its Apple checksum projection and
root/Flutter source provenance in the same preparation; all 59 Flutter files,
their deterministic archive and other metadata remain unchanged. All 23
Apple-metadata/Flutter-publication tests, generator checks, exact Flutter
candidate verification and checked-template comparison pass.

| Requirement | Evidence | Status / remaining gate |
| --- | --- | --- |
| Stable capture identity reaches creation before session setup | Exact Rust identity fixture; real generated-host existing-V2 conflict case; 511 hosted RN tests | Matched for Rust-generated route; native compatibility HTTP bodies remain separate |
| Ambiguous ownership cannot create/reopen another V2 row | Existing 409 and `recording_create_unknown` preserved; no later HTTP in fixture | Matched bounded regression; lost-journal recovery remains unimplemented |
| Shared semantics remain Rust-sourced and portable | Exact Linux artifact, 106 input hashes, canonical provenance, 146 RPCs/777 Hermes checks and unchanged OS/Codegen contract | Matched canonical branch; exact-main qualification remains required |
| Release archives match their checksums | Preserved exact-source Apple archives and generator-only pins/projection; 23 metadata tests | Prepared; all nine fresh main jobs/License/49 files and actual pin reproduction remain required |
| Publication and real devices have separate acceptance | Private committed-source original RN package; public beta.18 remains baseline | No beta.19 publication, new phone acceptance or device cleanup claimed |

## October 13 generated-JS root proxy admission (beta.17 preparation)

Some authenticated customer proxies expose `/recordings` directly at the HTTPS
origin. The RN facade now normalizes that root to an explicit empty
`apiBasePath`; Rust `ManagedUploadInput` accepts it and produces exact root
recording/session routes. Existing nonempty prefixes remain strict slash-separated
ASCII identifiers, and omission still selects `/v1`. This neither rewrites the
host origin nor introduces a fake prefix or fallback transport. Authorization,
scope identity, durable recovery and signed receipt cleanup remain unchanged.
The compatibility Apple/Android validators admit the same explicit empty prefix;
their existing native route fixtures cover exact root/prefixed paths and reject
malformed prefixes. Those compatibility changes require rebuilt native apps;
the generated-JS factory executes the Rust-generated fix in its JS bundle.

The facade and native Rust regressions first fail against beta.16, then exercise
root/prefixed routing, the omitted-prefix default and malformed path rejection.
Canonical generated-JS, full hosted CI, publication and physical app acceptance
remain preparation gates; see the [beta.17 preflight](../../release/evidence/2.0.0-beta.17-preflight.md).

Published beta.11 adds `createEncryptedUploadV2Backend` to the React Native App
SDK on iOS and Android. It packages the native HTTP/journal implementation
previously supplied by Demo. Package publication and public consumers pass;
physical acceptance remains separate. Beta.10 does not contain this helper. Existing custom native providers
remain supported. The Apple/Android material API gains an optional
`reconcileStaging` callback without changing the wire protocol.

## October 12 Apple session request correction

Published beta.15 removes `end_user_id` from the managed Apple's encrypted-v2
session POST. The strict existing session contract accepts only the ten device,
capture, capability, nonce and ciphertext fields; the extra EndUser field made
Apple preparation fail while Android already sent the accepted body. Ordinary
recording creation still includes the exact EndUser, and native journal/account,
project, device and binding checks are unchanged. The backend derives session
ownership from the authorized recording and authenticated route.

The native request regression checks the complete session key set and separately
retains the EndUser on recording creation. It failed against the previous Apple
body, then all 21 native upload suites passed after the one-field removal under
Swift 6 with warnings as errors. This proves emitted request parity. Exact
beta.15 CI, protected publication and public package verification passed; see
[publication evidence](../../release/evidence/2.0.0-beta.15-publication.md).
Rebuilt consuming apps and a fresh managed Bota One physical upload remain
separate acceptance gates.

| Requirement | Evidence | Status |
| --- | --- | --- |
| Emit the existing strict encrypted-v2 session body | Red/green native request regression verifies exactly ten keys | matched |
| Preserve account/EndUser authorization and recording ownership | Recording-create EndUser assertion remains; no scope/auth/journal code changed | matched in controlled tests; physical acceptance separate |
| Preserve normal upload/recovery fences | Complete 21-suite native backend regression runner passes | matched in controlled tests |

## Customer integration

```ts
import { createEncryptedUploadV2Backend } from '@bota.dev/react-native-app-sdk';

const lifetime = new AbortController();
const uploads = createEncryptedUploadV2Backend({
  baseUrl: 'https://your-backend.example/v1',
  scopeKey: `${environment}/${accountId}/${projectId}/${endUserId}`,
  accountId, projectId, endUserId, environment,
  signal: lifetime.signal,
  getAccessToken: async signal => getCurrentAppAccessToken(signal),
});

// Use a freshly connected, authorized device and its v2 catalog entry.
// Invoke this same operation after reopening/reconnecting to resume its journal.
const { recordingId } = await uploads.sync(device, recording, {
  deviceId, bindingGeneration,
  onProgress: progress => showProgress(progress),
});

// On logout, project/account/device-binding changes, or host teardown:
lifetime.abort();
await uploads.dispose();
```

This removes custom native HTTP, status-polling and journal code from customers.
The host still supplies fresh app credentials, stable identity, scope
invalidation and the reconnect/sync trigger. Construct a new helper for a new
scope; an A → B → A account transition never revives an aborted helper. The
existing legacy `complete`/`uploadRecoveryProvider` callbacks do not select v2.
A package upgrade alone does not migrate an application using the legacy path.
A new native app binary is required for the added TurboModule. When migrating
an existing custom journal, pass its exact per-recording `priorUpload` pointer
to `sync`; the helper cannot infer identities stored by arbitrary host code.
Keep unresolved old work until reconciled instead of treating it as a new upload.

The HTTPS base URL is the route prefix of the customer's authenticated proxy.
It must expose the existing Bota encrypted-v2 recording creation, session
create/status/recover/staging-url/manifest and device context create/status/proof
routes, preserving response bodies and status codes. The backend authorizes
the exact tenant, EndUser, device and binding; the app supplies an application
access token, never a Bota secret API key. The optional `organizationId` supports
the first-party dashboard bridge, whose base path is
`/dashboard/projects/{projectId}`. No Bota API schema changes are required.
An integration exposing only legacy upload-complete must add the v2 proxy routes.

## Recovery and completion

Native journals bind the backend origin/prefix, account/project/EndUser,
environment, device/binding and exact recording UUID/generation/length/hash.
The journal stores metadata and cloud identity, not credentials or signed
documents. Reopening and syncing the same recording reuses that identity and
queries the session. An ambiguous initial recording/session creation is parked
instead of issuing a potentially duplicate POST; automatic reconciliation of
that initial unknown outcome is not implemented in this adapter. The first-party
dashboard has a scoped lookup endpoint, but it is not a public API-key route.

Before any new ciphertext PUT, the SDK tries the exact manifest, then validates
the retained local file after the provider callback. An accepted manifest skips PUT. Only HTTP 409 with
`encrypted_upload_v2_staging_missing` permits PUT. Generic conflict, permissions,
transport failure and server failure do not prove the object absent. Already
staged/ready/processing/published sessions also skip PUT.

In the generated React Native host, a failed `staging-url` request can be
repeated on the same recording, session and owner revision. Temporary network failures,
HTTP 429 and HTTP 5xx allow four retries after 2, 8, 20 and 30 seconds. Request
duration adds to these delays. Each attempt checks cancellation, scope and
session expiry and obtains credentials again. This applies to both BLE and
local Wi-Fi transfers. The phone can regain Internet access after leaving the
device hotspot without starting a second download. Explicit permanent transport
failures such as a rejected TLS connection stop immediately.

Only the URL request runs inside this retry loop. The host checks the retained
file before sending it. A failed file request returns to the usual recovery
flow. Exhaustion preserves the last error and the upload journal. In Demo,
retry the pending recording with its original transfer method. Device cleanup
still requires the signed completion receipt and matching confirmation.

After manifest acceptance, native code polls session status every two seconds
for at most 60 polls. Each retry-safe request can make up to three attempts
with a 250 ms delay for transport/429/5xx failures. HTTP latency adds to the
polling window. Exhaustion retains recovery state and source audio; the host's
next sync/reconnect resumes. There is no OS background wakeup guarantee.
The firmware owns direct WiFi/4G retries independently.

V2 manifest acceptance is `202`; verification remains asynchronous. Recording
`pending` and session `ready`/`processing` are not deletion permission.
Publication sets recording `uploaded` and supplies the exact signed receipt.
Native SDK/firmware validate the receipt before CONFIRM/deletion; the backend
journal is removed only after native sync confirms success. App closure can
interrupt cleanup while cloud verification continues.

After successful native cleanup, the helper does not issue a redundant cancel
that could turn confirmed success into a spurious retry after bridge teardown.

## Design and acceptance review

Reviewed against Upload Management §1.1 and Encrypted Upload v2. Exact main
CI `37078793682` and License Gate `37078793554` pass at `344cd2e`; see the
[publication record](../../release/evidence/2.0.0-beta.11-publication.md).

| Requirement | Evidence | Status / remaining check |
| --- | --- | --- |
| Small customer integration; app authentication stays scoped | Exported helper, native credential broker, nine JS integration cases | 158 RN tests and linked iOS/Android consumers pass |
| Reuse exact recording/session after interruption | Ported native journals and restart/nonce recovery suites | 43 Android recovery tests and 16 Apple suites pass; initial ambiguous create remains parked |
| Lost PUT response does not cause another upload | Native manifest replay tests and registry manifest/lease validation tests | Native host/registry CI passes; physical interruption checks remain unverified |
| Account changes reject late work | Captured scope, AbortSignal, fresh credential requests, cancel/dispose tests | JS/native cancellation suites pass |
| Cloud commitment and device cleanup are distinct | Native receipt validation/CONFIRM unchanged; journal completion delayed | Host suites pass; device power-loss qualification not run |
| Historical native compatibility path keeps opaque artifacts and audio outside JS | Metadata projection and native material registry | Codegen/type checks and linked packaged consumers pass; generated-JS ciphertext handling has its separate runtime boundary |
| Existing custom integrations remain valid | Optional native callback defaults to old decision provider | Existing suite and native CI pass |

The first CI pass caught a file-check ordering regression: provider callbacks
can change the file, so validation must remain after the callback, including
when it skips PUT. The original tampering regression is retained unchanged.
The corrected source passes it in exact candidate and main CI.

The beta.11 change does not claim cross-channel deduplication, a new async API, physical
parity, streaming-v2, or release-gate enablement. The standalone Apple/Android
facades keep their custom-provider integration; this packaged HTTP convenience
entry point is currently React Native only.
## October 15 managed-prepare diagnostic preservation

The managed backend now retains an allowlisted, neutral diagnostic from its own
prepare call when the public client subsequently rejects that profile as
`application_material_rejected`. Only known managed-upload codes or an exact
canonical HTTP status marker are retained, with the fixed operation
`PrepareEncryptedUploadV2`. Provider messages, bodies, details, causes, tokens
and signed material are excluded. An existing material rejection alone still
does not establish an HTTP status or backend cause.

The diagnostic belongs to one sync invocation and its latest profile request.
An older provider completion cannot overwrite a later request. Substitution
requires an exact structured material rejection at a known encrypted-upload
operation; unrelated cancellation, protocol and cleanup failures remain intact.
The wrapper joins its existing coalesced cancellation before substitution and
rechecks external scope, caller and disposal state. No retry, journal, receipt,
CONFIRM, identity or authorization rule changes.

Seven composed host groups pass with the real public recording client and
managed wrapper. They cover recognized/redacted errors, malformed/unknown and
foreign-operation refusal, separate invocations, out-of-order profile requests,
scope/caller cancellation during joined cleanup, and cleanup-failure precedence.
The generated-core HTTP409 case makes one exact identity-bearing create POST,
preserves `recording_create_unknown`, and performs no session create or PUT.
The preceding implementation loses the useful diagnostic in the red fixtures.

| Requirement | Evidence | Status |
| --- | --- | --- |
| Preserve bounded managed failure without exporting provider material | Real client/provider composed fixtures and canonical HTTP conflict | matched locally |
| Diagnostic cannot cross invocation/request ownership | Separate-invocation and reordered profile-request fixtures | matched locally |
| Keep cancellation, cleanup and commitment policy | Joined cancel, external abort and cleanup failure cases; existing confirmation gates unchanged | matched locally |
| Explain the earlier phone's actual HTTP failure | Historical terminal code was already discarded | unverified; no inferred HTTP409 |
| Published package and fresh normal-app success | Final exact-source qualification and phone run remain separate | open |

This is a TypeScript host diagnostic correction. Rust/generated core and native
contracts are unchanged. Local fixtures do not recover an uninstalled native
journal or establish cloud commitment, device cleanup or physical acceptance.

The frozen combined successor passes all 522 RN checks, normal module/CommonJS/
declaration builds, strict types, Codegen, compiler-free core provenance, package
metadata and the 33-package license gate. Exact main CI, preserved archives,
publication and fresh normal-app acceptance remain separate gates.

### Dashboard recovery by capture

The generated React Native adapter uses one Dashboard preparation endpoint for
both first sync and retry. This section supersedes the earlier Dashboard creation
and recovery limits. Custom proxy routes retain their existing behavior, including
stopping on uncertain creation. Standalone native, web and desktop hosts do not
gain this adapter automatically.

Deploy [Dashboard support](https://github.com/bota-dev/bota/pull/805) across the
API fleet before enabling this SDK. It uses the existing schema through migration
174. A missing endpoint, malformed response or authorization failure stops the
attempt. The SDK never falls back to separate recording and session writes on a
Dashboard error. The project in the Dashboard base path must match the scope.

#### Preparing a recording

`POST /dashboard/projects/{projectId}/devices/{deviceId}/encrypted-upload-v2/prepare`
identifies the device recording by UUID and generation within its authorized
scope. Supply binding generation, end user, immutable ciphertext evidence,
timestamps and device capabilities. The requested channel can change between
attempts. Keep any known cloud recording ID as `expected_recording_id`.

| Result | SDK behavior |
| --- | --- |
| Existing authorized owner (200) | Check the returned recording, session, revision, channel, ciphertext and authorization. Reject conflicting evidence or an owner rollback. |
| `needs_nonce: true` (200) | Only when creation is allowed, read the device nonce, persist the uncertain attempt and repeat the same preparation once with the nonce. A concurrent winner can return 200. |
| Newly issued owner (201) | Require the nonce-bearing request and check the returned grant against that nonce and channel. |
| Ownership conflict (409) | Keep local state. Only the documented conflict code maps to `BOTA_UPLOAD_IDENTITY_CONFLICT`. Historical recording-only results require server proof before attaching a session. |
| Confirmed deletion (410) | Only the exact deletion code records a scoped tombstone. No device deletion follows from this response. |

A known session or local checkpoint disables initial creation. Apps that have
already observed publication can also pass `allowCreate: false` without a cloud
pointer. Preserve IDs, uncertain attempts and device evidence across process
death. A timeout alone cannot authorize a new recording.

#### Changing the requested channel

An unfinished relay owner may change between BLE and local Wi-Fi. The SDK uses
the existing session recovery endpoint with the parent revision, device nonce
and target capabilities. It persists the attempt before dispatch. After an
interruption it can replay that parent request and verify the returned child,
including the higher revision, grant nonce and destination, before accepting
lineage. An unrelated owner cannot authorize reuse of a local checkpoint.
Direct Wi-Fi and cellular owners stay on their device-managed path and report
`BOTA_UPLOAD_DIRECT_OWNER` to a relay caller. Marked captures can switch between BLE and
[negotiated local Wi-Fi](local-wifi.md#highlight-integration-checklist) only
before manifest acceptance. After a failed switch, the SDK may abandon the
local route on a BLE retry only when a fresh authenticated prepare returns
the same active BLE parent. A changed owner still requires proof of succession.

| Transfer | What can resume |
| --- | --- |
| Same channel | Use the existing validated resume protocol and the verified owner or replacement. |
| BLE to local Wi-Fi | Check the prefix and new manifest before requesting the remaining range. With BLE prefix migration enabled, retain the last BLE window until the Wi-Fi download completes. |
| Local Wi-Fi to BLE | On paired builds try a verified Wi-Fi prefix, or the last eligible BLE window when only BLE migration is enabled. With no eligible point, keep the Wi-Fi journal and file until the device accepts START at zero. |
| Ready or processing | Poll the accepted session within the existing budget. For a marked local owner replay its marker batch on the original route before polling. A BLE retry asks the caller to resume Wi-Fi. |
| Published | Use the original owner and receipt for confirmation. Skip cloud ciphertext, manifest and marker submission. |

If the managed journal disappears while an old checkpoint remains, a higher
cloud revision alone cannot prove a Wi-Fi handoff. The SDK preserves the file
and stops unless it can establish the missing relationship, for example by
replaying a known parent and nonce. A BLE-only replacement can restart from
zero after device admission. It cannot inherit an unproven prefix.

Publication alone cannot establish device confirmation. The current firmware
still requires admission, transfer proof, the exact receipt and its confirmation
exchange. A verified complete file can avoid reacquiring bytes, but the device
can still require EOF or reject a stale grant. If the original Wi-Fi owner needs
a hotspot join and the caller chose BLE, the SDK reports
`BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED`. The user can retry with local Wi-Fi.
Keep the task on failure. Only the existing confirmation handoff completes the
journal. There is no new independent acknowledgment or deletion guarantee.

#### Upgrading an app

`MANAGED_CAPTURE_RECOVERY_VERSION` is 2 on this generated adapter.
`inspectRecovery` is a local hint that performs no network or nonce reads.
Do not use it to lock a manual retry to the last channel. Supply `priorUpload`
for a known legacy pointer or `pendingCreate` for an exact unresolved creation.
Use `recording_create_unknown` before a recording ID is known and
`session_create_unknown` with the known recording ID otherwise. With an exact
session and revision, a legacy journal can seed `priorAuthorizationNonceSha256`
and `priorRecoveryNonceBase64` once. A newer managed journal wins on restart.
Keep this evidence private and scoped to the account, binding and capture.

The host awaits `onRecoveryState` at discovery and before device confirmation.
The app can persist `awaiting_device_confirmation` across a crash. Treat callbacks
as repeatable and await successful sync before clearing the task. Older strict
readers may reject the new journal fields. Avoid downgrading with pending work.
Direct Rust consumers constructing modified public model variants need to
update their initializers.

#### BLE opening and manifest preparation on the generated React Native host

The host waits for a successful SIGNED_BLOB_V2 RESULT matching the current
kind and write ID before sending a resume request. After the GATT write,
allow 90 seconds for each Wi-Fi prefix proposal or BLE RESUME on ciphertext
files of at least 16 MiB. The size threshold is provisional pending BES cold
and warm timings. Smaller ordinary resumes and START retain the normal
30-second timeout. Cancellation and rejection still stop the attempt.

The final durable window ACK and an accepted RESUME at the exact ciphertext
length each allow a single 90-second wait for the first manifest chunk.
The device may need to read the sealed file again. Replaying a final ACK
does not renew this deadline. Once the receiver accepts a manifest chunk,
the ordinary 30-second idle timeout applies again. Partial audio windows,
GATT admission, authorization, the Wi-Fi path and receipt waits keep their
existing budgets. This wait cannot extend a signed grant.

A BLE receive timeout reports retryable `timeout` and retains the verified
checkpoint. Recover the original capture. No timeout authorizes a new cloud
recording, an unverified restart, a receipt or device deletion. An accepted
resume at EOF can fetch fresh completion evidence without repeating audio.

#### Source conformance and remaining checks

| Requirement | Evidence and remaining check |
| --- | --- |
| Reuse a capture safely | Rust and generated-host tests exercise project mismatch, lost responses, concurrent issuance, refused creation and tombstones. Verify mixed-version rollout on the target deployment. |
| Preserve progress only with proof | Transfer fixtures cover signed handoff, nonce mismatch, prefix corruption, interrupted checkpoint commits and a safe BLE restart. Verify real device admission, reboot and interruption on both paths. |
| Allow bounded BLE manifest preparation | Generated-host tests exercise slow first chunks after Wi-Fi fallback and EOF resume, duplicate final windows, stalled transfers and cancellation. Verify the large marked recording, both receipts and device confirmation on hardware. |
| Separate publication and device confirmation | Tests cover bounded polling, receipt corruption, hotspot consent, cancellation and retention until confirmation. Test firmware rejection and permanent device state on hardware. |
| Preserve app state | Public facade tests cover callback ordering, legacy inputs and error propagation. Exercise process death and logout in the consuming app. |
| Resume an interrupted legacy queue item | Queue and bridge fixtures cover the explicit `transferPending` flag. Older ambiguous pending tasks stay blocked. Matching native persistence adapters are required. |

### Progress-based Dashboard relay

Leave `backend.relayLease` disabled for existing firmware. On qualified builds
enable it to request longer signed grants. Separately set `backend.blePrefixResume`
only for devices that can migrate a verified checkpoint across signed owners.
When a Wi-Fi owner intervenes, verify the Wi-Fi parent and retained BLE
parent separately in the same managed recovery history. The BLE request
uses the original BLE parameters and offset, even if Wi-Fi progressed further.
The separate `backend.wifiPrefixResume` test option enables the
[BES Wi-Fi proposal](local-wifi.md#returning-to-ble). Keep it disabled
for unqualified devices.
The generated React Native host requires the explicit lease option and checks
`lease_supported` on the authenticated session response. The live lease clock
is separate from the immutable signed document. Verified BLE progress schedules
one renewal at a time in the last three minutes. The Wi-Fi path contacts the
cloud after the local reader and control connection drain. Verify the response
session, owner and deadline on every renewal. A new grant requires the existing
signed recovery path and fresh proof of the exact capture.

A compatible OS host can send same-owner ciphertext in 1 MiB ranges to Bota
storage for files above 1 MiB through 512 MiB. After manifest reconciliation
reports missing staging, verify the whole file and read the server offset.
Replay only an identical part after transport ambiguity. If a replay or a
sealed response reports more than the submitted part, read the same
session's parts status once. Require the same upload ID, epoch one, a
valid contiguous boundary at least as far as the reply, and a consistent
seal before reporting progress. Reject jumps on an ordinary acceptance.
Keep the whole-file
path for other targets and older hosts. No part acknowledgement completes
a recording. The verified manifest, publication, signed receipt and device
confirmation remain mandatory.
