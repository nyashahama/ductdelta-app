import XCTest

@testable import FieldKit

final class CopyEditsTests: XCTestCase {
    func testEarlierReviewDistinguishesDraftTextFromTheChosenServiceResult() {
        var form = ["restored": "Airflow 480", "unverified": "Power off", "_previousVerification": "Old reading"]
        let first = editSummary(form, earlier: true)
        XCTAssertTrue(first.contains("Draft verification\nAirflow 480"))
        XCTAssertTrue(first.contains("Draft reason\nPower off"))
        XCTAssertTrue(first.contains("Previous check\nOld reading"))
        XCTAssertFalse(first.contains("Service at visit"))
        form["result"] = "restored"
        let chosen = editSummary(form, earlier: true)
        XCTAssertTrue(chosen.contains("Verification\nAirflow 480"))
        XCTAssertFalse(chosen.contains("Draft verification"))
        XCTAssertTrue(chosen.contains("Draft reason\nPower off"))
        XCTAssertFalse(editSummary(form).contains("Power off"))
    }

    private let source = RepairEvidence(
        card: ["step": 4, "seq": 12], unit: "degF",
        spec: UnitSpec(label: "°F", dimension: "temperature", normal: [0, 130], hard: [-459, 2000]), before: 55.25)

    func testCopyPreservesUnfinishedInputsAndOnlyActiveRows() {
        let fields = [
            "root_cause": "Open fuse", "action": "Replaced fuse", "notes": "  Private remarks\nCheck again  ",
            "result": "unverified", "unverified": "Site locked\nNo access", "restored": "hidden check",
            "after": "-1,?", "previousAfter": "hidden reading", "confirmAfter": "hidden confirmation",
            "codes": "E1, E1", "pendingCode": "e2, e4,", "parts": "2", "part0": "hidden part", "removePart0": "yes",
            "part1": "F1", "desc1": "Quick fuse", "qty1": "2,", "gas": "2", "type0": "r-410a",
            "recovered0": "0", "charged0": "-3.000", "type1": "hidden gas", "removeGas1": "yes",
            "_editRequest": "hidden key", "_original": "hidden draft", "proposal": "hidden suggestion",
            "_previousVerification": "hidden reason", "job_id": "hidden ID",
        ]
        let text = editSummary(fields, source)
        for part in [
            "Unsaved report edits", "Open fuse", "Replaced fuse", "  Private remarks\nCheck again  ",
            "Unable to verify", "Site locked\nNo access", "55.25 °F", "-1,? °F", "E1, E1", "e2, e4,",
            "F1", "Quick fuse", "Quantity 2,", "r-410a", "Recovered 0 lb", "Charged -3.000 lb",
        ] {
            XCTAssertTrue(text.contains(part), part)
        }
        for part in ["hidden", "root_cause", "removePart", "pendingCode", "_editRequest"] {
            XCTAssertFalse(text.contains(part), part)
        }
    }

    func testRemovedReadingAndUnselectedEvidenceStayOut() {
        var fields = [
            "result": "restored", "restored": "Ran twice", "unverified": "No access",
            "previousAfter": "63", "after": "", "_key": "secret",
        ]
        let text = editSummary(fields, source)
        XCTAssertTrue(text.contains("Ran twice"))
        for part in ["No access", "63", "55.25"] { XCTAssertFalse(text.contains(part)) }
        fields["result"] = "_key"
        let invalid = editSummary(fields)
        for part in ["Ran twice", "No access", "_key", "secret"] { XCTAssertFalse(invalid.contains(part)) }
        fields["after"] = "0,"
        XCTAssertTrue(editSummary(fields).contains("0,"))
    }

    func testSavedComparisonUsesOnlySavedDetailsAndOwnReading() {
        let report: Record = [
            "id": "hidden report", "session_id": "hidden session", "fsm_summary": "hidden office",
            "team_note": "hidden review", "root_cause": "Bad relay", "action": "Changed relay",
            "notes": source.line(61.5) + "\nVerification: Cycled twice\nTeam only", "service_result": "restored",
            "fault_codes": ["F12", "E7"],
            "parts_used": [
                ["id": "hidden part", "part_number": "RY", "description": "Relay", "quantity": 1.5] as Record
            ],
            "refrigerant": [["refrigerant": "R22", "charged_lb": 0.25, "recovered_lb": 0] as Record],
        ]
        var edits = reportEditFields(report, source)
        edits["after"] = "63,00"
        edits["restored"] = "Local check"
        let local = editSummary(edits, source)
        let saved = savedReportSummary(report, source)
        XCTAssertTrue(local.contains("63,00 °F"))
        XCTAssertFalse(local.contains("61.5"))
        for part in [
            "Saved report", "Bad relay", "Changed relay", "Repaired and checked", "61.5 °F", "Cycled twice",
            "Team only", "F12, E7", "RY", "Relay", "Quantity 1.5", "R22", "Charged 0.25 lb", "Recovered 0 lb",
        ] {
            XCTAssertTrue(saved.contains(part), part)
        }
        for part in ["hidden", "63,00", "Local check", "Unsaved"] { XCTAssertFalse(saved.contains(part)) }
        XCTAssertFalse(customerReport(report, source).contains("Team only"))
    }

    func testUnmatchedReadingRemainsVerbatimWithoutClaimingRestoration() {
        let notes = source.line(65) + "\nVerification: Checked\nRemarks"
        let saved = savedReportSummary(["notes": notes, "service_result": "restored"])
        XCTAssertTrue(saved.contains(notes))
        XCTAssertFalse(saved.contains("Repaired and checked"))
        XCTAssertTrue(savedReportSummary(["notes": "Verification: Earlier check"]).contains("Earlier check"))
    }
}
