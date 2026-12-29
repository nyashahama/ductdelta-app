import XCTest

@testable import FieldKit

final class RepairValidationTests: XCTestCase {
    let job: Record = ["id": "job", "reported_fault": "Fan stalled"]
    private func check(_ form: [String: String], _ job: Record? = nil, edit: Bool = false) -> RepairValidation {
        RepairValidation(form, job ?? self.job, nil, edit: edit)
    }
    func testFirstInvalidFieldMatchesReadingOrderAndOnlySubmittedRowsKeepWarnings() {
        var form = [
            "parts": "1", "qty0": "1.001", "gas": "1", "charged0": "-1", "recovered0": "0", "type0": "R-22",
            "pendingCode": String(repeating: "ß", count: 21), "notes": String(repeating: "🧊", count: 4001),
        ]
        let first = check(form).warnings
        XCTAssertEqual(
            first.map(\.field),
            ["root_cause", "action", "result", "pendingCode", "part0", "qty0", "charged0", "notes"])
        XCTAssertEqual(check(form, [:]).warnings.first?.field, "symptom")
        form["root_cause"] = "Fuse"
        form["result"] = "restored"
        form["pendingCode"] = "e7"
        form["charged0"] = "0,5"
        form["notes"] = "Checked"
        form["parts"] = "2"
        let next = check(form)
        XCTAssertEqual(next.updating(first).map(\.field), ["action", "part0", "qty0"])
        XCTAssertEqual(next.warnings.map(\.field), ["action", "restored", "part0", "qty0", "part1", "qty1"])
    }
    func testMeasurementAndChangedResultRequireAttainableCorrections() {
        let before: Record = ["service_result": "unverified", "notes": "Verification: Room locked"]
        var form = [
            "root_cause": "Fuse", "action": "Replaced fuse", "result": "restored", "restored": "ROOM locked",
            "after": "3",
        ]
        XCTAssertEqual(check(form, before, edit: true).warnings.map(\.field), ["after", "restored"])
        form["after"] = ""
        form["restored"] = "Test failed"
        XCTAssertEqual(check(form).warnings.map(\.field), ["restored"])
        form["restored"] = "Fan started"
        form["notes"] = "Team only"
        XCTAssertEqual(check(form).notes, "Verification: Fan started\nTeam only")
        XCTAssertTrue(check(form).warnings.isEmpty)
        form["notes"] = String(repeating: "🧊", count: 3999)
        XCTAssertEqual(check(form).warnings.map(\.field), ["notes"])
    }

    func testOnlySubmittedTextCountsAndLimitsUseUnicodeScalars() {
        let form = [
            "root_cause": String(repeating: "🧊", count: 2000), "action": "Replaced",
            "result": "unverified", "restored": "hidden\0", "unverified": "Site locked",
        ]
        XCTAssertTrue(check(form).warnings.isEmpty)
        for key in ["symptom", "root_cause", "action", "unverified", "notes"] {
            var invalid = form
            invalid[key] = "Bad\0data"
            XCTAssertEqual(check(invalid).warnings.map(\.field), [key])
        }
    }
}
