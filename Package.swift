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
            url: "https://github.com/bota-dev/app-sdk/releases/download/v2.0.0-beta.27/BotaDeviceSDKCore.xcframework.zip",
            checksum: "072a190224bba878d4992994f396f2592cb6015c4648ecc539c46f1f5cd77863"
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
