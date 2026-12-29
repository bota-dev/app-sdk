// swift-tools-version: 6.0
import PackageDescription

// build-preview.sh stages this manifest next to local SDK, example and native library links.
let package = Package(
    name: "BotaConnectPreview",
    platforms: [.macOS(.v13)],
    targets: [
        .systemLibrary(name: "BotaDeviceSDKC", path: "BotaDeviceSDKC"),
        .target(name: "BotaAppSDK", dependencies: ["BotaDeviceSDKC"], path: "BotaAppSDK"),
        .executableTarget(name: "BotaConnect", dependencies: ["BotaAppSDK"], path: "App",
                          swiftSettings: [.define("BOTA_LOCAL_WIFI")],
                          linkerSettings: [.linkedLibrary("bota_device_sdk_ffi")]),
        .testTarget(name: "BotaConnectTests", dependencies: ["BotaConnect", "BotaAppSDK"], path: "Tests",
                    swiftSettings: [.define("BOTA_LOCAL_WIFI")],
                    linkerSettings: [.linkedLibrary("bota_device_sdk_ffi")]),
    ]
)
