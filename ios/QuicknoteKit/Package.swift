// swift-tools-version: 6.2
import PackageDescription

let settings: [SwiftSetting] = [
  .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
  .enableUpcomingFeature("InferIsolatedConformances"),
  .enableUpcomingFeature("MemberImportVisibility"),
]

let package = Package(
  name: "QuicknoteKit",
  platforms: [.iOS(.v26), .macOS(.v15)],
  products: [
    .library(name: "QuicknoteKit", targets: ["QuicknoteKit"])
  ],
  targets: [
    .target(name: "QuicknoteKit", swiftSettings: settings),
    // One sync of a folder, for the tests that mix this engine with the desktop's.
    .executableTarget(name: "sync-probe", dependencies: ["QuicknoteKit"], swiftSettings: settings),
    .testTarget(
      name: "QuicknoteKitTests",
      dependencies: ["QuicknoteKit"],
      resources: [.copy("Vectors")],
      swiftSettings: settings
    ),
  ]
)
