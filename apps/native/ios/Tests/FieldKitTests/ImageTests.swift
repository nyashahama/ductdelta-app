import XCTest

@testable import FieldKit

final class ImageTests: XCTestCase {
    func testCaptureSizingAndDecodedImageLimits() {
        XCTAssertEqual(photoScale(4032, 3024), 2048.0 / 4032)
        XCTAssertEqual(photoScale(300, 500), 1)
        XCTAssertEqual(photoScale(1024, 4096), 0.5)
        XCTAssertEqual(photoScale(0, 2), 0)
    }
    func testPanningStopsAtEdgesAndRecentersOnZoomOut() {
        XCTAssertEqual(photoPanLimit(1200, 800, 360, 640, 2), 180)
        XCTAssertEqual(photoPanLimit(800, 1200, 640, 360, 2), 0)
        XCTAssertEqual(photoPanLimit(800, 1200, 640, 360, 4), 160)
        XCTAssertEqual(photoPanLimit(4096, 2048, 375, 667, 1), 0)
        XCTAssertEqual(photoPanLimit(0, 100, 375, 667, 2), 0)
    }
}
