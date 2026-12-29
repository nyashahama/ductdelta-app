import XCTest

@testable import FieldKit

final class ReportTests: XCTestCase {
    func testFreshDecisionWhenStoppedOrEvidenceChanges() {
        let draft = [
            "proposal": "Disputed cause", "root_cause": "Disputed cause", "accepted": "yes", "part0": "suggested",
            "parts": "1",
            "result": "restored", "action": "Suggested work", "notes": "My observations", "after": "44",
            "_evidence": "visit\nclear\na\n",
        ]
        XCTAssertEqual(reviewRepair(draft, "visit\nclear\na\n", false), draft)
        let changed = reviewRepair(draft, "visit\nclear\nb\n", false)
        XCTAssertEqual(changed["action"], draft["action"])
        XCTAssertNil(changed["result"])
        XCTAssertNil(changed["after"])
        let held = reviewRepair(draft, "c", true)
        XCTAssertNil(held["root_cause"])
        XCTAssertNil(held["part0"])
        XCTAssertNil(held["action"])
        XCTAssertEqual(held["notes"], draft["notes"])
        XCTAssertNotNil(held["_original"])
        XCTAssertEqual(reviewRepair(held, "c", true), held)
    }

    func testServiceStatementsMatchOfficeRules() {
        for invalid in [
            "", "...", "n/a", "Not tested", "We couldn't test because power was off.", "The unit isn’t working",
            "No test done", "Replaced fan. Final test failed.", "System hasn't been checked",
        ] {
            XCTAssertFalse(verificationAllowed("restored", invalid), invalid)
        }
        XCTAssertTrue(verificationAllowed("restored", "Could not test earlier. Fan now working."))
        XCTAssertFalse(verificationAllowed("unverified", "—"))
        XCTAssertTrue(verificationAllowed("unverified", "No test possible"))
        let legacy: Record = [
            "service_result": "restored", "action": "Replaced fan", "notes": "Private\nVerification: Good",
        ]
        XCTAssertFalse(customerReport(legacy).contains("working"))
        XCTAssertFalse(customerReport(legacy).contains("Private"))
        let checked = legacy.adding(["notes": "Verification: Fan on\nPrivate"])
        XCTAssertTrue(customerReport(checked).contains("working"))
        XCTAssertFalse(customerReport(checked).contains("Private"))
    }

    func testRepairCheckNeedsSourceStepAndOriginalValue() throws {
        let unit = UnitSpec(label: "°F", dimension: "temperature", normal: [0, 130], hard: [-459, 2000])
        let evidence = RepairEvidence(card: ["step": 4, "seq": 12], unit: "degF", spec: unit, before: 55.25)
        let value = "Repair check (step 4, ref 12): 55.25 °F before, 65 °F after."
        XCTAssertEqual(evidence.line(65), value)
        XCTAssertEqual(evidence.read(value + "\nMore notes"), 65)
        XCTAssertEqual(evidence.read(value.replacingOccurrences(of: "4, ref ", with: "")), 65)
        for changed in ["ref 13", "ref 23", "ref 4"] {
            XCTAssertNil(evidence.read(value.replacingOccurrences(of: "ref 12", with: changed)))
        }
        XCTAssertNil(evidence.read(value.replacingOccurrences(of: "55.25", with: "55")))
        XCTAssertNil(evidence.read(value.replacingOccurrences(of: "65", with: "-500")))
        XCTAssertNil(evidence.read(value.replacingOccurrences(of: "°F", with: "°C")))
        XCTAssertEqual(
            evidence.line(65, original: value.replacingOccurrences(of: "4, ref ", with: "")),
            value.replacingOccurrences(of: "4, ref ", with: ""))
        XCTAssertNil(amount("10.001"))
        XCTAssertNil(amount("1e2"))
        XCTAssertNil(amount("-1"))
        XCTAssertEqual(amount("1,25"), 1.25)
    }
}
