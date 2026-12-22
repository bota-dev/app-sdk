# Protected local Wi-Fi batch association reuse (candidate)

Task: [app-sdk#231](https://github.com/bota-dev/app-sdk/issues/231).

The device AP and phone association are not the authority to read a recording.
Current SDK code closes the device AP and native association after each verified
`LOCAL_EOF`, before staging, publication and the next authorization. The current
protected control grant and AEAD counters are scoped to one transport session;
changing a PREPARE body in the same session is a replay conflict. This candidate
must not make either authority batch-wide.

## Intended behavior

1. Keep existing authenticated admission, upload authorization, secure control
   grant installation, key proof, PREPARE, manifest/marker verification, OPEN,
   pinned HTTPS and durable checkpoint, FINISH and EOF for the first file.
2. Retain the association only when a subsequent eligible recording exists,
   the firmware has explicitly negotiated protected cross-recording AP reuse,
   the previous reader is drained, EOF is verified, and the cloud route is
   available independently of the AP. One file continues to use the normal
   close-before-staging path.
3. Perform normal staging/publication and signed receipt/CONFIRM per recording.
   Before the next local reader, obtain and install the next recording's own
   authorization and a fresh nonce-bound control grant with a new transport
   session ID. Verify the new key proof and PREPARED, then use its authenticated
   LINK_OPEN/READY (open-or-reuse, not necessarily physical radio startup).
   READY must refer to the current recording/session and carry a fresh download
   token. The old token must no longer authorize reads. Confirm the same AP/TLS
   identity before reusing the native association; otherwise release it and use
   the existing join path. Do not carry forward token or receiver state.
4. The original association deadline is a hard upper bound for reuse. A new
   file's grant cannot extend that deadline. End, Stop, network/identity change,
   an unsupported or uncertain rollover, or expiry drains the lease. Firmware
   independently retires stale HTTP work and the AP on loss/expiry. If the phone
   cannot reach the API while associated, close and restore its normal network
   before continuing the existing per-file flow; never force cellular or create
   an offline authorization exception.

## Firmware interoperability gate

Before enabling the behavior, obtain a trace from the production-target
firmware of two *distinct* encrypted-V2 recordings. On the same BLE connection:

- after the first FINISH/EOF, keep the physical AP active, while retiring the
  previous HTTP reader; confirm that no stale token can read after authority
  moves to the next file;
- install the second existing upload authorization and new signed local-control
  grant with a different session ID; confirm the exact authenticated LINK_QUERY
  state *before* PREPARE. The current SDK requires OFF at this key-proof step and
  READY carries recording-scoped material, so an implementation that returns
  READY before admission is not compatible with today's protected flow;
- issue the second PREPARE, obtain its own manifest, then LINK_OPEN and confirm
  reused physical AP (same association identity) and new token. No reused nonce,
  control key, manifest, owner revision or receipt. A stale CLOSE cannot stop the
  new owner; close with the final current session and wait for OFF;
- confirm a bounded idle exit between files if the phone disappears, and identify
  the exact advertised capability that distinguishes such firmware from existing
  profile-2 devices. The existing strict capability bytes are not to be silently
  reinterpreted, since older hosts reject unknown bits. If capability is absent,
  stay on the existing single-file flow until a compatible extension is agreed.

No new wire value is assigned in this candidate. The verified firmware response
and backward-compatible capability are prerequisites to integrating the shared
association into the live SDK. A phone's iOS joinOnce association may be revoked
by the OS on sleep/background; the batch must not promise continuous operation
across that event. Android foreground service expiration and no-SIM cases must
also be tested independently.

## Acceptance

| Case | Expected result |
|---|---|
| Two or more eligible recordings, supported firmware, cloud route available | One physical AP lifecycle and association, each recording its own auth, verified bytes and final receipt; one final CLOSE/OFF |
| Single file / old firmware / no independent Internet route | Original per-recording behavior; no implied support |
| Changed device, account/binding, generation, AP/TLS identity, invalid grant or stale token | Refuse reuse; drain before another association |
| Stop, background/OS loss, timeout, uncertain handoff or cleanup | Preserve durable bytes/recording identity; no second owner or premature deletion; report uncertain cleanup |
| Cloud publication retry or partial BLE-to-SoftAP checkpoint | Existing signed session/receipt reconciliation; no duplicate recordings or repeated progress credit |

Current candidate work: a batch-scoped association owner and policy tests only.
The existing upload/native host lifetime has not been connected to the candidate
controller. Do not claim the product behavior is fixed or release this as a
completed feature until it is wired and the exact device traces pass.
