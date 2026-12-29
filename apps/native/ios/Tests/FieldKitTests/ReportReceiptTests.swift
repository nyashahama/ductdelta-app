import XCTest

@testable import FieldKit

final class ReportReceiptTests: XCTestCase {
    private let source: Record = [
        "id": "fix", "asset_id": "unit", "job_id": "job", "version": 1, "confirmed_by": "tech",
    ]
    private let part: Record = ["part_number": "CT", "quantity": 1]
    private let gas: Record = ["refrigerant": "R-410A", "recovered_lb": 0, "charged_lb": 1.25]
    private var patch: Record {
        [
            "root_cause": "Worn contact", "action": "Replaced contact", "service_result": "restored",
            "notes": "Display on", "fault_codes": ["E3"], "parts_used": [part], "refrigerant": [gas],
        ]
    }

    func testBothWritesCheckEverySubmittedFieldAndAllowServerDefaults() throws {
        let fix = patch.adding(["id": "fix", "accepted_brain_conclusion": false])
        let close = change("job", "/jobs/job/close", ["fix_record": fix])
        let edit = try editChange(source, patch)
        let response = source.adding(fix).adding([
            "symptom": "Display blank", "parts_used": [part.adding(["quantity": 1.0, "description": NSNull()])],
        ])
        for (row, version) in [(close, 1), (edit, 2)] {
            let reply = response.adding(["version": version])
            XCTAssertTrue(validReceipt(row, reply))
            for key in patch.keys { XCTAssertFalse(validReceipt(row, reply.adding([key: NSNull()])), key) }
            for wrong: Record in [
                ["action": "Inspected"], ["notes": "Unverified"], ["service_result": "unverified"],
                ["fault_codes": ["E8"]], ["parts_used": [part.adding(["quantity": true])]],
                ["parts_used": [part.adding(["description": "Other"])]], ["parts_used": [part, part]],
                ["refrigerant": [gas.adding(["charged_lb": 1.24])]],
            ] {
                XCTAssertFalse(validReceipt(row, reply.adding(wrong)), String(describing: wrong.keys))
            }
        }
    }

    func testCloseCanReplayALaterEditButKeepsOriginalTechnicianAndSymptom() {
        let fix = patch.adding(["id": "fix", "symptom": "Display blank", "accepted_brain_conclusion": false])
        let close = change("job", "/jobs/job/close", ["fix_record": fix])
        let later = source.adding(fix).adding(["version": 3, "notes": "Reviewed"])
        XCTAssertTrue(validReceipt(close, later, user: "tech"))
        let created: Record = ["id": close.id, "status": 201, "body": later]
        XCTAssertEqual(reconcile([close], [created]).first?.id, close.id)
        XCTAssertTrue(reconcile([close], [created.adding(["status": 200])]).isEmpty)
        XCTAssertFalse(validReceipt(close, later.adding(["confirmed_by": NSNull()]), user: "tech"))
        XCTAssertFalse(validReceipt(close, later, user: "another"))
        XCTAssertFalse(validReceipt(close, later.adding(["symptom": "Rattle"])))
        XCTAssertFalse(validReceipt(close, later.adding(["accepted_brain_conclusion": 0])))
    }

    func testClearingNotesRequiresConfirmationOfAnEmptyValue() throws {
        let edit = try editChange(source, ["notes": NSNull(), "parts_used": [Record]()])
        let reply = source.adding(patch).adding(["version": 2])
        XCTAssertFalse(validReceipt(edit, reply))
        let cleared = reply.adding(["notes": NSNull(), "parts_used": [Record]()])
        XCTAssertTrue(validReceipt(edit, cleared))
        XCTAssertFalse(validReceipt(edit, cleared.adding(["parts_used": [NSNull()]])))
        XCTAssertFalse(validReceipt(edit, cleared.adding(["notes": "Still there"])))
    }
}
