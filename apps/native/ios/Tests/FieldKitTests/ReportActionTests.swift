import XCTest

@testable import FieldKit

final class ReportActionTests: XCTestCase {
    let data: Record = ["id": "job", "asset_id": "unit", "version": 6]
    let edit = Route(.edit, "job", "unit", 6)
    let repair = Route(.repair, "job", "unit", 6)

    func testHideForChangedOrUnavailableReport() {
        for route in [
            Route(.report, "job", "unit", 6), Route(.edit, "old", "unit", 6), Route(.edit, "job", "other", 6),
            Route(.edit, "job", "unit", 5), Route(.repair, "job", "", 6), Route(.day),
        ] {
            XCTAssertEqual(reportAction(route, data, ready: true, issue: "", changed: true, wait: 0), .hidden)
        }
        XCTAssertEqual(reportAction(repair, data, ready: false, issue: "", changed: false, wait: 0), .hidden)
        XCTAssertEqual(
            reportAction(edit, data, ready: true, issue: "Newer report", changed: true, wait: 0), .hidden)
    }

    func testKeepOnePrimaryActionWhileTypingAndDuringCooldown() {
        XCTAssertEqual(reportAction(repair, data, ready: true, issue: "", changed: false, wait: 0), .close)
        XCTAssertEqual(reportAction(edit, data, ready: false, issue: "", changed: false, wait: 0), .done)
        XCTAssertEqual(reportAction(edit, data, ready: false, issue: "", changed: true, wait: 2), .waiting)
        XCTAssertEqual(reportAction(edit, data, ready: false, issue: "", changed: true, wait: 0), .save)
    }
}
