# Mobile project country and Wi-Fi setup review

[Integration guide](../secure-wifi.md) · [country v1](../../protocol/country-config-v1.md) ·
[Wi-Fi v2/v3](../../protocol/wifi-config-v2.md) · [firmware integration](../firmware/regulatory-country-integration.md)

This checklist covers SDK source and the companion device-binding example.
The comparison was performed directly against the repository contracts.
Automated checks use simulated radios. No device, backend deployment or
registry release is qualified by this review.

| Requirement | Implementation and evidence | Status and remaining check |
| --- | --- | --- |
| Manage country and authority in the SDK | Kotlin and Swift sessions own the sequence. Flutter calls the native session via Pigeon. [React Native tests](../../frameworks/react-native/test/managed-wifi.test.mjs) cover the runtime factory, scope retirement, lost reports, refusal, saved profile capabilities and grant reuse. | Local tests passed. Verify each published package and its consumer independently. |
| Use the current project country on first bind and reconnect | The [binding example](https://github.com/bota-dev/examples/tree/main/end-to-end/device-binding) relays the signed confirmation document and uses an owner-scoped forced heartbeat for recovery. A local HTTP and SQLite test exercises both paths and device refusal 255. | Local simulation passed. Verify live project revision changes and response loss. |
| Verify each Bluetooth link before use | [Swift connection tests](../../platforms/apple/Tests/BotaAppSDKTests/BLELinkAdmissionTests.swift) and [Kotlin connection tests](../../platforms/android/sdk/src/test/kotlin/dev/bota/sdk/DeviceManagerTest.kt) cover initial connection, reconnect and proof failure. Flutter awaits the native operation. | Check pairing acceptance, denial, a retained bond, physical link replacement and post-OTA reconnect on both operating systems. |
| Correlate a device RESULT with COMMIT | [Swift writer](../../platforms/apple/Tests/BotaAppSDKTests/EncryptedUploadV2SignedBlobWriterTests.swift) and [Kotlin writer](../../platforms/android/sdk/src/test/kotlin/dev/bota/sdk/internal/bluetooth/EncryptedUploadV2SignedBlobWriterTest.kt) cover buffered notifications, mismatched results and receipt timeout. | Verify a valid result before the write callback, acknowledgement alone and device refusal on a controlled peer. |
| Preserve pairing and use the existing kind 8 transport | [Rust packet handler](../../bindings/device-sdk-ffi/src/protocol/wifi.rs), [Android tests](../../platforms/android/sdk/src/test/kotlin/dev/bota/sdk/SecureWiFiManagerTest.kt) and [Apple tests](../../platforms/apple/Tests/BotaAppSDKTests/SecureWiFiTests.swift) check document metadata, firmware, link security and results. | Source checks passed. Verify real firmware signature validation, supported country, persistence and a protected ATT MTU of 67 or greater. |
| Authenticate secure writes with the advertised version | Both native managers exercise the shared v2/v3 vectors using Rust. [ABI tests](../../bindings/device-sdk-ffi/tests/protocol.rs) cover version mismatch, replay, malformed input, saved, open and disconnect framing. | Source checks passed. Exercise real v2 and v3 peers, saved and open joins, password rejection and authorized disconnect. |
| Keep connection and operation ownership | Managers check the physical connection identity and SDK generation and own receipt subscriptions. Tests cover replacement during a grant, status subscription contention, cancellation and uncertain cleanup. | Simulated transport passed. Test phone Bluetooth interruption, app lifecycle and reconnect to the same serial. |
| Separate receipts from association and protect private data | Ordinary status cannot complete an encrypted exchange. The app reads status after acceptance. The companion backend test checks that passwords and SSIDs stay local. Grant and country debug representations omit sensitive data. | Local tests passed. Check actual radio association and sanitized app logs on both operating systems. |
| Expose tested integration paths without changing published packages | Kotlin test consumer, Swift external consumer and [Flutter console](../../frameworks/flutter/bota_app_sdk/example/lib/main.dart) use the new APIs. Flutter bridges to matching native managers. Public examples stay on published beta.28. | Kotlin, Swift and Dart checks passed locally. Xcode, full iOS tests, packaged applications, exact-revision CI, maintainer review and release remain pending. |
| Preserve compatibility and release evidence | ABI v1 adds packet and field IDs and reuses existing wire vectors. The Android API snapshot also captures the already implemented LocalWiFiHTTP.post. Flutter uses the source candidate inventory. | Header, packet allocations, API dump and candidate inventory checked. Before adoption publish matching core, native and Dart packages under a new version and update consumer pins separately. |

The four source integrations cover secure set, saved-password reuse, disconnect,
list and forget. Review the snapshot, personal-profile and capability checks in
each host and the protected fragment handling in the shared Rust adapter.
The original string-grant entry points remain unavailable for secure provisioning.
See the [mobile scenario checklist](mobile-scenarios.md) for related changes.
