# Local WiFi transport and recovery

A local file, FINISH or a submitted upload stays pending until the cloud confirms publication
for that recording. Preserve the device source until signed confirmation completes. If a link
change cannot reuse a checkpoint, retry the whole file from zero after resolving the previous
owner and verifying fresh authorization. No offline retention period is guaranteed.

Local WiFi is an opt-in carrier for encrypted-v2 batch recordings.
It reuses the current SDK task/provider, cloud recording, durable device owner
and signed receipt/CONFIRM. Bluetooth remains the default. The manifest registers
B07A000B, profile-2 capability/control/events and channel 4; existing capabilities,
recording identities and signed document sizes retain their meanings.

## Selection and component ownership

The public sync options and managed target accept `transport: 'local_wifi'`.
Omission uses BLE. For marked local recordings the managed host also requires
the optional marker capability and Bota recipient before installing authority. Independent local capabilities
are supplied alongside the unchanged encrypted-v2 capability bytes. There is no
automatic channel takeover or second upload queue.

The Rust core plans transfer-setting changes against the current device model
and frame. The host owns BLE reads, writes and readback. Rust also parses the
signed delivery receipt headers, including both times in a marked pair, and
checks the binding of a renewal to its predecessor. The host checks validity
again before sending a queued receipt to the device. Signature verification
and deletion authority remain with the existing verifiers.

Single recording and batch transfers use the same capability reader. A marked
recording needs `0004 = 01`. Before a grant, legacy `0005 = 01` or a confirmed
missing optional 0005 or 0007 on this connection selects the older marked path.
New marked grants require `0005 = 02` and `0007 = 01`. An unsupported
marked tail stays out of the batch. Malformed replies, timeouts, cancellation
and authorization failures cannot select another path. Exercise these cases
through the managed host in `localWifi.test.mjs` and repeat them on firmware
before rollout.

| Component | Responsibility |
| --- | --- |
| Rust local control/receive modules | Exact codecs, signed-purpose/AEAD framing, counters, receive/checkpoint transitions and immutable object checks |
| Existing managed provider | Scoped recording/session identity, authorization, verified recovery ancestry and cloud completion reconciliation |
| JS local host | Protected QUERY/PREPARE/OPEN, durable file writes/readback, bounded Range, FINISH, CLOSE/OFF and retained evidence |
| Native IO port | Captured-owner hotspot lease, TLS 1.3 with exact SPKI pin, bounded reads and joined cancellation |
| App host | Permissions, physical-connection owner fencing, explicit UI, lifecycle decisions and Stop cancellation |

Android hosts can pass `onSystemNetworkChooserChange(pending)` to
`createNativeLocalWifiPort`. It reports the native join interval, even when
Android remembers the network and shows no dialog. During that interval, let
the native module handle Activity stop and destruction. A pause alone can mean
the system hotspot dialog is visible. Once the network is available, the module
waits up to 30 seconds for resume, subject to the lease deadline, then rechecks
foreground status and permissions. Stop still cancels a pending join.

An Android host can opt into background downloads by declaring
`dev.bota.sdk.reactnative.localwifi.BotaWifiTransferService` in the app process
with `android:exported="false"`, `android:foregroundServiceType="connectedDevice"`,
the foreground service and connected-device permissions, and notification
permission. Start each join while visible. The native adapter only reports
`onTransferServiceChange(true)` after the network is joined and the foreground
service has been promoted. Allow sharing while protected. Absent declarations,
blocked notifications or a failed promotion leave the foreground path available.
The service stops on lease retirement and cannot extend the control deadline.

`onTransferInterrupted(cause, progressSaved)` distinguishes an interrupted
joined lease from control expiry. The progress flag requires a new checkpoint
written and read back during this attempt. Hosts must drain the old operation
before any foreground retry, keep the capture identity and respect explicit Stop.
A rejected network picker or a TLS failure does not authorize a new join.
Rebuild the Android app with this module.

The optional native file methods `inspectPrefix`, `appendVerified` and
`durableLength` avoid moving old ciphertext across the JS bridge on every
checkpoint. Recovery verifies the requested prefix from disk. Appends must
sync and read back new bytes before reporting a hash. The final window and
managed PUT verify storage independently of an incremental digest. Hosts that
omit these methods use the original verification path.

