import XCTest

@testable import FieldKit

final class QueuedReportTests: XCTestCase {
    private let unit: Record = [
        "id": "unit", "manufacturer_text": "Field", "model_text": "T2", "serial": "A1", "site_address": "Private",
    ]
    private var job: Record {
        [
            "id": "job", "status": "open", "version": 1, "assigned_to": "tech", "asset_id": "unit",
            "asset": unit, "reported_fault": "Fan noise",
        ]
    }
    private func close(_ guided: Bool = false, _ extra: Record = [:]) -> Record {
        let fix: Record = [
            "id": "hidden-fix", "root_cause": "Loose  grille", "action": "Secured\ngrille",
            "accepted_brain_conclusion": guided,
            "service_result": "restored", "notes": "Verification: Ran twice\nTeam only",
            "fault_codes": ["F1", "F2"],
            "parts_used": [["part_number": "SC", "quantity": 2, "description": "Screw"] as Record],
            "refrigerant": [["refrigerant": "R-410A", "recovered_lb": 0.25, "charged_lb": 0] as Record],
        ]
        var body: Record = guided ? [:] : ["expected_asset_id": "unit", "expected_fix_count": 0]
        body["fix_record"] = fix.adding(extra)
        return change(guided ? "visit" : "job", guided ? "/sessions/visit/close" : "/jobs/job/close", body)
    }

    @MainActor func testOfficeCopyMatchesTheSavedPreviewAndRechecksAssignment() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let row = close()
        try work.store("/jobs/job", job)
        try work.enqueue([row])
        let again = try api.restore()
        let shown = try XCTUnwrap(again.queuedReport(row.id))
        XCTAssertEqual(
            shown.office,
            """
            Unit: Field T2 (S/N A1)
            Symptom: Fan noise
            Fault codes: F1, F2
            Root cause: Loose grille
            Action taken: Secured grille
            Service at visit: Repaired and checked
            Parts used: SC (Screw) x2
            Refrigerant: R-410A recovered 0.25 lb / charged 0 lb
            Notes: Verification: Ran twice Team only
            """)
        XCTAssertEqual(again.queuedOffice(shown), shown.office)
        XCTAssertNil(try api.restore("other").queuedOffice(shown))
        for changed: Record in [
            ["assigned_to": "other"], ["asset_id": "other", "asset": unit.adding(["id": "other"])],
            ["fix_record_ids": ["confirmed"]], ["tenant_id": "other"],
        ] {
            let fresh = try ServiceStub().restore()
            try fresh.store("/jobs/job", job.adding(changed).adding(["version": 2]))
            try fresh.enqueue([row])
            XCTAssertNil(fresh.queuedReport(row.id))
        }
        try again.discard("job")
        XCTAssertNil(again.queuedOffice(shown))
    }

    @MainActor func testGuidedPreviewChecksEvidenceAndRequiresTheMatchingVisit() async throws {
        let work = try ServiceStub().restore()
        let row = close(true, ["notes": "Verification: Test failed.\nKeep notes"])
        let session: Record = [
            "id": "visit", "job_id": "job", "status": "active", "equipment_at_start": ["id": "unit"],
        ]
        try work.store("/jobs/job", job.adding(["status": "in_progress", "session": session]))
        try work.store(
            "/sessions/visit",
            session.adding(["events": [["kind": "symptom", "seq": 1, "payload": ["text": "Rattle"]] as Record]]))
        try work.enqueue([row])
        let shown = try XCTUnwrap(work.queuedReport(row.id))
        XCTAssertTrue(shown.office.contains("Symptom: Rattle"))
        XCTAssertTrue(shown.office.contains("Service at visit: Needs review"))
        XCTAssertTrue(shown.office.contains("Verification: Test failed. Keep notes"))
        XCTAssertFalse(shown.office.contains("Repaired and checked"))
        try work.store("/sessions/visit", session.adding(["status": "closed"]))
        XCTAssertNil(work.queuedOffice(shown))
    }

    @MainActor func testNewOfflineAssignmentRequiresAnUnrefusedFirstUnit() async throws {
        let creation = change("job", "/jobs", ["id": "job", "reported_fault": "Noise"])
        let link = change("job", "/jobs/job", ["asset_id": "unit"], method: "PATCH", version: 1).adding([
            "unit_preview": unit
        ])
        let row = close(false, ["service_result": "unverified", "notes": "Verification: Site locked"])
        let work = try ServiceStub().restore()
        try work.enqueue([creation, link, row])
        let shown = try XCTUnwrap(work.queuedReport(row.id))
        XCTAssertTrue(shown.office.contains("Symptom: Noise"))
        XCTAssertTrue(shown.office.contains("Service at visit: Unable to verify"))
        let held = try ServiceStub().restore()
        try held.enqueue([creation, link.adding(["error": "Review", "status": 409]), row])
        XCTAssertNil(held.queuedReport(row.id))
    }

    @MainActor func testRefusalsAndConfirmedReportsNeverUsePendingCopy() async throws {
        for extra: Record in [
            ["error": "Review", "status": 409], ["status": 403], ["path": "/v1/jobs/other/close"],
            ["method": "PATCH"],
        ] {
            let work = try ServiceStub().restore()
            let row = close().adding(extra)
            try work.store("/jobs/job", job)
            try work.enqueue([row])
            XCTAssertNil(work.queuedReport(row.id))
        }
        let work = try ServiceStub().restore()
        let row = close(false, ["symptom": "Rattle", "notes": String(repeating: "🧰", count: 1501)])
        try work.store("/jobs/job", job)
        try work.enqueue([row])
        let shown = try XCTUnwrap(work.queuedReport(row.id))
        XCTAssertEqual(shown.office.unicodeScalars.count, 1500)
        XCTAssertTrue(shown.office.hasSuffix("…") && shown.office.contains("Symptom: Rattle"))
        try work.store(
            "/fix-records/hidden-fix", ["id": "hidden-fix", "job_id": "job", "asset_id": "unit", "version": 1])
        XCTAssertNil(work.queuedOffice(shown))
    }
}
