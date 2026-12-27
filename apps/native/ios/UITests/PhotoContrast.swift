import UIKit
import XCTest

// The full-screen viewer sits above the light workspace. UIKit draws the clock
// and system indicators, so checking just the app's text colors can miss them.
func checkPhotoStatusBar(_ shot: XCUIScreenshot, overPhoto: Bool, screen: String) {
    guard let image = shot.image.cgImage else { return XCTFail("Missing screenshot for " + screen) }
    let width = image.width
    // Stay above the first app controls on the SE and on taller phones.
    let rows = width / (image.height < width * 2 ? 21 : 9)
    let rect = CGRect(x: 0, y: 0, width: width, height: rows)
    guard let bar = image.cropping(to: rect),
        let context = CGContext(
            data: nil, width: width, height: rows, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
    else { return XCTFail("Cannot inspect the status bar on " + screen) }

    context.draw(bar, in: rect)
    guard let bytes = context.data else { return XCTFail("No status bar image for " + screen) }
    defer { withExtendedLifetime(context) {} }
    let stride = context.bytesPerRow
    let pixels = bytes.assumingMemoryBound(to: UInt8.self)
    for start in [0, width / 2] {
        var dark = 0
        var light = 0
        for y in 0..<rows {
            for x in start..<(start + width / 2) {
                let sample = pixels[y * stride + x]
                if sample < 64 { dark += 1 }
                if sample >= 192 { light += 1 }
            }
        }
        let area = (width / 2) * rows
        let label = screen + (start == 0 ? " left" : " right")
        XCTAssertGreaterThan((overPhoto ? dark : light) * 100, area * 83, label + " background")
        XCTAssertGreaterThan((overPhoto ? light : dark) * 1000, area * 3, label + " icons")
    }
}
