# Device identity, provisioning, reset, and Find

Read this before you change pairing, binding, tokens, grants, deprovision,
factory reset, Find, link security, or Local Mode. When a rule here and the
[firmware protocol](../../FIRMWARE_PROTOCOL.md) seem to differ, stop and check
the code.

## Always

- Never infer identity from an advertised BLE name alone.
- Do not treat deprovision or unbind as factory reset.
- Never commit credentials, tokens, private keys, certificate bodies, or signing
  material.
- Never commit production endpoint secrets.
- Recording content stays encrypted according to the selected product security
  mode. The App SDK does not receive backend decryption private keys.
- App SDK code does not use Bota secret API keys. Hosts own authorization and
  scope.
- Keep normal bind/confirm and recording, reset, and upload authorization
  independent of Find.

## Names and reconnect

The advertised name is the canonical model, one space, and the final four
characters of the manufacturing serial. Rust reconnect discovery also matches
model-only names and retired custom names, but full GATT serial verification
still decides identity. See [BLE naming](../parity/ble-advertising-name.md).

## Link security

The secure React Native runtime and the native Swift and Kotlin facades verify
the current connection after public serial verification, before publishing a
device or reading firmware. Repeat the protected read after reconnect and OTA
recovery. Flutter delegates to those native facades. See [BLE link
security](../parity/ble-link-security.md) for firmware prerequisites and
hardware acceptance.

OTA recovery verifies each replacement connection once, before reading the
firmware version. Repeated version polls on that connection reuse that proof.
An explicit security failure at this boundary uses the existing BLE failure
event with host platform code `-5306`. Rust terminates the update with
`ProtocolRejected` to avoid repeated pairing prompts. Genuine transport loss
keeps the normal reboot recovery path. This code stays inside the host ABI
and never appears in a device RESULT.

## Provisioning

- Provisioning reads the connection-bound nonce and device public key before it
  asks the host to resolve an opaque material ID. The core validates the
  compatibility selector and the encrypted envelope, subscribes for results,
  writes only envelope fragments, and clears volatile buffers on termination.
  Backend requests and durable credential storage remain host responsibilities.
- Provisioning material stays nonce-bound and one-shot. Never split it into a
  read-then-provision sequence.
- Deprovision is remove-only and still authenticated. It must never send opcode
  `0x05` without first writing the application grant, and it must never call
  factory reset.
