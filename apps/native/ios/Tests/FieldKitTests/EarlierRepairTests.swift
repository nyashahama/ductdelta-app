import XCTest

@testable import FieldKit

final class EarlierRepairTests: XCTestCase {
    private let jobID = uuid7(), unitID = uuid7(), visitID = uuid7()
    private var source: Route { Route(.repair, jobID, unitID, 2) }
    private var target: Route { Route(.repair, jobID, unitID, 3) }
    private var visit: Record { ["id": visitID, "job_id": jobID, "status": "active", "events": [] as [Record]] }
    private var job: Record {
        [
            "id": jobID, "assigned_to": "tech", "status": "in_progress", "version": 3, "asset_id": unitID,
            "asset": ["id": unitID, "serial": "S123", "site_name": "Grove Bakery"], "session": visit,
            "fix_record_ids": [] as [String],
        ]
    }
    private let form = [
        "notes": "Compressor rattling", "symptom": "First symptom", "action": "Changed cap", "result": "restored",
        "restored": "Voltage normal", "parts": "1", "part0": "CAP", "qty0": "1.", "pendingCode": "E-",
        "_fixCount": "0", "_evidence": "\nclear\n\n",
    ]
    @MainActor func testAStartedDiagnosisMustNotConsumeAManualReportByOpeningIt() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        api.request = { [self] path, _ in path == source.path ? job : visit }
        try work.saveDraft(source.draft, fields: form)
        let model = FieldModel(workspace: work, specs: [:])
        try await model.open(source)
        XCTAssertFalse(model.repairReady)
        XCTAssertEqual(work.drafts[source.draft] as? [String: String], form)
        XCTAssertTrue(work.queue.isEmpty)
        XCTAssertNil(work.drafts[target.draft])
    }

    @MainActor func testDraftWithoutAUnitOpensTheJobAndKeepsTheRepairReadOnly() async throws {
        let work = try ServiceStub().restore()
        let order: Record = ["id": jobID, "assigned_to": "tech", "status": "open", "version": 1]
        try work.saveDraft(source.draft, fields: form)
        try work.saveDraft(
            Route(.identify, jobID, "", 1).draft,
            fields: [
                "_jobSite": jobID, "mode": "new", "site": "West Bakery",
            ])
        try work.store(source.path, order)
        try work.restore()
        let option = try XCTUnwrap(work.draftChoices(.gmt)[source.draft])
        XCTAssertEqual(option.detail, "West Bakery\nCheck unit")
        XCTAssertEqual(option.route, Route(.job, jobID))
        XCTAssertEqual(work.repairLinks(order).earlier, [source])
        let review = try XCTUnwrap(work.earlierRepair(source))
        XCTAssertTrue(review.text.contains("Quantity 1."))
        XCTAssertTrue(review.text.contains("Compressor rattling"))
        XCTAssertFalse(review.canMove)
        XCTAssertThrowsError(try work.adoptEarlierRepair(review))
        let changed = order.adding(["version": 2, "assigned_to": "other"])
        try work.store(source.path, changed)
        XCTAssertTrue(work.repairLinks(changed).earlier.isEmpty)
        XCTAssertNil(work.earlierRepair(source))
        XCTAssertEqual(work.draftChoices(.gmt)[source.draft]?.detail, "Check job")
        XCTAssertEqual(work.drafts[source.draft] as? [String: String], form)
        XCTAssertTrue(work.queue.isEmpty)
    }

    @MainActor private func stage(_ selected: Route? = nil) throws -> Workspace {
        let work = try ServiceStub().restore()
        try work.store(source.path, job)
        try work.store("/sessions/" + visitID, visit)
        try work.saveDraft((selected ?? source).draft, fields: form)
        return work
    }

    @MainActor func testMoveIsExplicitAndKeepsUnfinishedInputAcrossRestart() async throws {
        for selected in [source, target] {
            let work = try stage(selected)
            let review = try XCTUnwrap(work.earlierRepair(selected))
            XCTAssertTrue(review.canMove)
            XCTAssertTrue(review.sameUnit)
            for text in ["First symptom", "Compressor rattling", "E-", "Quantity 1.", "Voltage normal"] {
                XCTAssertTrue(review.text.contains(text))
            }
            XCTAssertEqual(try work.adoptEarlierRepair(review), target)
            XCTAssertThrowsError(try work.adoptEarlierRepair(review))
            try work.restore()
            let saved = work.drafts.obj(target.draft)
            for key in ["symptom", "notes", "action", "part0", "qty0", "pendingCode", "_fixCount"] {
                XCTAssertEqual(saved.str(key), form[key])
            }
            for key in ["result", "accepted", "proposal", "after"] { XCTAssertNil(saved[key]) }
            XCTAssertTrue(saved.str("_evidence").hasPrefix(visitID + "\n"))
            XCTAssertNil(work.earlierRepair(target))
            XCTAssertNil(work.drafts[source.draft])
            XCTAssertTrue(work.queue.isEmpty)
        }
    }

    @MainActor func testDestinationEditClockAndSessionRacesKeepBothDrafts() async throws {
        let work = try stage()
        let review = try XCTUnwrap(work.earlierRepair(source))
        try work.saveDraft(target.draft, fields: ["_evidence": visitID + "\nclear\n\n", "action": "New work"])
        XCTAssertThrowsError(try work.adoptEarlierRepair(review))
        let both = try XCTUnwrap(work.earlierRepair(source))
        XCTAssertTrue(both.currentDraft)
        XCTAssertFalse(both.canMove)
        XCTAssertEqual(work.drafts.obj(target.draft).str("action"), "New work")
        try work.saveDraft(target.draft, fields: nil)
        try work.saveDraft(source.draft, fields: (form as Record).adding(["action": "Changed work"]))
        XCTAssertThrowsError(try work.adoptEarlierRepair(review))
        let revised = try XCTUnwrap(work.earlierRepair(source))
        try work.restore()
        XCTAssertThrowsError(try work.adoptEarlierRepair(revised))
        let signedIn = try XCTUnwrap(work.earlierRepair(source))
        try work.store(
            "/sessions/" + visitID, visit.adding(["events": [["seq": 1, "kind": "note", "id": uuid7()] as Record]]))
        XCTAssertThrowsError(try work.adoptEarlierRepair(signedIn))
        XCTAssertNil(work.drafts[target.draft])
        XCTAssertEqual(work.drafts.obj(source.draft).str("action"), "Changed work")
        XCTAssertTrue(work.queue.isEmpty)
    }

    @MainActor func testReopeningReassignmentGuidanceAndPendingEventsCannotMove() async throws {
        let work = try stage()
        let review = try XCTUnwrap(work.earlierRepair(source))
        let other = uuid7()
        for update: Record in [
            ["asset_id": other, "asset": ["id": other]], ["fix_record_ids": [uuid7()]], ["assigned_to": "other"],
        ] {
            try work.store(source.path, job.adding(update))
            XCTAssertThrowsError(try work.adoptEarlierRepair(review))
            if update["assigned_to"] != nil {
                XCTAssertNil(work.earlierRepair(source))
            } else {
                XCTAssertFalse(try XCTUnwrap(work.earlierRepair(source)).canMove)
            }
        }
        try work.store(source.path, job)
        try work.saveDraft(
            source.draft, fields: (form as Record).adding(["proposal": "Old recommendation", "accepted": "yes"]))
        let retired = try XCTUnwrap(work.earlierRepair(source))
        XCTAssertFalse(retired.canMove)
        XCTAssertFalse(retired.text.contains("Old recommendation"))
        XCTAssertFalse(retired.text.contains("CAP"))
        try work.saveDraft(source.draft, fields: form)
        try work.enqueue([event(visitID, "note", ["text": "Check fan"])])
        XCTAssertFalse(try XCTUnwrap(work.earlierRepair(source)).canMove)
        XCTAssertThrowsError(try work.adoptEarlierRepair(review))
        XCTAssertEqual(work.drafts[source.draft] as? [String: String], form)
        XCTAssertNil(work.drafts[target.draft])
    }

    func testLegacyCountRequiresUnrepairedJob() {
        let legacy = form.filter { $0.key != "_fixCount" }
        XCTAssertTrue(repairMatches(legacy, job))
        let first = uuid7()
        let repaired = job.adding(["fix_record_ids": [first], "fix_record_id": first])
        XCTAssertFalse(repairMatches(legacy, repaired))
        XCTAssertTrue(repairMatches((form as Record).adding(["_fixCount": "1"]), repaired))
        XCTAssertFalse(
            repairMatches((form as Record).adding(["_fixCount": "1"]), repaired.adding(["fix_record_id": uuid7()])))
    }

    @MainActor func testRepairLinksAndSymptomsDistinguishBothDrafts() async throws {
        let work = try stage()
        XCTAssertTrue(try XCTUnwrap(work.draftChoices(.gmt)[source.draft]).detail.contains("Earlier repair draft"))
        let initial = work.repairLinks(job)
        XCTAssertEqual(initial.earlier, [source])
        XCTAssertEqual(initial.title, "Record repair")
        try work.saveDraft(target.draft, fields: ["_evidence": visitID + "\nclear\n\n", "notes": "Current"])
        XCTAssertEqual(work.repairLinks(job).title, "Resume repair draft")
        XCTAssertEqual(work.repairLinks(job).earlier, [source])
        let details = visit.adding(["events": [["kind": "symptom", "payload": ["text": "Fan stopped"]] as Record]])
        XCTAssertEqual(reportSymptom(job, details, form).reference, "Fan stopped")
        XCTAssertTrue(reportSymptom(job, details, form).editable)
        XCTAssertEqual(reportSymptom(job, details, ["symptom": "  Fan stopped "]).reference, "")
        XCTAssertFalse(reportSymptom(job, details, [:]).editable)
        XCTAssertEqual(reportSymptom(job, details, ["symptom": ""]).hint, "Use diagnosis symptom")
        XCTAssertTrue(reportSymptom(job, details.adding(["job_id": "other"]), form).reference.isEmpty)
    }
}