Android reports `local_wifi_disabled` when the phone Wi-Fi switch is off or
turning off. For a new or partial download this stops admission before cloud
preparation and hotspot activation. Ask the user to enable phone Wi-Fi and
retry the same recording. No router connection is required. A failed network
selection alone does not establish that the switch is off.

A full checkpoint defers the radio requirement so receipt recovery can proceed.
The receiver still verifies the retained bytes and checks Wi-Fi again if a join
is needed. BLE transfers do not require phone Wi-Fi. The check requires a new
Android binary with the updated native module.

The [control contract](../../protocol/local-wifi-control-v1.md) reuses the enrolled
P-256 identity, current binding and backend signed HPKE. The App's `assertOwner`
callback fences lifecycle only; authenticated encrypted QUERY supplies protocol
key proof. Neither control keys nor temporary network credentials are persisted.
A new transport grant does not replace recording authorization or deletion proof.

Control keys are derived from the grant's ephemeral key and transcript with
HKDF-SHA256 and separate App/device labels. The zero-initialized 40-byte arrays
in `LocalWifiControl::new` are output buffers: successful HKDF expansion overwrites
every byte before either direction is installed; an expansion error returns
without constructing a session. They are not fixed encryption keys. The control
tests reject a different key or transcript, reflected frames and replayed counters.

## Highlight integration checklist