- First bind and rebind omit `API_ENDPOINT`. See
  [React Native provisioning](react-native.md#provisioning-and-settings).

## Device token envelope

- The token delivery cutover removed plaintext issuers/installers and firmware
  opt-outs for every device. Only `credential_envelope` is delivered; decrypted
  `device_token` storage/HTTPS auth is unchanged. Retired UUID/ABI slots reject
  old callers.
- The envelope is an opaque HPKE value added to the provisioning material, with
  a dedicated credential characteristic. Apps keep the same bind, provision, and
  confirm flow. See [contract and evidence](../parity/device-token-envelope.md).
- Encrypted refresh recovery retains one ciphertext successor for 15 minutes on
  the exact same-device refresh route; the predecessor never regains ordinary
  access. Migration 125 precedes backend rollout; firmware HTTP retry/durable
  replacement and local encrypted storage remain separate.
- Bota's private Device Token Envelope design holds the full contract, including
  refresh recovery.

## Online factory proof

- The
  [Online factory proof](../../FIRMWARE_PROTOCOL.md#online-factory-proof-and-certificate-storage-unreleased)
  uses the existing generated React Native control queue. Rust owns challenge
  framing, P1363 validation and receipt matching. The host owns connection
  identity and BLE transport. The backend verifies the factory signature and
  controls replacement of the separate connection certificate.

## Factory reset

Choose the mode from the verified binding. An outage cannot change who may
authorize a reset. See the [Rust host contract](../parity/factory-reset-modes.md)
for recovery and the evidence required to report erasure.

- For enrolled Online devices, only the device can accept the signed action
  and send the authenticated completion. A phone may transport the device's
  TLS stream. The SDK never converts a lifecycle refusal into a legacy grant.
- The experimental Local profile requires proof of ownership, an atomic
  operation record and a signed result for the original binding. A revoked
  owner can leave data on the device. Never derive erasure from revocation.
- Keep lost or unverified results unresolved. Never recover by resubmitting.

### Legacy Online grant and receipt

- Only a 179-byte dedicated envelope with the exact requested generation may
  start reset. Reject 171-byte deprovision grants, without fallback.
- Core writes `0x06` followed by the u32BE generation. Receipt recovery sends no
  new grant and no new reset. See
  [the contract](../parity/factory-reset-authorization.md).
- Authenticated factory reset is a durable close-loop. The core subscribes
  before grant/opcode writes, accepts only an exact three-byte success, asks the
  host to persist the command-bound result, then sends receipt opcode `0x0A`. It
  asks the host to delete that journal only after the receipt write succeeds.
  Resume mode waits for firmware's exact replay and can send only the receipt;
  it cannot resolve a grant or resend destructive opcode `0x06`.
- Persist the reset command ID and binding generation with the exact device
  result. Resume only the receipt workflow, and reject a stale generation before
  Rust starts.
- After application reinstallation removes the native journal, resume can still
  wait for the device's exact successful replay, persist it through the
  application hook, and send only receipt opcode `0x0A`.
- Factory reset is complete only after the authenticated physical-device receipt
  closes the backend command.

## Remote commands

Remote actions preserve one backend command identity across every transport. The
SDK relays opaque exact-action authority and device receipt/result evidence; it
does not create a second transport-local command identity. The target
remote-control contract uses one durable, exact `command_id` across App/BLE and
direct delivery. The released recording-scope Grant plus start/stop opcodes is
compatibility behavior, not proof of command-bound device receipt or completion;
see the private Remote Device Control design.

A manual start or stop needs one owner from the nonce read to the opcode,
including the host's grant request. React Native queues this per connection;
Swift and Kotlin hold the operation lease when the host passes a grant function.
Other operations fail as busy meanwhile. A late answer is never written: the
wait ends after 15 seconds, on cancellation and when the connection is replaced,
even if the host ignores cancellation. Calls with a ready grant are compatibility
behavior and do not protect the nonce. Flutter has only those.

## Nearby Find

- Rust owns Find control/grant/status encoding, bounded inputs and exact receipt
  interpretation. The generated-JS transport uses its existing exclusive GATT
  owner; the compatibility manager sequences fresh nonce acquisition through
  completion. The App supplies scoped HTTP authorization and renders observed
  state. Eligible completed-file transfers, legacy and v2, accept Find and
  recording controls; other workflows can still reject them as busy. See
  [the admission review](../parity/v2-workflow-admission.md#public-controls-during-a-completed-file-transfer).
  There is no authority bypass and no automatic fallback. Native-only adapters
  remain unavailable.
- App callbacks own account and binding scope. The compatibility manager also
  fences reconnects. Boards without a qualified actuator stay unavailable.
- Revision-2 Find uses a dedicated challenge/slot, original monotonic expiry,
  signed current binding confirmation plus device ACK, and versioned battery
  reasons. Legacy bytes/result codes are not silently reinterpreted. Migration
  116 precedes backend writers; the actual SDK runtime must be regenerated from
  Rust on the required Linux toolchain before consuming it. Both apps use Find
  only from a qualified published release.
- Release and physical Find are separate gates. See
  [the review](../parity/ble-find-device.md); the shared completion checklist is
  `bota/docs/reviews/find-device-command.md` in the backend repository.

## Local Mode

- The optional Rust
  [Local Mode adapter](../../core/device-sdk-core/src/protocol/local_mode/mod.rs)
  binds one installation offline, recovers uncertain confirmation and reads an
  authenticated recording catalog. A native host supplies the exclusive GATT
  link, OS randomness, prompts and atomic secure storage. See the
  [host contract](../parity/local-mode.md). The `local-mode` feature defaults
  off. Shipping facades have no Local entry point. Online provisioning and
  upload authorization remain independent.
- See [offline binding](../parity/local-mode.md) for trust, recovery, and the
  factory identity check.
