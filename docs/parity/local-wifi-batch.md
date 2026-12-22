# Protected local Wi-Fi batch association reuse

Task: [app-sdk#231](https://github.com/bota-dev/app-sdk/issues/231).

This is a React Native host/native-I/O change. It does not introduce a new
firmware opcode, authorization type, or shared recording grant. The App may
request reuse for an explicit foreground selection of eligible V2 recordings.
Old native binaries do not offer the optional batch API and retain the
per-file behavior.

## Sequence

1. Verify device/account/physical BLE scope. Obtain a per-recording upload
   grant, then a fresh AUTH_NONCE and kind-7 protected local-control grant.
2. With the fresh session key/counter, LINK_QUERY must authenticate and return
   result=0, state=0, request=0x11. Send PREPARE and validate the recording's own
   manifest/markers, then LINK_OPEN. OPEN may report state=1 before READY=2.
3. Validate READY, use its recording-scoped download token with pinned HTTPS,
   persist the verified ciphertext checkpoint, drain the HTTP reader, and
   exchange FINISH/EOF. If the App can reach the same cloud binding and there
   is an eligible successor, retain the native association; otherwise close
   before cloud staging as before.
4. Stage/submit/finalize the recording and deliver its signed receipt. Wait
   for matching COMPLETE status before parking. No second PREPARE can occur
   before this confirmation; firmware has one pending-evidence slot.
5. For the next distinct recording, repeat steps 1–4 with independent keys,
   upload/session material and monotonically new transport session ID. The
   firmware's authenticated OPEN/READY reuses the AP and replaces the token.
   Only identical SSID/password/IP/port/SPKI and a different token can reuse
   the drained native association. Reopen the reader with the fresh token,
   not the previous reader; the original association deadline cannot extend.
6. The final recording uses ordinary CLOSE/OFF before cloud publication.
   Cancellation, failure and missing Internet revert to existing per-file
   cleanup. If the selection stops between files without an active control
   owner, release the native association and disconnect the exact captured
   BLE generation so firmware stops its AP. Never target a newer link.

The firmware team confirmed the protected rollover on 2026-12-22:
kind-7 reinstallation consumes a fresh nonce and resets keys/counters;
LINK_QUERY returns idle; PREPARE re-admits a recording and resets manifest
progress; OPEN reuses the active AP and refreshes the token, invalidating the
old one. BLE disconnect stops the AP. Firmware's control lease expiry clears
admission but does not itself stop the AP, so the SDK bounds retention,
cleans before expiry while a control owner is active and retires a parked
association on batch exit. Keep the App in the foreground for batch reuse.

## Verification and rollout

The React Native runtime, native transport and Demo selection must all include
the change. The native reader entry point requires a new Android/iOS binary;
an OTA JS bundle cannot add it. New SDK with older native binary keeps the
old path. The Demo can use the optional runtime entry after the matching SDK
is adopted. No package version or production release is implied.

Test two distinct recordings: one join, independent nonce/grant/session/
manifest/token, receipt/CONFIRM before the second PREPARE, exactly one final
CLOSE/OFF and two final cloud recordings. Also test loss of Internet while
associated, no SIM, Stop, BLE disconnect, expired lease, current owner change,
wrong/replayed token, and a single recording. Android and iOS real-device
acceptance is required before beta rollout.
