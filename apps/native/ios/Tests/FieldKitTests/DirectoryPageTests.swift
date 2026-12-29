import XCTest

@testable import FieldKit

final class DirectoryPageTests: XCTestCase {
    @MainActor func testPickerKeepsTheCursorAndTakesOnlyCurrentRows() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let first: Record = ["id": "one", "version": 1, "name": "North Shop", "address": "10 Oak"]
        let next: Record = ["id": "two", "version": 1, "name": "North Shop", "address": "20 Oak"]
        let path = "/sites?q=North&limit=50"
        api.request = { p, _ in
            if p == path { return ["items": [first], "next_cursor": "next+"] }
            XCTAssertEqual(ReadFilter(p).cursor, "next+")
            try work.store("/sites/one", first.adding(["version": 2, "name": "East Shop"]))
            return ["items": [next]]
        }
        let one = try await work.directoryPage(path, previous: [:])
        let all = try await work.directoryPage(path, previous: one)
        XCTAssertEqual(all.rows("items").map(\.id), ["two"])
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        do {
            _ = try await work.directoryPage(path, previous: one)
            XCTFail()
        } catch is ServiceError {}
    }

    @MainActor func testSavedDirectoryCanPageWithoutNetworkAndFreshEmptyWins() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let units = (0..<92).map { ["id": "u" + String($0), "version": 1, "serial": "A" + String($0)] as Record }
        try work.store("/assets", ["items": units])
        let path = "/assets?q=A&limit=50"
        let first = try await work.directoryPage(path, previous: [:])
        XCTAssertTrue(first.flag("saved"))
        XCTAssertEqual(first.rows("items").count, 50)
        api.request = { _, _ in
            XCTFail("A local offset needs no live request")
            return [:]
        }
        let all = try await work.directoryPage(path, previous: first)
        XCTAssertEqual(Set(all.rows("items").map(\.id)).count, 92)
        api.request = { _, _ in ["items": [Record]()] }
        let live = try await work.directoryPage(path, previous: [:])
        XCTAssertTrue(live.rows("items").isEmpty)
        XCTAssertFalse(live.flag("saved"))
    }

    @MainActor func testRefusingMoreSitesRevokesFirstPageAndBackKeepsTheTypedJob() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        try await model.open(Route(.new))
        model.set("fault", "Leaking gasket")
        model.pickJobSite(["id": uuid7(), "name": "Bakery", "address": "11 Oak", "version": 1])
        XCTAssertEqual(model.focusRequest, "section-selected-site")
        api.request = { _, _ in
            ["items": [["id": "x", "name": "Waterfront", "version": 1]], "next_cursor": "more"]
        }
        model.findJobSites()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.results.rows("items").count, 1)
        api.request = { _, _ in throw ServiceError("Visit directory unavailable", status: 403) }
        model.findJobSites(more: true)
        while model.busy { await Task.yield() }
        XCTAssertTrue(model.results.isEmpty)
        XCTAssertEqual(model.error, "Visit directory unavailable")
        model.back()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.route.page, .new)
        XCTAssertEqual(model.field("siteMode"), "")
        XCTAssertEqual(model.focusRequest, "section-selected-site")
        XCTAssertEqual(model.field("site"), "Bakery")
        XCTAssertEqual(model.field("fault"), "Leaking gasket")
        XCTAssertTrue(model.error.isEmpty)
    }
}
