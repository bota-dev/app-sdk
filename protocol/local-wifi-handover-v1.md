# SoftAP handover over HTTPS

A local file, FINISH or a submitted upload stays pending until the cloud confirms publication
for that recording. Preserve the device source until signed confirmation completes. If a link
change cannot reuse a checkpoint, retry the whole file from zero after resolving the previous
owner and verifying fresh authorization. No offline retention period is guaranteed.

**Protocol v1, revision 0.6 · 2026-12-24 · Integration contract**
Revision 0.6 keeps the 0.5 grant and control formats and clocks. The read-only handover
characteristic now reports revision 2 to distinguish older timing rules. Section 7 specifies
durable preacceptance, delayed cloud delivery and recovery after prolonged inactivity.
This negotiated extension preserves profile 2 and its BLE requirement.

## Transfer sequence

Authorize one ordinary encrypted-v2 BATCH recording on router A. Download over the device hotspot
without cloud calls. Publish on any network that reaches the backend, subject to renewed cloud
authority. Keep Bluetooth on until the device confirms handover. No SIM is required.

**Compatibility.** Profile 2 still uses BLE through FINISH / EOF and LINK_CLOSE / OFF. Preserve the
16-byte capability value (flags `0x1F`), kind 7 and all existing frames. Enable handover only with
explicit firmware, SDK and backend support. Legacy peers keep BLE connected. Never downgrade
silently after authentication failure or an uncertain result.

### Before joining the hotspot

**Authorize one recording.** On trusted BLE, install kind 1 with nonce N1. Wait for a matching
success result before reading N2 for kind 7. Keep its 30-second installation window and 300-second
lifetime from N2 issuance. Verify LINK_QUERY / idle. Persist the owner on `LOCAL_PREPARE`. Verify
PREPARED and the full manifest. Complete online preacceptance and local readback per §7 before
LINK_OPEN. `READY` supplies connection material only.

**Obtain a separate signed grant while online.** Scope it to one device, project, user, binding
generation, recording UUID and generation, upload UUID, `owner_revision` and transport `session_id`.
The GET token grants no control rights. Never reuse the BLE key for HTTPS control.

### Device HTTPS operations after READY

**TAKEOVER.** Pin the device TLS 1.3 SPKI. Authenticate the request ID, session and owner against
the grant. Verify live BLE authorization, recording scope and deadlines. Serialize commit with BLE
disconnect. If disconnect wins, revoke and release as in profile 2. If commit wins, transfer control
atomically, retire the BLE transfer key and return the request ID, session, owner, state and
remaining lifetime.

**STATUS.** Keep the phone's Wi-Fi lease during uncertain handover, even on BLE loss. For a lost
reply, authenticate a status query or retry the same request idempotently. Reject conflicting reuse.
Only a matching committed result allows the App to say Bluetooth can be turned off. Queries and
retries never extend the grant.

**After commit**, guard `lw_on_ble_disconnect()`, `ap_stop_internal()` and HTTPS shutdown by session
and owner. Ignore old BLE disconnects, timers and CLOSE commands for this transfer. BLE loss alone
must never stop the reader, trigger failure vibration or require BLE cleanup.

**GET / Range.** Allow one reader across successive pinned TLS connections. Within the grant, resume
interrupted Wi-Fi reads at verified durable prefix P with `If-Match`. Require 206, the same strong
ciphertext ETag and matching Content-Range start, end and total. Never append a 200 response or
advance BLE checkpoint.

**FINISH / EOF.** After durable file and manifest verification, close the reader. Check LOCAL_FINISH
identity, owner revision, length and both digests. Return equivalent EOF evidence including block
count. Recover lost replies idempotently without downloading again. Partial files cannot finish. EOF
grants no deletion rights.

**STOP / CLOSE.** Cancel and join the GET first. Keep Wi-Fi connected for authenticated STOP on the
next TLS connection. Use CLOSE for normal release. Acknowledge CLOSING before teardown. Record OFF
only after the reader, HTTPS service and AP stop. Retain the outcome or failure reason for the next
trusted connection. Release the phone network without a BLE write. Unknown OFF blocks competing
device use but permits upload with complete local evidence.

### Expiry, publication and cleanup

**Apply the phase deadlines in §5.** A successful commit transfers the AP, reader and HTTPS control
to the signed offline deadline. Stop at that deadline or idle expiry, even without a connected
phone. Cloud renewal cannot extend device access. If the local grant runs out before completion,
save P, leave the hotspot and renew online with fresh trusted BLE.

**Reconcile the original recording** on router B, even with Bluetooth off. Keep the task pending
offline. Revalidate cloud authority and query the committed upload offset C. If C is zero, upload
from the verified local file and keep P. If published, recover the receipt. Follow §7 on lease
expiry. Never use `local_wifi` (0x08) for BLE RESUME_REQUEST (0x22). Switching requires an
authorized replacement for the original recording ID, a new upload UUID and higher owner revision.

