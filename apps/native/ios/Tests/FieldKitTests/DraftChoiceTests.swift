import XCTest

@testable import FieldKit

final class DraftChoiceTests: XCTestCase {
    func testDraftKeysSurviveTitleChanges() throws {
        // These prefixes are persisted by the original iPhone client.
        let prefixes: [(Page, String)] = [
            (.new, "New job"),
            (.start, "Start diagnosis"),
            (.repair, "Repair report"),
            (.edit, "Edit report"),
            (.help, "Ask a lead"),
            (.reply, "Visit question"),
            (.plan, "Follow-up"),
            (.identify, "Identify unit"),
            (.reading, "Meter reading"),
            (.visit, "Diagnosis"),
        ]
        for (page, prefix) in prefixes {
            let key = prefix + "|work|context|7"
            let route = try XCTUnwrap(Route(draft: key))
            XCTAssertEqual(route, Route(page, "work", "context", 7))
            XCTAssertEqual(route.draft, key)
            XCTAssertEqual(DraftChoice(route: route, detail: "").title, page.title)
        }
        XCTAssertEqual(Route(.new).draft, "New job|||0")
        XCTAssertEqual(Route(.day).draft, "")
    }

    private let zone = TimeZone(identifier: "America/New_York")!
    private func job(_ route: Route, _ serial: String, _ seconds: String) -> Record {
        [
            "id": route.id, "version": 2, "assigned_to": "tech", "status": "open", "asset_id": route.context,
            "asset": [
                "id": route.context, "site_name": "Grove Bakery", "site_address": "Private road", "serial": serial,
            ],
            "opened_at": "2026-04-29T13:12:" + seconds + "Z",
        ]
    }

    @MainActor func testMatchBySiteThenSerialThenLocalOpeningTime() async throws {
        let work = try ServiceStub().restore()
        let a = Route(.repair, uuid7(), uuid7(), 2)
        let b = Route(.repair, uuid7(), uuid7(), 2)
        let c = Route(.repair, uuid7(), b.context, 2)
        for (route, serial, seconds) in [(a, "B12", "21"), (b, "B13", "20"), (c, "B13", "22")] {
            try work.store(route.path, job(route, serial, seconds))
            try work.saveDraft(route.draft, fields: ["root_cause": "Private"])
        }
        let choices = work.draftChoices(zone)
        XCTAssertEqual(choices[a.draft]?.detail, "Grove Bakery\nS/N B12")
        XCTAssertEqual(choices[b.draft]?.detail, "Grove Bakery\nS/N B13\nOpened 29 Apr 2026, 09:12:20")
        XCTAssertEqual(choices[c.draft]?.detail, "Grove Bakery\nS/N B13\nOpened 29 Apr 2026, 09:12:22")
        XCTAssertEqual(choices[c.draft]?.route, c)
        XCTAssertEqual(
            choices[c.draft]?.removalContext, "Repair report\nGrove Bakery\nS/N B13\nOpened 29 Apr 2026, 09:12:22")
        XCTAssertNotEqual(choices[c.draft]?.removalContext, choices[b.draft]?.removalContext)
    }

    @MainActor func testUnitChangeAndReassignmentHideBothLabels() async throws {
        let work = try ServiceStub().restore()
        let route = Route(.repair, uuid7(), uuid7(), 2)
        try work.saveDraft(route.draft, fields: ["root_cause": "Private"])
        try work.store(route.path, job(route, "B12", "12"))
        let replacement = Route(.repair, route.id, uuid7(), 3)
        try work.store(route.path, job(replacement, "B13", "12").adding(["version": 3]))
        XCTAssertEqual(work.draftChoices(zone)[route.draft]?.detail, "Unit changed")
        try work.store(route.path, job(replacement, "B13", "12").adding(["version": 4, "assigned_to": "other"]))
        XCTAssertEqual(work.draftChoices(zone)[route.draft]?.detail, "Check job")
        XCTAssertEqual(work.draftChoices(zone)[route.draft]?.removalContext, "Repair report\nCheck job")
    }

    @MainActor func testEditLabelsUseMatchingJobAndLatestReportOnly() async throws {
        let work = try ServiceStub().restore()
        let route = Route(.edit, uuid7(), uuid7(), 2)
        let source = Route(.repair, uuid7(), route.context, 2)
        let closed = job(source, "B12", "13").adding(["status": "closed", "fix_record_id": route.id])
        let report: Record = [
            "id": route.id, "job_id": source.id, "asset_id": route.context, "confirmed_by": "tech", "version": 2,
        ]
        try work.saveDraft(route.draft, fields: ["_editContext": source.id + "||tech", "root_cause": "Private"])
        try work.store(source.path, closed)
        XCTAssertEqual(work.draftChoices(zone)[route.draft]?.detail, "Check report")
        try work.store(route.path, report)
        XCTAssertEqual(work.draftChoices(zone)[route.draft]?.detail, "Grove Bakery\nUnsent edits")
        try work.store(route.path, report.adding(["version": 3]))
        let option = try XCTUnwrap(work.draftChoices(zone)[route.draft])
        XCTAssertEqual(option.detail, "Grove Bakery\nReport changed")
        XCTAssertEqual(option.route, route)
        try work.store(source.path, closed.adding(["assigned_to": "other", "version": 3]))
        XCTAssertEqual(work.draftChoices(zone)[route.draft]?.detail, "Check report")
    }

