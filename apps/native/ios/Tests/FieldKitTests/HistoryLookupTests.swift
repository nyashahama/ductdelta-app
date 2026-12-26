import XCTest

@testable import FieldKit

final class HistoryLookupTests: XCTestCase {
    private func job(_ id: String, _ date: String, assigned: String = "tech") -> Record {
        [
            "id": id, "version": 1, "assigned_to": assigned, "status": "closed", "closed_at": date,
            "reported_fault": "Noise",
        ]
    }

    @MainActor func testSlowTeamHistoryUsesSavedJobsThenHonorsLiveEmptyAndRefusal() async throws {
        let api = ServiceStub()
        let work = try api.restore("tech", role: "lead")
        let jobs = [
            job("mine", "2026-07-03T06:00:00Z"), job("team", "2026-07-03T07:00:00Z", assigned: "other"),
            job("active", "").adding(["status": "open"]),
        ]
        try work.store(teamDayPath, ["items": jobs])
        let me = work.jobLookup("", "me", 0, history: true)
        XCTAssertTrue(me.valid)
        XCTAssertEqual(me.path, historyPath)
        let team = work.jobLookup("", "anyone", 1, history: true)
        XCTAssertTrue(ReadFilter(team.path).team)
        XCTAssertEqual(ReadFilter(team.path).view, "history")
        var saved = [String]()
        api.request = { path, _ in
            XCTAssertEqual(path, team.path)
            try await Task.sleep(for: .milliseconds(130))
            return ["items": [Record]()]
        }
        let live = try await work.lookupJobs(team, previewAfter: 0) { page in
            XCTAssertTrue(page.flag("saved"))
            saved = work.lookupRows(team, page).map(\.id)
        }
        XCTAssertEqual(saved, ["team", "mine"])
        XCTAssertFalse(live.flag("saved"))
        XCTAssertTrue(work.lookupRows(team, live).isEmpty)
        api.request = { _, _ in throw ServiceError("Access changed", status: 403) }
        do {
            _ = try await work.lookupJobs(team) { _ in }
            XCTFail()
        } catch let e as ServiceError { XCTAssertEqual(e.status, 403) }
        api.request = { _, _ in
            try await Task.sleep(for: .milliseconds(75))
            throw URLError(.notConnectedToInternet)
        }
        do {
            _ = try await work.lookupJobs(team, previewAfter: 0) { _ in XCTFail() }
            XCTFail()
        } catch is URLError {}
        let personal = try await work.lookupJobs(me) { _ in }
        XCTAssertEqual(work.lookupRows(me, personal).map(\.id), ["mine"])
    }

    @MainActor func testSavedHistoryUsesOpeningFallbackAndPreciseClosingInstants() async throws {
        let work = try ServiceStub().restore()
        let jobs = [
            job("z", "2026-07-02T00:00:00Z"), job("a", "2026-07-02T00:00:00.950Z"),
            job("back", "").adding(["opened_at": "2026-07-03T00:00:00Z"]),
            job("earlier", "2026-07-02T00:30:00+01:00"),
        ]
        try work.store(historyPath, ["items": jobs])
        XCTAssertEqual(try work.cached(historyPath).rows("items").map(\.id), ["back", "a", "z", "earlier"])
        let key = work.jobLookup("", "anyone", 0, history: true)
        XCTAssertEqual(key.scope, "me")
        XCTAssertEqual(key.path, historyPath)
    }

    @MainActor func testPagingKeepsPreviousRowsAndDiscardsReopenedJobs() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let key = work.jobLookup("", "me", 0, history: true)
        let one = job("one", "2026-07-02T00:00:00Z")
        let two = job("two", "2026-07-01T00:00:00Z")
        let three = job("three", "2026-06-30T00:00:00Z")
        let first: Record = ["items": [one, two], "next_cursor": "more+"]
        try work.store(historyPath, first)
        do {
            _ = try await work.appendJobs(key, first)
            XCTFail("An offline reply cannot continue a server cursor")
        } catch is ServiceError {}
        api.request = { path, _ in
            XCTAssertEqual(ReadFilter(path).cursor, "more+")
            try work.store("/jobs/one", one.adding(["version": 2, "status": "open"]))
            return ["items": [two, three]]
        }
        let all = try await work.appendJobs(key, first)
        XCTAssertEqual(work.lookupRows(key, all).map(\.id), ["two", "three"])
        XCTAssertEqual(all.str("next_cursor"), "")
    }
}
