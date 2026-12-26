import XCTest

@testable import FieldKit

final class CacheOrderingTests: XCTestCase {
    private let storage = TestStorage()
    private func open() -> ReadCache { ReadCache(storage, "cache", "tech") }
    private let visit: Record = ["id": "visit", "job_id": "work", "status": "active"]
    private let report: Record = ["id": "report", "job_id": "work", "version": 1]
    private let job: Record = ["id": "work", "version": 1, "assigned_to": "tech"]

    func testVisitRefusalAfterEarlierReadCommitsAlsoRemovesRepliesAndSummary() throws {
        let cache = open()
        try cache.write("/jobs/work", job.adding(["session": visit]))
        try cache.write("/sessions/visit/help", ["requests": [["id": "answer"]]])
        try cache.write("/fix-records/report", report)
        let read = cache.begin()
        let stream = cache.begin()
        try cache.write("/sessions/visit", visit, ticket: read)
        try cache.invalidate("/sessions/visit", stream)
        XCTAssertTrue(try cache.read("/sessions/visit").isEmpty)
        let again = open()
        XCTAssertTrue(try again.read("/sessions/visit").isEmpty)
        XCTAssertTrue(try again.read("/sessions/visit/help").isEmpty)
        let parent = try again.read("/jobs/work")
        XCTAssertEqual(parent.id, "work")
        XCTAssertTrue(parent.obj("session").isEmpty)
        XCTAssertEqual(try again.read("/fix-records/report").id, "report")
    }

    func testJobRefusalAfterEarlierDayReadRemovesItsSavedChildren() throws {
        let cache = open()
        try cache.write("/sessions/visit", visit)
        try cache.write("/fix-records/report", report)
        try cache.write("/sessions/other", ["id": "other", "job_id": "second"])
        let day = cache.begin()
        let denied = cache.begin()
        try cache.write(dayPath, ["items": [job, job.adding(["id": "second"])]], ticket: day)
        try cache.invalidate("/jobs/work", denied)
        let again = open()
        for path in ["/jobs/work", "/sessions/visit", "/fix-records/report"] {
            XCTAssertTrue(try again.read(path).isEmpty, path)
        }
        XCTAssertEqual(try again.read(dayPath).rows("items").map(\.id), ["second"])
        XCTAssertEqual(try again.read("/sessions/other").id, "other")
    }

    func testLocalDayRewriteCannotRenewAccessToAnUnrelatedJob() throws {
        let cache = open()
        try cache.write(dayPath, ["items": [job]], ticket: cache.begin())
        let denied = cache.begin()
        let changed = job.adding(["id": "second", "version": 2])
        try cache.write("/jobs/second", changed)
        try cache.write(dayPath, ["items": [job, changed]])
        try cache.invalidate("/jobs/work", denied)
        XCTAssertEqual(try open().read(dayPath).rows("items").map(\.id), ["second"])
    }

    func testEarlierDetailAndReportReadsCannotOverrideNewerRefusals() throws {
        let cache = open()
        for (path, row) in [("/fix-records/report", report), ("/jobs/work", job)] {
            let read = cache.begin()
            let denied = cache.begin()
            try cache.write(path, row, ticket: read)
            try cache.invalidate(path, denied)
            XCTAssertTrue(try open().read(path).isEmpty, path)
        }
    }

    func testEqualVersionReadRenewsAccessWithoutReplacingDetailsOrDelayingNextWrite() throws {
        let cache = open()
        for (path, row) in [("/fix-records/report", report), ("/jobs/work", job)] {
            let first = cache.begin()
            let denied = cache.begin()
            let confirmed = cache.begin()
            try cache.write(path, row.adding(["notes": "saved"]), ticket: first)
            let next = cache.begin()
            XCTAssertEqual(try cache.write(path, row, ticket: confirmed).str("notes"), "saved")
            try cache.invalidate(path, denied)
            XCTAssertEqual(try open().read(path).str("notes"), "saved", path)
            try cache.write(path, row.adding(["notes": "updated"]), ticket: next)
            XCTAssertEqual(try open().read(path).str("notes"), "updated", path)
        }
    }

