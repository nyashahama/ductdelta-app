import XCTest

@testable import FieldKit

final class UnitReplacementTests: XCTestCase {
    let sample = UnitConflictTestsData()
    @MainActor func testConfirmationRepeatsOnlyTheDifferencesEvenWhenTheSiteNamesMatch() async throws {
        let s = sample
        func checkMatch(_ site: String, _ model: String, _ warning: String?) async throws {
            let work = try ServiceStub().restore()
            try work.store("/jobs/" + s.job, s.order)
            let existing = s.existing.adding([
                "site_id": site, "site_name": "Market", "site_address": "15 Pond", "model_text": model,
            ])
            try work.enqueue([s.refused.adding(["existing_unit": existing]), s.selection])
            let review = try XCTUnwrap(work.unitReplacement(s.job))
            XCTAssertEqual(review.actionLabel, "Use existing unit")
            XCTAssertEqual(
                review.confirmation,
                [warning, review.destination, UnitStrings.replaceLocal].compactMap { $0 }.joined(separator: "\n\n")
            )
        }

        let same = s.entered.str("site_id")
        let other = s.existing.str("site_id")
        try await checkMatch(same, "a1", nil)
        try await checkMatch(other, "A1", "The site differs from your entry.")
        try await checkMatch(same, "B3", "The model differs from your entry.")
        try await checkMatch(other, "B3", "The site and model differ from your entry.")
    }

    @MainActor func testMissingPreviewUsesOnlyTheJobsExactSiteAndStampsTheAddress() async throws {
        let work = try ServiceStub().restore()
        let s = sample
        try work.store("/jobs/" + s.job, s.order)
        var selection = s.selection
        selection.removeValue(forKey: "unit_preview")
        try work.enqueue([s.refused, selection])
        let key = Route(.identify, s.job, "", 1).draft
        var site = ["siteId": uuid7(), "_jobSite": s.job, "mode": "new", "site": "Ridge", "address": "12 Brown"]
        try work.saveDraft(key, fields: site)
        let unknown = try XCTUnwrap(work.unitReplacement(s.job))
        XCTAssertTrue(unknown.entered.str("site_name").isEmpty)
        site["siteId"] = s.entered.str("site_id")
        try work.saveDraft(key, fields: site)
        let review = try XCTUnwrap(work.unitReplacement(s.job))
        XCTAssertEqual(review.entered.str("site_name"), "Ridge")
        XCTAssertEqual(review.entered.str("site_address"), "12 Brown")
        XCTAssertEqual(review.destination, "B3 · S/N 321\nRidge · 10 Brown")
        XCTAssertNotEqual(review.approval, unknown.approval)
        site["address"] = "15 Brown"
        try work.saveDraft(key, fields: site)
        XCTAssertNotEqual(work.unitReplacement(s.job)?.approval, review.approval)
        try work.saveDraft(key, fields: nil)
        let record: Record = [
            "id": s.entered.str("site_id"), "name": "Ridge", "kind": "existing", "address": "19 Brown",
            "version": 2,
        ]
        let raw = String(decoding: try JSONSerialization.data(withJSONObject: record), as: UTF8.self)
        try work.saveDraft("earlier:" + uuid7(), fields: ["name": "site:" + s.job, "original": raw])
        XCTAssertEqual(work.unitReplacement(s.job)?.entered.str("site_address"), "19 Brown")
    }
    @MainActor func testReviewKeepsTypedFieldsAndRejectsAnotherRepairOrChangedWorkOrder() async throws {
        let work = try ServiceStub().restore()
        let s = sample
        try work.store("/jobs/" + s.job, s.order)
        try work.enqueue([s.refused, s.selection])
        let basic = try XCTUnwrap(work.unitReplacement(s.job))
        XCTAssertEqual(basic.entered.str("site_name"), "Market")
        XCTAssertEqual(basic.existing.str("site_name"), "Ridge")
        XCTAssertEqual(basic.target, s.target)
        XCTAssertNil(basic.fields)
        try work.saveDraft(s.source.draft, fields: s.fields)
        let review = try XCTUnwrap(work.unitReplacement(s.job))
        XCTAssertNotEqual(review.approval, basic.approval)
        XCTAssertEqual(review.fields, s.fields)
        try work.saveDraft(s.source.draft, fields: s.fields.merging(["pendingCode": "E9"]) { _, v in v })
        XCTAssertNotEqual(review.approval, work.unitReplacement(s.job)?.approval)
        try work.saveDraft(s.target.draft, fields: s.fields)
        XCTAssertNil(work.unitReplacement(s.job))
        try work.saveDraft(s.target.draft, fields: nil)
        try work.store("/jobs/" + s.job, s.order.adding(["version": 3]))
        XCTAssertNil(work.unitReplacement(s.job))
    }

