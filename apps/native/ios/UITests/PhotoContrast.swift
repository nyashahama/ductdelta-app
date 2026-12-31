import UIKit
import XCTest

private func grayscale(_ image: CGImage) -> CGContext? {
    guard
        let context = CGContext(
            data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
    else { return nil }
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return context
}

// A 48 pt hit target can still draw a larger symbol. At AX5, check for
// visible ink inside the button and a clear edge on all four sides.
func checkVisitSymbol(_ button: XCUIElement) {
    let label = button.label
    guard let image = button.screenshot().image.cgImage, let context = grayscale(image),
        let bytes = context.data
    else { return XCTFail("Cannot inspect " + label) }
    defer { withExtendedLifetime(context) {} }
    let pixels = bytes.assumingMemoryBound(to: UInt8.self)
    let margin = min(image.width, image.height) / 24  // 2 pt in a 48 pt button
    var visible = 0
    var edge = 0
    for y in 0..<image.height {
        for x in 0..<image.width where pixels[y * context.bytesPerRow + x] < 160 {
            visible += 1
            if x < margin || y < margin || x >= image.width - margin || y >= image.height - margin {
                edge += 1
            }
        }
    }
    XCTAssertGreaterThan(visible, 8, label + " is missing")
    XCTAssertEqual(edge, 0, label + " reaches the edge of its touch target")
}

// An explicit foreground color can keep a disabled SF Symbol bright white.
// Verify the actual button image as well as the accessibility state.
func checkPhotoArrow(_ button: XCUIElement, enabled: Bool) {
    let label = button.label
    XCTAssertEqual(button.isEnabled, enabled, label)
    guard let image = button.screenshot().image.cgImage, let context = grayscale(image),
        let bytes = context.data
    else { return XCTFail("Cannot inspect " + label) }
    defer { withExtendedLifetime(context) {} }
    let pixels = bytes.assumingMemoryBound(to: UInt8.self)
    var visible = 0
    var bright = 0
    for y in 0..<image.height {
        for x in 0..<image.width {
            let sample = pixels[y * context.bytesPerRow + x]
            if sample >= 90 { visible += 1 }
            if sample >= 220 { bright += 1 }
        }
    }
    // Allow antialiasing along the edges of the chevron at both 2x and 3x.
    XCTAssertGreaterThan(visible, 8, label + " disappeared into the background")
    XCTAssertEqual(bright > 8, enabled, label + " brightness does not match its state")
}

// The full-screen viewer sits above the light workspace. UIKit draws the clock
// and system indicators, so checking just the app's text colors can miss them.
func checkPhotoStatusBar(_ shot: XCUIScreenshot, overPhoto: Bool, screen: String) {
    guard let image = shot.image.cgImage else { return XCTFail("Missing screenshot for " + screen) }
    let width = image.width
    // Stay above the first app controls on the SE and on taller phones.
    let rows = width / (image.height < width * 2 ? 21 : 9)
    let rect = CGRect(x: 0, y: 0, width: width, height: rows)
    guard let bar = image.cropping(to: rect), let context = grayscale(bar)
    else { return XCTFail("Cannot inspect the status bar on " + screen) }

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