    func testEqualVersionDayRowConfirmsOnlyItsJobAfterWholePageSucceeds() throws {
        let cache = open()
        let first = cache.begin()
        let denied = cache.begin()
        let day = cache.begin()
        let other = job.adding(["id": "other"])
        try cache.write("/jobs/work", job.adding(["session": visit]), ticket: first)
        try cache.write("/jobs/other", other, ticket: first)
        XCTAssertThrowsError(try cache.write(dayPath, ["items": [other, other]], ticket: day))
        try cache.write(dayPath, ["items": [job]], ticket: day)
        try cache.invalidate("/jobs/work", denied)
        try cache.invalidate("/jobs/other", denied)
        let again = open()
        XCTAssertEqual(try again.read(dayPath).rows("items").first?.obj("session").id, "visit")
        XCTAssertTrue(try again.read("/jobs/other").isEmpty)
    }

    func testEqualVersionConfirmationCannotHideLaterRefusal() throws {
        let cache = open()
        for (path, row) in [("/fix-records/report", report), ("/jobs/work", job)] {
            let first = cache.begin()
            let confirmed = cache.begin()
            let denied = cache.begin()
            try cache.write(path, row, ticket: first)
            try cache.write(path, row, ticket: confirmed)
            try cache.invalidate(path, denied)
            XCTAssertTrue(try open().read(path).isEmpty, path)
        }
    }

    func testStaleOrConflictingReadsCannotRenewAccess() throws {
        let cache = open()
        let first = cache.begin()
        let denied = cache.begin()
        let later = cache.begin()
        let closed = job.adding(["version": 2, "status": "closed"])
        let saved = report.adding(["version": 2, "asset_id": "unit"])
        try cache.write("/jobs/work", closed, ticket: first)
        try cache.write("/fix-records/report", saved, ticket: first)
        try cache.write("/jobs/work", job, ticket: later)
        try cache.write("/jobs/work", closed.adding(["status": "open"]), ticket: later)
        try cache.write(dayPath, ["items": [closed.adding(["assigned_to": "other"])]], ticket: later)
        try cache.write(dayPath, ["items": [closed], "saved": true], ticket: later)
        try cache.write("/fix-records/report", report, ticket: later)
        try cache.write("/fix-records/report", saved.adding(["asset_id": "other"]), ticket: later)
        try cache.write("/fix-records/report", saved.adding(["refused": true]), ticket: later)
        XCTAssertThrowsError(
            try cache.write("/fix-records/report", saved.adding(["job_id": "other"]), ticket: later))
        try cache.invalidate("/fix-records/report", denied)
        XCTAssertTrue(try open().read("/fix-records/report").isEmpty)
        try cache.invalidate("/jobs/work", denied)
        XCTAssertTrue(try open().read("/jobs/work").isEmpty)
    }

    func testOlderRefusalKeepsNewerReadAndReceiptEvenAfterLateMerge() throws {
        let cache = open()
        let old = cache.begin()
        let denied = cache.begin()
        try cache.write("/sessions/visit", visit.adding(["step_count": 2]), ticket: cache.begin())
        try cache.write("/sessions/visit", visit, ticket: old)
        try cache.write("/fix-records/report", report)
        try cache.invalidate("/sessions/visit", denied)
        try cache.invalidate("/fix-records/report", denied)
        let again = open()
        XCTAssertEqual(try again.read("/sessions/visit").int("step_count"), 2)
        XCTAssertEqual(try again.read("/fix-records/report").id, "report")
    }

    func testNewerDayAndReplyReadsSurviveOlderRefusals() throws {
        let cache = open()
        let denied = cache.begin()
        let replies = "/sessions/visit/help"
        try cache.write(dayPath, ["items": [job]], ticket: cache.begin())
        try cache.write(replies, ["requests": [["id": "answer"]]], ticket: cache.begin())
        try cache.invalidate(dayPath, denied)
        try cache.invalidate(replies, denied)
        let again = open()
        XCTAssertEqual(try again.read(dayPath).rows("items").map(\.id), ["work"])
        XCTAssertEqual(try again.read(replies).rows("requests").map(\.id), ["answer"])
    }
}
