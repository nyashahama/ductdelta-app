import UIKit
import XCTest

// An accessibility value can include the last line while only the first
// lines are painted. Ignore the leading digits, cursor and scroll indicator.
func checkLastNoteLine(_ field: XCUIElement) {
    let width = field.frame.width
    guard width > 0, let image = field.screenshot().image.cgImage,
        let gray = CGContext(
            data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
    else { return XCTFail("No image of the restored observation") }
    gray.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    guard let data = gray.data else { return XCTFail("Missing observation pixels") }
    let scale = Int((CGFloat(image.width) / width).rounded())
    guard scale > 0 else { return XCTFail("Invalid observation scale") }
    let visible = withExtendedLifetime(gray) {
        let pixels = UnsafeRawBufferPointer(start: data, count: gray.bytesPerRow * image.height)
        return showsLastLine(width: image.width, height: image.height, scale: scale) { x, y in
            pixels[y * gray.bytesPerRow + x] < 140
        }
    }
    XCTAssertTrue(visible, "Last line hidden or clipped after restoring a long note")
}

// At the largest size the letters in “Zone 4” are about 35 pt high.
// Half a line can span the full width. Require 24 pt in both directions
// and ignore rows with only a blinking caret.
private func showsLastLine(width: Int, height: Int, scale: Int, ink: (Int, Int) -> Bool) -> Bool {
    let middle = (width / 5)..<(width * 3 / 5)
    var columns = Set<Int>()
    var rows = 0
    for y in (height / 14)..<(height * 13 / 14) {
        var count = 0
        for x in middle where ink(x, y) {
            columns.insert(x)
            count += 1
        }
        if count >= 5 * scale { rows += 1 }
    }
    return columns.count >= 24 * scale && rows >= 24 * scale
}
