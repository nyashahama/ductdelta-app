import XCTest

@testable import FieldKit

final class CheckCorrectionTests: XCTestCase {
    private let job: Record = [
        "id": "job", "status": "open", "version": 3, "assigned_to": "tech", "asset_id": "unit",
        "asset": ["id": "unit", "site_name": "Depot", "serial": "A201", "site_address": "Private road"],
        "fix_record_ids": ["prior"],
    ]
    private let visit: Record = [
        "id": "visit", "job_id": "job", "status": "active", "equipment_at_start": ["id": "unit"],
    ]
    private let reading = "Repair check (step 3, ref 5): 1 Pa before, 2 Pa after.\n"
    private func refused(_ guided: Bool = false, _ extra: Record = [:]) -> Record {
        let fix: Record = [
            "id": "hidden-fix", "symptom": "Noise", "root_cause": "Grille", "action": "Secured grille",
            "service_result": "restored",
            "notes": (guided ? reading : "") + "Verification: Test failed.\nAsk lead\n  Keep spacing",
            "accepted_brain_conclusion": guided, "fault_codes": ["F1"],
            "parts_used": [["part_number": "SC-10", "quantity": 2] as Record],
            "refrigerant": [["refrigerant": "R-410A", "recovered_lb": 0.25, "charged_lb": 0] as Record],
        ]
        var body: Record = guided ? [:] : ["expected_asset_id": "unit", "expected_fix_count": 1]
        body["fix_record"] = fix.adding(extra)
        return change(guided ? "visit" : "job", guided ? "/sessions/visit/close" : "/jobs/job/close", body)
            .adding(["status": 422, "error": "Review"])
    }

