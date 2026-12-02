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

For a manual disconnect test, keep the phone's Bluetooth adapter on and tap
Disconnect during an active recording transfer. Check that the App reports
disconnection and the device observes the link closing before manually
reconnecting. A successful `RESUME_REQUEST` on the next connection verifies
the checkpoint independently of the button's behavior.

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

If a `WINDOW_ACK` was lost in transit, the phone can be one or more windows
ahead of the device. The device can answer `RESUME_REQUEST` (`0x22`) with
`RESUME_REJECT` (`0x46`, reason `0x000F`) and its last confirmed revision,
ciphertext offset and prefix SHA-256. For the same transfer the React Native
host checks that both revision and offset moved backwards and hashes the local
ciphertext up to the offered offset. On a match it saves the lower checkpoint
before trimming the unconfirmed bytes. It retries once with `0x22` at that
offset and waits for `RESUME_ACCEPT` (`0x45`) before accepting more data. A
device-confirmed empty prefix requires revision zero, offset zero and the
SHA-256 of the empty string. Only that offer permits restarting at zero during
this exchange. An invalid offer or a second rejection ends the attempt.

For the BLE-only device check, acknowledge a nonzero window, disconnect before
the next window has been acknowledged, reconnect with a fresh nonce and request
the same recording. Check the original upload ID and owner revision, successful
authorization admission, and `0x22` at the acknowledged offset. Repeat with an
expired authorization and verify that a successor cannot use the predecessor's
checkpoint.

To exercise a lost acknowledgement, capture the revision and offset in the
device's `0x46` and in the phone's next command. For a nonzero offer, verify
that the next command is `0x22` for the same transfer and exact offered values,
then check for `0x45` and the final ciphertext digest. The existing signed
receipt still governs deletion of the recording on the device.
