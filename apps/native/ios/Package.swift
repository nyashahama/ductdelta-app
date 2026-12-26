// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "DuctDelta",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "FieldKit", targets: ["FieldKit"])],
    targets: [
        .target(name: "FieldKit"),
        .testTarget(name: "FieldKitTests", dependencies: ["FieldKit"])
    ]
)
