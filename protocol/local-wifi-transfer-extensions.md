# Local Wi-Fi firmware acceptance and proposed extensions

Use the [ordinary handover contract](local-wifi-handover-v1.md) for the five POSTs, authority
and all existing wire values. The first section below lists open 0.6 integration issues.
The remaining sections record proposals from [PROTO-001 §7](https://app.notion.com/p/PROTO-001-Firmware-App-Integration-Protocol-3f3fb1290ea0816d93c8d3b1193bdffb#440fb1290ea080e697bbc18da8b66d99).
Qualification of one feature does not imply support for any other feature.

| Scope | Decision | Acceptance evidence |
| --- | --- | --- |
| [Ordinary 0.6](#ordinary-06-firmware-acceptance) | Report `0005 = 02` only after meeting all ordinary requirements. Keep the 16-byte profile unchanged. | P0-08 through P0-10 on the target firmware. |
| [STA controls and writer exchange](#sta-controls-during-transfer-and-switching-links) | Proposed 0006, ATT 0x81 and server coordination. | P1-03, P1-05 through P1-07, P2-02 and P2-04 through P2-06. |
| [Marked transfer](local-wifi-handover-v1.md#marker-https-trial) | Paired builds use 0007, 0x32, 0xB2 and BOTAWFM1. Automatic on compatible peers with a dedicated grant. | P2-01, including BLE off before the index GET. |
| [Returning a direct writer](#recovery-across-attempts) | Use a distinct return ID for each approval window and 0009 for prefix proposals. | P1-02 and P1-07. |
| [Device contribution](#device-contribution-after-finish) | Keep the same delivery, owner, EOF and marker evidence. | P2-05, including nonzero C. |
| [Multiple recordings](#multiple-recordings-on-one-ap) | B1 discovery, installation and per-member authenticated selection. | P2-03, including one join and one release for three recordings. |

Use the existing [joint acceptance matrix](https://app.notion.com/p/402fb1290ea081b4ac0bc76a5797ab8e)
in §18.12. Record implementation and device evidence separately.

The firmware kit includes `local-wifi-extensions.json` and `extension-examples.py`.
Run `python3 extension-examples.py` in the kit to check the radio snapshot, 0x32, 0xB2,
index and Range examples. The generated SDK consumes the same vectors. The marker bodies
are synthetic framing data and cannot pass authorization or decryption.

## Ordinary 0.6 firmware acceptance

The firmware review on 25 December 2026 reported the following blockers. Verify each on the target
BES build. Do not infer from 0005, an SDK test or an earlier board that the build meets the
0.6 requirements. These checks clarify the existing ordinary contract in B–I and §§3–6.
Use the existing single-byte 0005 characteristic. Report `02` only after passing all checks below.
Keep 0001, 0004 and 0007 unchanged. The signed grant format and `handover_version=1` stay the same.

| Check | Required behavior and rejection test |
| --- | --- |
| Discovery | On a fresh trusted link verify exactly `02` on 0005 before requesting any new takeover. With `01` or confirmed absence, keep BLE through OFF for ordinary and 0004 marked relay, skip 0007 and batch admission, and request no new handover. Check `03`, `02 00`, wrong peer, timeout and reconnect. Stop on errors and read again on a new link. |
| Grant lifetime | Only kind 7 stays at 300 s. At admission require matching I, valid L and the signed R. For ordinary handover require E = min(I + 7200, R) and 0 < E − I ≤ 7200. Do not clip E to L or 300. Keep the N2 monotonic anchor. Reject a wrong E, including a 300 s grant when the signed formula yields more. |
| GET bearer and watchdogs | At durable ACTIVE transfer the existing scoped bearer, AP, HTTPS and timers to the committed owner. The initial WIFI_TLS_TOKEN_TTL_S must not cap later GETs. Do not lengthen every token globally. For L = I + 870 and R = I + 3942, commit before admission expiry and maintain real progress. On fresh TLS connections require valid Range 206 at N2 + 301 and N2 + 901. Stop at N2 + 3942 or an earlier independent limit. No extension by retries. |
| STOP and CLOSE | HTTP 202 always returns the full binary 184-byte snapshot, never seven ASCII bytes. Echo H at 0–47. At 48–55 encode STOP as 03 03 01 00 00 00 00 00 and CLOSE as 03 02 00 00 00 00 00 00. At 56–183 return the original 0xB0 for STOP or retained 0xB1 for CLOSE. CLOSING is a link state. Confirm OFF separately after release. |
| Ownership and persistence | Serialize disconnect, TAKEOVER, STOP, FINISH and teardown under the same owner lock. Check grant, session, owner revision and connection generation. Persist and read back the committed state before ACTIVE. Atomically store FINISHED with the exact 128-byte EOF before returning 200. Fail closed on storage errors. Replay the same EOF after a lost reply. On reboot recover evidence, never reopen offline authorization. |
| Teardown and idle | Check the captured session, owner and generation at every asynchronous timer, reader, AP and HTTPS stop callback, including before and after worker joins. Do not hold the owner lock across a blocking join. A stale callback cannot stop a successor. Apply the 60 s idle rule even without a socket. Only new contiguous payload progress or the first FINISH after commit refreshes idle. Range jumps, repeated bytes, poll and reconnect do not. Never derive a BLE checkpoint from bytes sent. |

**Mixed versions.** Keep revision 1 on older builds, even those with similar packet layouts.
New issuers advertise handover only on compatible lease requests. Existing accepted tasks,
trusted BLE history and receipts survive an upgrade. Test both client versions against the
new service and an older service with no handover capability. New firmware must not assume
an old client understands revision 2. Upgrade the client first. Complete server and worker
rollout before issuing grants. Older issuers may ignore the revision header. Avoid mixed
issuers and drain in-flight work before rollback.

**Independent work.** Section 7.6 is a separate proposal. Require 0006 RADIO_STATUS and its real
notifications, conflict with no side effects via ATT 0x81 on the applicable configuration write,
and end-to-end writer arbitration before claiming those features. ATT 0x80 on retired LOCAL_WIFI
CONTROL has a different meaning. Neither 0006 nor a successful provisioning write conveys writer
ownership.

## STA controls during transfer and switching links

**PROTO-001 §7.6 joint review draft**

**Scope and status.** This is an additive integration proposal for an ordinary, sealed, managed
encrypted-v2 recording. It supplements 7.5. Section 4 continues to define provisioning. Rules A–I
and 1–7.5 retain the v1 formats and deadlines. The identifiers, flags, busy response, retry budgets
and coordination routes below are candidates for paired builds only. Check allocations,
permissions, vectors and hardware before enablement. No deployment is implied. Retain the original
16-byte profile, flags 0x1F, 0004, 0005, Wi-Fi grant capabilities and five HTTPS operations. Do not
encode file location in an upload enum. A device source, verified phone prefix and server object
can all exist at once.

**Implementation status for P1-03 and P1-05 through P1-07.** The paired React Native
adapter tests scan, STA settings and the command side of provisioning with an independent grant.
It checks current radio readiness again before the first grant write and refuses to queue Wi-Fi
credentials behind a reserved transfer nonce. Generic nonce reads remain excluded during transfer.
The Demo now acquires the grant inside this reservation and offers to wait or pause on conflict.
Verify association, device behavior and the independent cloud writer transition with paired
systems. Association alone never changes the displayed transfer or grants the device write access.

### 7.6.1 · Discovery and firmware notifications

Candidate read/notify characteristic `B07A000B-0006-1000-8000-00805F9B34FB` (RADIO_STATUS). Use a
trusted, encrypted, bound BLE connection. Subscribe before reading on each connection. The
characteristic is read-only to the client. Return one 12-byte snapshot, no fragments. This is
independent of the existing Wi-Fi service B07A0006. No hotspot credential, SSID, grant, recording
identity or writer token is present.

| Offset | Field | Interpretation |
| --- | --- | --- |
| 0 | version u8 | 01 for this candidate. |
| 1 | supported u8 | Bit 0 AP + STA coexistence, 1 concurrent scan, 2 STA enable/disable, 3 secure set/saved reconnect/disconnect, 4 saved list/forget, 5 device participation in the proposed cloud writer exchange. Bits 6–7 zero. |
| 2 | available u8 | Dynamic subset of supported. Bit 0 means coexistence is safe on the current band and channel. Bits 1–4 gate their operation families. Bit 5 requires a working device route to the service. This byte grants no authority. |
| 3 | transfer u8 | 0 idle, 1 admitting or resolving takeover, 2 BLE file transfer, 3 BLE-controlled AP, 4 committed AP, 5 releasing, 6 device direct upload. |
| 4 | constraint u8 | 0 none, 1 radio conflict, 2 owner transition, 3 authorization or receipt operation busy, 4 radio unavailable, 5 policy restriction. |
| 5 | STA state u8 | Same 0 through 4 as §4 status. Use the existing status and secure result for the selected network. |
| 6 | route u8 | 0 unknown or down, 1 associated without verified service access, 2 authenticated service connection over STA. |
| 7 | reserved | Zero. |
| 8–11 | sequence u32LE | Start at 1 per physical connection. Increment on any field change. Never reuse within a connection. |

At transfer states 1 and 5 allow only passive reads under their existing permissions. During state
6 serialize channel or power changes with the direct uploader before modifying the route. Only
state 4 tolerates BLE loss under handover v1. State 3 keeps the legacy BLE dependency. An absent
readiness bit cannot be overridden by a cached intent. For concurrent STA association or settings
changes on an AP require bits 0 and the specific action in both masks. A qualified scan-only radio
may set bit 1 without bit 0. Forgetting the active network also requires disconnect admission.
During admission, release or exclusive authorization work, clear conflicting availability bits. Do
not advertise a safe concurrent action if it can retune or tear down the AP, change its DHCP route,
interrupt the reader or break the idle bound. A channel conflict discovered later rejects the
action before any radio or settings change.

Example hex `01 07 03 04 01 02 02 00 2A 00 00 00` describes an active takeover with coexistence and
scan available, a temporarily blocked STA toggle and sequence 42. Notification loss, gaps or an
ambiguous order require a new read. Ignore duplicates and old connection generations. On counter
exhaustion invalidate the snapshot until reconnect. An absent characteristic disables concurrent
controls. A malformed value, read error or unknown version disables this extension for the attempt.
Keep the existing transfer intact. Never infer concurrency from 0005, SSID visibility or App
connectivity.

### 7.6.2 · Control admission, command routing and conflicts

While a transfer is active the SDK admits only qualified controls through its transfer queue.
Reserve grant and nonce access before dispatch. Never interleave an AUTH_NONCE read or signed-blob
commit with admission or device confirmation. The SDK keeps one pending intent per binding and
setting family, with a local operation UUID, connection generation and requested value. Coalesce
only unsent changes. Serialize settings writes, scans, provisioning and grant use on one device.
Validate the binding and latest intent again at dispatch. The firmware checks the radio reservation
under the transfer lock before side effects. Never wait for a network call or a TLS worker while
holding that lock. A capability read alone cannot reserve the radio. Before any switch drain the
old transport and fence stale callbacks by generation.

| User intent | Existing operation | Gate and completion |
| --- | --- | --- |
| Inspect STA | Read/notify B07A0006/0003 | Passive, separately permitted access. States 0 idle, 1 connecting, 2 connected, 3 failed, 4 disconnected. Association cannot prove server reachability or writer change. |
| Scan | Subscribe B07A0006/0004, write 01 | Require bit 1 during transfer. Serialize with the saved-profile probe. 01 scanning, 02 plus count and entries complete, 03 00 error. No parallel scan. |
| Enable or disable STA | B07A0003/0006 DEVICE_SETTINGS v2, 12 bytes | Require bit 2. Re-read and merge only byte 1 bit 0 under the settings lock. Preserve the remaining supported settings and reserved-byte rules. Read back the applied setting. Verify actual connection state separately. Never use this operation to stop the AP. |
| Provision, reconnect or disconnect | §4 B07A0006/0001 grant, 0002 request, 0003 result | Require bit 3 and the exact negotiated v2/v3 profile. Use a fresh action grant for set 01 or disconnect 02. Match the authenticated result and subsequent state for the chosen network. |
| List or forget | §4 saved-network probe and secure actions 04 or 03 | Require bit 4 and the matching saved-profile capability. Revalidate the selected profile. Do not coalesce or auto-replay a deletion. |

A transfer control key cannot configure a router. After commit keep rule I, including ATT 0x80 on
LOCAL_WIFI CONTROL and 0x000E on a new kind 7 COMMIT. These are distinct from §4 results. For
paired builds only, propose ATT application error `0x81` for a conflicting §4 write with response
rejected before execution. No state change or second completion for that rejected write. Clear
incomplete provisioning assembly and retire the attempted grant. For an already accepted request
use only its existing terminal format. Preserve 03 00 for scan errors and protected 0x08 only where
§4 saved-profile busy is negotiated. Never add a busy byte to the legacy set result or interpret a
timeout as a password error.

Keep internet grant requests off the device hotspot. If credentials or a new grant are needed while
offline, defer until an internet route is restored. Without an independently authorized control
link, prompt for trusted BLE. Never tunnel settings through HTTPS takeover. Store only nonsecret
intent. Require the user to re-enter credentials when unavailable. If the action cannot run safely,
offer to wait or explicitly pause. Cancel a stale scan when its screen closes. Discard old intents
on unbind, scope change or device replacement.

### 7.6.3 · Switching sequence and radio ownership

1. Firmware reports STA changes on §4 status and a new RADIO_STATUS snapshot. The SDK validates the
   same connection, binding and device. Only route 2 and an explicit user action or a pre-enabled
   policy may trigger a direct-upload eligibility check. If BLE is off, the AP continues. A missed
   notification is recovered by reading after reconnect. The device must never take a phone-owned
   task on its own.
2. Under the recording lock journal the source and target channels, immutable recording identity,
   original delivery or upload, owner revision and operation UUID. Keep the current channel visible
   until destination admission and checkpoint readback succeed. Prioritize cancellation, revocation
   and unbinding. Never switch during an unresolved TAKEOVER, FINISH, submission, receipt
   installation or CONFIRM. Resolve the original operation first.
3. If concurrent radio control is admitted, execute only the approved operation and preserve the
   reader. With a conflict and user approval, disable retries, drain the current reader and flush
   verified bytes. On committed AP use A–D, STOP for partial data or FINISH and CLOSE for complete
   data. On legacy AP retain BLE through its normal close. On BLE finish or cancel the current
   window using existing transfer rules. Require actual OFF or an independently verified current
   idle state before a conflicting radio change. UNKNOWN alone cannot authorize one.
4. Apply the latest eligible §4 request and verify it. Recheck policy and the current owner. Secure
   a fresh admission for the target if required. If the old transfer has already stopped, a failed
   target leaves a recoverable paused task. Never show a switch just because the STA connected. A
   complete phone file with verified EOF normally finishes its original delivery.
5. For a device currently writing over STA, a request to disable STA stops new chunks and saves the
   outstanding chunk identity. Attempt an authorized handoff while the old route and policy are
   still valid only if the user permits waiting. Immediate off takes priority. If offline or
   uncertain, honor the reachable local disable request, retain the source and reconcile when
   online. Do not promise immediate BLE continuation. A remote request with no device link remains
   pending until verified on the device.

### 7.6.4 · Which progress can move

| Path | Required evidence | Resume or safe alternative |
| --- | --- | --- |
| AP to AP | Phone prefix P, same immutable ciphertext and authorized lineage | For a partial file use F, strong If-Match, exact 206 and Content-Range. AP sends never advance a BLE checkpoint. |
| BLE to AP | Drain BLE, preserve acknowledged windows, verify P, obtain fresh target admission | Follow F for P. Preserve the persistent BLE point even if P is larger. Re-verify the manifest under a successor. |
| AP to BLE | Release AP, authorize the same capture, restore the BLE transfer context | Use the mutually proven BLE checkpoint. Only qualified BES builds may propose P via 0x22 under F. Require durable 0x45 before truncating. Treat 0x46 with 0x000F as a mismatch. No automatic fallback from an uncertain takeover. |
| Phone on router B | Complete file, manifest, EOF and original acceptance | Use 7.3. The phone remains the uploader. No device writer change. |
| Dashboard offline delivery or whole-file PUT | Existing session, scope and publication state | Never import an offset into another API. Offline delivery uses its own C. A new whole-file PUT begins at zero. A partial acceptance follows 7.1–7.3 and the authorized recovery contract only. |
| Phone relay and device direct in either direction | Same eligible resumable upload, authorized channels, immutable ciphertext, authenticated target and source | Use 7.6.5. The server offset C is authoritative for cloud writes. P is authoritative only for verified local reads. Device-to-phone reads still require their own authorization. |

For an AP partial recovery on the Dashboard, `X-Bota-Partial-Delivery` on the original session's
POST /recover requires a fresh nonce, original user, device, binding, recording and revision, no
cloud writer, no committed parts and no submitted EOF. A successor needs its own acceptance. This
header cannot convert a delivery into a direct writer. Pause is never /delivery/abandon.

### 7.6.5 · Managed resumable writer exchange · conditional extension

**Existing backend primitive.** Limit the trial to explicitly negotiated `transfer_mode=resumable`
and signed `resume_channels` covering both principals. Require current channel policy, cross-writer
permission, the same project, device, binding, capture UUID and generation, upload UUID, owner
revision, destination, ciphertext length and SHA-256. Both participants must possess or be able to
recover the exact ciphertext. The phone relay acts through its authorized project service. Never
embed project credentials in the App. The device uses its own device authorization. Exclude marked,
live, BYO, sealed, already submitted and unsupported sessions.

Use `S = /v1/recordings/{id}/encrypted-upload-v2/sessions/{session_id}` . GET S returns each
caller's own opaque writer_id. It does not identify the current writer by itself. Reconcile
upload_id, current_offset C, complete and writer_epoch. At C = 0 there is no committed chunk to
offer. Only the authorized origin can start. If C equals the length, all parts are present, sealing
is underway, or a manifest has been accepted, recover the original completion. Never hand off a
finalizing file.

For an eligible intermediate C, drain the outstanding chunk, recheck C and freeze new source
appends. Use POST S/upload with the original octet-stream bytes, X-Bota-Upload-Channel,
X-Bota-Upload-Offset, X-Bota-Chunk-SHA256 and X-Bota-Writer-Epoch. Chunks are 1 MiB except the
last. Both sides replay the last committed full chunk at C minus 1 MiB in this trial. A replay is
proof of the committed bytes. Do not append it again.

| Stage | Request and evidence | Effect |
| --- | --- | --- |
| Offer | Current writer generates a fresh 32-byte secret. Replay with X-Bota-Handoff-To set to the target writer_id and X-Bota-Handoff-SHA256 set to the lowercase hex SHA-256 of the raw secret. | Acknowledged offer retains epoch e and C. It grants no new writer yet. |
| Accept | Target uses its own authorized channel, epoch e and X-Bota-Handoff-Token containing the secret as 64 lowercase hex characters. Omit the two offer headers. | At the same conditional manifest write, swap the writer and increment the epoch to e+1. Preserve C and the owner revision. Reject a stale source write. |
| Continue | Validate upload ID, e+1 and current server progress. Only the accepted target writes the next missing chunk. | An exact accept retry recovers the established epoch. A later source append that won before acceptance cancels the outstanding offer. Reconcile the winner before doing more work. |

Example with a 10 MiB file, P = 4 MiB, BLE checkpoint = 1 MiB, C = 3 MiB and e = 7. The phone
requests AP bytes starting at 4194304. A qualified BLE replacement still needs proof. A cloud
exchange replays offset 2097152 for 1048576 bytes and continues at 3145728 after epoch 8 is
confirmed. With C = 0 the example cannot perform a cloud writer exchange.

### 7.6.6 · Proposed coordination API for paired builds only

**Paired chunk implementation.** On a new eligible managed session send
`X-Bota-Writer-Exchange: 1` and an explicit epoch on the first chunk. On both handoff proofs send
the exchange request UUID in that header with the original epoch. For the coordination routes use
the authenticated participant's `X-Bota-Upload-Channel` except on registration, which carries
`target_channel` in the body. Send `{"request_id":"<uuid>"}` on cancel. The restricted backend
implementation uses the existing handover policy, signed cross-channel scope and a shared,
short-lived Redis relay. Every worker rechecks the source credential and digest. A cache outage
is retryable and cannot change ownership. A confirmed missing proof fences the pending offer
on a mutation. Retain at most 64 decisions per session and refuse further registrations. Use
only on matched workers and builds. New ordinary managed range sessions record the issuing
principal at admission. The first storage attempt permanently fences empty replacement, even if
storage times out at offset zero. Both participants can read the redacted terminal result by ID
after staging cleanup, subject to current credentials and binding. Dashboard offline acceptance
and automatic phone-to-device migration remain outside these routes.

The existing range endpoint handles the byte proof. It does not deliver secrets to another
principal, arbitrate an empty origin change or authorize a Dashboard-to-device migration. The
following proposed operations require an explicit service feature gate and peer qualification.
Without these, retain the existing owner and apply 7.6.7. No new command is sent to port 8443. Only
select the proposal on matched builds with explicit policy and service opt-in. Require supported
and available bit 5 when qualifying the device, authenticated target readiness and independent
writer eligibility. Bootstrap the existing session reference from the authenticated recording
context. Do not expose an exchange directory by device serial number.

Use S from 7.6.5 and the same scoped server-side project proxy or device authorization over TLS.
For this extension use JSON, UTF-8, no caching. Let X be `S/writer-exchanges` . POST X by the
prospective target registers readiness with
`request_id, mode, target_channel, owner_revision, expected_epoch, expected_offset, ciphertext_sha256`
. Use a lowercase hyphenated UUID request ID, mode `chunk` or `empty` , an existing channel name,
positive integer revision, decimal strings for epoch and byte offset, and lowercase hex digest. In
empty mode use epoch "1", offset "0" and target_nonce_sha256 over a fresh 16-byte target nonce. Derive actor, writer ID, original
identity, recording policy and destination from authenticated server state. Reject mismatches and
any unapproved device or target. Existing signed channel grants and policy checks remain mandatory
at use. The outgoing peer queries X/current after a matching route hint or user action. A
successful status read alone cannot transfer control. Idempotency is per session, actor, request ID
and operation. Compare the exact request fields and retain the outcome for the session recovery
lifetime.

| Proposed operation | Contract |
| --- | --- |
| POST X | Return 201 or 200 on identical replay. Bind a single live exchange to the upload, requester, source, target and snapshot. Never replace an outstanding exchange implicitly. |
| GET X/current or GET X/{request_id} | Return 200 to either authorized participant. Return request_id, mode, state, upload_id, owner_revision, source_channel, target_channel, target_writer_id, writer_epoch, current_offset, expires_at and reason. Use UTC seconds for expires_at. Retain terminal outcomes under the original session retention policy. |
| POST X/{request_id}/secret | For chunk mode only. After a matching offer is committed, the current writer sends JSON containing token_hex. Verify its digest, pending target and epoch. Keep the secret only in a protected ephemeral relay. Return 204 for the matching operation. The authenticated target alone retrieves it as JSON with token_hex via GET X/{request_id}/secret until acceptance or expiry. |
| POST X/{request_id}/release | Empty only. After draining all writes, the source sends request_id. Enter RELEASED and fence first writes and ordinary successor issuance, including nonce recovery, until replacement, cancellation or expiry. |
| POST X/{request_id}/replace | Empty only. The authenticated target sends request_id and auth_nonce_base64. Recheck both participants and the original nonce commitment. Return the original successor on identical replay. |
| POST X/{request_id}/cancel | Either participant sends the matching request_id. Conditionally revoke only an unaccepted exchange. Return the winning state. A completed handoff requires a new exchange to reverse direction. |

**State and race.** Register READY for at most 60 s, clipped by the earliest authority. A valid
range offer enters OFFERED. Target acceptance enters ACCEPTED. Empty replacement enters REPLACED.
Rejection, cancel and timeout end in REJECTED, CANCELLED or EXPIRED. Serialize exchange checks with
the authoritative upload state. Bind the target, digest, upload, revision, current offset and epoch
at each mutation. Fence competing accepts, cancellation, expiry, appends and finalization at that
same commit point. Reconcile after crashes from the winning writer or successor before replying.
Persist redacted readiness and its absolute expiry before acknowledging it. Neither a final
storage reservation nor token retrieval changes the epoch. Recheck authority and time after the
last conditional storage write, then admit the decision before the deadline. A response may
arrive late. If acceptance was not admitted in time the original writer remains authoritative.
Reconstruct the winning epoch from the durable decision after a crash. Both scoped participants
can retrieve the terminal outcome by request ID even when the relay and staging manifest have
expired, while the parent session is retained. Never store the token with the decision. If relay state is
lost before acceptance, revoke the pending offer under the same lock before retrying. An expired or
cancelled offer must also fail at S/upload, even with a previously fetched token. Erase relay
material at termination and never log it. If conditional invalidation is unavailable, disable the
exchange. Do not persist tokens on either peer.

**Empty origin replacement.** For a new trial-enabled managed session with C = 0, no part including
an in-flight reservation, no accepted final upload manifest, submitted EOF, sealed object or
publication, require both actors, fresh target authorization and a server-verified release of the
prior write path. Revalidate immutable capture, binding and policy. Under the recording lock fence
every old writer and issuance route and atomically link one successor with a fresh session UUID,
higher owner revision, original recording and target admission. Return successor_session_id and
successor_owner_revision. Target starts cloud writes at zero only after authorization and manifest
checks for its own profile. Preserve usable P independently. If either participant is offline or
fencing is incomplete, make no replacement. No ordinary Dashboard preacceptance, whole-file PUT or
range session with any committed bytes can use this proposed empty replacement. This operation
never deletes a source or grants completion.

**Paired empty Dashboard replacement.** Coordinate under the original session's
`delivery/direct` resource. Use the authenticated Dashboard path for phone requests and the
device-token path for firmware requests. Never put project credentials on the phone.
For an ordinary accepted partial read the Dashboard owner records the exact acceptance,
verified prefix P and release of the local reader after draining. The device must
verify actual OFF before accepting.
A device with confirmed STA association supplies a fresh issuance nonce using its own
credential. Only matching, current approvals can create a successor. Recheck owner,
binding, policy, recording, nonce and zero writes under lock. An issued cloud writer,
parts, submitted EOF, completion, loss of authority or ambiguous release blocks replacement.
Keep the original evidence. The superseded session cannot publish or resume. A fresh
device upload starts at cloud offset zero. P remains a local checkpoint only. For a
return to the phone require a drained writer and new Dashboard authorization.
For a nonempty range use the verified return procedure below. An offline device must reconnect to authorize release. Never infer release
from radio state. See the paired HTTP contract below.

### Paired direct HTTP contract

Require `direct_delivery_v1=true` on the authenticated ordinary Dashboard session.
Missing support keeps the existing download. No user setting is required.
Append `/delivery/direct` to the original Dashboard session path and to the device
`/v1/recordings/{recording_id}/encrypted-upload-v2/sessions/{session_id}` path.
A device that knows only the original upload UUID can omit the recording ID segment
and use `/v1/recordings/encrypted-upload-v2/sessions/{session_id}/delivery/direct`.
GET reads the current decision. POST uses strict JSON. The phone uses its authenticated
project membership and original Dashboard subject. Firmware uses the bound device token.
For all mutations use the original nonzero handover grant ID as `request_id` (32 lowercase
hex characters). Firmware must compare it to the installed grant before accepting.

1. After a durable nonfinal audio write, verify a fresh 0006 reading twice with identical
   sequence, transfer 4, no constraint, STA 2, route 2 and available bit 5. Only the
   selected item can initiate this change. Marked items also require the separate
   [marked negotiation](#marked-transfer-before-finish). Unavailable BLE or a stale
   reading leaves the download running. No timer extends the original authorization.
2. Persist P and its SHA-256, drain GET, require the authenticated STOP result, close the
   network lease and restore service access. An authenticated CLOSING response establishes
   stop acceptance only. The phone POSTs the exact preacceptance object extended with
   `action="release"`, `request_id`, `reader_released=true`, decimal string `prefix_bytes`
   and lowercase hex `prefix_sha256`. The service checks the original grant, acceptance
   and absence of any existing writer and records pending approval for 60 seconds.
   An interrupted batch retains other members' separate evidence.
3. After actual OFF, firmware GETs the decision over STA, checks the grant ID and POSTs
   `action="accept"`, `request_id`, `off=true`, `route=2`, `recording_uuid`,
   `recording_generation` and a fresh 16-byte `auth_nonce_base64`. By sending `off=true`,
   the authenticated device confirms that the OFF state has been reached. Never send it
   while the reader, HTTPS or AP is live.
   Recheck membership, assignments, device key, policy and empty origin in the transaction
   issuing a Wi-Fi range successor. Fetch its signed authorization through the device
   session status endpoint. POST ciphertext to that session's `/upload` path at C=0.
   A replay must use the original nonce. An old phone writer cannot append or submit.
4. To return a direct session, drain the writer before disabling its route. Firmware
   POSTs `action="release_device"`, `request_id` and the direct `session_id` to the original
   resource. After a storage attempt require the verified prefix procedure below.
   Block first writes for the 60-second return window. On the next authorized BLE or SoftAP
   admission the SDK checks GET and POSTs `action="return"`, `request_id`, `channel`
   (`ble` or `local_wifi`) and a new device `auth_nonce_base64`. Verify the exact signed
   successor before rebasing P. BLE still requires its own negotiated prefix or checkpoint.
   If STA was already lost, wait for authenticated release. An unrelated direct upload
   cannot be claimed through this resource.
5. Successful responses use HTTP 200. Return `request_id`, `recording_id` and `state`
   (`pending`, `expired`, `device`, `returning`, `phone`, `published`, `needs_reconciliation`). The selected successor adds
   `profile="encrypted_upload_v2"`, `session_id` and `owner_revision`. A scoped Dashboard
   GET before release can return only `{"state":"absent"}`. Retry an unresolved result
   by checking this resource and reusing the saved request. Keep approvals and nonce
   digests with the original session, never extend deadlines on replay. A changed body,
   nonce, assignment or owner fails closed. Invalid input returns 400. Missing authority
   returns 403 or a non-disclosing conflict. Ineligible and conflicting requests return
   409. A 5xx, lost response or expired approval cannot authorize a new writer.

### 7.6.7 · Failure, rollback and acceptance

| Signal or race | Required action |
| --- | --- |
| No capability, permission or policy | Disable the unsupported operation. Offer a safe defer or explicit pause. Never infer permission from a timeout, an old snapshot or BLE reconnect. |
| Radio busy or lost control result | For proposed ATT 0x81 re-read availability and keep the latest user intent. After an uncertain mutation read back the actual settings and status. Never replay credentials or an unconfirmed forget. |
| Lost hint or delayed response | In the trial allow 3 s for a capability read, 15 s for a scan and 30 s for association, clipped by existing grants. On timeout re-read once. If still unclear, report pending or retryable failure. Quarantine late callbacks. Do not start a second indistinguishable scan. |
| Exchange timeout, network loss or HTTP 5xx | Query the same exchange and session first. Allow at most two status reconciliation rounds and one identical mutation retry in 10 s, within the exchange deadline. If still unknown pause both peers and reconcile on authenticated wake. Never reset an older v1 timer or extend a lease. |
| Proposed coordination errors | 400 invalid_request, 403 forbidden, 404 unavailable or out of scope, 409 id_conflict, exchange_busy, stale_owner or state_conflict, 410 expired, 503 temporarily_unavailable. Reject changed bytes under a retained ID. Preserve the existing range 409 offset_mismatch and session conflicts. Only authorized callers may see current offsets. |
| Target unavailable before acceptance | Resolve cancel or expiry first. Resume the original writer only after fresh authority and the original epoch are confirmed. An interrupted AP requires new admission if already released. |
| New writer committed, then connectivity lost | Only the new epoch or successor may recover. Never resurrect the old writer. Keep evidence, query the existing session and require another authorized change to switch back. |
| Explicit stop, removal or unbind | Stop scheduling, retire stale callbacks, honor revocation and isolate retained evidence. A pause, router change or handoff never substitutes for the profile's own signed receipt and deletion rules. |

Keep concurrent settings, the qualified BLE prefix proposal and writer exchange independently
switchable. On rollback disable new admissions and reconcile existing outcomes. Record the
negotiated mode, sequence, masked operation ID, phase, P, BLE checkpoint, C, epoch transition and
failure category. Never record raw SSIDs, tokens, credentials, keys or handoff bodies. See
[the Wi-Fi design](https://app.notion.com/p/402fb1290ea081b4ac0bc76a5797ab8e) §§18.13–18.17 and the
single acceptance matrix in §18.12.

## Multiple recordings on one AP

**PROTO-001 §7.7 design proposal**

**Current limit.** Ordinary 0.6 and marked M1–M5 each close the AP after one recording. Marker
documents and audio belong to one recording. Multiple serial GETs and a phone queue cannot extend
the authorization to a second recording.

**Paired profile B1.** Only the independently discovered capability below enables this
profile. Keep serial single-recording behavior on older hardware. Hardware acceptance is pending.

**Batch target.** For a compatible multi-selection automatically negotiate one batch before joining
the hotspot. No user toggle. On router A with trusted BLE, authorize and preaccept each eligible
immutable recording, then sign a bounded ordered list. Bind the device, binding generation, batch
owner, batch ID, nonce time, expiry, and each entry's recording and upload IDs, generation, owner
revision, manifest, optional marker commitment, length and deadline. Exclude entries without
authority or capacity. Keep them waiting. The first item's grant never authorizes the others.

**One lease and one reader.** Open the AP and commit once for the full list. Only after verified
durable batch ACTIVE may BLE be switched off. Authenticate selection by batch ID, entry identity,
owner and request ID. Close and join the previous reader before changing entries. Access only the
selected entry. Keep independent audio P, marker prefix, delivery and EOF evidence. An item FINISH
stores only its own EOF and returns to the batch for selection. It does not close HTTPS or the AP.
A lost response requires status or the identical retry. Reject changed request reuse, arbitrary
paths and overlapping readers.

**Limits and release.** Check the earlier batch and item deadlines throughout each read. Never
restart them at selection. A single expired or individually revoked item loses access, retains
evidence and waits for fresh authority. A changed binding, revoked batch owner, batch deadline or
60 s idle ends the batch. Selection and duplicate control calls cannot reset idle. User STOP
interrupts the current reader and stops the whole batch without advancing. On normal completion
issue one final CLOSE, then record OFF only after release. Publish and confirm each item
independently on router B and later trusted BLE.

**Paired acceptance.** Test ordinary A, marked B and ordinary C. Observe one AP start,
one network join, one batch commit, three authenticated selections, three results and one release. Turn BLE off before A,
interrupt a marker page in B and repeat a lost FINISH. Verify that an expired B cannot be read, C
retains its own evidence and STOP during B never starts C. Only a signed expiry permits skipping a missing EOF. B1 requires a new admission
for remaining items after an unresolved selection. No single-file grant or
0007 value enables a batch.

### Paired batch admission for §7.7

Use Dashboard authorization for admission and B1 below for installation.
The Dashboard returns `batch_max_items` with its relay capabilities. Use the smallest of
that value, the 0008 capacity and eight. A missing or sub-two limit keeps the serial queue.
After independent handover issuance and durable acceptance of each recording, POST
`delivery/batch-grant` under the first upload session. Send a fresh nonzero 16-byte
`batch_id` as lowercase hex and an ordered `items` array of 2–8 entries. Each contains
`recording_id`, `session_id`, `delivery_id`, `owner_revision`, `authorization_sha256`,
`manifest_sha256`, `envelope_sha256` and nullable `descriptor_sha256`. Use canonical
session UUIDs, unhyphenated delivery IDs and lowercase SHA-256 hex. Hash the full independent
handover envelope, including its header. A duplicate recording, expired control window, foreign
owner, changed order on replay or existing writer forbids admission. Keep separate individual
grants. Never enqueue a new item on an active lease.

Return `format=bota-local-wifi-batch-v1`, `batch_id`, `join_by`, `expires_at`, the identical
ordered `items`, and `envelope_base64`. Both timestamps are absolute Unix seconds. The SDK caps
its original monotonic deadlines using these values. An envelope whose magic, length or count
differs must fail before installation. Both sides keep the original operation after an unknown
reply, including a lost installation acknowledgement.

Use the existing signed device envelope with the 52-byte control header, magic `BOTAWFB1`,
count at byte 15, and HPKE info `bota-local-wifi-batch-v1`. All integers below are big endian.
The 64-byte prefix holds batch ID, binding generation u64, issued UTC u64, exclusive join
deadline u64, exclusive batch deadline u64 and 16 bytes of owner commitment. Append each
192-byte entry in order. Its fields are recording UUID, upload UUID, recording generation u32,
owner revision u32, ciphertext length u64, original I u64, original E u64, handover envelope
hash, audio authorization hash, manifest hash and descriptor hash (zero for ordinary).
UUIDs use RFC byte order. Verify every individual envelope and its N2 clock independently.
Start before the earliest control, cloud or 60-second admission cutoff. Stop by the last
item's E and keep each earlier item cutoff. A signed list alone never commits a takeover.
For an identical retry return the same envelope and absolute deadlines without extending them.
Do not install or persist individual secrets with the admission list.

### B1 paired firmware interface

Require `0005 = 02` on this connection. Then read B07A000B-0008-1000-8000-00805F9B34FB
under LOCAL_WIFI before preparing siblings.
The four bytes are 01, maximum entries (2–8), maximum envelope length u16 BE (at least
261 + 192 × entries). A scoped characteristic absence preserves single-file operation.
Malformed or uncertain reads fail. Marked members additionally require `0004 = 01`,
`0007 = 01` and M1–M5.
While preparing a list retain the individual PREPARED, control and grant contexts by
transport session. Only one list may be installed per owner. Expire incomplete staging at
the earliest admission cutoff or on BLE disconnect before commit.

Write the signed BOTAWFB1 envelope to 0008 with ATT response in contiguous fragments.
Limit each write to the lesser of MTU minus three and 512 bytes. Each starts with version 01, flags (bit 0 first, bit 1 last, all others zero), total u16 BE,
offset u16 BE, followed by payload. First starts at zero. On final response require a
readback of 01, count, batch ID (16), SHA-256 of the entire signed envelope (32).
The acknowledgement is single-use. Validate all entries and pin the ordered list and its
unique grants atomically. Refuse context reuse across lists. Retain the binding through
OFF. Never downgrade a failed installation.

Issue one LINK_OPEN under the last prepared BLE control. Use its READY only for the
shared TLS transport. POST the existing H-authenticated TAKEOVER with the first member's
grant to commit the pinned list and select item one. Each subsequent TAKEOVER with the
next pinned member's independent H grant selects only that entry. Scope each grant ID
to exactly one installed batch and position. An individually valid unlisted grant is
insufficient. Reject replay under another list and concurrent readers. Require preceding EOF
unless every skipped member has independently reached its signed expiry. Apply the original admission window to the first commit and each
signed E to reads. Persist the batch association and retire all BLE controls on commit.
Use existing authenticated 184-byte STATUS and FINISH snapshots with the matching
128-byte EOF. Retain request identity and outcome per grant through the normal history
window. FINISH keeps link READY. STOP on the active item or CLOSE on the last finished
item drains the entire list. Reply CLOSING, then persist OFF for all installed grants.
An uncertain mutation blocks further selection. Keep each durable prefix and EOF.

### Recovery across attempts

For a later B1 admission revalidate each unfinished member independently. Bind its
journal, owner revision, sealed identity and durable P before reuse. Never start a
new upload for a resume-only member. Keep completed members on their own delivery
and confirmation paths. A failure for one offline delivery must leave its journal
intact and must not hide successful outcomes for other members.

For a direct session, include a fresh random 16-byte lowercase hex
`return_id` with release_device. Retries reuse the same ID. The initial legacy
request without an ID uses request_id. GET returning includes return_id. Echo it
on return. Use the original grant_id as request_id throughout. The server holds
the first write for 60 seconds. Replaying a request never extends that window.
After expiry, firmware may request a new window with a new ID only while the
current prefix still verifies. Refuse concurrent windows, retired IDs, mismatched grants
and more than 64 windows per session. Recheck under lock on acceptance.

While foregrounded with a trusted BLE connection, the phone may activate a
pending return only for the exact journal, device binding, generation and live
directory entry. Preserve explicit pause. Reconcile a lost reply using the same
nonce and selected channel. Verify the new BLE admission and negotiate the
optional 0009 prefix capability before reusing any phone prefix. Read
`B07A000B-0009-1000-8000-00805F9B34FB`. Only 01 00 (disabled), 01 01
(BLE prefix only) and 01 03 (also Wi-Fi prefix) are valid. See
[the complete proposal](../FIRMWARE_PROTOCOL.md#local-wi-fi-prefix-proposal-on-bes).
Neither cloud progress nor bytes sent by firmware prove P.

### Device contribution after FINISH

This paired extension uses the existing Dashboard delivery for ordinary and marked
recordings. It never replaces a session with committed bytes. The phone must have
verified its full local ciphertext and original 0xB1. Keep the marker snapshot,
original owner, manifest, EOF submission, publication and receipt checks on the
Dashboard path. No device may submit an EOF or marker document through this route.

1. After authenticated OFF and confirmed STA service reachability, qualified
   firmware uses its device token on
   `/v1/recordings/encrypted-upload-v2/sessions/{session_id}/delivery/contributor`.
   POST JSON with action `ready`, grant_id (32 lowercase hex), off true, route 2,
   owner_revision, ciphertext_sha256 and manifest_sha256. Bind the request to the
   installed grant, device key, current writer epoch and committed C. One attempt
   per grant. GET returns state ready, writing, released or expired with decimal
   writer_epoch and committed_bytes, and numeric owner_revision. Readiness lasts
   60 seconds and carries no write permission. Identical requests never extend it.
2. Once its prior writer has drained, the Dashboard SDK may include the verified
   EOF as canonical base64 in X-Bota-Delivery-Eof on POST resume-cloud. The server
   verifies the original delivery, retained parts and both actors under lock.
   Only a matching live proposal may advance the writer epoch and receive the
   remaining ciphertext. The Dashboard receives device_contributing true and
   status without a writable lease. Older clients continue with phone delivery.
3. While writing, firmware POSTs application/octet-stream to the same path plus
   `/parts`. Use X-Bota-Writer-Epoch, X-Bota-Owner-Revision, X-Bota-Upload-Offset
   and X-Bota-Chunk-Sha256 (lowercase hex). Follow the existing delivery part
   size and resume at server C, including nonzero C. Recheck GET after ambiguity.
   Never infer C from P. End on completion, signed grant expiry, 900 seconds,
   revocation or explicit POST with action `release` and decimal writer_epoch.
4. The next phone attempt verifies retained parts, obtains a fresh epoch, fills
   any missing bytes and submits its own original EOF and marker evidence.
   Reject stale epochs, mismatched identities and expired writes. This extension
   requires FINISH. Use the separately negotiated route below before FINISH.

### Verified return and terminal publication

The direct resource reports published only after verifying the publication
and the stored receipt. Bind request_id, recording_id, source_session_id,
source_owner_revision, session_id, owner_revision and the lowercase hex
completion_receipt_sha256. A marked publication also requires
marker_receipt_sha256. The phone retires only that scoped work item.
This status never authorizes source deletion. A failed, cancelled or expired
successor without a verified return requires reconciliation.

After draining device writes, release_device for a nonempty direct range
requires a 32-character lowercase hexadecimal return_id plus writer_epoch
and committed_bytes as decimal strings. Accept only a nonfinal prefix of
whole verified parts. Freeze the manifest and fence all mutations for the
return window. Return only to BLE under a fresh signed owner. Validate the
frozen parts and hashes before crediting them to the successor. The phone
must read authoritative relay status. Neither the cloud offset nor a sent
byte count grants a BLE prefix.

Retain the frozen source for up to 24 hours after the return. Before uploading
the phone file, GET the BLE session's /parts. While restore_pending is true,
POST {"action":"restore"} to /parts/restore with X-Bota-Owner-Revision.
Each request verifies and copies up to four full chunks to the new session
under the normal relay writer and conditional manifest update. Require the
same upload ID, epoch 1 and a strictly advancing aligned current_offset.
On a lost response, query /parts again. After source retention ends, resume
from actual successor progress. A missing, corrupt or mismatched part cannot
advance that progress. The device receives no new deletion authority.

For interrupted preaccepted downloads use the independent trusted BLE
characteristic B07A000B-000A-1000-8000-00805F9B34FB. A read returns version
01, flags (bit 0 supports OFF lookup, bit 1 supports marked direct delivery).
Unknown bits fail closed. This characteristic is independent of storage
STATUS_V2. Use an encrypted authenticated connection and an ATT MTU of at
least 37 for the 34-byte request and 35-byte response. Return discovery
bytes on a read without an outstanding request. For OFF lookup write 01 01, the 16-byte grant ID
and a fresh 16-byte challenge, then read the exact echo followed by 00 only
after all resources for that grant have been released. Scope the result to
the requesting connection and consume it once. Never infer OFF from CLOSING,
a timeout or a disconnect. On explicit BLE admission send the verified grant
as X-Bota-Off-Grant with X-Bota-Partial-Delivery. Require an empty delivery,
the same scoped actor, a fresh authorization and no competing direct writer.

### Marked transfer before FINISH

For new admissions require `marked_direct_v1` and `marked_ble_recovery_v1` from the
same service response, plus Local Wi-Fi 000A = `01 03` on the current trusted link.
A device advertising direct transfer alone must stay on the original HTTPS reader. See the [synthetic return examples](../tools/local-wifi/local-wifi-extensions.json). After verifying the HTTPS marker
snapshot, at a durable audio boundary, use the direct release request with
descriptor_sha256 bound to the original marker descriptor. Preserve the
original owner. After OFF and confirmed STA reachability the authenticated
device sends accept_marked with request_id, recording_uuid,
recording_generation, descriptor_sha256, off true and route 2.
Use the returned writer_epoch and the contributor parts endpoint. POST
to contributor/finish with writer_epoch, the original EOF in eof_base64
and the sealed marker snapshot in seal_base64 and pages_base64.
Verify complete ciphertext, EOF and descriptor before publication. Replay
only matching evidence. The device must retain the original and perform
the existing dual receipt and CONFIRM procedure. Older peers stay on HTTPS.

### Recovery of a marked direct writer

Use this contract only with paired firmware and service builds. The device that has uploaded
the last audio byte still owns the writer while it assembles the original EOF, seal and pages.
The service must validate both components and commit them together before queuing publication.
An invalid or interrupted page must not make audio ready. Replay the identical evidence when
the outcome is uncertain. Never infer release, publication or deletion authority from an offset.

To stop the writer, drain outstanding requests, then POST `action="release"` with the current
decimal-string `writer_epoch` to `delivery/contributor`. Reconcile a lost response by GET
`delivery/direct`. For an unpublished released writer use the following rules.

| Evidence | Permitted action |
| --- | --- |
| Device has the original live grant, same credential, capture and descriptor, OFF and verified STA route 2 | Repeat the original `accept_marked` request with `previous_writer_epoch` set to the released epoch as a decimal string. The service revalidates retained parts and returns the current `writer_epoch` and `committed_bytes`. Use only the returned epoch. On response loss repeat the exact request, including the same previous epoch. |
| Original mobile owner has the complete verified file, marker evidence and original 128-byte EOF | Require direct status `needs_reconciliation`, `can_resume_with_eof=true` and the matching `writer_epoch`. For a staging delivery POST the original acceptance to `resume-cloud` with `X-Bota-Delivery-Eof` (canonical base64) and `X-Bota-Writer-Epoch`. Follow the server offset. If already submitted, reconcile missing evidence before polling publication. |
| Device grant expired and the phone has no complete EOF | Use [the scoped BLE recovery](#expired-marked-grant-before-eof) only if the service offers it and the device can prove OFF for the original grant. |
| Missing scope, unavailable original, revoked credential, unverified OFF or ambiguous publication | Retain the original, journal and verified components. No synthetic EOF, inferred offsets or destructive reset. |

Closing admission prevents issuing a new device epoch. Keep scoped status and safe completion
available. After publication require both matching receipts and device confirmation. Old peers
without this negotiation stay on their existing transfer path. A missing or unrecognized flag
grants no new authority.

### Long offline interval with missing marker pages

Keep the original encrypted audio, immutable manifest and descriptor, seal, pages and exact
FINISHED evidence until both receipts and trusted device confirmation. Retain the mobile
journal, verified files and original EOF across restarts. An audio upload, server READY or
elapsed time alone cannot authorize cleanup.

1. Complete FINISH, deliver audio, then interrupt a marker page before verification. Reboot
   the device and restart the App after the staging retention period. Test both retained and
   missing staged audio. Verify that the same delivery remains pending and nothing is deleted.
2. On an explicit resume, read `delivery/direct` first for a device writer. Require a released
   writer and matching `can_resume_with_eof` and `writer_epoch`. Read `delivery`. If audio is
   still present, replay only missing evidence. If the service confirms the staged audio is
   missing, expect the original acceptance with `state=accepted` and `committed_bytes="0"`.
   A timeout, storage error or unknown writer is not proof of data loss.
3. Recheck the local file against the same owner and manifest. Use `resume-cloud` with the
   original acceptance and EOF. For a returned device writer include its current epoch.
   Reconcile a lost response before retrying. Send only the missing audio from the verified
   server offset. Check `delivery/markers` before replay. For `markers_verified=false`, send
   the original seal and pages in order. For `markers_verified=true` before publication,
   repair only the audio with the same EOF and preserve the accepted marker batch. Require
   a single publication and both receipts. Never create a second capture or synthesize EOF
   or a page.
4. Reject damaged bytes, missing local evidence, mismatched owners and stale epochs. Keep the
   original on the device. Without a complete mobile EOF, check trusted grant history first.
   Distinguish a completed device FINISH from a grant that expired before FINISH.

#### Firmware repair after device FINISH

This path requires firmware implementation and paired hardware testing. Cover storage loss
after direct FINISH and marker verification but before publication, with no complete EOF on
the phone. Retain the original encrypted bytes, EOF, marker evidence, grant history and owner
through reboot until the normal dual receipt and confirmation procedure completes.

1. With a valid credential for the original device, GET `delivery/direct` on the original
   device session. Start repair only if the server explicitly returns `repair_delivery_id`
   (32 lowercase hex characters). Match the original delivery, `owner_revision` and
   `writer_epoch`. Use the server's `committed_bytes` as the offset. Stop on a mismatch,
   missing offer or revoked credential. Never present an expired grant as authority.
2. POST the exact original ciphertext to `delivery/contributor/parts`. Use the existing
   part headers and add `X-Bota-Repair-Delivery` with the returned ID. Preserve the same
   session, epoch, owner, EOF and marker batch. Never issue a new authorization, repeat
   FINISH or replace the verified marker documents for this repair.
3. If a response is lost, GET `delivery/direct` again. Continue only from the confirmed
   offset with the matching offer. Stop sending when the offer ends. Await both original
   receipts and trusted confirmation before cleanup. Test interrupted parts, an old
   epoch, a different credential, a changed byte and loss of the final response.

### Expired marked grant before EOF

This paired extension covers a pre-FINISH marked direct transfer that still has a
staging delivery and no accepted EOF. It does not extend any signed lifetime. An
expired grant ID identifies history only. The device must never use it to authorize
a new read, write, submission, publication or deletion.
Closing new admission still permits this recovery for the original owner of an already
accepted marked delivery. It cannot authorize a new device takeover.

1. The original Dashboard member reads `delivery/direct`. Require
   `state=needs_reconciliation`, `can_reauthorize_ble=true` and matching request,
   delivery, descriptor digest, session, recording, owner revision and decimal writer
   epoch. A writer lease timeout or explicit release alone does not select this path.
   Original EOF recovery takes precedence. A short local byte array is not EOF.
   A complete but unverifiable EOF requires reconciliation.
2. Reconnect over trusted BLE to the enrolled device. Match the unique recording
   directory entry, marker flag, immutable identity, binding and local capture key.
   The device must be idle and the App in the foreground. A paused capture requires
   explicit resume. Verify Local Wi-Fi 000A OFF before requesting a fresh device nonce.
3. The phone sends `action=reauthorize_marked_ble` on the Dashboard POST
   `delivery/direct` with the original request_id, delivery_id, descriptor_sha256,
   writer_epoch, `off=true` and auth_nonce_base64. Persist the exact nonce and route
   before dispatch. The service checks its own clock, current credentials, policy,
   accepted delivery, old epoch and immutable capture under lock. The SDK verifies
   the BLE echo. This flag is not a server-verifiable device signature.
4. Atomically cancel the superseded writer, assign one BLE successor and reissue
   audio and marker authorization for the same recording. A successful reply has
   `state=phone`, `marked_ble_return=true`, the original request_id and writer_epoch,
   the new session_id and a higher owner_revision. On response loss read status and
   replay the exact original nonce. Never create another recording. Keep the old local
   journal until the new owner and nonce are verified.
5. Cloud staging for the new BLE owner starts at zero, including when all old audio
   bytes arrived. A phone prefix still requires independent proof and device acceptance.
   Never transplant an old EOF, page authorization, receipt or offset. Use the new signed
   authority for the normal marked BLE flow. Require both component receipts and terminal
   CONFIRM before deletion.

#### Firmware qualification for expired marked grants

- Only advertise `01 03` when both capabilities work together. Retain a durable mapping
  from grant ID to immutable capture, binding and actual cleanup state through grant
  expiry, reboot and pending recovery. Release the HTTPS reader, drain the device
  contributor and finish AP cleanup. Stop old retries. Never discard the source,
  marker seal or pages merely because the lease expired.
- For each authenticated `01 01 || grant_id[16] || challenge[16]` request, echo that
  exact request and append `00` only for a matching, fully released grant. Reject
  unknown grants, changed bindings, stale challenges, incomplete teardown and missing
  recordings. A disconnection or timer does not prove OFF. This is the Local Wi-Fi
  characteristic, not Storage STATUS_V2. Do not introduce a new GATT opcode.
- After OFF, provide a fresh 16-byte authorization nonce. Accept a higher signed
  BLE owner only for the same physical recording and matching Marker admission.
  Persist the new owner before acknowledging START. Reject stale writers after a
  power cycle. Keep the original until durable confirmation of both components.
- Qualify zero, partial and full audio with missing EOF. Inject lost OFF, lost return,
  process kill after nonce persistence, credential revocation, reboot before START,
  changed recording generation, duplicate replies, missing marker pages and one
  missing receipt. Verify one successor, one publication and no premature deletion.
