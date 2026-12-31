# Set up device Wi-Fi from a mobile app

Create a Wi-Fi setup session for one verified Bluetooth connection and one
authenticated binding. Use `scan()`, `connect` or `connectSaved`. The SDK obtains
the signed project country, delivers it to the device and manages the one-shot
Wi-Fi grant. A user can enter a network directly without scanning first.

**Source preview on all four mobile platforms.** The published beta.28 React
Native runtime exposes the individual operations. The beta.28 Android, Apple
and Flutter packages support status and scanning on an already configured
device. The session APIs require a future coordinated SDK release.

For a Swift source preview, build the Rust XCFramework from the same revision
with `tools/apple/build-xcframework.sh` and use the local [Apple package](../platforms/apple/Package.swift).
The root package still downloads the beta.28 binary. It lacks the protected-link
and country operations required by the new Swift sources. Use a coordinated
SDK release for customer builds.

## Choose an entry point

| Platform | Session factory | Example |
| --- | --- | --- |
| React Native | `createWiFiSetupSession(options)` from `@bota.dev/react-native-app-sdk/runtime` | [Phone and backend](https://github.com/bota-dev/examples/tree/main/end-to-end/device-binding) and [session tests](../frameworks/react-native/test/managed-wifi.test.mjs) |
| Android | `client.wifi.setupSession(device, deviceId, generation, post, isCurrent)` | [Kotlin consumer](../platforms/android/sdk/src/test/kotlin/dev/bota/sdk/examples/WiFiSetupExample.kt) |
| Apple | `try await client.wifi.setupSession(device, deviceID: id, bindingGeneration: generation, post: post, isCurrent: isCurrent)` | [Swift consumer](../tests/conformance/apple-consumer/Sources/AppleConsumer/WiFiSetup.swift) and [SwiftUI panel](../tests/conformance/apple-consumer/Preview/WiFiPreview.swift) |
| Flutter | `await client.wifi.setupSession(device, deviceId: id, bindingGeneration: generation, post: post)` | [WifiSetupPanel](../frameworks/flutter/bota_app_sdk/example/lib/main.dart) |

For example, with the React Native JavaScript runtime, pass the authenticated
backend transport once. The user supplies the network and credentials locally.

```ts
import { createWiFiSetupSession } from '@bota.dev/react-native-app-sdk/runtime';

const wifi = createWiFiSetupSession({
  devices: client.devices, device, deviceId: binding.device_id,
  bindingGeneration: binding.binding_generation, isCurrent, post,
});

if (confirmation) await wifi.onBound(confirmation);
else await wifi.onReconnect();

// A later user action can also call wifi.connectSaved(ssid).
const result = await wifi.connect(ssid, password);
if (result.success) {
  const status = await wifi.status();
  // Only a connected status for the intended SSID confirms association.
}
```

Use an empty password for an open network. Call `disconnect()` to disconnect
Wi-Fi and retain the pairing. Release conflicting status subscriptions before
modifying credentials. Serialize operations and wait for active uploads or
updates to finish. After an unknown write outcome read status before starting
another attempt.

### List and forget saved networks

Check device support before offering these actions. On Kotlin, Swift and Dart
call `savedCapabilities()`, then `listSaved()`. Show the current network and
the source of each entry. Offer removal only when the personal entry is marked
removable. After explicit confirmation pass its snapshot ID, reference and
SSID to `forget`. React Native takes these values in a target object. Each
operation obtains a new grant. On stale selection or successful removal, reload
the snapshot. Never persist a grant or use a displayed SSID as removal authority.
Enterprise configuration has a [separate delivery path](../protocol/managed-wifi-v2.md).

## Connect the app and backend

1. Set the deployment country on the project. Keep the Bota API key on the
   server. Check the Bluetooth serial and look up the authenticated user's
   device ID and positive binding generation. An ID alone cannot prove ownership.
2. During device-confirmed bind, send the observed `firmware_version` and
   opt in with `country_protocol_version: 1`. Install the encrypted credential,
   confirm binding and save ownership. Pass the complete successful confirmation
   to `onBound`. A missing document triggers a fresh heartbeat. A later country
   error leaves the confirmed binding intact.
3. On each new connection create a fresh session and call `onReconnect()`.
   Forward ordinary scoped heartbeat replies to `handleHeartbeat` if the app
   already receives them. The setup session needs no additional timer.
   Scans and joins also refresh country independently.
4. Invalidate the captured account, project and binding checks on any change.
   Call `close()` before releasing the runtime, switching accounts or changing
   connections, even for the same serial. In Flutter close the session when
   the login or binding changes. Closing cannot retract a submitted device write.

Use the [example backend](https://github.com/bota-dev/examples/tree/main/end-to-end/device-binding/backend)
or adapt these two routes to your own authenticated server. The callback
receives a relative path and JSON. Kotlin uses JSON strings, Swift uses
`Data`, Dart uses maps and React Native uses objects plus an abort signal.
Return decoded responses in that platform's format, including HTTP error
bodies such as `{"error":{"code":"stale_binding"}}`. Throw on transport
failure. Use HTTPS in production and disable redirects, automatic retries,
caching and body logging. Do not call back into the SDK from this callback.

| POST under `/api/devices/{id}/` | Request | Backend responsibility |
| --- | --- | --- |
| `country-sync` | `binding_generation`, `firmware_version`, `force`, optional observed `state` | Verify the binding. Relay a scoped `country_sync` with protocol version 1 and the server's user identity through heartbeat. Return `country_sync_result` and any signed `country_config` unchanged. |
| `wifi-config/grant` | `protocol_version`, `binding_generation`, `action`, `auth_nonce` | Verify ownership again and request one short-lived grant for this user, action and device. Return the grant without persisting it. |

Network names, credentials and saved-profile references stay on the phone and
device. Preserve decimal revisions and request IDs as strings. The SDK uses
the negotiated [v2 or v3 protocol](../protocol/wifi-config-v2.md) for that
attempt. Never downgrade or reuse a grant.

## Behavior and troubleshooting

Await a successful connection before calling the session. The SDK verifies
[the protected Bluetooth link](parity/ble-link-security.md) on every connection.
A system pairing prompt may appear. The device must expose `LINK_SECURITY`.
Flutter uses the same native Bluetooth session as Swift or Kotlin.

The SDK subscribes before BEGIN. It accepts a country RESULT only from COMMIT
submission onward, including while the GATT write acknowledgement is pending.
The result must match kind 8 and the current write ID. Only status zero confirms
application. An acknowledgement alone leaves the SDK waiting for the device.

| Observation | SDK behavior and next check |
| --- | --- |
| Confirmation has no document | Recover through a forced heartbeat. Check firmware version and bind opt-in. Keep the pairing. |
| Offline scan | Attempt country delivery first. On temporary unavailability the firmware decides whether a persisted country allows scanning. An explicit ownership change stops the operation. |
| New, open or saved join | Require fresh accepted configuration and matching device success before reading the nonce or requesting a grant. A successful scan or a previous receipt cannot satisfy this check. |
| No matching country result | Check firmware, protected link, ATT MTU of at least 67 and signed blob kind 8. Firmware verifies the [signed document](../protocol/country-config-v1.md) and binding. A transport write alone proves no application. |
| Firmware refusal | Report the attempted revision and actual result. A timeout never creates a firmware result. Check project country and device support before trying again. |
| Lost report after successful application | Carry the observation to the next synchronization. A subsequent stale binding or conflicting revision blocks the join. |
| Disconnect, list or forget | Require the corresponding grant. Country delivery is unnecessary for these actions. |

The original low-level controls retain their existing behavior. Hosts that
already serialize a full heartbeat and Wi-Fi authorization workflow can use
the React Native `createCountrySession` component with their scoped transport
and guarded writer. Avoid running a second independent country flow on the
same connection.

See the [verification checklist](parity/native-country-wifi.md) for source
coverage and remaining hardware checks.
