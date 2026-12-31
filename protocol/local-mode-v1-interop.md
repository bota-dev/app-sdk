# Local Mode v1 · SDK and firmware assignments

**2026-12-15 RC1 · SDK maintainers · Note and Pin integration builds**

Use the [machine-readable assignments and initial examples](manifest/local-mode-v1-interop.json)
together with the [frame definition](manifest/local-mode-v1.json) at the same commit.
This is an interoperability candidate. It supplies no default product profile,
trust root or permission. Both teams must qualify the exact board build before
shipping. Numbers in the tables are hexadecimal. Lengths and offsets are decimal.
All multibyte integers are little-endian.

## GATT

Use AUTH service `B07A0005-0000-1000-8000-00805F9B34FB`. Replace only the
second group with the characteristic number. Discover by UUID after a firmware
change. Rebuild the GATT cache using the platform's Service Changed mechanism.

| AUTH suffix | Access | Use |
| --- | --- | --- |
| 0005 | Read | Existing protected link check. Require the current encrypted connection and a 16-byte key |
| 0006 / 0007 / 0008 | Online only | Factory challenge, signature and certificate staging receipt. Never alias Local here |
| 0009 | Read, device to SDK | One six-byte value, no control command or fragment header |
| 000A | Write with response, SDK to device. Indicate, device to SDK | Local requests, replies and events. CCCD `02 00`. Do not expose Notify on this characteristic |

Keep the existing one-byte pairing read on provisioning `0003/0001`.
Recheck BLE protection throughout the operation. Reject unsupported layouts.
Never retry Local on an Online UUID or start Online binding as fallback.

## Discovery and state readback

| Offset | Bytes | Field | Values |
| --- | --- | --- | --- |
| 0 | 1 | local_version | 01. Increment for an incompatible wire or interpretation change. Adding an optional bit leaves v1 intact |
| 1 | 1 | binding_type | 00 none, 01 Online, 02 Local |
| 2 | 1 | phase | 00 clean, 01 claiming, 02 occupied, 03 protected |
| 3 | 1 | reason | 00 none, 01 revoked, 02 erasing, 03 erase failed, 04 inconsistent or uncertain |
| 4 | 2 | local_flags | u16 LE. Supported Local features, independent of existing upload capabilities |

The legacy read mirrors phase for this profile. Only clean `01 00 00 00 03 00`
or its compatible capability superset permits a new claim. A pending claim
has no committed owner. Online occupies the device even while confirmation
is pending. Local reconnect requires `01 02 02 00 03 00` or a compatible
superset. Preserve the original durable owner evidence during recovery.
In protection report no effective binding, phase 03 and a nonzero reason,
for example `01 00 03 04 03 00`. The legacy error value 03 alone cannot
tell an old application why the operation failed.

| Local bit | Mask | Meaning |
| --- | --- | --- |
| 0 | 0001 | Local binding and authenticated reconnect |
| 1 | 0002 | Authenticated v2 batch catalog. LIST alone cannot authorize import or cleanup |
| 2 | 0004 | Marker snapshots, reserved |
| 3 | 0008 | Qualified Local OTA, reserved |
| 4 | 0010 | Verified retirement and reset receipt, reserved |

Bits 0 and 1 are required by the current adapter. Set only supported bits.
Clear unassigned bits when sending and ignore unknown bits when receiving.
Never infer permission from a bit. Read the authenticated state again before
a protected operation. Ignore Online masks 017F and 037F for Local admission.
Keep the existing Online field semantics. Deny Online context 65 and legacy
bypasses in firmware while Local owns the device.

## Control messages

Each 000A ATT value starts with `offset:u16 | total:u16 | bytes`, including
single-fragment messages. Offset and total refer to the reassembled message
without fragment headers. Start at offset zero. Require contiguous bytes,
a constant total and the same connection. For MTU 23 a full ATT value carries
16 message bytes. An ATT acknowledgement never establishes command success.

Before session setup use `opcode | body` and `opcode | status | result`
over protected BLE. A failure carries no result. The table excludes the
opcode and status from body lengths. Protected requests and responses use
the same opcode in the authenticated header. Events use their own opcode.

| Code | Name | Request body | Success result |
| --- | --- | --- | --- |
| 02 | FACTORY_CERT | Empty | count:u8 then repeated length:u16 and DER |
| 03 | BIND_BEGIN | 01 and commitment[32] | Device nonce[16] and ephemeral point[64] |
| 04 | BIND_REVEAL | Client nonce[16] and ephemeral point[64] | Device signature[64] |
| 05 | BIND_POLL | Empty | Offer[76]. Only `05 11` means wait |
| 06 | BIND_CONFIRM | Binding ID[16] and proof[32] | Empty after durable commit |
| 07 | BIND_CANCEL | Empty | Empty. Only the caller's uncommitted attempt |
| 11 | AUTH_BEGIN | Binding ID[16] and fresh nonce[16] | Device nonce[16] and proof[32] |
| 12 | AUTH_FINISH | Client proof[32] | First protected reply as defined below |
| 13 | GET_STATE | Protected empty body | Protected six-byte state after success byte |
| 30 | LIST | Protected v2 marked list request | Protected success byte only |
| 70 | CATALOG_EVENT | Device event | Protected v2 catalog entry or end, no separate status |