    @MainActor func testOfflineCorrectionRechecksOwnerAndKeepsQueuePosition() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let first = change("new", "/jobs", ["id": "new", "reported_fault": "Leaks"])
        let last = change("end", "/jobs", ["id": "end", "reported_fault": "Smoke"])
        let refused = refused()
        try work.store("/jobs/job", job)
        try work.enqueue([first, refused, last])
        let review = try XCTUnwrap(work.correction(refused.id))
        XCTAssertNil(work.correction(refused.id, job: "other"))
        XCTAssertEqual(work.corrections(for: "job"), [review])
        XCTAssertEqual(try api.restore().queue.map(\.id), [first.id, refused.id, last.id])
        XCTAssertThrowsError(try work.correct(review, work.epoch + 1, "unverified", "Site closed"))
        try work.store("/jobs/job", job.adding(["version": 4]))
        XCTAssertThrowsError(try work.correct(review, work.epoch, "unverified", "Site closed"))
        let current = try XCTUnwrap(work.correction(refused.id))
        try work.correct(current, work.epoch, "unverified", "Site closed")
        XCTAssertThrowsError(try work.correct(current, work.epoch, "unverified", "Site closed"))
        let again = try api.restore()
        XCTAssertEqual(again.queue.count, 3)
        XCTAssertEqual(again.queue.first?.id, first.id)
        XCTAssertEqual(again.queue.last?.id, last.id)
        XCTAssertNotEqual(again.queue[1].id, refused.id)
        XCTAssertEqual(again.queue[1].obj("body").obj("fix_record").str("service_result"), "unverified")
        XCTAssertTrue(again.corrections().isEmpty)
    }

    @MainActor func testOpeningCloseShowsMatchingRefusalWithoutReplacingItUntilSave() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let row = refused()
        try work.store("/jobs/job", job)
        try work.enqueue([row])
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        try await model.open(Route(.sync))
        try await model.open(Route(.repair, "job", "unit", 3))
        XCTAssertEqual(model.route, Route(.correct, row.id, "job"))
        XCTAssertTrue(model.field("result").isEmpty)
        model.set("result", "restored")
        model.set("restored", "Checked airflow")
        model.back()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.route, Route(.sync))
        XCTAssertEqual(work.queue.first?.id, row.id)
        try await model.open(Route(.correct, row.id, "job"))
        XCTAssertTrue(model.field("result").isEmpty)
        XCTAssertTrue(model.field("restored").isEmpty)
        model.set("result", "unverified")
        model.set("unverified", "Access ended")
        try await model.saveCorrection()
        let correctedID = try XCTUnwrap(work.queue.first?.id)
        XCTAssertNotEqual(correctedID, row.id)
        XCTAssertEqual(model.route, Route(.sync, correctedID))
        XCTAssertEqual(work.queue.count, 1)
        XCTAssertEqual(work.queue.first?.obj("body").obj("fix_record").str("service_result"), "unverified")
        XCTAssertTrue(work.drafts.isEmpty)
        XCTAssertNil(model.correction)
    }

    @MainActor func testGuidedCorrectionFindsOnlyTheActiveVisit() async throws {
        let work = try ServiceStub().restore()
        let row = refused(true)
        try work.store("/jobs/job", job.adding(["status": "in_progress", "session": visit]))
        try work.store("/sessions/visit", visit)
        try work.enqueue([row])
        XCTAssertEqual(work.correction(row.id)?.job, "job")
        XCTAssertEqual(work.corrections(for: "job").first?.session, "visit")
        try work.store("/sessions/visit", visit.adding(["status": "closed"]))
        XCTAssertNil(work.correction(row.id))
    }

    func testCorrectionOnlyReplacesEvidenceAndIDsOnce() throws {
        for guided in [false, true] {
            let row = refused(guided)
            let detail = guided ? visit : [:]
            let current = guided ? job.adding(["status": "in_progress", "session": visit]) : job
            let review = try XCTUnwrap(checkCorrection(row, [row], "tech", current, detail))
            XCTAssertEqual(review.site, "Depot")
            XCTAssertEqual(review.serial, "A201")
            for value in ["Needs review", "Secured grille", "Test failed.", "SC-10"] {
                XCTAssertTrue(review.text.contains(value))
            }
            for value in ["Private road", "hidden-fix", row.id] { XCTAssertFalse(review.text.contains(value)) }
            let next = try XCTUnwrap(
                correctedCheck(review, [row], "tech", current, detail, "unverified", "Access\n  ended"))
            let original = row.obj("body")
            let fix = next.obj("body").obj("fix_record")
            XCTAssertNotEqual(row.id, next.id)
            XCTAssertNotEqual(fix.id, "hidden-fix")
            XCTAssertEqual(next.str("idempotency_key"), next.id)
            XCTAssertEqual(next.str("path"), row.str("path"))
            XCTAssertNil(next["error"])
            XCTAssertNil(next["status"])
            let expected = original.obj("fix_record").adding([
                "id": fix.id, "service_result": "unverified",
                "notes": (guided ? reading : "") + "Verification: Access ended\nAsk lead\n  Keep spacing",
            ])
            XCTAssertEqual(
                try JSONSerialization.data(withJSONObject: next.obj("body"), options: .sortedKeys),
                try JSONSerialization.data(
                    withJSONObject: original.adding(["fix_record": expected]), options: .sortedKeys))
            XCTAssertNil(correctedCheck(review, [next], "tech", current, detail, "restored", "Ran twice"))
        }
    }

    func testRefusesOtherRequestsAndWorkingChecks() {
        let row = refused()
        for extra: Record in [
            ["status": 408], ["status": 409], ["status": 412], ["code": "conflict"], ["blob": "photo"],
            ["method": "PATCH"],
            ["idempotency_key": "other"], ["path": "/v1/jobs/other/close"],
            ["body": row.obj("body").adding(["unknown": 1])],
        ] {
            XCTAssertFalse(refusedCheck(row.adding(extra)))
        }
        for extra: Record in [
            ["unknown": 1], ["fault_codes": [1]], ["parts_used": [["number": 1]]], ["notes": reading],
            ["notes": reading + "Verification: Passed"], ["service_result": "unknown"],
        ] {
            XCTAssertFalse(refusedCheck(refused(true, extra)))
        }
    }

    func testRechecksSnapshotOwnerAndAssignment() throws {
        let row = refused()
        let review = try XCTUnwrap(checkCorrection(row, [row], "tech", job))
        let changed = row.adding(["body": refused(false, ["id": "other-fix"]).obj("body")])
        XCTAssertNil(correctedCheck(review, [changed], "tech", job, [:], "restored", "Ran twice"))
        XCTAssertNil(
            correctedCheck(review, [row], "tech", job.adding(["version": 4]), [:], "restored", "Ran twice"))
        for rows in [
            [row, row], [row.adding(["error": "Changed"])], [row, change("job", "/jobs/job/cancel", [:])],
        ] {
            XCTAssertNil(correctedCheck(review, rows, "tech", job, [:], "restored", "Ran twice"))
        }
        XCTAssertNil(
            correctedCheck(
                review, [row], "other", job.adding(["assigned_to": "other"]), [:], "restored", "Ran twice"))
        for extra: Record in [
            ["asset_id": "other"], ["fix_record_ids": ["new", "prior"]], ["status": "closed"], ["session": visit],
        ] {
            XCTAssertNil(checkCorrection(row, [row], "tech", job.adding(extra)))
        }
        let guided = refused(true)
        let current = job.adding(["session": visit, "status": "in_progress"])
        for extra: Record in [["id": "other"], ["status": "closed"], ["equipment_at_start": ["id": "other"]]] {
            XCTAssertNil(checkCorrection(guided, [guided], "tech", current, visit.adding(extra)))
        }
    }

    func testRequiresFreshValidEvidenceEvenWithAReading() throws {
        let current = job.adding(["session": visit, "status": "in_progress"])
        for row in [
            refused(true),
            refused(true, ["notes": "Verification: Test failed.\n" + String(repeating: "x", count: 3990)]),
        ] {
            let review = try XCTUnwrap(checkCorrection(row, [row], "tech", current, visit))
            for (choice, text) in [
                ("", "Passed"), ("restored", ""), ("restored", "Test failed."), ("unverified", "N/A"),
                ("unverified", "Test failed."), ("restored", "Runs\0"),
                ("restored", String(repeating: "x", count: 501)),
            ] {
                XCTAssertNil(correctedCheck(review, [row], "tech", current, visit, choice, text))
            }
            let replacement = correctedCheck(review, [row], "tech", current, visit, "restored", "Ran twice")
            XCTAssertEqual(replacement != nil, row.obj("body").obj("fix_record").str("notes").hasPrefix(reading))
        }
    }

    func testRefusedEndingKeepsTheOriginalDraftSelection() throws {
        let row = refused().adding(["end_job": "job", "end_asset": "unit", "end_drafts": ["k": "original"]])
        let review = try XCTUnwrap(checkCorrection(row, [row], "tech", job))
        let corrected = try XCTUnwrap(correctedCheck(review, [row], "tech", job, [:], "restored", "Ran twice"))
        XCTAssertEqual(corrected.obj("end_drafts").str("k"), "original")
        XCTAssertEqual(corrected.str("end_job"), "job")
        XCTAssertEqual(corrected.str("end_asset"), "unit")
        for key in ["end_job", "end_asset"] {
            let changed = row.adding([key: "other"])
            XCTAssertNil(checkCorrection(changed, [changed], "tech", job))
        }
    }
}
