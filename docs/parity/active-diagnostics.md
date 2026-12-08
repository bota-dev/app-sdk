# User-initiated device diagnostics

The device detail screen in Demo and Bota One calls the React Native runtime's
`openActiveDiagnostics(connectedDevice, access, signal)`. A capture freezes
device readings before a user can start individual checks. The phone builds
the report and shares it through the system share sheet on user request.
Firmware determines Note and Pin capabilities, sampling, limits and judgments.

## Candidate GATT contract

DES-005 proposes independent request and response characteristics. The SDK
accepts an explicit `{service, request, response}` UUID profile and requires
Write With Response and Indicate. The Apps use the candidate service and pair
listed in [the firmware protocol](../../FIRMWARE_PROTOCOL.md#user-initiated-diagnostics-des-005-candidate).
Builds can override the whole profile with
`EXPO_PUBLIC_ACTIVE_DIAGNOSTICS_SERVICE_UUID`,
`EXPO_PUBLIC_ACTIVE_DIAGNOSTICS_REQUEST_UUID` and
`EXPO_PUBLIC_ACTIVE_DIAGNOSTICS_RESPONSE_UUID`. Existing firmware can expose
the original diagnostics service without this pair.

Every frame begins with version (u8), opcode (u8), transaction (u32 LE),
offset (u16 LE), total (u16 LE) and CRC-32/ISO-HDLC (u32 LE). The total covers
2–4096 UTF-8 JSON bytes. Each fragment fits the smaller of ATT MTU minus three
and 512, including the 14-byte header. An indication carries the request opcode
OR 0x80. Frames from other transactions do not advance the current response.
Exact duplicates are idempotent. Replies use `{"ok":true,"data":{}}` or
`{"ok":false,"error":"busy"}`. A reply timeout permits two retries of the
same transaction with identical bytes. A successful ATT write alone does not
complete an operation.

| Opcode | Request | Expected reply |
| --- | --- | --- |
| 0x01 HELLO | Empty object after subscription | Version 1, or a versions array containing 1, 32 lowercase hex challenge digits, and `auth_methods` |
| 0x02 OPEN | Selected `method`, opaque `proof`, requested `scopes` | Granted scopes and optional positive `ttl_ms` and `idle_ms` |
| 0x03 CAPS | Empty object | Supported `groups` and `checks`, optional `max_checks` and `poll_ms` |
| 0x10 CAPTURE | New 32-hex `capture_id`, groups | Same ID, 16-hex `boot_id`, monotonic `at_ms`, page count, partial flag |
| 0x11 READ_PAGE | Capture ID and zero-based page | Same capture ID, page, page count, status-tagged group items |
| 0x12 RELEASE | Capture ID | Success after releasing capture resources |
| 0x20 START_TEST | New 32-hex `run_id`, selected checks | Same run ID after acceptance |
| 0x21 GET_TEST | Run ID, page, revision on subsequent pages | Run ID, page count, revision, state, results and optional current prompt |
| 0x22 CONFIRM | Run ID, current prompt ID, pass/fail/skip decision | Result of that confirmation |
| 0x23 CANCEL | Run ID | Receipt, followed by GET_TEST until terminal |
| 0x30 CLOSE | Empty object | End of authorization and resource cleanup |

A protected link is checked before HELLO. OPEN asks for `snapshot.read`,
`history.read`, `test.read` and `test.run`. Firmware validates the target,
authenticated identity, current binding generation, challenge, expiry and
operation rights. Apps can consume a locally issued or managed proof from the
platform authority or accept a signed response for the displayed challenge.
Proofs stay transient. The production issuer, proof format and final assigned
UUIDs/opcodes require agreement with firmware and identity owners.

Unsupported and unauthorized groups appear as missing with reasons. A denied
OPEN never triggers fallback reads of protected fields. With older firmware,
available existing device status and cached identity are marked with their
source and reading time. Reading, testing and export issue no fault ACK.
Report completeness describes requested data coverage, separately from the
self-test outcome. A disconnected run retains completed results and marks
remaining checks interrupted. Reconnecting requires a new HELLO.

## End-to-end delivery

- [x] Rust codec and React Native BLE transport handle capture, paging, optional tests and teardown.
- [x] Demo and Bota One expose device diagnostics, operator confirmation, report preview and local JSON sharing.
- [ ] Publish the reviewed SDK through the standard release workflow and advance both Apps' package locks.
- [ ] Confirm the assigned GATT profile, opcode map and production authorization issuer/format.
- [ ] Qualify Note and Pin on Android and iOS with protected GATT, offline proof, manual checks, disconnection and file sharing.
