# Local Wi-Fi firmware acceptance and proposed extensions

Use the [ordinary handover contract](local-wifi-handover-v1.md) for the five POSTs, authority
and all existing wire values. The first section below lists open 0.6 integration issues.
The remaining sections record proposals from [PROTO-001 §7](https://app.notion.com/p/PROTO-001-Firmware-App-Integration-Protocol-3f3fb1290ea0816d93c8d3b1193bdffb#440fb1290ea080e697bbc18da8b66d99).
Qualification of one feature does not imply support for any other feature.

| Scope | Decision | Acceptance evidence |
| --- | --- | --- |
| [Ordinary 0.6](#ordinary-06-firmware-acceptance) | Report `0005 = 02` only after meeting all ordinary requirements. Keep the 16-byte profile unchanged. | P0-08 through P0-10 on the target firmware. |
| [STA controls](#sta-controls-during-transfer-and-switching-links) | 0006 and ATT 0x81. | P1-03, P1-05 through P1-07, P2-02 and P2-04 through P2-06. |
| [Marked transfer](local-wifi-handover-v1.md#marker-https-trial) | Paired builds use 0007, 0x32, 0xB2 and BOTAWFM1. Automatic on compatible peers with a dedicated grant. | P2-01, including BLE off before the index GET. |
| [Link change](#expired-marked-grant-before-eof) | Use scoped OFF, 0009 where supported and whole-file fallback. | P1-02 and P1-07. |
| [Multiple recordings](#multiple-recordings-on-one-ap) | B1 pages, 000B discovery and ordered selection across one hotspot. | P2-03, including one join and one release for three recordings. |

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
| Ownership and persistence | Serialize disconnect, TAKEOVER, STOP, FINISH and teardown under the same owner lock. Check grant, session, owner revision and connection generation. Persist and read back the committed state before ACTIVE. Atomically store FINISHED with the exact 128-byte EOF before returning 200. On any storage error stop without acknowledging completion. Replay the same EOF after a lost reply. On reboot recover evidence, never reopen offline authorization. |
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
and controls below are candidates for paired builds only. Check allocations,
permissions, vectors and hardware before enablement. No deployment is implied. Retain the original
16-byte profile, flags 0x1F, 0004, 0005, Wi-Fi grant capabilities and five HTTPS operations. Do not
encode file location in an upload enum. A device source, verified phone prefix and server object
can all exist at once.

**Implementation status for P1-03 and P1-05 through P1-07.** The paired React Native
adapter tests scan, STA settings and the command side of provisioning with an independent grant.
It checks current radio readiness again before the first grant write and refuses to queue Wi-Fi
credentials behind a reserved transfer nonce. Generic nonce reads remain excluded during transfer.
The Demo now acquires the grant inside this reservation and offers to wait or pause on conflict.
Verify association, device behavior and the existing owner with paired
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
| 1 | supported u8 | Bit 0 AP + STA coexistence, 1 concurrent scan, 2 STA enable/disable, 3 secure set/saved reconnect/disconnect, 4 saved list/forget. Bit 5 is reserved for compatibility. Bits 6–7 zero. |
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

1. STA association or a change to route 2 never moves a phone-owned upload to the device.
   Keep the hotspot and reader active unless an explicit stop or a deadline ends the attempt.
2. Reconcile pending TAKEOVER, FINISH, submission and CONFIRM before changing links.
   Drain the previous reader, verify OFF and reacquire authorization on the same recording.
3. A checkpoint is an optimization. Without a usable checkpoint, use the whole file from zero.
   Never erase a prior file before new admission. Fail closed for a different identity, invalid
   proof, expired grant, ambiguous ownership or unknown cloud outcome.

### 7.6.4 · Which progress can move

| Path | Required evidence | Resume or safe alternative |
| --- | --- | --- |
| AP to AP | Phone prefix P, same immutable ciphertext and authorized lineage | For a partial file use F, strong If-Match, exact 206 and Content-Range. AP sends never advance a BLE checkpoint. |
| BLE to AP | Drain BLE, preserve acknowledged windows, verify P, obtain fresh target admission | Follow F for P. Preserve the persistent BLE point even if P is larger. Re-verify the manifest under a successor. |
| AP to BLE | Release AP, authorize the same capture, restore the BLE transfer context | Use the mutually proven BLE checkpoint. Only qualified BES builds may propose P via 0x22 under F. Require durable 0x45 before truncating. Treat 0x46 with 0x000F as a mismatch. No automatic fallback from an uncertain takeover. |
| Phone on router B | Complete file, manifest, EOF and original acceptance | Use 7.3. The phone remains the uploader. No device writer change. |
| Dashboard offline delivery or whole-file PUT | Existing session, scope and publication state | Never import an offset into another API. Offline delivery uses its own C. A new whole-file PUT begins at zero. A partial acceptance follows 7.1–7.3 and the authorized recovery contract only. |

For an AP partial recovery on the Dashboard, `X-Bota-Partial-Delivery` on the original session's
POST /recover requires a fresh nonce, original user, device, binding, recording and revision, no
cloud writer, no committed parts and no submitted EOF. A successor needs its own acceptance. This
operation never changes a device upload. Pause is never /delivery/abandon.

## Multiple recordings on one AP

**PROTO-001 §7.7 · paired integration profile**

**Without a signed list.** Ordinary 0.6 and marked M1–M5 close the AP after one recording. Marker
documents and audio belong to one recording. Multiple serial GETs and a phone queue cannot extend
the authorization to a second recording.

**Paired profile B1.** Only the independently discovered capability below enables this
profile. Keep the existing single-recording and B1 modes for selections of up to eight. Hardware acceptance is pending.

**Batch target.** For a compatible multi-selection automatically negotiate one batch before joining
the hotspot. No user toggle. On router A with trusted BLE, authorize and preaccept each eligible
immutable recording, then sign a bounded ordered list. Bind the device, binding generation, batch
owner, batch ID, nonce time, expiry, and each entry's recording and upload IDs, generation, owner
revision, manifest, optional marker commitment, length and deadline. A selection requiring multiple pages must be admitted in full before any hotspot opens. The first item's grant never authorizes the others.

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
The Dashboard returns `batch_max_items` per signed page. For a selection of up to eight
use the smallest of that value, the 0008 capacity and eight. A missing or sub-two
limit keeps the existing serial queue for small selections. For a larger selection
require the [ordered sequence](#ordered-pages-on-one-hotspot) before opening the AP.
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
Start before the earliest control, cloud or 60-second admission cutoff. The shared AP
expires at the latest signed member expiry, even if that member was transferred first.
Reserve 30 seconds once at the end of the shared AP lifetime. Each member still needs
its own valid grant through FINISH. STATUS can shorten that time. Never extend a grant
or skip an eligible member merely because its remaining time is under 30 seconds. A signed list alone never commits a takeover.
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
offset u16 BE, followed by payload. First starts at zero.
After the last successful write of each page, read 50 bytes once on the same characteristic
(0008 for a single page, 000B for each ordered page). Do not wait for a notification.
The single-use readback contains 01, count, batch ID (16) and SHA-256 of the entire signed
envelope (32). Validate all entries and pin the ordered list and its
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

### Ordered pages on one hotspot

For more than eight eligible recordings, freeze the full selection before LINK_OPEN.
Check the SDK's read-only `supportsLocalWifiSequence` capability as well as the
peer and service limits. An earlier runtime with only `supportsLocalWifiBatch`
can truncate the request to a single page. Do not submit the selection to it.
If the leader is paused, a member is blocked or admission is partial, preserve
the original journals and stop this attempt. Do not retry the tail as another group.
Order by recording start time, oldest first. Preserve catalog order for ties.
On a switch from BLE finish the current recording first and order the unstarted tail.
Marker status and file size do not affect order. The page boundary has no effect on
the radio, the reader, or cloud publication.

1. Require a trusted link with `0005 = 02`, eight entries on 0008 and in
   `batch_max_items`, plus the matching Marker capabilities for mixed selections.
   Read **B07A000B-000B-1000-8000-00805F9B34FB** on LOCAL_WIFI before staging
   siblings. Its four bytes are `01 08` and the maximum **total recordings** as
   u16 BE (9–512). Advertise only what the device can stage and retain.
   The total must also fit Dashboard `batch_sequence_max_items` (the existing
   per-device pending limit, default 64). Live admission can still deny a grant.
   On absence, invalid data or insufficient capacity, leave the selection pending.
   Do not open a partial hotspot or retry as separate hotspot sessions.
2. Prepare and preaccept every member while both Internet and trusted BLE are
   available. Split the list into pages of eight. If nine remain, use seven and
   two. For example, 17 gives 8 + 7 + 2. For each page POST the existing
   `delivery/batch-grant` at **that page's first session**, with `sequence: true`.
   Use the same fresh nonzero 12-byte nonce across the run. Each signed 16-byte
   batch ID contains the nonce, total recordings u16 BE and zero-based page
   number u16 BE. Retry only the same request. For sequence pages the signed
   16-byte owner commitment is common to this account and run. Check equality
   across pages. The ordinary B1 request and response layout is unchanged.
3. Verify all responses before installing any page. Write each B1 envelope to
   **000B** using the same ATT framing and 50-byte readback as 0008. Verify the
   page-specific ID, count and envelope digest on each readback. A page ACK
   stages only that page. Firmware must authenticate every signature, require
   one device, binding, environment, owner, nonce and total, consecutive page
   numbers starting at zero, canonical page sizes and unique recordings, grants
   and sessions. Refuse mixed modes, substitutions, gaps and duplicate entries.
   Only a complete ordered set can commit. Clear incomplete staging on expiry
   or pre-commit disconnect. An uncertain reply never authorizes a partial open.
4. Use the earliest individual control, lease and page join cutoff for initial
   admission. Keep the original 60-second page join windows. The SDK needs more than
   30 seconds left on the earliest cutoff before joining and starting takeover. Open once under the
   last prepared BLE control and commit with the first recording. Mark the whole
   sequence ACTIVE before releasing BLE. The shared AP lifetime is bounded by
   the latest signed member expiry. Each member still has its own hard deadline.
   Never reset timers or fetch further grants between pages. Retain READY after
   each FINISH, including the last item of a nonfinal page. Save and verify that
   item's EOF before advancing. STOP drains the whole selection. CLOSE once at
   the end. On interruption retain each verified EOF and pending original.
   A retry after OFF needs fresh admission. Only cloud publication counts as upload.

If a sibling expires, retain its source and pending registration. Only a proven
expiry permits a gap. A missing FINISH, unverified response or unknown outcome
blocks selection. Preserve all other verified EOFs and return the leader's
own evidence when available. After skipping an expired tail, CLOSE with the
most recent still-valid grant with a verified, saved FINISH. This also applies
when an already selected tail expires after GET and before dispatching FINISH.
If no such grant remains, retain the originals and check OFF before retrying.
An uncertain TAKEOVER or FINISH never permits closing on a previous grant.
Report incomplete recordings separately and query each original cloud delivery. Never infer publication from the list or the local EOF.

**Acceptance.** With no cellular data and BLE off after ACTIVE, transfer 9, 16 and
17 recordings, including a marked recording across a page boundary. Require one
LINK_OPEN, one network join, ordered GET and FINISH per recording, one CLOSE and
one OFF. Test a missing page, insufficient capacity, replay with another owner,
lost acknowledgement, expiry before commit and STOP at the boundary. Check that
no later GET starts after STOP and no unconfirmed recording is removed.

## Expired marked grant before EOF

The same procedure covers ordinary recordings. Retain the original sealed audio, manifest
and marker documents across expiry and reboot. A phone cache, FINISH, a 128-byte EOF,
all bytes received or a successful part upload cannot establish publication.

A full byte count precedes the final GET close, FINISH, the authenticated reply and
durable storage of the 128-byte EOF. For diagnosis correlate the last completed GET,
receipt of FINISH, durable FINISHED, reply length, phone validation and journal readback.
A missing phone record alone cannot establish whether firmware replied.

1. Query the original cloud session and delivery. Published means upload success. Use
   the matching signed receipts to confirm on the device. Keep the source until durable
   terminal storage STATUS_V2. With an unknown result, query again before any new upload.
2. With a complete original EOF, validate it and the full ciphertext. Retry the original
   submission against the server offset. If staging was evicted, send the entire verified
   ciphertext again. Preserve marker identity and require marker verification before publication.
3. With no complete EOF, Wi-Fi recovery checks FINISH history when available. Validate
   a recovered EOF against the file. A direct BLE retry may re-read the entire recording
   without that lookup. Never infer EOF from the byte count. Prove the old AP is OFF
   before a BLE replacement as described below.
   Require an empty, unsubmitted delivery, no active writer and the same authenticated binding.
   The phone sends X-Bota-Partial-Delivery and X-Bota-Off-Grant on the original /recover
   request. Obtain a fresh nonce and signed successor with the original marker requirement.
   Replay a lost response with the same nonce. Keep only one active writer.
4. For this round return `01 01` on [0009](../FIRMWARE_PROTOCOL.md#local-wi-fi-prefix-proposal-on-bes).
   Only a verified BLE checkpoint can be reused. Keep the BLE 0x22 / 0x46 / 0x45 exchange.
   Qualify `01 03` and proposals using a Wi-Fi prefix in the next round.
   For a valid shorter or zero checkpoint use the existing 0x46 reconciliation rules.
   Without prefix support, start at zero under the new owner. Re-read the manifest, markers
   and EOF. Invalid evidence, an unknown OFF result or an authorization failure must stop
   the attempt. Retry explicitly once the original state is known.
5. If there is no cloud connection, show the interrupted or pending state. Retry on a valid
   connection. No guaranteed period of offline storage and no new device-to-cloud APIs.

### Scoped OFF on trusted BLE

Use B07A000B-000A-1000-8000-00805F9B34FB on an authenticated encrypted connection.
Advertise 01 01. Bit 0 supports OFF lookup. Older paired builds may return 01 03.
Bit 1 grants no additional authority. Reject unknown bits. Require ATT MTU at least 37.
Write 01 01, the exact 16-byte grant ID and a fresh 16-byte challenge with response.
The next read returns the exact 34-byte request followed by 00 only after all resources
for this grant are released. Scope the reply to the connection and consume it once.
Persist compact grant identities and release results across reboot for the entire installed
selection. Keep unresolved entries until confirmed terminal or legitimately replaced. Do not
evict them with the eight-entry, 24-hour terminal history. Refuse new work if space is insufficient.
This does not extend grant validity. Clear records on unbind or factory reset. Unknown IDs,
mismatched echoes, disconnect, CLOSING and timeouts cannot prove OFF. Storage STATUS_V2 is separate.

For this round qualify 64 entries on one AP with 000B = `01 08 00 40`. After release and again
after reboot, query entries 1, 8, 9 and 64 with fresh challenges and test an unknown grant.
This does not require 64 full EOF histories.

Test ordinary A, marked B and ordinary C with one LINK_OPEN, one join and one CLOSE.
Leave 20 seconds on B with several minutes on the batch and enough time to finish B.
Expect three matching EOFs. Separately expire B before selection and verify that only
the expired item remains pending. STOP must prevent selection of the next member.

Exercise ordinary and marked recordings at zero, partial and full length with missing EOF.
Include AP expiry, reboot, lost OFF, lost recovery response, revoked binding, lost cloud
response, lost CONFIRM, evicted staging and mixed batch interruption. Verify a single
published recording per capture and no premature deletion on every failure.
