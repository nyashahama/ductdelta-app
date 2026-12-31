import XCTest

@testable import FieldKit

final class SearchPreviewTests: XCTestCase {
    let start = String(repeating: "Fan cycles after a restart. ", count: 8)

    func testDistinguishTwoMatchesAfterTheFirst140Characters() {
        let east = start + "East probe reads FL-003.20."
        let west = start + "West probe reads FL-003.21."
        XCTAssertEqual(searchPreview(east, matching: "fl-003."), "East probe reads FL-003.20.")
        XCTAssertEqual(searchPreview(west, matching: "fl-003."), "West probe reads FL-003.21.")
        XCTAssertEqual(searchPreview("Fan sticks.", matching: "fan"), "Fan sticks.")
    }

    func testRetainTheFullLiteralQueryAndMarkTrailingOmissions() {
        let code = "0" + String(repeating: "d-", count: 100)
        let result = searchPreview(start + code + " " + start, matching: code)
        XCTAssertTrue(result.hasPrefix(code))
        XCTAssertTrue(result.hasSuffix("…"))
        XCTAssertTrue(searchPreview(start + "A\n\t045%_+", matching: "a\n\t045%_+").contains("A 045%_+"))
    }

    func testHistoryAndOtherMatchesKeepTheBeginningOfTheFault() {
        let limit = String(repeating: "a", count: 139) + "🧊"
        XCTAssertEqual(searchPreview(limit), limit)
        XCTAssertEqual(searchPreview(limit + " later"), String(limit.dropLast()) + "…")
        XCTAssertEqual(searchPreview(start, matching: "WO-17"), searchPreview(start))
        XCTAssertTrue(searchPreview(start).hasPrefix("Fan cycles"))
    }
}
