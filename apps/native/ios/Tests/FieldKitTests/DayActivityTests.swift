import XCTest

@testable import FieldKit

final class DayActivityTests: XCTestCase {
    private let visit: Record = ["id": "v", "job_id": "j", "status": "active"]
    private var job: Record {
        [
            "id": "j", "assigned_to": "tech", "version": 2, "status": "in_progress", "asset_id": "a",
            "session": visit,
        ]
    }
    private let symptom: Record = [
        "seq": 1, "kind": "symptom", "id": "first", "created_at": "2026-11-01T07:30:00.120Z",
    ]

    @MainActor func testDetailUsesCopyTimeOnlyForTheCurrentSavedRecord() throws {
        let api = ServiceStub()
        let work = try api.restore()
        try api.storage.save(
            "credentials", work.profile.adding(["tenant": ["id": "team", "time_zone": "America/Los_Angeles"]]))
        try work.restore()
        let fetched: Record = [
            "id": "a", "job_id": "j", "_saved_at": "2026-11-01T07:30:00.120Z",
            "confirmed_at": "2025-01-02T12:00:00Z",
        ]
        let midnight = timestamp("2026-11-02T08:00:00Z")!
        for (page, title) in [
            (Page.job, "Saved job"), (.report, "Saved report"), (.unit, "Saved unit"),
            (.visit, "Saved visit"), (.log, "Saved log"),
        ] {
            let route = Route(page, "a", "j")
            let saved = route.markSaved(fetched)
            XCTAssertTrue(work.savedDetail(route, fetched).isEmpty)
            XCTAssertTrue(work.savedDetail(route, saved, now: midnight).hasPrefix(title + " · 1 Nov 2026, 00:30 "))
            XCTAssertTrue(
                work.savedDetail(route, saved, now: midnight.addingTimeInterval(-1)).hasPrefix(title + " · 00:30 "))
            XCTAssertEqual(work.savedDetail(route, saved.adding(["_saved_at": "bad"])), title)
            XCTAssertTrue(work.savedDetail(Route(page, "other"), saved).isEmpty)
            XCTAssertTrue(work.savedDetail(route, saved.adding(["pending": true])).isEmpty)
            XCTAssertTrue(work.savedDetail(Route(.edit, "a"), saved).isEmpty)
        }
        XCTAssertFalse(Route(.visit, "a", "other").markSaved(fetched).flag("saved"))
        XCTAssertFalse(Route(.reading, "a", "j").markSaved(fetched).flag("saved"))
    }

    @MainActor func testCompanyMidnightAfterA25HourDay() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try api.storage.save(
            "credentials", work.profile.adding(["tenant": ["id": "team", "time_zone": "America/Los_Angeles"]]))
        try work.restore()
        let resume = try XCTUnwrap(work.dayResume(job, visit.adding(["events": [symptom]]), ""))
        let midnight = timestamp("2026-11-02T08:00:00Z")!
        XCTAssertTrue(work.daySavedTime(resume, now: midnight.addingTimeInterval(-1)).hasPrefix("00:30 "))
        XCTAssertTrue(work.daySavedTime(resume, now: midnight).hasPrefix("1 Nov 2026, 00:30 "))
    }

    @MainActor func testOnlyThisVisitsNewerQueuedObservationsAndPhotosCount() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try api.storage.save(
            "credentials", work.profile.adding(["tenant": ["id": "team", "time_zone": "Unknown/Zone"]]))
        try work.restore()
        let snapshot = visit.adding(["events": [symptom.adding(["client_created_at": "2026-11-01T09:55:00Z"])]])
        let now = timestamp("2026-11-01T10:00:00Z")!
        func queued(_ id: String, _ kind: String, _ at: String) -> Record {
            let row = event(id, kind, [:])
            return row.adding(["body": row.obj("body").adding(["client_created_at": at])])
        }
        @MainActor func saved() throws -> String {
            let resume = try XCTUnwrap(work.dayResume(job, snapshot, ""))
            return work.daySavedTime(resume, now: now)
        }
        try work.enqueue([
            queued("other", "note", "2026-11-01T09:50:00Z"), queued("v", "note", "2026-11-01T07:20:00Z"),
        ])
        XCTAssertEqual(try saved(), "07:30 UTC")
        try work.enqueue([queued("v", "note", "2026-11-01T01:55:00-07:00")])
        XCTAssertEqual(try saved(), "08:55 UTC")
        try work.enqueue([queued("v", "photo", "2026-11-01T01:05:00-08:00")])
        XCTAssertEqual(try saved(), "09:05 UTC")
    }

    func testOnlyANewerReadingForTheCurrentCheckCounts() {
        let ref: Record = ["source": "page", "id": "p", "claim": "Test", "verified": true]
        let card: Record = [
            "kind": "test", "title": "Check", "instruction": "Measure voltage", "citations": [ref],
            "expected": ["unit": "VAC", "value": 24] as Record,
        ]
        let validation: Record = ["evidence_reviewed": true, "unverified_claims": false, "escalation": false]
        let payload: Record = ["step_number": 1, "for_seq": 1, "card": card, "validation": validation]
        let step: Record = [
            "kind": "step_card", "seq": 2, "created_at": "2026-11-01T08:00:00Z", "payload": payload,
        ]
        let snapshot = visit.adding(["events": [symptom, step]])
        let draft: Record = ["reading": "22", "_saved_at": "2026-11-01T08:10:00Z"]
        let key = Route(.reading, "v", "j", 2).draft
        XCTAssertEqual(dayActivity(snapshot, [key: draft]), timestamp(draft.str("_saved_at")))
        let photo = change(
            "v", "/sessions/v/events", ["id": "pic", "kind": "photo", "client_created_at": "2026-11-01T08:15:00Z"])
        XCTAssertEqual(dayActivity(sessionView(snapshot, [photo]), [key: draft]), timestamp("2026-11-01T08:15:00Z"))
        for other: Record in [
            [Route(.reading, "v", "j", 1).draft: draft], [Route(.reading, "other", "j", 2).draft: draft],
            [key: ["reading": "22"]],
            [key: draft.adding(["reading": ""])], [key: draft.adding(["_saved_at": "2026-11-01T07:59:00Z"])],
        ] {
            XCTAssertEqual(dayActivity(snapshot, other), timestamp(step.str("created_at")))
        }
    }

    @MainActor func testNoTimeFromACacheRefreshOrUnstampedWork() async throws {
        let work = try ServiceStub().restore()
        let snapshot = visit.adding([
            "_saved_at": "2026-11-01T12:00:00Z", "events": [symptom.adding(["created_at": "invalid"])],
        ])
        try work.enqueue([change("v", "/sessions/v/events", ["id": "photo", "kind": "photo"])])
        let resume = try XCTUnwrap(work.dayResume(job, snapshot, ""))
        XCTAssertEqual(work.daySavedTime(resume), "")
    }
}