**AUTH_FINISH.** There is no separate AUTH_RESULT opcode. Inspect the full
reassembled frame. Only `12 <nonzero status>` (2 bytes) can terminate the
attempt as an error before session setup. Use `12 15` for authentication
failure. This response has BLE link protection only and cannot clear a
credential. Close the attempt. A success begins with `01 12`, has sequence
zero and contains 14 header bytes, 18 ciphertext bytes and a 16-byte tag.
The verified plaintext must be `00 02 | current_binding_id[16]`. Reject
zero-filled errors, plain success, wrong ID and invalid tags without a
second parsing attempt. Only the subsequent protected GET_STATE readback
can establish readiness. Its success frame is 37 bytes.

**FACTORY_CERT.** Leaf first, followed by required intermediates only. Use
the SDK trust anchor. Require 1–4 certificates, 1–4096 bytes per DER and
`1 + sum(2 + DER length) <= 8192`. The full success response including
`02 00` is at most 8194 bytes, or 512 full fragments and one
two-byte remainder at MTU 23. Firmware can stream from storage.
Checking a chain alone does not prove possession of the device key.

## Status bytes and reservations

| Code | Meaning | Code | Meaning |
| --- | --- | --- | --- |
| 00 | OK | 02 | STORAGE |
| 03 | FRAGMENT | 04 | ALREADY_PAIRED |
| 10 | BUSY | 11 | WAIT, bind poll only |
| 12 | TIMEOUT | 13 | MISMATCH |
| 14 | PROTECTED | 15 | AUTH |
| 16 | INVALID | 17 | UNSUPPORTED |
| 18 | STATE | 19 | NOT_FOUND |
| 1A | INTEGRITY | 1B | CHECKPOINT |
| 1C | NO_SPACE | 1D | POLICY |
| 1E | INTERNAL | 1F | UNKNOWN |

All other status bytes are unassigned. Treat unknown results as failure.
Keep opcode, status, phase and feature namespaces separate.
The 500 ms poll interval and 30 s button window apply only to the live claim.

The following reservations prevent overlap. **Do not enable a handler from
a reservation.** Import, update and retirement require their own approved
contracts. The host still supplies the operation IDs. Old draft operations
08, 60 and 61 have no handler in this profile. Use 0010 for the reserved
retirement capability here. A marker bit must never enable a reset.

| Codes | Reserved operations in order |
| --- | --- |
| 31–37 | OPEN, WINDOW_ACK, FINISH, MARKER_PAGE, LOCAL_DELETE, DELETE_STATUS, ABORT |
| 71 | WINDOW_END |
| 50–53 | OTA_START, OTA_COMMIT, OTA_CANCEL, OTA_STATUS |
| 54–55 | RETIREMENT_SUBMIT, RETIREMENT_QUERY. Revoke and full reset use distinct actions |

## Device admission and qualification

- Serialize both claim paths. Protect paired-without-owner, Local without
  a usable secret, zero binding ID and Online without a token. A valid older
  Online record without a type field may migrate. Retire an older copy only
  after verifying the same ownership, committed migration and readback.
- In protection allow coarse status, serial and public factory chain over
  protected BLE, plus authorized recovery. Block claims and media on every
  entry. The SDK's normal bind/reconnect stops at the state check. Use the separate
  `inspect_protection` operation for a stable reason (01–04) and serial. This
  checks the certificate chain only. It does not prove live key possession.
  A zero binding ID fails before saving, using or promoting the credential.
- Compare four releases as one attempt. Persist completed mismatch count
  and cooldown across connection changes and reboot. After three failures
  return BUSY to a new Local claim for 60 seconds. With no reliable elapsed
  time after reboot, restart the full interval if already cooling down.
  A partial attempt or cancellation neither increments nor clears the count.
  Clear on a correct sequence or completed cooldown.
- Verify the table with `node --test scripts/local-mode-*.test.mjs`.
  The [Apple checks](../docs/parity/local-apple.md) exercise a simulated
  connection. Follow the [RC1 replay instructions](vectors/local-mode-v1/README.md)
  for complete bind, reconnect, catalog and failure exchanges. All keys and
  certificates in the vectors are test fixtures. Physical acceptance is pending.