The [wire sequence](../../FIRMWARE_PROTOCOL.md#optional-highlight-relay-for-local-wifi)
is a source candidate. Keep these checks together for rollout.

- SDK and App: require `LOCAL_WIFI_MARKERS_VERSION === 1` in the runtime, an
  explicit local selection, authenticated profile 2 and the separate device
  capability for marked entries. A missing capability keeps the recording
  eligible for BLE. Ordinary local transfers skip the extra read and marker
  wait. BLE keeps its original audio-first receive order.
- The API accepts marked transfers by default wherever local Wi-Fi uploads
  are enabled. Send `markers_required: true` only when creating or recovering
  a marked local session. Require the same field in local session status
  before installing the authorization.
- SDK and firmware: replay and persist the full marker set before hotspot
  activation. Missing pages, corrupt bytes, queue overflow or failed durable
  storage must block download and confirmation. Recheck owner identity on retry.
  After the audio manifest use the existing `/markers/batch` and paired receipt
  workflow. The host binds every document and the marker completion to
  the installed authorization context. It waits for the matching device
  terminal after CONFIRM before removing local evidence. A marked local owner interrupted after manifest acceptance can
  replay the batch before polling for publication. Skip the audio PUT and
  manifest on this retry. A pending result retains the recording.
- For joint acceptance, confirm the characteristic allocation and install
  compatible firmware and SDK builds. Check that the test API and worker
  support marked transfers. Verify BLE and ordinary local transfers on old and
  new devices, then interrupt marked local transfers before OPEN, during Range
  and after publication.
  Verify both the App timeline and device retention with either receipt missing,
  then verify cleanup only after paired validation and CONFIRM.

## Receive, shutdown and completion

After PREPARE, storage notifications can reach the JS host before the control
monitor delivers PREPARED. Early frames share a 32-frame queue. Only after the
manifest is verified may the marked transfer buffer up to 1024 marker frames
during durable writes. The ordinary transfer limit stays at 32. The host waits for
authenticated PREPARED under the original deadline, then passes same-session
manifest chunks to Rust in arrival order. Rust verifies the recording identity,
chunk offsets and manifest hash before the host opens the hotspot. HTTP validates
status, exact object/ETag, Content-Range and content length. File bytes and prefix
checkpoints must be durably persisted/read back before FINISH. A verified complete
file skips another GET; cloud completion reconciliation skips duplicate staging.
Deletion requires the original signed receipt (both final receipts for a
marked recording) followed by device CONFIRM.

At warning level, `[LocalWiFi] Event order` records when the host buffers an
early manifest or rejects an unexpected event. The fields identify the action,
expected and received event types, and source characteristic. They omit frame
contents and connection identifiers.

Cancellation closes the phone lease and joins active IO before another owner can
start. Once both BLE monitors are installed, the control monitor stays active
through authenticated CLOSE and OFF even when the transfer signal is cancelled.
The control monitor still checks connection ownership. Both CLOSE write and OFF
wait are bounded. Failed shutdown reports
`cleanup_incomplete` and retains the uncertain-owner fence and durable evidence;
it cannot be relabelled success. The App stops the remaining local batch after a
failure. Current managed scheduling closes the AP per recording before cloud
publication and the next authorization. There is no cross-recording AP reuse
or autonomous background join.

## Long recordings

The following rotation procedure describes the current BLE-controlled path.
The [negotiated handover](../../protocol/local-wifi-handover-v1.md) changes the
deadline only after confirmed HTTPS takeover.

A host can opt in to planned rotation by passing
`onControlRenewalRequired(offset)` to `createNativeLocalWifiPort`. The device
control key expires 300 seconds from nonce issuance. The SDK retains its
270-second local ceiling, starting before the control grant request. It reserves
one 30-second CLOSE/OFF interval, normally reaching the next checkpoint boundary
at about 240 seconds. An earlier READY deadline takes precedence, reserving at
most half a short READY lifetime. Bluetooth file transfer has no Wi-Fi key timer.

Only a new, non-final checkpoint that completed flush, digest verification,
save, exact readback and Rust Saved can trigger a rotation. A slow read may be
interrupted at this boundary. The host drains the reader and lease, waits for
authenticated OFF, retires the key and removes both subscriptions before
delivering the offset. The incomplete attempt ends with cancellation. Never
treat a cancellation alone as authorization to restart. The final chunk still
requires EOF and FINISH. No partial segment publishes data or confirms deletion.

The caller must await successful teardown, recheck foreground, binding and
ownership, and prepare the same capture with `allowCreate: false`. Each new
attempt uses a fresh transport ID, nonce and control grant. Renewing can require
network selection again. Only validated recovery ancestry permits a successor
upload session. Retain publication markers through any receipt-only recovery.
Reject repeated or regressing offsets. A failed cleanup or user Stop forbids
a new round. Callers without this option retain the existing deadline behavior.

## Authorized successor recovery

After a verified `AcceptRecovery`, the existing managed journal retains the exact
previous upload session/owner as a recovery parent. Rust accepts a checkpoint
migration only for that durable ancestry and matching account/project/binding/
recording scope. Merely increasing the owner revision is insufficient.

Fresh successor PREPARED/manifest evidence must match recording UUID/generation,
ciphertext size/hash and the retained prefix/offset. The host verifies actual file
bytes, then persists and reads back the migrated checkpoint before Range or
FINISH. Only session/owner and the new session-bound manifest hash change. Ordinary
resume remains strict. Complete files skip GET; partial files resume at the
verified offset, including after App restart.

Recovery history is bounded to 64 unique ascending parents and fails closed when
that limit is exceeded. The extended journal cannot be downgraded into an older
SDK while unfinished recovery evidence is retained; preserve it until normal
completion instead of deleting or silently rewriting it.

## Returning to BLE

In the generated React Native host, `backend.blePrefixResume` retains a
verified BLE journal during a partial Wi-Fi download. A later BLE successor
can use the original window after verifying both recovery parents and both
prefixes. Ordinary BLE recovery still requires a strictly lower revision and
offset to reconcile a lost ACK. A canonical empty checkpoint can authorize
one START at zero on that path.

For a paired BES test build, set `backend.relayLease` and
`backend.wifiPrefixResume` explicitly. The managed Dashboard session must
also enable renewable leases. This path rehashes the exact partial file
through the last durable Wi-Fi byte, delivers the signed replacement and
proposes that position even without prior BLE audio. Allow up to 90 seconds
for each opening reply after the GATT write. Follow the
[BES qualification rules](../../FIRMWARE_PROTOCOL.md#local-wi-fi-prefix-proposal-on-bes-qualification-only).
An ambiguous attempt stays pending. Keep ordinary START for an unqualified
device with no pending proposal or eligible BLE point.

The scoped Wi-Fi journal records the proposed point before transmission.
If the response to the second request is lost, retry the recorded offset
and revision on the same owner after checking both the Wi-Fi prefix and
the shorter offered prefix against local storage. Use a fresh transport.
An owner change requires fresh admission and a new proposal.
After acceptance the host saves and reads back the accepted prefix before
trimming any surplus. Progress can then show the actual accepted position.
The first clean BLE window writes its exact replacement into the Wi-Fi
journal before committing and rereading the BLE journal. Recovery recognizes
that exact match after a crash and retires Wi-Fi before the next ACK. An
unmatched newer BLE journal is a conflict. A lost first ACK uses normal
BLE recovery. Count only durable window advances toward lease renewal.
Completion still requires full ciphertext and manifest checks, all required
marker documents and receipts, and device confirmation.

## Standalone native packaging

`/runtime` remains safe to import without a full native workflow engine.
`createNativeLocalWifiPort` bridges only network IO. A consumer that already owns
BLE must opt into `/native-io` rather than autolink another SDK workflow.

For Expo, Android uses `sourceDir: 'native-io/android'` relative to the installed
package. Expo does not honor a dependency-level root override. Bota One disables
SDK iOS autolinking and its config plugin inserts only the standalone pod. Old
packages without `/native-io` retain BLE behavior. New native binaries are required;
an OTA update alone cannot supply hotspot/TLS support.

Standalone source copies are generated from canonical Apple/Android sources:

```sh
node frameworks/react-native/scripts/prepare-local-wifi-native.mjs
node frameworks/react-native/scripts/prepare-local-wifi-native.mjs --check
```

Never edit those copies directly. The native module owns no BLE connection,
upload queue, Rust engine or protocol policy.

The JavaScript-only runtime fixture also converts the local WiFi Codegen
declaration to a structural interface. Its package checks reject React Native
imports and TurboModule inheritance, including in declaration files.

## Marker HTTPS qualification

The [separate marked trial](../../protocol/local-wifi-handover-v1.md#marker-https-trial)
keeps the existing `0004` BLE path and shares ordinary `0005 = 02` discovery.
Use the following end-to-end checklist for the candidate extension.

- [x] Exercise descriptor and index validation, document verification, exact
  Range handling and independent durable readback in the shared SDK core.
- [x] For a paired marked host, retry an interrupted index or page only after
  authenticated ACTIVE. Re-read the immutable index and saved documents.
  Reopen at the last verified document boundary independently of audio P.
  Reject a changed snapshot, expired deadline or a local storage error.
- [x] Exercise the dedicated control grant and marked preacceptance with database-backed
  HTTP tests. Reject a changed envelope, descriptor or document. Verify that audio READY
  waits for the marker documents and publication produces both receipts.
- [ ] Confirm the on-wire values and matched vectors with the firmware team.
- [ ] Qualify firmware PREPARE, the three serialized resources, disconnect,
  STOP, receipt verification and device cleanup.
- [x] Exercise automatic discovery with the generated JS core and simulated ports.
  Use the same scoped file reader for audio and marker documents. Reopen the queue
  after a lost marker response with the ordinary handover option disabled.
- [ ] Qualify the real native readers, BLE discovery and App recovery on both platforms.
- [ ] With no SIM, disable BLE before the index, interrupt a page and audio,
  publish on router B, then confirm once on trusted reconnect on both platforms.

## Paired transfer extensions

The managed React Native backend accepts an ordered tail in `target.batch`. The App
reserves eligible captures and leaves unknown or retained items for recovery.
After `0005 = 02`, 0008 discovery limits admission. Each recording has a distinct material context,
persisted acceptance and EOF. The scheduler owns the network until the final release.
The protocol and supported radio transitions are in the
[paired firmware contract](../../protocol/local-wifi-transfer-extensions.md).
The phone remains responsible for upload after switching networks.
For [a missing EOF](../../protocol/local-wifi-transfer-extensions.md#expired-marked-grant-before-eof),
check FINISH history, prove OFF and obtain a signed replacement for the same capture.
Use a verified checkpoint or read the whole recording from zero. Confirm publication
in the cloud before reporting success. Require both receipts for marked cleanup.
Test recovery and confirmation with paired firmware before rollout.

## HTTPS handover integration checklist

Revision 0.6 keeps the 0.5 grant and control formats. The pilot covers a single
ordinary managed recording on Dashboard. The Demo automatically requests the
qualified path with a matching SDK, native commit and file range upload.
The service and peer still require independent admission. The
checked items describe local source and component coverage. Board, deployment
and release evidence is still required for the unchecked items.

- [x] Define paired grants, admission, clock trust, offline access and later delivery.
  Use `python3 tools/local-wifi/check-handover-times.py` to check the clocks.
  Passing the firmware kit's `handover-v1.synthetic.json` also checks all five
  operation headers and remaining times.
- [x] Implement issuer and proxy requests with current user, assignment, nonce,
  recording, owner and policy checks. Require revision 2 on 0005 for new grants.
- [x] Add server preacceptance and scoped status, material retention, admission
  quota, explicit abandonment and fenced cloud writers. Exercise lease expiry,
  loss of staging, stale writers and partial reauthorization under database locks.
- [x] Add SDK capability negotiation and the five pinned HTTPS operations. Persist
  takeover intent before dispatch. Keep the lease through a lost reply or BLE
  disconnect after dispatch. Require a matching ACTIVE before GET. After commit
  replace the admission timers, cancel and join GET before STOP and query
  historical OFF on trusted BLE. Keep profile 2 and marked transfers separate.
- [x] Clip admission by the remaining cloud lease immediately before dispatch.
  After commit, allow at most two recovery attempts for an interrupted GET.
  Close the reader, replace a lost OS lease if needed and require pinned STATUS
  for the same ACTIVE grant before reopening. Recreate the receiver from
  PREPARED and manifest frames held in memory, then verify the journal and
  local prefix. A complete verified file can go straight to FINISH. A reply
  with 30 seconds or less left reserves the remaining budget for STOP.
- [x] Verify historical FINISHED evidence against the original delivery and
  the full local file on trusted reconnect before resuming publication.
  Keep an unknown or mismatched outcome pending.
- [x] Connect durable registration, EOF, file ranges, server reconciliation and
  the scoped app queue. Simulate an interrupted registration, lost response,
  account change, day-seven dormancy and day-eight wake without a BLE connection.
  Keep publication separate from device receipt, CONFIRM and terminal readback.
- [ ] Qualify migration 215 and all API, publication and expiry workers together.
  Exercise real staging, key custody, duplicate submissions, receipt issuance
  and one published recording after an expired writer and a cleanup race.
- [ ] On each mobile OS record the exact app, SDK, server and BES build. On router
  A authorize with no SIM, join the device AP, observe ACTIVE, turn Bluetooth off,
  and cross 240, 270, 300 seconds and the original cloud deadline. Test disconnect
  before commit, a lost reply, idle timeout, UTC changes, reboot, Range and a
  blocking GET. On router B publish once, restore trusted BLE, recover OFF and
  verify receipt, CONFIRM and terminal storage state before source deletion.
- [ ] Exercise reinstall without a local index and permanent device loss. Qualify
  reminder dismissal, explicit removal, controlled receipt reissue after day 30
  and firmware handling of an already installed original receipt. Retain an
  unconfirmed result while proof is unavailable.
- [ ] Pin the qualified SDK in consuming apps, complete release and security
  review of the offline revocation window and approve each rollout cohort.

### Pilot configuration and recovery

Enable `backend.relayLease` and `backend.localWifiHandover` together on a scoped
JS runtime. The OS ports must support file-range POST, durable prefix inspection,
the pinned HTTPS POST bridge and deadline replacement. Also require the server
capability `offline_delivery_v1` and `0005 = 02` on this connection.
Keep `preacceptLocalWifiManifest` alone for registration tests. It grants no
permission to disconnect. Require the timing and durability checks for revision 2.

The managed backend exposes `resumeLocalWifiDeliveries` when the scoped host
supports it. Supply the device ID, binding generation, signal, wake reason and
a capture filter. Pass `wake: false` for periodic work. Use `wake: true` on a
relevant event such as restored connectivity or explicit resume. A paused
capture requires a user action. Recovery takes the same capture lock, checks
the current account after asynchronous operations and creates no recording.
If the process died during registration, compare the authenticated original
session and delivery against the indexed offer. A registration proves neither
EOF nor completion. Keep missing or conflicting evidence unresolved.

## Verification and delivery boundary

Run Rust `local_wifi`, `local_wifi_transfer` and managed-upload regressions;
regenerate the JS core on the prescribed Linux/Rust/Binaryen toolchain; run RN
host/package tests, strict types, Codegen and package checks. Native host checks
are available through `python3 tools/local-wifi/check-transports.py --bridge`;
they need the documented cached Android/Swift toolchains and local loopback.
Exact results and candidate build evidence belong in the implementation PR.

Source and private Android candidate validation do not establish public SDK/App
adoption, a complete iOS build, backend rollout or real-device acceptance. The
JieLi reference keeps its source/board gates off; the external team supplies the
BES port and identifiable firmware for joint testing.
