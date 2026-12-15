# Local Mode v1 RC1 interoperability vectors

Use [the RC1 assignments](../../local-mode-v1-interop.md), [signed inputs](signed-fixture.json)
and [wire vectors](vectors.json) from the same commit. All keys, nonces and
credentials here are public test material. Keep the test CA and deterministic
inputs out of application and board builds.

## Replay

1. Pin `rootDer` in the test harness and set the test serial, SKU and Unix
   time from the vectors. Start with the `clean` discovery value. Read all
   byte strings as hex. `c2d` is a client write and `d2c` a device indication.
   Each `frames` entry contains a complete `wire` message and the ordered
   `fragments` to exchange at ATT MTU 23, including each fragment header.
2. Follow `bind.flow`. Validate the profile 2 leaf and signature before
   prompting. The four high bits of `bind.t` yield long, short, short, long.
   The first poll returns WAIT. After 500 ms poll again, open the offer,
   durably store the pending credential and confirm. Read back `occupied`.
3. Continue on the same link with `firstAuth.flow`. Authenticate the device
   proof and send the client proof. Verify the protected AUTH_FINISH and
   GET_STATE replies before promoting the pending record.
4. Reopen the installation store on a fresh link. Follow `reconnect.flow`
   with new nonces, transcript hash `r`, traffic keys and counters. Verify the
   read-only marked v2 LIST including the digest in END. Expect one entry with
   UUID `09` repeated 16 times. No media or deletion operations follow.
5. For each `failures` case, start the relevant flow again. Replace the named
   indication with `frame`, perform only the listed `after` cleanup if present
   and stop. Names beginning with `next` refer to reconnect. A gap delivers
   only the offending fragment. Wrong presses and rejected authentication
   report status 13 and 15 hex respectively. Malformed input and replay must
   fail integrity checks. All cases preserve the previous credential state.

## Reproduce offline

Run from the repository root with Node 22+ and cached Rust dependencies.

```sh
node protocol/vectors/local-mode-v1/generate.mjs | cmp - protocol/vectors/local-mode-v1/vectors.json
node --test scripts/local-mode-vectors.test.mjs
cargo test --offline --locked -p bota-device-sdk-ffi --features local-mode --test local_vectors
```

The Node generator verifies the pinned synthetic CA, leaf and P-256 device
signature, then computes the transcript, ECDH secret, offer, confirmation,
both sets of proofs, encrypted frames and fragments. The signed inputs were
created once with the profile 2 test issuer used by
[`tools/test-factory-cert.mjs`](../../../tools/test-factory-cert.mjs) and the
synthetic peripheral's device key. The fixture pins the randomized signatures
so regeneration needs no issuer or signing key.

The [Rust replay](../../../bindings/device-sdk-ffi/tests/local_vectors.rs) runs
the real Local transport with a scripted GATT peer and in-memory secure slot.
It checks every client fragment, the four-press prompt, wait, authenticated
state, complete catalog and rejection points. Production certificate provisioning,
physical buttons and BLE behavior still need separate Note and Pin qualification.

## Optional receipt profile

Use [retirement.json](retirement.json) with the same test factory leaf and
binding. Each case starts from an independent snapshot after binding. Replay
the authenticated state read and refresh before submit. The marker-only
case must stop before any submission. For revoke and reset, run both direct
completion and a lost reply. On restart send only the fresh read-only query
for that pending operation. Verify that altered, stale and cross-owner replies
leave it pending. A valid terminal receipt replaces the old secret with its
digest. Only reset permits a later fresh claim. These tests do not measure
physical erasure.

```sh
node --test scripts/local-retirement-vectors.test.mjs
cargo test --offline --locked -p bota-device-sdk-ffi --features local-mode --test local_vectors retirement
```
