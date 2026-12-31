#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
cargo build --locked --offline -p bota-device-sdk-ffi --features local-mode
root=platforms/apple
out=target/local-apple
mkdir -p "$out"
sources=()
while IFS= read -r src; do sources+=("$src"); done < <(find "$root/Sources/BotaAppSDK" -name '*.swift' | sort)
swiftc -parse-as-library -warnings-as-errors -swift-version 6 -module-cache-path target/local-swift-cache \
  -D BOTA_LOCAL_MODE -D BOTA_LOCAL_SMOKE \
  -I bindings/device-sdk-ffi/include -I bindings/device-sdk-ffi/local/include \
  "${sources[@]}" "$root"/Tests/BotaAppSDKTests/{LocalBLELinkTests,LocalSecureSlotsTests,LocalHostTests}.swift \
  tests/conformance/native/local/*.swift target/debug/libbota_device_sdk_ffi.a -o "$out/smoke"
"$out/smoke"
