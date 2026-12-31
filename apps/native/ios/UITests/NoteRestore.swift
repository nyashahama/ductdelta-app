import UIKit
import XCTest

// An accessibility value can include the last line while only the first
// lines are painted. Ignore the leading digits, cursor and scroll indicator.
func checkLastNoteLine(_ field: XCUIElement) {
    guard let image = field.screenshot().image.cgImage,
        let gray = CGContext(
            data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
    else { return XCTFail("No image of the restored observation") }
    gray.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    guard let data = gray.data else { return XCTFail("Missing observation pixels") }
    defer { withExtendedLifetime(gray) {} }
    let pixels = data.assumingMemoryBound(to: UInt8.self)
    let middle = (image.width / 5)..<(image.width * 3 / 5)
    let rows = (image.height / 14)..<(image.height * 13 / 14)
    let ink = middle.filter { x in
        rows.contains { y in pixels[y * gray.bytesPerRow + x] < 140 }
    }
    XCTAssertGreaterThan(ink.count, image.width / 12, "Last line hidden after restoring a long note")
}
