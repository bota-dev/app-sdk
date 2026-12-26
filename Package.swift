// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "BotaAppSDK",
    platforms: [
        .iOS(.v15),
        .macOS(.v13),
        .watchOS(.v11),
    ],
    products: [
        .library(name: "BotaAppSDK", targets: ["BotaAppSDK"]),
        .library(name: "BotaWatchControl", targets: ["BotaWatchControl"]),
    ],
    targets: [
        .binaryTarget(
            name: "BotaDeviceSDKC",
            url: "https://github.com/bota-dev/app-sdk/releases/download/v2.0.0-beta.28/BotaDeviceSDKCore.xcframework.zip",
            checksum: "1396c427bf5bf32da833ea067cb7393e52e70f60b1507d4150561cf01f682152"
        ),
        .target(
            name: "BotaAppSDK",
            dependencies: ["BotaDeviceSDKC"],
            path: "platforms/apple/Sources/BotaAppSDK"
        ),
        .target(
            name: "BotaWatchControl",
            path: "platforms/watch/Sources/BotaWatchControl"
        ),
    ]
)