    @MainActor func testRejectsHiddenDraftFieldsAndUnrelatedWork() async throws {
        let s = sample
        let work = try ServiceStub().restore()
        try work.store("/jobs/" + s.job, s.order)
        try work.enqueue([s.refused, s.selection])
        for extra in [
            ["_plate": "hidden"], ["qty10": "4"], ["accepted": "yes"], ["_fixCount": "1"], ["_evidence": "another"],
            ["unknown": "value"],
        ] {
            try work.saveDraft(s.source.draft, fields: s.fields.merging(extra) { _, v in v })
            XCTAssertNil(work.unitReplacement(s.job), String(describing: extra))
        }
        try work.saveDraft(s.source.draft, fields: nil)
        try work.store("/jobs/" + s.job, s.order.adding(["assigned_to": "someone-else", "version": 3]))
        XCTAssertNil(work.unitReplacement(s.job))
    }

    @MainActor func testRestoreOnlyAnExactManualFirstClose() async throws {
        let s = sample
        let work = try ServiceStub().restore()
        try work.store("/jobs/" + s.job, s.order)
        try work.enqueue([s.refused, s.selection, s.report])
        let review = try XCTUnwrap(work.unitReplacement(s.job))
        XCTAssertEqual(review.fields?["codes"], "E9")
        XCTAssertEqual(review.fields?["action"], "Tightened")
        XCTAssertEqual(review.fields?["restored"], "Running")
        XCTAssertEqual(review.fields?["notes"], "For office")
        XCTAssertEqual(review.fields?["_fixCount"], "0")
        try work.saveDraft(s.source.draft, fields: s.fields)
        XCTAssertNil(work.unitReplacement(s.job))
    }
}

struct UnitConflictTestsData {
    let job = uuid7()
    let entered: Record = [
        "id": uuid7(), "site_id": uuid7(), "manufacturer_text": "North", "model_text": "A1", "serial": "321",
    ]
    let existing: Record = [
        "id": uuid7(), "site_id": uuid7(), "manufacturer_text": "North", "model_text": "B3", "serial": "321",
        "version": 2, "site_version": 3, "site_name": "Ridge", "site_address": "10 Brown",
    ]
    var order: Record {
        ["id": job, "assigned_to": "tech", "version": 2, "status": "open", "reported_fault": "Drip"]
    }
    var refused: Record {
        change(job, "/assets", entered).adding(["status": 409, "error": "Conflict", "existing_unit": existing])
    }
    var selection: Record {
        change(job, "/jobs/" + job, ["asset_id": entered.id], method: "PATCH", version: 2).adding([
            "unit_preview": entered.adding(["site_name": "Market", "site_address": "15 Pond"])
        ])
    }
    var fix: Record {
        [
            "id": uuid7(), "symptom": "Drip", "accepted_brain_conclusion": false, "root_cause": "Seal",
            "action": "Tightened", "service_result": "restored", "notes": "Verification: Running\nFor office",
            "fault_codes": ["E9"], "parts_used": [Record](), "refrigerant": [Record](),
        ]
    }
    var report: Record {
        change(
            job, "/jobs/" + job + "/close",
            ["expected_asset_id": entered.id, "expected_fix_count": 0, "fix_record": fix])
    }
    var source: Route { Route(.repair, job, entered.id, 3) }
    var target: Route { Route(.repair, job, existing.id, 3) }
    let fields = [
        "pendingCode": " X5 ", "parts": "1", "part0": "S", "qty0": "1.", "_fixCount": "0",
        "_evidence": "\nclear\n\n",
    ]
}