    @MainActor func testMalformedEntriesCannotNavigateOrHideValidWork() async throws {
        let work = try ServiceStub().restore()
        let bad = [
            Route(.visit, "../help", uuid7()).draft, Route(.reading, uuid7(), uuid7(), 0).draft, "Day|||0",
            "unknown",
        ]
        for key in bad { try work.saveDraft(key, fields: ["reading": "11", "unit": "V"]) }
        let form = Route(.new)
        try work.saveDraft(form.draft, fields: ["fault": "Private", "site": "New location", "address": "Private"])
        let choices = work.draftChoices(zone)
        for key in bad {
            XCTAssertNotNil(choices[key])
            XCTAssertNil(choices[key]?.route)
        }
        XCTAssertEqual(choices[form.draft]?.detail, "New location")
        XCTAssertEqual(choices[form.draft]?.route, form)
    }

    @MainActor func testLabelsRequireTheSameCompanyAndAnActiveAssignment() async throws {
        let route = Route(.repair, uuid7(), uuid7(), 2)
        let saved = job(route, "B12", "13")
        let changes: [Record] = [
            ["tenant_id": "other"],
            ["pending_creation": uuid7(), "assigned_to": "other"],
            ["asset": saved.obj("asset").adding(["tenant_id": "other"])],
            ["session": ["id": uuid7(), "job_id": route.id, "tenant_id": "other"]],
            ["assignee": ["id": "tech", "active": false] as Record],
            ["assignee": ["id": "tech", "active": true, "tenant_id": "other"] as Record],
        ]
        for change in changes {
            let work = try ServiceStub().restore()
            try work.store(route.path, saved.adding(change))
            try work.saveDraft(route.draft, fields: ["notes": "Private"])
            XCTAssertEqual(work.draftChoices(zone)[route.draft]?.removalContext, "Repair report\nCheck job")
        }
    }

    @MainActor func testPendingJobStillShowsItsSiteAfterRestart() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let route = Route(.identify, uuid7(), "", 1)
        try work.queueNewJob(["site": "North", "address": "Private road"], id: route.id)
        let restored = try service.restore()
        XCTAssertEqual(restored.draftChoices(zone)[route.draft]?.detail, "North")
        XCTAssertTrue(try service.restore("other").draftChoices(zone).isEmpty)
    }

    @MainActor func testIdenticalReviewsAreDistinctWithoutExposingPrivateWork() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let a = Route(.plan, uuid7(), uuid7(), 2)
        let b = Route(.plan, a.id, a.context, 10)
        try work.store("/jobs/" + a.id, job(a, "B12", "13").adding(["version": 10]))
        try work.saveDraft(b.draft, fields: ["summary": "New private note"])
        try work.saveDraft(a.draft, fields: ["summary": "Old private note"])
        XCTAssertEqual(orderedDraftKeys(work.drafts), [a.draft, b.draft])
        let choices = work.draftChoices(zone)
        XCTAssertEqual(choices[a.draft]?.removalContext, "Follow-up\nGrove Bakery\nS/N B12\nDraft 1 of 2")
        XCTAssertEqual(choices[b.draft]?.removalContext, "Follow-up\nGrove Bakery\nS/N B12\nDraft 2 of 2")
        XCTAssertEqual(try service.restore().draftChoices(zone), choices)
        try work.discardDraft(XCTUnwrap(work.draftRemoval(a.draft)))
        XCTAssertEqual(work.draftChoices(zone)[b.draft]?.detail, "Grove Bakery")
        XCTAssertEqual(work.drafts.obj(b.draft).str("summary"), "New private note")
    }

    @MainActor func testUnavailableAndDamagedCopiesHaveSeparateDiscardLabels() async throws {
        let work = try ServiceStub().restore()
        let a = Route(.edit, uuid7(), uuid7(), 2)
        let b = Route(.edit, uuid7(), uuid7(), 2)
        let keys = [a.draft, b.draft, "broken one", "broken two"]
        for key in keys { try work.saveDraft(key, fields: ["notes": "Private"]) }
        let choices = work.draftChoices(zone)
        XCTAssertEqual(Set(choices.values.map(\.removalContext)).count, keys.count)
        XCTAssertTrue(choices.values.allSatisfy { !$0.removalContext.contains("Private") })
        XCTAssertNil(choices["broken one"]?.route)
        XCTAssertEqual(choices[a.draft]?.route, a)
    }
}
