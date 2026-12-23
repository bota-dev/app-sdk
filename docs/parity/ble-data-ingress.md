# React Native BLE DATA ingress

The JavaScript host owns one bounded copy of each notification until the ordered
transfer pump releases it. The private buffer entry lets the existing Rust
receiver consume DATA directly. The wire layout and checkpoint format stay unchanged. An optional BLE
window limit applies only to new sessions. Existing checkpoints retain their
original size subject to actual peer capacity and the current MTU.

| Requirement | Implementation and verification | Remaining check |
| --- | --- | --- |
| Consume DATA once | The shared codec recognizes the existing opcode. Only unconsumed frames return null. Host tests cover single dispatch, cleanup and terminal failure. | Check notification timing on a physical link. |
| Preserve control and durability | WINDOW_END uses a bounded verified window bridge. EOF keeps its metadata path. A blocked checkpoint prevents ACK in the host test. The fixture checks failed writes, mismatched proofs and checkpoint readback. | Interrupt and resume a real transfer at the ACK boundary. |
| Keep ACK and repair behavior | The synthetic receiver compares JSON and binary ACK frames and exercises missing sequences, duplicates, conflicts, invalid handles and short tails. | Compare both endpoint traces for the same firmware run. |

Run the React Native build and verification scripts and the workspace
`react-native:verify-js-core` check. The private test driver under
`frameworks/react-native/test/bench` is outside the package file list.
Source checks do not qualify a release, downstream adoption or a physical radio.

For a new session, `bleWindowLimit` can cap negotiation at 16, 32 or 64
packets. Without an explicit limit, retain the negotiated maximum. The peer
must advertise both the window and sufficient missing-sequence capacity.
On reconnect, verify the saved prefix and original parameters before
admission. Unsupported recovery preserves the checkpoint. See the
[managed backend](v2-managed-backend.md#progress-based-dashboard-relay)
for the separate lease and successor opt-ins.
