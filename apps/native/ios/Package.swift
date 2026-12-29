// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "DuctDelta",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "FieldKit", targets: ["FieldKit"])],
    targets: [
        .systemLibrary(name:"CSQLite",pkgConfig:"sqlite3",providers:[.apt(["libsqlite3-dev"])]),
        .target(name: "FieldKit", dependencies: [.target(name:"CSQLite",condition:.when(platforms:[.linux]))]),
        .testTarget(name: "FieldKitTests", dependencies: ["FieldKit", .target(name:"CSQLite",condition:.when(platforms:[.linux]))])
    ]
)
