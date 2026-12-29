import XCTest

@testable import FieldKit

final class EditDifferenceTests: XCTestCase {
    private let original = [
        "root_cause": "Open fuse", "action": "Replaced fuse", "notes": "Check\nagain",
        "result": "restored", "restored": "Test passed", "after": "-2.125", "codes": "E1, E1, E2",
        "parts": "1", "part0": "F1", "desc0": "Fuse", "qty0": "1",
        "gas": "1", "type0": "R-410A", "charged0": "0.5", "recovered0": "0",
    ]

    func testComparesOnlySubmittedValues() {
        let fields = original.merging([
            "root_cause": " Open fuse ", "action": "Replaced fuse\n", "notes": "Check\nagain  ",
            "restored": " Test\n passed ", "unverified": "Unused reason", "after": "-02,1250",
            "confirmAfter": "", "previousAfter": "3", "codes": " e1,E1, e2 ", "pendingCode": " e2, ",
            "part0": " F1 ", "desc0": "Fuse ", "qty0": "01,00", "type0": " r-410a ",
            "charged0": ",50", "recovered0": "0.00", "_editRequest": "id", "_editBody": "body",
            "_editSource": "source",
        ]) { _, new in new }
        XCTAssertFalse(changedReportEdits(original, fields))
    }

    func testPreservesEachEditAndUnfinishedInput() {
        for (name, value) in [
            ("root_cause", ""), ("action", "New work"), ("notes", "Check again"), ("restored", "Test failed"),
            ("result", "unverified"), ("after", ""), ("after", "-2.126"), ("after", "-2.125e0"),
            ("after", "-2.125000000000000"), ("codes", "E1, E2"), ("pendingCode", "e2, e3"),
            ("pendingCode", String(repeating: "A", count: 41)), ("part0", "f1"), ("desc0", ""),
            ("qty0", "1."), ("qty0", "1.000"), ("qty0", "2"), ("type0", "R22"), ("charged0", ".51"),
            ("recovered0", ""), ("recovered0", "0,"), ("removePart0", "yes"), ("removeGas0", "yes"),
        ] {
            var fields = original
            fields[name] = value
            XCTAssertTrue(changedReportEdits(original, fields), "\(name) = \(value)")
        }
    }

    func testComparesOnlyTheSelectedResultAndItsEvidence() {
        let saved = ["result": "unverified", "unverified": "No access"]
        var fields = saved
        fields["restored"] = "Rechecked"
        XCTAssertFalse(changedReportEdits(saved, fields))
        fields["unverified"] = "No power"
        XCTAssertTrue(changedReportEdits(saved, fields))
    }

    func testCompareLiveRowsInSubmissionOrder() {
        var fields = original
        fields.merge(SupplyRows(fields).addPart()) { _, new in new }
        fields.merge(SupplyRows(fields).addGas("R22")) { _, new in new }
        XCTAssertTrue(changedReportEdits(original, fields))
        fields["removePart1"] = "yes"
        fields["removeGas1"] = "yes"
        XCTAssertFalse(changedReportEdits(original, fields))
        fields["removePart0"] = "yes"
        fields["removePart1"] = nil
        fields["part1"] = "F1"
        fields["desc1"] = "Fuse"
        XCTAssertFalse(changedReportEdits(original, fields))
        fields["qty1"] = "1,"
        XCTAssertTrue(changedReportEdits(original, fields))
    }

    func testInvalidCountersCannotHidePartialRows() {
        let partial = ["parts": "bad", "part0": "F1"]
        XCTAssertTrue(changedReportEdits([:], partial))
        XCTAssertFalse(changedReportEdits(partial, partial.merging(["_editRequest": "id"]) { _, new in new }))
        XCTAssertTrue(changedReportEdits([:], ["gas": "0", "type0": "R22"]))
    }
}
