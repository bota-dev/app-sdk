# Project country synchronization review

The [mobile setup review](native-country-wifi.md) covers automatic delivery in the four mobile SDKs.

Authority: [country-config v1](../../protocol/country-config-v1.md).
The external firmware owner is the BES team. No firmware, deployment or registry
publication is performed by this SDK change.

| Requirement | Source implementation | Remaining acceptance |
| --- | --- | --- |
| Reuse transport | Manifest kind 8, fixed 264-byte codec, existing signed-blob planner and JsUploadContextExchange; no new service or ACK endpoint | Matching BES implementation and MTU >=67 |
| Default Project country | Backend signs US for absent/null legacy settings; new Projects require explicit country. No global/Project country switch or configured minimum. SDK wire/runtime unchanged. | Matching backend policy; existing kind-8 BES handler remains required |
| Preserve ownership and token | Country control never enters provisioning; BOTATOK1 and WiFi v3 remain unchanged | Coordinated backend/App bind/refresh and physical tests |
| Scoped delivery | Existing direct lease/GATT queue, fresh firmware-version read, exact kind/write-ID RESULT, captured connection and host scope checks | Installed candidate and reconnect/credential-change tests |
| Ordinary observations | Only success returns parsed configuration metadata; device failures retain protocolStatus; no signed-receipt claim | App reports must retain captured binding context |
| Retire old integration | Public B07A000C methods refuse before I/O; old UUIDs remain reserved | Existing-fleet state migration reviewed separately |
| Keep generation reproducible | Rust owns wire/validation; generated constants and Linux JS use existing generators | Exact-head CI, published consumers and physical qualification remain separate |

Local commands and exact results belong in the implementation PR. The historical
results below apply to the retired service only and do not validate kind 8.

## Historical B07A000C source and qualification

Status: source implementation; publication and external BES qualification remain separate.
Authority: [protocol](../../protocol/regulatory-country-v1.md) and
[design PR #144](https://github.com/bota-dev/internal-docs/pull/144).

| Requirement | Implementation and evidence | Status / remaining check |
| --- | --- | --- |
| Keep two-stage binding and token wire format | Provisioning still installs BOTATOK1 before App confirm; Rust, RN and Web reject plaintext before credential writes. | Source tests pass; qualify actual encrypted-capable consumers before rollout. |
| Readable signed country; no independent HPKE | B07A000C manifest, Rust bounded BOTAREG1/BOTARAK1 codecs, identical public-key vector in API/SDK/design. SDK only transports evidence; firmware/backend authenticate signatures. | Source contract aligned; BES verifier and driver implementation required. |
| Minimum-MTU delivery and lost notifications | Generated-JS host subscribes before writes, fragments at MTU23 and reads complete receipts after notification loss. | Actual generated-core transport tests; target BLE long-read qualification pending. |
| Owner isolation and cleanup | Captured connection/scope on each IO; matched nonce/config/revision/generation; clear pending codec state and join subscription removal. | Source cancellation and stale-receipt tests; hardware reconnect/power-loss checks pending. |
| Keep confirmed ownership on application failure | Backend confirms atomically; App saves binding before independent configuration delivery/ACK. SDK does not provision another token for retry. | Companion API/App integration tests; final published-package integration pending. |
| Preserve existing radio/transfer formats | QR parsing, Wi-Fi v3 authorization and recording transfer frames are unchanged. Regulatory state gates readiness independently. | Existing RN/Web regressions and native/JS parity; no RF or physical fast-transfer acceptance claimed. |
| Only enable qualified deployments | Backend global/project admission off and empty approved catalog; current App package pins retained. | Publish/qualify SDK, adopt exact registry version in Apps, deploy One proxy, qualify BES and RF artifacts, then enable dev pilot. |

The runtime was regenerated with the required Linux x86_64 Rust 1.98.0 and
locked Binaryen 132.0.0 generator. Local Node disabled Wasm tier-up/liftoff to
avoid an emulation crash; generator inputs and transformations were unchanged.
Source provenance passes, and native Rust/generated JavaScript agree on 162 RPCs.
Rust country/provisioning tests pass (10), JS bridge tests pass (73), Web tests
pass (402) with typecheck, all 684 RN tests pass, and package/license/tooling
checks pass. Two local-Wi-Fi cases failed on the first combined run, then all
19 passed in isolation and the full RN rerun passed; hosted confirmation remains
required. Package publication,
native adapters without the additive capability, and physical acceptance remain
separate. No package version or artifact checksum was invented.

The signed vector belongs in `protocol/vectors`, outside native fixture suites.
After correcting that test reference, exact-source Linux CI run `42169307061`
at head `9309890e` rebuilt the runtime. Adopted `core.expected.ts` unmodified
from artifact `13480088497`; SHA-256 is
`a4e28322d875b92cfb050365215f5d91485f65992f694a8f4231ff480c1ab1f8`.
The executable bytes are identical; only generated source provenance changed
to `2e3dd62ce61f9eb37ec29528fef5a285f58642844c9f5d911712e1e61f97fde5`.
Local fixture-contract, Apple/Android fixture-resource and 16 affected runtime
checks pass. That CI's Rust/tooling lane passes; the new final commit still needs
its own hosted checks. No generation check was disabled or hand-edited.

An extended Demo probe also reproduces three OTA subscription settlement failures
against both its feature branch and original main using the existing published
SDK. The matching successor package must be qualified and adopted before release;
country source tests do not establish that package acceptance.

## Nonce dataflow and CodeQL follow-up

The CodeQL check on `17fb6de0` reported six fixed-nonce test inputs and one
zero-initialized decode buffer. The buffer was fully overwritten from the device
challenge before use; it was not a nonce generator. Decode directly into a
fallible 16-byte result instead, and read the deterministic test nonce from the
shared vector's independent `nonceHex` field. The negative context test changes
one byte of that nonce. No alert suppression or security-check exclusion is used.

| Requirement | Evidence | Scope |
| --- | --- | --- |
| Preserve the complete device challenge | Generated-code regression varies each of the 16 input bytes and checks exact document reassembly with a mixed-byte nonce. | Transport validation; firmware/backend still authenticate the document. |
| Reject malformed, stale and all-zero nonce inputs | Short, long, uppercase, non-hex, non-ASCII, mismatched and all-zero inputs refuse; failure clears prepared receipt state. | Original protocol and error behavior retained. |
| Preserve binding, token and country authority | This change only clarifies nonce decoding and fixture provenance; project-only country source, two-stage binding and BOTATOK1 remain unchanged. | No release, environment or firmware operation. |

CodeQL passes on source commit `41385586`. Adopted the unmodified
`core.expected.ts` from exact-source Linux run `42177151846`, artifact
`13483837123`, after matching all 123 generator inputs. The archive SHA-256 is
`d55db54848e42e2f7685981581c195415d17340f4e6f7f2b7e93b13f19d4c2a7`;
the generated runtime SHA-256 is
`8c197ee15ce583adfda14675393a5f2e519211e4227f9e93932a8c2dffdbc226`.
Source provenance is
`67289dd8209a5f28beaf7fecbe57c7184e3fc018a52c4b8b10c7c959d07a2a4d`.
Rust regulatory tests (3), JS bridge tests (73), formatting and strict Clippy
pass. The adopted runtime passes all 685 React Native tests, package build,
typecheck, 22 tooling tests and source provenance verification.
Fresh exact-head CI, including CodeQL and runtime parity, remains required
before merge; final results are recorded in PR #84.
