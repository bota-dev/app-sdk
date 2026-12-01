# Background BLE for a bound mobile device

A host using the generated React Native runtime can opt into background BLE by providing
`backgroundBle` to `createBotaReactNativeJsRuntime`. After verifying an active binding,
call `devices.enableAutoReconnect(serial)`. The SDK retains the verified physical ID
for the live session, shares one system request with foreground callers, runs the
existing Rust serial check and the port's security admission on return, then starts
a new status monitor. Listen for `deviceConnected`, `deviceDisconnected` and
`deviceStatusUpdated` at the app root. Call `disableAutoReconnect()` on explicit
disconnect/unbind or `await pauseAutoReconnect()` to join teardown. Scope changes
must retire the runtime. The initial foreground discovery flow remains available.

Use the SDK's narrow native-io target on both platforms. Pass its
`BotaBleSession` module and the host visibility check to
`createBackgroundBleSession`. Resume the session when the host becomes visible.
The helper checks the native methods. Android reports availability after the
connected-device foreground service has been promoted.

- On iOS, declare `bluetooth-central` and a Bluetooth usage description. Core
  Bluetooth holds the known-peripheral request. After a transient failure the
  SDK immediately resubmits once, then uses native, cancellable delays of
  2–8 seconds with bounded UIKit execution time. Execution-time expiration
  ends that attempt.
- On Android, declare `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`
  and Bluetooth permissions. Grant runtime permissions in the foreground. GATT
  auto-connect and a visible connected-device service own the session; native
  Handler delays increase from 2 to 30 seconds.
- Rust chooses retries after link, identity-read transport, or subscription
  failures. A serial mismatch, explicit cancellation, or unconfirmed cleanup
  terminates recovery. `devices.disconnect(originalDevice)` also cancels a
  pending request for that device. A recovered connection is announced after
  its new status monitor has registered.

These contracts cover normal backgrounding and lock within a live session.
Force-quit, process termination and recording transfer during lock have separate
qualification requirements. Firmware advertising intervals are integration measurements.

## Resuming a V2 recording after a phone Bluetooth power cycle

Powering off Bluetooth retires the current GATT connection. When the adapter
returns, a host with automatic reconnection enabled can observe `bluetoothReady`
on `devices` and wait for `deviceConnected` before retrying the same recording.
An explicit disconnect requires the user to request reconnection.

After a durable `WINDOW_ACK`, disconnecting releases the transfer while preserving
the confirmed checkpoint on both peers. The next BLE connection still rotates its
nonce and performs bound-device security and identity checks.

For a nonzero checkpoint, the managed host reads the original cloud session. If it
is still eligible for upload, unexpired, and matches the recording, upload session
and owner revision, the host can present the original signed authorization again.
The device must first accept the fresh upload-context exchange (kinds 3 and 4),
then acknowledge the exact authorization (kind 1, or the complete kind 5 for a
marked recording). Firmware can acknowledge an already admitted authorization
only when its trusted record and current device, credential, binding and recording
still agree. A checkpoint alone cannot authorize reading ciphertext.

The host then sends `RESUME_REQUEST` with the original transport ID, revision,
confirmed offset and prefix digest. Transfer continues after the matching device
response. Before the first durable checkpoint a retry starts at byte zero. Expiry
or an already pending recovery uses the existing cloud recovery process. A
successor session has its own authorization and cannot inherit the old offset.
An unknown authorization write outcome, a bad signature or a different device
must never be treated as permission to replace the session.

For the BLE-only device check, acknowledge a nonzero window, disconnect before
the next window has been acknowledged, reconnect with a fresh nonce and request
the same recording. Check the original upload ID and owner revision, successful
authorization admission, and `0x22` at the acknowledged offset. Repeat with an
expired authorization and verify that a successor cannot use the predecessor's
checkpoint.
