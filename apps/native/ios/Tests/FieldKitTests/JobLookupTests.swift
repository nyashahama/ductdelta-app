import XCTest

@testable import FieldKit

final class JobLookupTests: XCTestCase {
    @MainActor func testNarrowFullSavedDirectoryThenClearAndFindAnUnsentSite() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let rows: [Record] = (0..<2500).map { n in
            [
                "id": "job-\(n)", "assigned_to": n == 24 ? "other" : "tech", "version": 1,
                "status": "open", "reported_fault": "Fan rattling \(n)",
            ] as Record
        }
        try work.store(dayPath, ["items": rows])
        let broad = work.jobLookup("Fan", "anyone", 0)
        XCTAssertFalse(ReadFilter(broad.path).team)
        let page = try await work.lookupJobs(broad, pause: 0) { _ in }
        XCTAssertEqual(page.rows("items").count, 50)
        XCTAssertEqual(page.str("next_cursor"), "saved-50")
        let narrow = work.jobLookup(" Fan rattling 1787 ", "me", 0)
        let hit = try await work.lookupJobs(narrow, pause: 0) { _ in }
        XCTAssertEqual(work.lookupRows(narrow, hit).map(\.id), ["job-1787"])
        XCTAssertTrue(work.lookupRows(work.jobLookup("", "me", 0), page).isEmpty)
        XCTAssertFalse(work.jobLookup(String(repeating: "x", count: 202), "me", 0).valid)
        let id = uuid7()
        try work.queueNewJob(["site": "Oak Tavern", "fault": "Leaks"], id: id)
        let site = work.jobLookup("Oak Tavern", "me", 0)
        let saved = try await work.lookupJobs(site, pause: 0) { _ in }
        XCTAssertEqual(work.lookupRows(site, saved).map(\.id), [id])
        XCTAssertTrue(work.lookupRows(site, [:]).isEmpty)
    }

    @MainActor func testSavedPreviewGivesWayToLiveEmptyAndStopsAfterRefusal() async throws {
        let service = ServiceStub()
        let work = try service.restore("tech", role: "lead")
        let key = work.jobLookup("Noise", "anyone", 0)
        XCTAssertTrue(ReadFilter(key.path).team)
        try work.store(
            dayPath,
            [
                "items": [
                    ["id": "job", "assigned_to": "tech", "version": 1, "status": "open", "reported_fault": "Noise"]
                        as Record
                ]
            ])
        service.request = { _, _ in
            try await Task.sleep(for: .milliseconds(160))
            return ["items": [Record]()]
        }
        var preview: [String] = []
        let current = try await work.lookupJobs(key, pause: 0, previewAfter: 0) {
            preview = $0.rows("items").map(\.id)
        }
        XCTAssertEqual(preview, ["job"])
        XCTAssertTrue(current.rows("items").isEmpty)
        XCTAssertFalse(current.flag("saved"))
        service.request = { _, _ in throw ServiceError("Denied", status: 403) }
        do {
            _ = try await work.lookupJobs(key, pause: 0) { _ in }
            XCTFail()
        } catch let error as ServiceError { XCTAssertEqual(error.status, 403) }
        service.request = { _, _ in
            try await Task.sleep(for: .milliseconds(80))
            throw URLError(.notConnectedToInternet)
        }
        do {
            _ = try await work.lookupJobs(work.jobLookup("NOISE", "anyone", 1), pause: 0, previewAfter: 0) { _ in
                XCTFail()
            }
            XCTFail()
        } catch is URLError {}
    }

    @MainActor func testAChangedQueryCannotReceiveThePreviousReplyOrRetainAClearedResult() async throws {
        let api = ServiceStub()
        let work = try api.restore("tech", role: "lead")
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        try await model.open(Route(.find, "", "anyone"))
        XCTAssertEqual(model.lookup.scope, "anyone")
        XCTAssertEqual(model.focusRequest, "q")
        model.set("q", "Fan")
        let first = model.lookup
        api.request = { path, _ in
            try await Task.sleep(for: .milliseconds(100))
            let job: Record = [
                "version": 1, "id": "first", "reported_fault": "Fan", "status": "open", "assigned_to": "tech",
            ]
            return ["items": [job]]
        }
        let pending = Task { await model.findJobs(first) }
        try await Task.sleep(for: .milliseconds(290))
        model.set("q", "Pump")
        model.set("q", "Fan")
        XCTAssertNotEqual(model.lookup, first)
        await pending.value
        XCTAssertTrue(model.results.isEmpty)
        await model.findJobs(model.lookup)
        XCTAssertFalse(model.checkingJobs)
        XCTAssertEqual(model.lookupMatches.map(\.id), ["first"])
        model.set("q", "")
        XCTAssertTrue(model.lookupMatches.isEmpty)
        XCTAssertTrue(model.results.isEmpty)
        try await model.open(Route(.find))
        XCTAssertEqual(model.lookup.scope, "me")
    }

    @MainActor func testCancellationBeforeSettleDoesNotIssueARequest() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let key = work.jobLookup("Fan", "me", 0)
        service.request = { _, _ in
            XCTFail()
            return [:]
        }
        let pending = Task { try await work.lookupJobs(key) { _ in XCTFail() } }
        pending.cancel()
        do {
            _ = try await pending.value
            XCTFail()
        } catch is CancellationError {}
    }
}
