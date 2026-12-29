# Mobile integration scenarios

Use this checklist when reviewing the source previews and the four guides in
the examples repository. React Native refers to the generated JavaScript
runtime. These entries describe client source, not a new registry version.
Each platform keeps its own API conventions.

| Scenario | Kotlin and Swift | Dart | React Native reference |
| --- | --- | --- | --- |
| Discovery and ownership | Verify the serial, pairing state and active binding before using a device. Request a fresh nonce for authorized operations. | Read pairing state and nonce on the connected native device. Use the provisioning callback for the credential. | Connection and pairing in the device-binding example |
| Disconnect, unbind and reset | Keep link release separate from credential removal. Persist the reset command and resume its pending result. | Use authorized removal and the reset manager's recovery calls. | Unpair and resume reset |
| Join Wi-Fi | Create a setup session after binding or verified reconnect. | Use the same device and binding generation for the session and backend. | [Signed project country and one-use grants](../secure-wifi.md) |
| Saved networks | Read capabilities and list the current snapshot. Forget a removable personal entry by snapshot, reference and SSID. | Use the same three values and get a new list after a change. | List, forget and connect with a saved password |
| Recording control | Read activity and call authorized start, stop, pause or resume. Require a matching recording UUID for transitions. | Expose native activity, identity and control results. | [Activity profiles](../../frameworks/react-native/README.md#optional-recording-activity) |
| Catalog, BLE sync and cleanup | Select one exact generation, require a verified receipt and confirm the same recording. | List and sync encrypted v2 through the installed native provider. Keep the legacy retained-file path separate. | [Encrypted upload v2](../architecture/encrypted-upload-v2.md) |
| Local Wi-Fi transfer | Call `syncLocalWiFiRecordingV2` on a supported phone for ordinary and marked recordings with BLE control. | Use `syncEncryptedRecordingV2` and `BotaUploadTransport.localWifi`. The native host owns authorization, files and network IO. | [Control grant and pinned download](native-transfer-abi.md) |
| Offline handover | Call `syncLocalWiFiHandoverV2` with a stable owner and native grant and upload callbacks. | Use `startLocalWifiHandover` and an engine-scoped delivery authorizer. | Enable `relayLease` and `localWifiHandover` on a qualified runtime. Observe `onHandoverState`. |
| Delayed publication | Use `resumeLocalWiFiDelivery` without BLE, then `confirmLocalWiFiDelivery` after reconnect. | Use `resumeLocalWifiDelivery` and `confirmLocalWifiDelivery` with the original operation. | Call `resumeLocalWifiDeliveries` and sync the same capture with creation disabled. |
| Firmware | Use the release-bound Bluetooth update overload with SHA-256 verification. Reconnect and compare the installed version. | Use `updateAuthorized` with the approved image and grant. | Firmware update and confirmation |
| Settings, presence and diagnostics | Read settings back, scope heartbeats to one owner and acknowledge only accepted diagnostic IDs. | Use native reads and explicit acknowledgment after durable acceptance. | Status, logs and diagnostic events |

## Qualification boundaries

- Test against the matching local libraries, including the Rust binary and
  generated Flutter bridge. Published beta.28 packages retain their original
  behavior. Keep the default examples buildable with those packages.
- Check permissions, foreground state, BLE security, device support, release
  identity and current ownership before state-changing operations. The sample
  pairing server supplies only pairing and Wi-Fi routes. Integrators supply
  other authenticated services. Never put project credentials on the phone.
- Local transfer on Android and iOS needs OS permission and a trusted
  connection. For a marked recording preserve the catalog requirement,
  obtain the separate marker capability, transfer all documents with BLE
  connected and verify paired receipts. Never downgrade to audio only.
- Only an ordinary managed batch recording can use [offline
  handover](../../protocol/local-wifi-handover-v1.md). This requires an
  authenticated upload service with renewable leases, preacceptance and
  `offline_delivery_v1`, a compatible phone and qualified firmware.
  Keep Bluetooth until authenticated ACTIVE. Resume publication online
  with the same owner. Verify terminal device confirmation separately.
  Skip macOS hotspot joins and cross-owner checkpoint migration.
- Test actual firmware receipts, denial and cleanup on devices before
  qualifying any route. A client API, OS capability or successful simulation
  does not change deployment flags or qualify a firmware profile.
