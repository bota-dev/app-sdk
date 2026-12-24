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

## Bounded execution for V2 recording transfers

Start one transfer task on the active BLE session and keep it through SDK
cleanup. The final audio notification can precede cloud publication by several
polls. The SDK still requires a verified completion receipt before sending
`CONFIRM`. Expiration, a timeout or a completed byte count cannot authorize it.

Provide `lifecycle.waitForBlePoll(milliseconds, signal)` for the live task.
The managed upload backend uses it for retries and the two-second publication
poll. Return `undefined` when unavailable to retain JavaScript timing. A host
may settle a cancelled timer successfully. The SDK checks the cancellation
signal again before proceeding.

HTTP requests keep their JavaScript deadline and also use the host clock
when available. The bridges accept up to 30 seconds per wait. A 60-second
drain deadline uses two waits. Settling the request releases its timer.
User cancellation still lets an in-flight create settle or reach its own
deadline so recovery can distinguish an unknown outcome from a new upload.

Android requires the promoted connected-device service and limits the
transfer task to 15 minutes. UIKit controls the iOS expiration time. The
clock does not guarantee execution after suspension or process termination.
Keep recovery state until confirmation and reconcile an interrupted operation
with `allowCreate: false` before considering a new upload.

## Reconnect scan scope

The React Native host reads `resolveBoundDeviceMac(serialNumber)` for each
reconnect attempt. A valid current binding address takes precedence over the
scoped connection record for the same serial. A conflicting or missing address
in that record also prevents using its OS ID for a system-only connection.
The host accepts compact and colon-separated addresses, ignoring case,
and treats all-zero and all-ones values as unavailable.

With a known address, only matching manufacturer advertisements reach the
Rust reconnect workflow. This applies to explicit reconnects and every
automatic retry. Name-only fragments wait for the manufacturer packet.
Service-filtered OS retrieval can still provide the exact previously verified
peripheral without an advertisement. A timeout or a failed serial check
cannot cause a probe of a different MAC. If a firmware change replaces the
advertised address, refresh the binding or use manual pairing to acquire
the new address. Pairing discovery and firmware reboot recovery are separate.

## Foreground automatic reconnect

The generated Android and iOS runtime keeps one owner for a pending system
connection. The following scan policy applies to the first scan of a new
automatic loop when no such request owns recovery. The host checks foreground
visibility immediately before starting. Only Android requests PLX LowLatency.
The OS controls radio duty cycle.

Before starting that scan, the SDK checks the exact OS ID in the scoped
connection record for the requested serial. Android checks the bonded target
against the system GATT list through the optional native session method.
iOS queries connected peripherals for the Bota control service. The query
budget is 500 ms within the existing discovery window. An unavailable bridge,
error, timeout or miss leaves radio discovery available. A hit supplies one
candidate to the Rust reconnect workflow without starting the radio scan.
Its normal link deadline, full serial check, security admission and status
subscription still apply. A retry after a stale link uses normal discovery.
Do not treat system membership, the display name or a serial suffix as proof
of device identity. Existing active-session recovery keeps its single owner.

- An exact advertised address stops scanning immediately. Without a known
  address, an exact OS identifier can also stop the scan.
- Without a known address, the host observes a single candidate for 400 ms after receiving a structured
  manufacturer model and serial suffix. The Rust host policy checks the model,
  the target serial's final four characters, the derived name, the address
  and any saved model or address. A different Bota candidate, conflicting
  evidence, loss of visibility or a paused loop disarms early completion.
  Duplicates never restart the timer. Legacy address-only payloads can match
  an exact address but cannot trigger the shortened observation by name.
- The original five-second limit still wins if it expires first. The same
  scan timer is consumed at most once. Rust selects probes after the stop
  acknowledgement and verifies the full serial. Link security, adoption,
  subsequent attempts, explicit connects, pairing, OTA and retry timing retain
  their existing paths. Set `earlyReconnectProbe: false` on the generated
  runtime to disable only the shortened observation.
- After the serial check, a mobile reconnect fills absent name and address
  fields using a prior record only within the current persistence namespace,
  for the same serial and OS peripheral ID. Fresh fields take precedence.
  A direct known-device recovery can therefore preserve the previous address
  for a subsequent scan even if the OS identifier later changes.
- The optional BLE observer reports `reconnect_discovery` from scan start to
  the first connect request, including scan teardown, and `reconnect_total`
  from starting the link workflow through secure identity adoption or failure.
  Known recovery does not scan. Use detailed `connect`, `discover` and
  `security` stages to separate link, service and admission costs. The
  application `deviceConnected` event can follow adoption, including status
  monitor setup on known recovery. Use that event for user-visible latency.
  The new events carry no serial, peripheral ID, address or packet data.

### Implementation review

| Requirement | Evidence and local verification | Status and remaining verification |
| --- | --- | --- |
| One foreground scan on both platforms | `reconnectScan.test.mjs` exercises OS scan options, exact priority, duplicates, ambiguity, cutoff, visibility, pause, retries and opt-out | Simulated radio passed. Measure discovery on physical devices. |
| Preserve verified hints and fail closed on identity mismatch | `deviceAdapter.test.mjs` checks scoped cache reuse, OS ID rotation, corrupt data, same-suffix serial mismatch and security order | Generated runtime passed. Include rebind and multi-device hardware cases. |
| Shared decision and privacy | `host_policy.rs`, `verify-js-core.mjs`, and Demo `test-reconnect-diagnostics.mjs` check host policy parity and log filtering | Local checks passed. Inspect timing exports from an installed candidate. |
| Preserve other workflows | SDK and Demo suites cover known-device recovery, explicit reconnect, pairing, upload and firmware OTA | No package or OTA publication. Physical background, transfer and firmware acceptance remain open. |

For acceptance, compare the same phone and firmware with the device already
in slow advertising. Measure scan start to first matching advertisement and
to verified `deviceConnected` separately. For known recovery use link loss or
return to range as the start. Include at least 100 cycles per condition and
report discovery by five seconds, recovery by five and ten seconds, wrong
serials, duplicate connects and current draw. A simulated 400 ms observation
does not establish a five-second radio or connection guarantee.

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