**Retain the source** until firmware verifies and persists the kind 2 receipt and accepts matching
CONFIRM over trusted BLE. Defer this step until reconnection if needed. The existing `0004` marked
relay requires kind 5 and verified BLE marker documents before LINK_OPEN. Only the separate
[Marker HTTPS trial](#marker-https-trial) defers those documents until verified takeover.
Require both kind 6 receipts and durable terminal read-back before CONFIRM. Verify
storage `STATUS_V2` on 000A after cleanup under PROTO-001 §§8–9. Hotspot STATUS cannot replace it.

See the [ordinary 0.6 firmware acceptance checks](local-wifi-transfer-extensions.md#ordinary-06-firmware-acceptance).
STOP and CLOSE both require a 184-byte binary response. A seven-byte ASCII CLOSING body is invalid.

## Integration decisions

**Change from 0.4.** The 300 s kind 7 window admits a takeover. A committed session may read beyond
300 s and the captured cloud lease, up to the signed recording deadline and the two-hour ceiling.
The SDK alone owns its 240/270 s admission plan. The wire layouts, opcode values, signed envelope
sizes and BLE history remain unchanged.

**Rollout.** Firmware must implement the timing, persistence and teardown checks before reporting
`0005 = 02`. Older builds including 0.4 shared `01` despite different timing semantics. They stay
on BLE control. Deploy compatible storage, API and workers before qualifying the new firmware
with the paired SDK. Finish or drain requests to older issuers first. A mixed fleet can ignore
the revision header or reject a valid request. A missing capability in a lease cannot grant
handover. Preserve accepted tasks, history and receipts during rollout and rollback. Verify
[hardware acceptance and recovery](local-wifi-transfer-extensions.md#ordinary-06-firmware-acceptance)
on each target build, including the longer offline revocation window.

**A · Cancel the GET first.** On user stop or planned rotation, the SDK disables retries, cancels
the native GET socket even if a read is blocked, joins the reader and settles in-flight storage
writes. Keep only verified prefix P. Retain the Wi-Fi network, pin and K. Send authenticated STOP on
a fresh pinned TLS connection using a separate cleanup cancellation context. Release the phone
network last. A second concurrent TLS worker is optional.

**B · Return to accept after a stalled write.** After commit, FIN, RST, send failure or a 5 s write
stall closes only that GET and file. Bound the entire no-progress interval, including TLS retries
and socket teardown. Return to accept without blocking on close_notify. The local transfer remains
ACTIVE. Allow Range or STOP until idle or absolute expiry. A socket break alone cannot prove user
intent, trigger a failure vibration, mark EOF or release the AP. If STOP never arrives, normal
expiry still reclaims resources.

**C · FINISH and EOF.** Within the 124-byte LOCAL_FINISH, match header and transport ID, both UUIDs,
recording generation, owner revision, ciphertext length at 52, `ciphertext_sha256` at 60 and
`manifest_sha256` at 92. Hash the exact encrypted object and exact manifest bytes. No plaintext
digest. After the reader exits, atomically persist FINISHED and the original 128-byte 0xB1 EOF with
block_count u32LE at 124. For HTTP 200 put that frame unchanged at bytes 56–183 of the 184-byte
response. Reuse identical EOF on retry. Reject further GET/Range with 409 BAD_STATE. Keep STATUS and
CLOSE available.

**D · Asynchronous release.** On STOP or CLOSE, block new readers and send one 202 CLOSING on that
request's TLS connection. Flush with a bounded wait and tear down even if the reply is lost. The
shutdown supervisor records OFF only after resource release. Recover OFF or FAILED using the
protected BLE history query under item 6 below. Never wait for OFF on the closing socket. An
unanswered close leaves release UNKNOWN without invalidating verified EOF.

**E · Commit race.** Whichever transition commits first under the owner lock wins. If BLE disconnect
wins, abort admission and release as in profile 2. If TAKEOVER wins, ignore the old disconnect. The
SDK assumes neither outcome. Require a matching 200 ACTIVE from TAKEOVER or STATUS before starting
GET. FINISHED restores evidence only. AP loss, a BLE callback or a STATUS timeout leaves the outcome
UNKNOWN. Preserve P, use bounded recovery, then leave the network and reconcile on trusted
reconnect. Do not downgrade or issue a speculative GET.

**F · One reader.** Multiple serial TLS connections may reopen the same immutable file. Never serve
two readers concurrently. Only the SDK verifies P against durable local bytes and identity. Firmware
validates scope, object, single range bounds and the strong If-Match ETag. For nonzero P the SDK
must require 206 and verify Content-Range start=P, end, total and exact body length before
committing progress. Never append 200. Firmware does not track P, and bytes sent cannot advance the
BLE checkpoint.

**G · IDs and retry limits.** Key the in-memory request table by grant_id and request_id. Bind each
admitted ID to method, path and an exact request-body digest until teardown or expiry. TAKEOVER uses
grant_id. STATUS has its own ID. An identical STATUS may return a newer snapshot. Reject different
authenticated bytes or a different operation under a retained ID with 409 ID_CONFLICT. Keep accepted
mutations and up to 32 distinct STATUS IDs per grant. Further new STATUS IDs return 409 BUSY without
blocking STOP or CLOSE. The 24 h result history cannot replay commands.

For each uncertain mutation allow at most two STATUS calls and one byte-identical resend within one
10 s recovery window, clipped to remaining authority. Query before resending. Only retry if the
authenticated state still permits that operation. A lost 202 with unreachable STATUS goes to history
recovery. For STOP, start the 10 s budget at cancellation, including reader shutdown. Never retry an
authentication or ID conflict as a new action. Preserve UNKNOWN if the budget expires.

**H · Clock without verified UTC.** Apply the signed intervals against the original N2 monotonic
sample as specified in §5. Missing UTC alone does not block handover. Reject a missing anchor,
invalid signature, mismatched times or discontinuous elapsed clock. Existing kind 1 admission and
receipt verification remain independent. No phone-supplied duration or extra wire field is required.

**I · BLE exclusion and Highlight.** From commit until resource release, erase the old BLE transfer
key and reject local Wi-Fi CONTROL writes with ATT application error `0x80` (handover busy). Send no
plaintext event and never reuse the retired key. Reject a new kind 7 installation on any link,
including a reconnect, with correlated SIGNED_BLOB_V2 RESULT `0x000E` (OWNER_BUSY) at COMMIT. Do not
replace the owner. Capability reads and unrelated authorized services retain their own rules. After
release require a fresh kind 7 for local control or history.

Marked handover requires separate negotiation. Install kind 5 over BLE before kind 7. The
[Marker HTTPS trial](#marker-https-trial) registers the manifest and descriptor before LINK_OPEN.
It transfers the seal and pages over HTTPS after commit. After publication, restore trusted BLE. Deliver kind 6 and verify both receipts and
durable terminal state. Subscribe to storage 000A STATUS_V2 before CONFIRM. If no notification
arrives within 2 s, read once on that same connection. If disconnected, reconcile the original owner
on reconnect. A stale snapshot cannot prove cleanup. Legacy profile 2 remains unchanged.

## 1 · Scope and discovery

One ordinary encrypted-v2 BATCH recording per session. Verify pinned TLS, the session, the owner and
a committed TAKEOVER before the first GET. Only a committed transfer may read past its cloud lease.
This exception covers offline device reads, FINISH and device control. It conveys no authority to
write to cloud storage, publish or delete a recording. Highlight, batch reuse and automatic BLE
fallback remain outside v1.

Read `B07A000B-0005-1000-8000-00805F9B34FB` on the trusted target for each physical connection
after validating profile 2. Keep the characteristic read-only. Preserve existing handles, all
16 bytes of 0001 including flags 0x1F, and Highlight 0004. Interpret the entire response.

| Result | Action before new issuance |
| --- | --- |
| Exactly `02` | Eligible for v1 handover with §7 support, subject to the SDK, lease and grant checks. Markers and batches need their own capabilities too. |
| Exactly `01` or confirmed absence on this peer, service and characteristic | Use the original BLE control grant through OFF. Keep marked transfers on 0004. No takeover or batch. A revision 1 device can still return authenticated history for a previous grant. |
| Any other bytes, wrong peer, timeout, cancellation or ambiguous failure | Stop admission. Never retry with a weaker grant. |

Keep the same rule after reconnect. Neither a cached device version nor another characteristic
can upgrade this result. Authentication failures and uncertain outcomes require reconciliation.

## 2 · Online issuance and credential delivery

Install kind 1 with N1 and wait for the matching RESULT. Read fresh N2 once. For v1 the partner
backend calls `POST /v1/devices/{id}/local-wifi/handover-grant` **instead of a separate
control-grant call**. Use the existing partner secret or restricted key with devices:write. The
first-party proxy POST /devices/:id/local-handover-grant injects the authenticated EndUser. It never
gives partner credentials to the phone. The Dashboard pilot posts to
`/dashboard/projects/{project}/devices/{device}/local-wifi/handover-grant` with a scoped
user token. Omit `end_user_id` on Dashboard. The server resolves the verified user.

**Client and device compatibility.** On Dashboard lease discovery (prepare, session creation,
recovery and session status) send `X-Bota-Wifi-Handover: 2` with `X-Bota-Upload-Lease: 1` to
declare client support. This may precede device discovery. An older client can still query an
existing acceptance. Require a fresh successful `0005 = 02` read on this connection before
using the handover capability on any new issuance POST. Send the same revision header on
`local-wifi/handover-grant` (Dashboard or partner), `marked-control-grant`,
`preaccept-marked-manifest` and `delivery/batch-grant`. The partner proxy forwards the negotiated
revision for this request only. Never add it globally. It is a compatibility signal and confers
no authority. Keep the existing identity, scope, nonce and signature checks. Ordinary
`preaccept-manifest` uses its prior grant. Legacy BLE control, status of an accepted delivery,
replay of existing evidence, cloud resume and receipt recovery do not need a new grant.

The JSON request uses the existing control fields
`end_user_id, binding_generation, session_id, auth_nonce_base64` plus
`handover_version=1, upload_session_uuid, recording_uuid, recording_generation, owner_revision, authorization_sha256`.
Use decimal-string nonzero u64 for transport session_id, lowercase hyphenated UUIDs, lowercase hex
for the 32-byte kind 1 authorization digest, unsigned JSON numbers for u32 fields, canonical padded
Base64 for binary fields. Reject unknown fields.

Under lock check project, active user, device, binding generation, no pending reset, trusted PK_D,
enabled rollout, ordinary local_wifi owner, exact signed artifact and current unexpired cloud
session. Derive scope and deadlines from backend records. Issue both grants together. HTTP 200 JSON
returns `format=bota-local-wifi-handover-v1`, `control` (unchanged v1 control response), `grant_id`
(32 lowercase hex digits), `handover_key_base64` (independent random K, 32 bytes),
`handover_envelope_base64` (389 bytes) and `expires_in_seconds` (signed duration). Set no-store.
Never cache, log or persist keys, tokens or envelopes. Use 400 for malformed input, 403 for
authorization denial, 409 for stale ownership or reset, 410 for an expired session and 503 for
unavailable issuance. On uncertain issuance restart with fresh N2.

Deliver only the existing 509-byte BOTAWFC1 envelope via BLE kind 7. Install within 30 s of N2.
Firmware keeps its SHA-256 digest, verified identity, binding and nonce time for this attempt.
Perform LINK_QUERY, PREPARE and LINK_OPEN as above. The SDK keeps K in volatile native memory and
sends the opaque second envelope over pinned device HTTPS. Clear credentials at teardown or
invalidation. No second BLE nonce consumption, new blob kind or READY field.

## 3 · Device grant, exactly 389 bytes

Reuse the local-control grant signer and firmware pin for the selected environment, enrolled PK_D
and the existing signed HPKE suite. The device checks local binding state (bt_bind) against the
verified kind 7 identity. Binding data supplies no signing key. The recording authorization and
completion receipt keep their own trust rules.

Use the BOTAWFC1 header layout with magic `BOTAWFH1` and action 1. HPKE info is ASCII
`bota-local-wifi-handover-v1`. Use DHKEM P-256, HKDF-SHA256 and ChaCha20-Poly1305. Wire = header52
|| enc65 || sealed272. AAD = header52. Plaintext = payload192 || signature64. Sign header52 ||
payload192 with ECDSA P-256/SHA-256, raw low-S r||s. Enforce the same environment, signer ID and
recipient digest checks as kind 7.

**Payload byte offsets** (zero-based, no padding). At 0, 8, 16 and 24 encode issued_at, expires_at,
cloud_expires_at and recording_expires_at as u64BE UTC seconds. At 32 encode transport session_id
u64LE. At 40 and 44 encode owner_revision and recording_generation u32LE. At 48 and 64 encode
recording UUID and upload UUID as 16 raw bytes each in canonical order.

At 80 encode SHA-256 of the accepted kind 1 authorization, at 112 SHA-256 of the exact 509-byte kind
7 envelope, at 144 random nonzero grant_id[16], at 160 K[32]. Verify time bounds, reject zero grant
IDs or keys and match identity fields against the live attempt, PREPARED owner and authorized
object. The envelope digest binds the exact device, project, user, binding generation and N2. Reject
an invalid signature, recipient, purpose, time, identity or length before committing.

## 4 · Five device control requests

Use the READY IP and port with pinned TLS 1.3, no early data or redirects. All five use POST under
`/v1/local-wifi/`, application/octet-stream, exact Content-Length, no query string, no-store.
Integers below are little-endian. Send a 48-byte header H followed by the operation payload and a
32-byte tag. Reject extensions or trailing bytes. Use serial connections. The SDK closes the GET
before opening the STOP connection. Reject mismatched or stale session IDs even after BLE reconnect.

**H offsets** — 0 version u8=1, 1 op u8, 2 reserved u16=0, 4 transport session_id u64, 12
owner_revision u32, 16 grant_id[16], 32 request_id[16]. **H[1] is one binary byte** with
`0x01 takeover`, `0x02 status`, `0x03 finish`, `0x04 stop`, `0x05 close`. Require the exact POST
path for that value. Unknown op or a mismatch on a known path returns 400 BAD_FRAME. Generate a
random nonzero ID per logical request. TAKEOVER uses grant_id as request_id. Tag =
`HMAC-SHA256(K, ASCII("bota/local-wifi/handover/v1/request") || H || payload)`. No trailing NUL.
Compare tags in constant time after checking framing and scope. The BLE key and GET bearer cannot
authorize control.

**01 · POST /v1/local-wifi/takeover** — grant envelope[389], 469 bytes total. Verify the grant,
proof of K, live BLE session, READY state and owner with no active reader. Recheck the original BLE
generation, scope and admission deadline under the disconnect lock immediately before commit.
Durably commit the owner and grant ID, switch to §5's offline deadline, retire BLE control and keep
the GET token scoped to that owner. Return 200 ACTIVE with the remaining offline lifetime. A prior
disconnect wins and tears down the attempt. An identical retry after commit only returns the
existing outcome.

**02 · POST /v1/local-wifi/status** — same grant envelope[389], 469 bytes total. Allow an
authenticated snapshot before commit without changing state. After commit match the retained
envelope digest and K. Return 200 with current phase and evidence. Only ACTIVE or FINISHED under the
expected grant proves commit. A pre-commit snapshot cannot rule out a request still in flight.

**03 · POST /v1/local-wifi/finish** — original 124-byte LOCAL_FINISH plaintext including header
(0x31), 204 bytes total. Require the reader to have exited and evidence to match. Persist the
original 128-byte EOF (0xB1) before returning 200 FINISHED. Duplicate FINISH returns the same EOF.

**04 · POST /v1/local-wifi/stop** — empty payload, 80 bytes total. After the SDK shuts down the
reader, stop the partial transfer and preserve the verified prefix. **05 · POST
/v1/local-wifi/close** — empty payload, 80 bytes total. Close after FINISHED. Both accept with 202
CLOSING. Serialize both against FINISH. If FINISH won, STOP returns 409 BAD_STATE and the SDK uses
CLOSE. Disable new reads first, attempt to flush the reply and complete teardown even if delivery
fails. STOP cannot undo EOF.

**Success body, 184 bytes.** Echo H[48]. At 48, 49, 50, 51 encode link, phase, reason and zero as
u8. At 52 encode remaining seconds to the absolute cutoff as u32 rounded down (zero while closing).
At 56 append original 128-byte PREPARED (0xB0) or persisted EOF (0xB1). Link uses existing 0 OFF, 2
READY, 3 CLOSING, 4 FAILED. Phase 0 PRECOMMIT, 1 ACTIVE, 2 FINISHED, 3 STOPPED. Preserve FINISHED
across teardown. Reason 0 normal, 1 user stop, 2 idle, 3 expired, 4 revoked, 5 reboot, 6 I/O, 7
cleanup failure.

**Retries.** While reachable, serialize mutations per grant. Store request ID, operation and exact
body digest for accepted mutations. An identical retry returns the current snapshot and prior
evidence without repeating side effects or resetting time. Changed bytes under the same mutation ID,
a competing grant or an invalid transition return 409. STATUS is read-only and may return newer
state. After commit handle duplicates using the committed grant without requiring BLE again. Check
expiry and revocation first.

**Control errors** use an exact ASCII token, text/plain, no newline or secrets. 400 BAD_FRAME, 401
BAD_PROOF, 403 SCOPE_DENIED, 404 UNKNOWN_PATH, 405 BAD_METHOD, 409 ID_CONFLICT / BAD_STATE / BUSY,
410 EXPIRED, 422 EVIDENCE_MISMATCH, 500 INTERNAL, 503 UNAVAILABLE. Return one token. For 401 include
WWW-Authenticate with challenge BotaHandover. For 405 include Allow with method POST. Never report
authenticated session details to an unverified caller. On 5xx, timeout or lost response, reconcile
before any mutation. Existing GET/Range errors stay unchanged.

## 5 · Admission, offline access and idle limits

### Signed times

Use integer UTC seconds. Floor backend timestamps to seconds before comparing. For the signed fields
in §3 let `I = issued_at`, `L = cloud_expires_at`, `R = recording_expires_at` and `E = expires_at`.
L is an absolute timestamp. The cloud upload offset C remains a byte count.

- Both envelopes must have exactly the same I. Kind 7 expires at I + 300 and keeps its 30 s
  installation window starting at N2.
- L is the current upload lease expiry at issuance. R must match the verified kind 1 expiry for this
  recording. If there is no separate lease, use the actual upload session expiry for L. Require
  `0 < I < L ≤ R`.
- **Set E = min(I + 7200, R)** and require this exact equality and `0 < E - I ≤ 7200`. The top-level
  `expires_in_seconds` is E − I. Nested `control.expires_in_seconds` stays 300. Reject inconsistent
  times, truncated fields and overflow before arithmetic or conversion.
- Reuse the recording's existing size-dependent signed lifetime. For managed renewable relay the
  backend sets R from kind 1 issuance plus `min(7200, 900 + ceil(ciphertext_bytes / 10240))`
  seconds. Firmware checks the signed R against kind 1. It never estimates throughput or extends
  kind 1. A shorter recording grant still wins.
- Issue only while the owner and current cloud lease are valid. L gates admission. A successful
  commit permits offline reading after L. Neither a newly renewed cloud lease nor the passage of L
  changes an already committed deadline. Cloud revocation blocks new grants immediately. Until the
  device learns of revocation it can retain access for the remaining signed duration, at most two
  hours from N2.

### Firmware time checks

Let M be device monotonic time sampled when N2 was issued. Measure elapsed time across sleep. Never
restart this clock at installation, join, commit, reconnect, STATUS or Range. Reject unknown
continuity, overflow, boot change or a backwards monotonic sample. Use checked arithmetic in a
single time unit.

1. **Before and at commit** require live kind 7, valid recording, READY and AP, plus
   `now_mono < min(M + 300, M + (L - I), M + (E - I), READY_end, initial_AP_end)`. Enforce any
   earlier independent recording limit. For ordinary kind 7 installation, keep its original nonce
   and time checks. At takeover with trusted UTC also require `I ≤ UTC_now < min(I + 300, L, E)`.
2. **At commit** atomically transfer the AP, HTTPS service, GET bearer and their watchdogs to the
   new owner. Replace the admission timers and the initial READY lifetime under the same lock. Scope
   callbacks by owner and phase. Neither a stale timer nor the old BLE disconnect may close the
   committed AP. No renewal message or new TLS worker is required.
3. **After commit** set `D = M + (E - I)`, capped by any earlier independent recording deadline or
   physical AP hard limit. Enforce `now_mono < D` and, when trusted, `I ≤ UTC_now < E` before every
   operation and throughout GET, including stalled writes. Stop serving bytes at equality. Recheck
   on wake. Clip blocking operations to the earliest outstanding limit. The retired kind 7, initial
   READY timer and L no longer cap access. Apply the post-commit limits to authenticated STATUS and
   duplicate TAKEOVER as well, including recovery of a lost ACTIVE response. A platform unable to
   replace the old 300 s watchdog cannot advertise this revision.
4. **Idle** expires at 60 s since commit, last advancement of the highest contiguous byte served in
   the current read sequence or first FINISH, whichever happened last. A resumed first GET may begin
   at a validated Range offset. Replaying bytes, moving the Range start, repeated FINISH, polls,
   reconnects and failed operations cannot buy time. Idle and D apply independently. Return
   remaining whole seconds to the current absolute cutoff at response offset 52. CLOSING reports
   zero. A response never refreshes the idle timer.
5. **Other terminal events** include authenticated STOP or CLOSE, known revocation, unbinding,
   reset, reboot or owner invalidation. Block reads immediately and record OFF only after release.
   Enforce timeouts even with no active socket. A FINISHED transfer cannot read again.

### Trusted UTC

Use trusted UTC only when firmware has established the time from an authenticated, freshness-checked
source, bound it to continuous local elapsed time and can still verify that continuity. For example,
a verified backend time response bound to a fresh device challenge qualifies. A protected RTC
derived from that source may carry it forward while its integrity and continuity remain valid. Set
the trust flag only on verified synchronization. Invalidate it after a manual clock change,
unverified overwrite or loss of clock continuity. No new time service is required for this
extension. For background on time source authentication and replay prevention, see
[RFC 8915 §1.1](https://www.rfc-editor.org/rfc/rfc8915.html#section-1.1).

`time(NULL) > 1577836800` only checks plausibility. A manually set RTC, unsigned NTP, a BLE
time-sync write on 0002/0004 or a phone timestamp alone cannot mark UTC trusted. The signed I marks
grant issuance. It cannot establish the current wall time on its own. A build with only the date
threshold must take the no-trusted-UTC branch for this extension. Keep existing independent checks
on kind 1 and receipts.

If trusted UTC becomes available mid-transfer, apply its appropriate phase window immediately. For a
valid sample, tighten the monotonic cutoff to the earlier of its previous value and
`now_mono + (applicable_utc_end - UTC_now)`. Maintain separate bounds for admission and offline
access. Capture the E-based bound even before commit. Only the admission bound retires. Later clock
correction, rollback or loss of UTC trust cannot extend a previously shortened deadline or reopen
expired access. Continue on the retained monotonic bound if UTC loses trust and elapsed time remains
continuous. Reject or terminate if elapsed time becomes unverifiable.

### SDK budget

The firmware has no 240 s or 270 s transition. Keep the existing 270 s total and one 30 s reserve
for unmodified profile 2. For negotiated handover the SDK uses its monotonic sample just before
requesting N2 as a conservative start. Keep 270 s as an SDK admission cap, clipped by earlier
admission deadlines. Plan cleanup 30 s before the cap if takeover has not begun. If its result is
uncertain, follow integration decision E and the bounded recovery procedure within the applicable
authority. Never assume a failed commit.

After matching ACTIVE, discard the old 240/270 s schedule in both JS and native readers. Bound the
new local deadline by the earlier of the SDK start plus (E − I) and the send time of the confirming
request plus its authenticated remaining seconds. Later matching responses may only shorten the
local deadline. Reserve the last 30 s once for FINISH/CLOSE or STOP. For example, with a 3942 s
grant and 42 s spent joining and taking over, at most 3870 s remain for downloading before the
reserve. If incomplete, save verified P, cancel and join GET, send STOP and release Wi-Fi. For
another round obtain fresh online and trusted BLE authorization for the same recording. Never FINISH
a partial file.

## 6 · Recover OFF separately from EOF

While HTTPS is alive, use STATUS. CLOSING, socket loss and leaving the hotspot never prove OFF. Only
record OFF after the reader, HTTPS worker and AP have actually stopped. Report FAILED with reason 7
on cleanup failure. Preserve EOF independently. Reboot invalidates credentials. Verify resource
release on boot before recording OFF with reason 5 for interrupted work.

Use a device-local integrity-protected flash journal. Persist the identity, grant ID, old transport
ID, owner, outcome and PREPARED or EOF evidence at commit, finish and teardown. No credentials.
Retain the last eight terminal records for at most 24 h from signed issuance, evict oldest first and
wipe on unbind or factory reset. Use monotonic elapsed time within one boot and a fresh signed
server time on reconnect. Treat unverifiable age or corrupt data as unknown. Keep required recording
ownership and receipt state separately. The eight-entry limit applies to full terminal history.
Keep the [per-grant OFF records](local-wifi-transfer-extensions.md#scoped-off-on-trusted-ble)
for the entire installed selection separately.

**Trusted BLE readback.** After release, use fresh online kind 7 on a new transport and confirm the
key. On 0002/0003 use existing profile-2 AEAD and counters. Reserve `0x13 LOCAL_RESULT_QUERY` with
common header12 (new session) || old session_id u64LE || grant_id[16]. Reply `0x91 LOCAL_RESULT`
with common header12 (new session) || result, link, phase, reason (four u8) || grant_id[16] ||
original evidence[128] carrying the old session. Plaintext sizes 36 / 160, protected sizes 56 / 180
bytes. Use one outstanding query. No new PREPARE or recording creation.

Result 0 means a verified match under this same project, device, user and binding. Result 1 means
unavailable, foreign or expired. Echo only the requested grant ID and zero the state and evidence
for result 1. Treat it as UNKNOWN. Verify owner, old session and evidence before use. A protected
LINK_QUERY returning idle can establish current availability separately. A history miss cannot prove
past success, authorize deletion or permanently block recovery.

## 7 · SDK and App responsibilities

Persist the task identity, grant ID, verified prefix and pending phase before dispatching TAKEOVER.
Keep the network during BLE loss in this phase. Before dispatch BLE loss still aborts admission. On
a missing reply, query STATUS or retry identical TAKEOVER within the deadline. Bound recovery to two
STATUS attempts and one TAKEOVER retry over at most 10 s. No GET before confirmed commit. If
unreachable, preserve UNKNOWN and reconcile via a trusted connection. On commit detach the transfer
from BLE lifetime only. Validate account, device, binding, recording, upload UUID, owner revision
and session before dispatch, after each asynchronous result and before durable writes or
publication. Reject stale callbacks.

For a transient GET interruption in a live committed process, close the reader before any control
request. Rejoin the same network only if the OS retired its lease. Check the original pinned
STATUS and require the same ACTIVE owner before restoring a reader. Keep the earlier deadline
and revalidate the journal, immutable object and local bytes through P. With P equal to the
entire verified length, proceed to FINISH without an empty Range. Limit the SDK to two recovery
attempts per download. A certificate error, changed identity or failed local verification cannot
authorize a new GET. A process restart still requires recovery of the original outcome and fresh
authority for any further reads.

After commit never send BLE LINK_CLOSE or convert expected BLE loss into cleanup_incomplete. Surface
real network release failures separately. Persist EOF, pending publication and pending confirmation
independently. After an App restart, recover evidence and obtain fresh authorization if required.
Never persist K for restart. Preserve the original signed receipt and CONFIRM deletion gate.

### Register the delivery on router A

After verifying the unmarked 580-byte managed manifest, **before LINK_OPEN**, require authenticated
server acceptance and a durable local readback. Keep the original transfer ID for evidence. The
registration cannot turn off BLE, extend a deadline, enter ready, publish or issue a receipt.
If acceptance is uncertain, query it online. Missing, stale, foreign or conflicting results block
OPEN. If admission expired, prepare again online. Never infer acceptance for historical sessions.

The coordinated Dashboard pilot uses the original authenticated recording session route under
`/dashboard/projects/{project}/recordings/{recording}/encrypted-upload-v2/sessions/{session}`.
The following application service contract requires coordinated deployment. These operations do
not allocate any new firmware opcode.

- Require the host to supply `localWifiHandover` and `checkScope`, managed renewable upload and server `offline_delivery_v1: true`. The Demo supplies this automatically with a capable native host. No user switch is required.
  Actual BLE-independent use additionally requires all discovery and commit checks in §§1–5.
- `POST /preaccept-manifest` receives JSON with `identity` and `manifest_base64` (standard padded
  Base64 of the exact encrypted manifest). Identity includes canonical `session_id` (the upload
  UUID), positive integer `owner_revision`, `authorization_sha256` and `manifest_sha256` (lowercase
  hex). The backend reconstructs and checks the remaining scope from the authenticated principal
  and locked capture. An exact repeat returns the original acceptance. Conflicts fail closed.
  A successful response or `GET /preaccept-manifest` lookup returns that identity,
  `state: "accepted"` and `delivery_id` (16 random bytes encoded as 32 lowercase hex
  digits, excluding the all-zero ID). The ID is a reference, never a credential.
- Before posting, durably index the offer identity under the authenticated capture scope.
  For a restart during registration, request the original session with
  `X-Bota-Upload-Lease: 1`. On supported ordinary Wi-Fi sessions
  `offline_delivery_accepted: false` indicates that no acceptance was committed at that read.
  Recheck under the server lock on retry. A missing field cannot establish absence. For an
  accepted or uncertain result query the same delivery and match both hashes, session and
  owner revision. Never reconstruct EOF from a registration.
- Under a common owner lock, check the original grant signature, active writer, deadlines, current
  user, project, binding generation, device, recording UUID and generation, recipient envelope,
  storage target, object size and digests. Atomically retain the original signed authorization,
  exact manifest, protected recipient material, immutable object identity and first trusted server
  acceptance time. Store this record independently of the short-lived write session. Reject a
  client-supplied acceptance time. A retry cannot move the original acceptance time forward.
- Keep the scoped app journal, original manifest, resumable prefix P and verified EOF in durable
  account storage outside routine cache eviction. Retain the exact ciphertext file. Re-read the
  journal after each replacement. Never store AP credentials, BLE keys, K or a writer capability.
  Only a verified 128-byte EOF and an exact full-file length and SHA-256 match permit a new upload.
  A full prefix alone is insufficient. Short-lived OFF history cannot replace these records.

### Returning online

While committed, suppress cloud calls, cloud lease cancellation and automatic renewal of the
device transfer. Keep explicit Stop, owner checks and local deadlines active. After releasing the
hotspot on router B, require the current authenticated owner and query the original delivery before
touching the local file, even without Bluetooth. Serialize attempts per scoped capture.

| Authenticated status | Required action |
|---|---|
| Published | Recover the original result and receipt. Defer trusted device confirmation. Never upload again. |
| Ready or processing | Reconcile the same publication. A timeout cannot create a successor or a second recording. |
| Accepted, exact local file and EOF | Request a fresh writer for the same object. Resume at server offset C. |
| Accepted, missing or damaged bytes or evidence | Recover existing evidence first. If needed, reconnect the original trusted device and authorize the same recording. Reuse only proven bytes. |
| Revoked, unbound or cancelled | Stop reads, writes and publication. Isolate the old scope. A new binding cannot inherit access. |
| Unknown or unavailable | Keep pending and surface the missing condition. Never infer publication, data loss or deletion. |

The cloud status carries the same `identity` and `delivery_id`, a `state` of `accepted`, `ready`,
`processing`, `published`, `revoked` or `cancelled`, and canonical decimal string `committed_bytes`.
Require full length for ready, processing and published. A completed cloud object is authoritative
even if the local file is gone. Without a matching registration, query authorized capture recovery
before requesting the original device. Do not fabricate a legacy acceptance.

A live writer may use normal progress-based renewal. An expired writer cannot revive itself with
`/lease`. For an active, previously accepted object, `resume-cloud` issues a separate writer with
a fresh epoch and at most 900 seconds of lifetime. It grants no device access. Its snapshot, bound
to the same identity and delivery, determines C independently of P and of any prior high-water
mark. Rebuilt staging may start at zero. Never move the original owner, rename a manifest or
reuse an expired target. The service must fence late writers and recheck current authorization,
binding, policy and epoch on every part and submission. Recheck the exact accepted manifest,
original signature at the immutable acceptance time, actual stored length, digest and decryption
integrity before publication. Atomically publish one recording and its receipt. Resolve missing
responses by reading that same record. Replayed submissions cannot duplicate publication.

#### Cloud pilot HTTP bindings

The SDK pilot uses the following suffixes on the original Dashboard session. Use a fresh scoped
credential on every request. Reject redirects and foreign response origins. Each request is
bound to the original project, recording, session and owner. The route has one immutable
acceptance. Resolve its recipient and storage target from that record. Never accept a storage
path supplied by the phone.

| Request | Body and response |
|---|---|
| GET /delivery | Return the authenticated status including committed bytes as defined above. |
| POST /resume-cloud | Send the original acceptance object. Return a fresh status snapshot in `status`, a positive decimal u64 string `writer_epoch` and an integer `expires_in_seconds` from 1 through 900. |
| POST /delivery/parts | Send an exact ciphertext slice as octet-stream. Set `X-Bota-Owner-Revision`, `X-Bota-Writer-Epoch` and `X-Bota-Upload-Offset`. Send the smaller of 1 MiB and the remaining bytes. Return `writer_epoch` and the updated `status`. |
| POST /delivery/abandon | For ordinary recordings only, send the exact acceptance after explicit user confirmation. Before submission the server cancels the writer and returns cancelled status. Marked recordings support pause and resume only. Reject abandonment with HTTP 409 and retain the acceptance, writer and progress. Pause and STOP never call this route. |
| POST /delivery/submit | Send the original acceptance fields, `writer_epoch` and `eof_base64` of the verified original 128-byte EOF. After an acknowledgment, read GET /delivery. A successful submit alone cannot confirm publication. |

For an unfinished device read, send `X-Bota-Partial-Delivery` with the original 32-character
delivery ID on the Dashboard session's `POST /recover`. Require the original user, binding,
recording and revision, a fresh device nonce and no cloud writer, parts or submitted EOF.
Revalidate the checkpoint lineage before reusing a prefix under a successor. The successor
requires fresh authorization and its own manifest acceptance.

Commit a contiguous slice only at the current offset. Use the same delivery, epoch, offset, length
and slice digest to recognize exact replays. Reject conflicting bytes or stale epochs. A missing
reply ends the attempt. Query status on the next wake before obtaining another writer. Each fresh
writer fences all older attempts, including an earlier grant whose reply was lost. Never infer a
successful submission from a full staging offset. The server independently checks complete content
and publication uniqueness. No credential or epoch is persisted on the phone.

### Seven days without progress and deferred confirmation

- After **seven days without durable progress**, stop periodic retries, release locks and network
  resources and show a dormant task with a reason and a resume control. Do not delete the file,
  unique recovery material or original evidence. Check on next launch if the app was suspended.
  Count new durable bytes, advancing acknowledged cloud offsets, first acceptance, verified EOF,
  publication and device confirmation. Polling, repeated replies and failed attempts do not count.
- Recheck on relevant app launch, connectivity, original login, trusted device reconnection or
  explicit resume. A wake permits one reconciliation, never an extension of any authority. If a
  dependency is still missing, wait for a relevant event. Do not block unrelated recordings.
- Expiry workers, recovery, cancellation, key rotation, storage lifecycle and publication share the
  same lock and fencing rules. Retain necessary protected materials for active tasks, even if the
  user never joined the hotspot. Limit pending capacity by refusing new admissions. Never evict
  the oldest unpublished recording to free space. Apply mandatory deletion policies separately
  with explicit deadlines and consequences. Pause and STOP preserve recovery. Explicit abandonment of an ordinary recording
  revokes the writer without sending successful device confirmation.
- After durable publication and a valid receipt, discard only reconstructable phone copies.
  Preserve the pending confirmation. After the ordinary 30-day receipt lifetime, request controlled
  reissue for the same authenticated publication. For a Dashboard offline delivery POST
  `delivery/receipts` with owner_revision and original_sha256 of the first signed audio receipt.
  Revalidate the published artifact, actor and original signatures. Return the same renewal
  during its validity window. For a marked capture renew both documents atomically with the
  same interval and the new audio digest. The first publication and its receipts remain unchanged.
  On rejection, unknown outcome or a conflicting durable firmware receipt, remain pending.
  Never install an expired receipt. Require verified receipt persistence,
  matching CONFIRM and terminal readback on trusted BLE before reporting source cleanup.
- If the device is permanently unavailable, allow dismissal of the reminder while retaining an
  unconfirmed outcome. Report unrecoverable loss only after verifying that all usable copies or
  required materials are gone. Provide recheck, support and explicit removal actions.

### Integration checks

Test Android and iOS without a SIM on A → hotspot → B. Disconnect BLE before commit, drop the commit
reply and switch Bluetooth off at 10%, 50%, 99% and before FINISH. Keep progress going across 240,
270, 300 seconds and cloud expiry. Test idle equality, a missing or untrusted clock, a newly trusted
clock and monotonic discontinuity. Cover interrupted Range, blocked STOP, lost EOF and CLOSE, App
restart and legacy peers. Verify one publication, deferred confirmation, no premature deletion,
actual OFF and a successful next connection.

## Marker HTTPS trial

**Phase two integration baseline.** Use the 0007 UUID, PREPARE 0x32, descriptor 0xB2 and
BOTAWFM1 for these paired builds. They admit one marked recording. Joint production sign-off
and board qualification remain open.
See [§7.6 radio coordination](local-wifi-transfer-extensions.md#sta-controls-during-transfer-and-switching-links)
and [§7.7 multiple recordings](local-wifi-transfer-extensions.md#multiple-recordings-on-one-ap)
for separate proposals.

**Change from the earlier proposal.** After a verified takeover, download both the encrypted marker
documents and audio from the device over HTTPS. Bluetooth can be turned off before the first marker
GET. Trusted BLE remains necessary for initial authorization, the small registration metadata and
final device confirmation. This proposal supersedes the BLE-first marker download for phase two
only. Existing clients retain their original permissions. All new identifiers and signed formats below
require joint approval, security review, matched vectors and board qualification before rollout.

| Selected mode | Requirements | Marker path |
| --- | --- | --- |
| Existing marked relay | Profile 2, 0004 = 01 and marked channel permission | BLE 0x4A seal and all pages before LINK_OPEN. Keep BLE through OFF. No HTTP marker resource. |
| Ordinary handover v1 | 0005 = 02 and ordinary grant | Ordinary audio only. A marked capture is ineligible. |
| Marked HTTPS trial | Qualified profile 2 with 0004 = 01, 0005 = 02 and separate read-only B07A000B-0007-1000-8000-00805F9B34FB = 01. Select by default for marked SoftAP transfers. No per-feature switch or App configuration. | Send only the manifest and descriptor on BLE. Retrieve index, marker bundle and audio over the same committed AP lease. No BLE 0x4A burst. |

### M1 · Admission on router A

1. On each trusted physical connection verify profile 2 and single-byte values `0004 = 01`,
   `0005 = 02` and `0007 = 01`. For a marked SoftAP transfer automatically request the dedicated grant. No App, SDK,
   firmware or backend toggle is required. The ordinary v1 opt-in does not gate this route.
   Capability discovery cannot replace authorization. With 0004 present, a confirmed absence of
   0005 or 0007 or a legacy `0005 = 01` selects the existing relay before issuance. Do not probe
   0007 on a legacy peer. Without 0004, use only an authorized marked BLE path.
   Never relabel completion_state=2 as ordinary audio. After an authorization failure, malformed
   capability or unknown result, reconcile or stop. Never attempt a weaker grant.
2. Install kind 5 (864 bytes, local_wifi bit 0x08). Wait for matching success. Obtain fresh N2 and
  the separately authorized kind 7 control grant, then install kind 7. The trial uses the existing
  control envelope format. Under the Dashboard session root POST /marked-control-grant with
  session_id (decimal transport ID), binding_generation, auth_nonce_base64, owner_revision and
  authorization_sha256 (lowercase SHA-256 of the 408-byte audio prefix). The service rechecks the
  actor, signed marked owner, binding and lease. It returns a no-store control grant and binds its
  envelope digest and issue time to this owner. The preacceptance must
  match kind 7 and use its issued_at. Do not issue an ordinary handover grant. Keep the 408-byte
  audio authorization prefix hash where §9 requires it.
3. Under the current protected LOCAL_WIFI control key use PREPARE_MARKER_HTTPS 0x32, same
  84 bytes as 0x30 except the operation. A legacy 0x30 must retain legacy behavior. Freeze the
  immutable marker snapshot at admission. Check its actual size and page count against the
  applicable limits before acknowledging the 0002 write. For a capacity overflow return ATT
  application error `0x82` on the 0x32 Write Request. Preserve the original and every marker.
  Do not send successful PREPARED or 0xB2, preaccept, downgrade or start the AP. The SDK handles
  a failed write. An acknowledged write cannot receive a later ATT rejection.
  On success send PREPARED, the complete 580-byte audio manifest, then one separate protected
  MARKER_DESCRIPTOR 0xB2 on 0003 EVENT, all on the same transport. The 116-byte plaintext
  descriptor (136 bytes protected) commits to the documents without carrying their bytes.
4. Use the original scoped session. Under the §7.1 session root, POST
  /preaccept-marked-manifest carries the ordinary identity, manifest_base64, descriptor_base64,
  control_envelope_base64 (the 509-byte kind 7 envelope) and bundle_authorization_sha256
  (lowercase SHA-256 of the exact 408 + 176 + 280 byte kind 5 bundle). Revalidate device, binding, user,
  project, recording UUID and generation, session, owner, authoritative marker authorization and
  context, lease and expiry. Lock the exact snapshot and both component identities under one
  delivery_id. Return accepted, the matched identity, descriptor digest and a distinct no-store
  marked grant with format bota-local-wifi-handover-marked-v1 and the §2 handover fields.
  The grant appears only on the first successful registration. Save and read back the acceptance,
  descriptor and context digest before LINK_OPEN. GET
  on that same registration reconciles a lost reply without returning secrets. Recover uncertain
  credentials only through fresh online admission.

### M2 · Descriptor, authority and takeover

| Offset | Bytes | Little-endian fields and validation |
| --- | --- | --- |
| 0 | 12 | Common header. Type 0xB2, version 2, flags zero, nonzero transport session matching PREPARE. |
| 12 | 4 | Document count N, including one seal followed by 1–4096 pages. N is 2–4097 even for a valid zero-marker snapshot. |
| 16 | 4 | Bundle byte length Lm, equal to the sum of indexed lengths. Maximum 1,646,792. |
| 20 | 32 | Capture context digest from the validated kind 5 marker authorization. |
| 52 | 32 | SHA-256 of the exact binary index. |
| 84 | 32 | SHA-256 of the exact concatenation of the seal and pages. |

For the 16-data-page trial, each page holds up to 186 useful bytes. One physical segment with
54 markers uses 128 + 52 × 54 = 2,936 bytes. With the seal this yields N = 17. The fixed sample
has a 612-byte index and Lm = 6,592 bytes. With 55 markers the 2,988 bytes exceed 2,976.
Recalculate for multiple segments. The wire maximum above does not require larger device storage.

The paired marked grant format `bota-local-wifi-handover-marked-v1` uses a distinct signed purpose,
magic BOTAWFM1 and HPKE info bota-local-wifi-handover-marked-v1. Retain the §3 suite, byte lengths
and signing trust root. In this new format only, bind payload offset 80 to SHA-256 of the
concatenation of ASCII bota/local-wifi/marked/v1, the 32-byte digest of kind 5, the 32-byte
manifest digest and the 32-byte descriptor digest, with no delimiters or NUL. Retain the exact kind
7 hash at 112 and a fresh grant_id and K. Enforce both authorities. Bound the signed recording
expiry by the earlier of the audio and marker expiries. Keep §5 clocks and idle rules, including
the original N2 anchor. Recompute from the frozen device evidence before commit. An ordinary grant
must never open either marker resource.

Keep the five §4 POST paths. For this extension only, set H[0] to 2 and use the request
authentication domain bota/local-wifi/marked/v1/request. The 184-byte success response echoes that
same H over pinned TLS. Preserve operation bytes, payload sizes, request replay, disconnect race,
STOP and OFF history rules. Validate ACTIVE for the same grant, hand the network lease to the
native reader, persist active and read it back before notifying the user or opening a GET. Persist
the descriptor alongside the original evidence, never K or a bearer. An unknown commit blocks all
reads.

### M3 · Immutable HTTPS resources

Use pinned TLS on the READY endpoint, with the existing bearer restricted to the marked grant,
transport, owner and exact object. Only ACTIVE permits reading. One reader covers all three
resources. No directory listing, arbitrary paths, query, redirects or transparent decompression.
Let R be `/recordings/{recording_uuid}/{generation}` using the same canonical path as audio.
Require strong ETags made of the quoted lowercase SHA-256 of each resource's exact bytes. Close and
join every reader before starting the next.

| GET path | Response and identity |
| --- | --- |
| R/markers/index | 200, exactly 36 × N bytes. One row per document in order. Each row is length u32LE then SHA-256[32]. Row 0 is the 200-byte BOTAMRK1 seal, kind 0x0002. Rows 1 through N−1 are 217–402 byte pages, kind 0x0003, under the current BATCH bounds. Verify index digest and total length before accepting any document. |
| R/markers | Original encrypted seal followed by pages in index order, without BLE framing or separators. Preserve the exact request UUID and ciphertext of every document. Verify each index digest, BOTAMRK1 header, length, kind, distinct nonzero request UUID and capture context. Verify the final aggregate digest and exact EOF. |
| R | Original audio GET, unchanged verified prefix P and strong ETag under rule F. The audio-only 124-byte FINISH and 128-byte EOF retain their existing meanings. |

### M4 · Interrupted reads and completion

M is the sum of complete consecutive documents flushed, read back and verified by the phone. Store
the scoped descriptor and document evidence separately from audio P, the BLE checkpoint and cloud
C. On restart validate the owner and snapshot first. Re-read the index and replay retained complete
documents against it. Never trust a stored offset alone. Discard an incomplete temporary document.
An invalid saved document stops replay, preserving prior verified data. A changed owner or
descriptor requires explicit revalidation, never blind reuse.

For M = 0 issue a full GET and require 200. For a nonzero M below Lm send `Range: bytes=M-` and
strong If-Match. Require 206 with Content-Range exactly from M to Lm−1 of Lm and Content-Length
Lm−M. Never append a 200 response. A complete verified bundle needs no GET. With a 200-byte seal
and pages of 402 and 217 bytes, Lm = 819. If page 1 breaks halfway, M = 200. Expect `bytes
200-818/819` and 619 bytes. After page 1 is durable, M = 602. Neither point moves P or the device
BLE checkpoint.

Validate authorization before disclosing resources. Reject an invalid bearer with 401, foreign
scope with 403, an inactive or concurrent reader with 409, expiry with 410, a stale ETag with 412
and invalid ranges with 416. An authenticated socket interruption alone does not stop the task.
Recheck STATUS, scope, deadline, pin and snapshot before a serial retry. Only newly verified
forward progress counts. User STOP cancels and joins the current index, bundle or audio GET.
Preserve verified evidence. Do not send FINISH until both local objects are complete. A lost key
requires fresh authorization. A FINISHED result can recover the original EOF only.

A complete local file without an EOF after response loss is ambiguous. Before rotating the
owner or starting another reader, query authenticated history for the exact saved grant and
verify the original file and identity. Never submit a fresh upload from this lookup. Missing
history or conflicting evidence leaves the task pending. A publication-only wake on trusted
BLE must not start a hotspot, create a session, rotate a nonce or clear explicit pause.
Require the same account, device, binding and recording generation before confirming.

Use one retry budget across index, marker pages and audio for a single transfer. The paired
host allows at most two recoveries. Close the old reader first. Rejoin a lost network only
within the original lease and validate STATUS and the pinned identity before resuming.
Neither signature errors nor user cancellation authorize a rejoin. Keep the last verified
page boundary independently of the audio offset. For a missing EOF use
[scoped OFF and whole-file retry](local-wifi-transfer-extensions.md#expired-marked-grant-before-eof).
The phone remains the only uploader for this delivery. Never drop the marker requirement.

### M5 · Router B and device cleanup

Resume the scoped cloud writer and submit the exact audio and manifest evidence. Audio READY
alone cannot publish a marked recording. GET /delivery/markers returns the original acceptance,
descriptor_sha256 and markers_verified. Validate these fields before replay. If false, POST
/delivery/markers with identity, state=accepted, delivery_id, seal_base64 and pages_base64 in
original wire order. The service validates the exact descriptor and every original document under
the accepted owner before scheduling publication. A replay can return the existing revision.
Neither the ordinary grant nor /markers/batch can complete this marked delivery.
Preserve separate audio and marker states. On
uncertain replies query both outcomes and replay only missing work. Identical document UUID and
digest reuse the original result. Conflicting content fails. An audio-only publication remains
pending for this recording. For a lost connection before or during FINISH, recover both local
components, then resolve the original operation before starting another grant. Never use ordinary
/delivery/submit as evidence for the marker component.

On trusted BLE reconnect install kind 6 (336-byte audio receipt and 296-byte marker receipt).
Require firmware verification, durable storage and readback for both. Subscribe to 000A STATUS_V2
and errors before CONFIRM. Preserve the audio receipt prefix hash. Require phase 9, result 0,
profile 3, matching transport, 100% and exact durable audio length. If no notification arrives
within 2 s, read once on that connection. Otherwise retain evidence for reconciliation. Missing
documents, OFF, EOF or a single receipt cannot authorize deletion.

**Required qualification before release.** Test automatic selection without configuration and legacy discovery.
Exercise the three modes separately. Turn Bluetooth off immediately
after durable ACTIVE and before the first index GET. Interrupt the index, a marker page and the
audio independently. Test a valid zero-marker snapshot, mixed-owner data, short or trailing bodies,
wrong range, stale ETag, cross-grant access, STOP, expired credentials and restart between the two
publications. Qualify issuance, firmware, SDK and App together before shipping compatible versions.
