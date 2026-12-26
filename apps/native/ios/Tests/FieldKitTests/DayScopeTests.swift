import XCTest

@testable import FieldKit

final class DayScopeTests: XCTestCase {
    private let team = "/jobs?assigned=anyone&view=day&include=details&limit=50"
    private let mine: Record = [
        "id": "mine", "version": 1, "status": "in_progress", "assigned_to": "tech", "asset_id": "unit",
        "session": ["id": "visit", "job_id": "mine", "status": "active"],
    ]
    private let other: Record = ["id": "other", "version": 1, "status": "open", "assigned_to": "someone"]

    @MainActor func testReturningToMyWorkCannotMaskAnEmptyRefreshOrKeepItsShortcut() async throws {
        let api = ServiceStub()
        let work = try api.restore(role: "lead")
        let model = FieldModel(workspace: work, specs: [:])
        var reads = [String]()
        api.request = { [self] path, _ in
            reads.append(path)
            if path == team { return ["items": [other, mine]] }
            return ["items": reads.count == 3 ? [mine] : [Record]()]
        }
        model.search(team)
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.field("assigned"), "anyone")
        try await model.load()
        XCTAssertEqual(model.record.rows("items").map(\.id), ["other", "mine"])
        model.search(dayPath)
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.dayOrder.id, "mine")
        try await model.load()
        XCTAssertEqual(reads, [team, team, dayPath, dayPath])
        XCTAssertTrue(model.results.isEmpty)
        XCTAssertTrue(model.record.rows("items").isEmpty)
        XCTAssertTrue(model.dayOrder.isEmpty)
    }

    @MainActor func testMoreRechecksPriorAssignmentsAndNeverReusesAnotherScopesCursor() async throws {
        let api = ServiceStub()
        let work = try api.restore(role: "admin")
        let model = FieldModel(workspace: work, specs: [:])
        api.request = { [self] path, _ in
            if path == team { return ["items": [other], "next_cursor": "next+page"] }
            if path == team + "&cursor=next%2Bpage" {
                return ["items": [mine, other.adding(["version": 2])], "next_cursor": "later"]
            }
            XCTAssertEqual(path, dayPath)
            return ["items": [mine], "next_cursor": "personal"]
        }
        model.search(team)
        while model.busy { await Task.yield() }
        model.more()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.record.rows("items").map(\.id), ["other", "mine"])
        XCTAssertEqual(model.record.rows("items").first?.int("version"), 2)
        XCTAssertEqual(model.record.str("next_cursor"), "later")
        model.search(dayPath)
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.record.rows("items").map(\.id), ["mine"])
        XCTAssertEqual(model.record.str("next_cursor"), "personal")
        XCTAssertEqual(model.field("assigned"), "me")
    }

    @MainActor func testAnUncachedPageKeepsItsCursorButDropsAReassignedVisit() async throws {
        let api = ServiceStub()
        let work = try api.restore(role: "lead")
        let model = FieldModel(workspace: work, specs: [:])
        api.request = { [self] _, _ in ["items": [mine], "next_cursor": "second"] }
        try await model.load()
        try work.store("/jobs/mine", mine.adding(["version": 2, "assigned_to": "someone"]))
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        model.more()
        while model.busy { await Task.yield() }
        XCTAssertTrue(model.record.flag("saved"))
        XCTAssertEqual(model.record.str("next_cursor"), "second")
        XCTAssertTrue(model.record.rows("items").isEmpty)
        XCTAssertTrue(model.dayOrder.isEmpty)
        api.request = { [self] path, _ in
            XCTAssertEqual(path, dayPath + "&cursor=second")
            return ["items": [mine.adding(["id": "next", "status": "open", "session": Record()])]]
        }
        model.more()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.record.rows("items").map(\.id), ["next"])
        XCTAssertTrue(model.record.str("next_cursor").isEmpty)
    }

    @MainActor func testRefusedTeamAndStaleScopeCannotExposeSavedJobsOffline() async throws {
        let api = ServiceStub()
        let work = try api.restore(role: "lead")
        let model = FieldModel(workspace: work, specs: [:])
        try work.store(dayPath, ["items": [mine]])
        try work.store(team, ["items": [other]])
        model.search(team)
        while model.busy { await Task.yield() }
        XCTAssertTrue(model.record.flag("saved"))
        XCTAssertEqual(model.record.rows("items").map(\.id), ["other"])
        api.request = { _, _ in throw ServiceError("Access denied", status: 403) }
        do {
            try await model.load()
            XCTFail()
        } catch let error as ServiceError { XCTAssertEqual(error.status, 403) }
        XCTAssertTrue(model.record.isEmpty)
        XCTAssertTrue(model.results.isEmpty)
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        do {
            try await model.load()
            XCTFail()
        } catch {}
        XCTAssertTrue(model.record.isEmpty)
        let tech = FieldModel(workspace: try api.restore(), specs: [:])
        tech.fields = ["assigned": "anyone"]
        tech.record = ["items": [other], "next_cursor": "private"]
        tech.results = ["items": [other]]
        try await tech.load()
        XCTAssertEqual(tech.field("assigned"), "me")
        XCTAssertTrue(tech.results.isEmpty)
        XCTAssertTrue(tech.record.flag("saved"))
        XCTAssertEqual(tech.record.rows("items").map(\.id), ["mine"])
    }
}
