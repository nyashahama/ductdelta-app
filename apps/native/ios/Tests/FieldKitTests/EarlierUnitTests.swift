import Foundation
import XCTest

@testable import FieldKit

final class EarlierUnitTests: XCTestCase {
    let s = UnitConflictTestsData()
    let key = "earlier:" + uuid7()
    var part: Record { ["key": "row-9", "part_number": "CAP", "quantity": "1.", "description": "  Fan cap"] }
    var form: Record {
        [
            "symptom": "Drip", "root_cause": "Seal", "action": "Check hose", "notes": "For office",
            "parts": [part], "refrigerant": [], "unitRefrigerant": "R410A",
            "service_result": "unverified", "verificationFor": "unverified", "verification": "No power",
            "otherVerification": "Pressure rising", "fault_codes": ["P2"], "pendingCode": " X, r ",
        ]
    }
    var data: Record {
        [
            "kind": "job", "id": s.job, "assetId": s.entered.id, "proposal": NSNull(), "after": NSNull(),
            "evidence": NSNull(), "fixCount": 0, "form": form,
        ]
    }
    @MainActor func keep(_ work: Workspace, _ item: Record) throws {
        let raw = String(decoding: try JSONSerialization.data(withJSONObject: item), as: UTF8.self)
        try work.saveDraft(key, fields: ["name": "repair:job:" + s.job, "original": raw])
    }
    @MainActor func testReviewCopiesOnlyTheDisplayedEarlierDraftAndKeepsItsArchive() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/jobs/" + s.job, s.order)
        try work.enqueue([s.refused, s.selection])
        let basic = try XCTUnwrap(work.unitReplacement(s.job))
        try keep(work, data)
        let check = try XCTUnwrap(work.unitReplacement(s.job))
        XCTAssertNotEqual(check.approval, basic.approval)
        XCTAssertEqual(check.fields?["qty0"], "1.")
        XCTAssertEqual(check.fields?["pendingCode"], " X, r ")
        XCTAssertEqual(check.fields?["unverified"], "No power")
        api.request = { [self] path, _ in path == "/jobs/" + s.job ? s.order : s.existing }
        try keep(work, data.adding(["form": form.adding(["pendingCode": " E1"])]))
        do {
            try await work.replaceUnit(check.approval)
            XCTFail("Draft changed")
        } catch {}
        let changed = try XCTUnwrap(work.unitReplacement(s.job))
        try await work.replaceUnit(changed.approval)
        let copy = try api.restore()
        XCTAssertEqual(copy.queue.map { $0.str("method") }, ["PATCH"])
        XCTAssertTrue(copy.drafts.obj(key).str("original").contains("Pressure rising"))
        let moved = copy.drafts.obj(s.target.draft)
        XCTAssertEqual(moved.str("pendingCode"), " E1")
        XCTAssertEqual(moved.str("desc0"), "  Fan cap")
        XCTAssertEqual(moved.str("restored"), "Pressure rising")
        XCTAssertEqual(moved.str("result"), "unverified")
        XCTAssertEqual(moved.str("_evidence"), "\nclear\n\n")
        XCTAssertEqual(moved.str("_fixCount"), "0")
    }
    @MainActor func testAnotherUnitUnknownContentOrSecondDraftCannotMove() async throws {
        let work = try ServiceStub().restore()
        try work.store("/jobs/" + s.job, s.order)
        try work.enqueue([s.refused, s.selection])
        for patch: Record in [
            ["assetId": uuid7()], ["proposal": 3], ["extra": "unknown"], ["fixCount": 1],
            ["technicianStopped": true], ["form": form.adding(["image": "ref"])],
            ["form": form.adding(["parts": [part.adding(["evidence": "ref"])]])],
        ] {
            try keep(work, data.adding(patch))
            XCTAssertNil(work.unitReplacement(s.job))
        }
        try keep(work, data)
        try work.saveDraft(s.source.draft, fields: s.fields)
        XCTAssertNil(work.unitReplacement(s.job))
        try work.saveDraft(s.source.draft, fields: nil)
        try work.enqueue([s.report])
        XCTAssertNil(work.unitReplacement(s.job))
    }
}
