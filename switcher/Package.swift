// swift-tools-version:5.9
import PackageDescription
let package = Package(
    name: "T3Switcher",
    platforms: [.macOS(.v13)],
    targets: [.executableTarget(name: "T3Switcher", path: "Sources/T3Switcher")]
)
