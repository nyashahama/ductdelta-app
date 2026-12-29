import XCTest

@testable import FieldKit

final class SearchRestoreTests: XCTestCase {
    private func job(_ id: String) -> Record {
        ["id": id, "status": "closed", "assigned_to": "tech", "version": 1, "reported_fault": "Noise"]
    }

    @MainActor func testBackToFindUsesOnlyCurrentAuthorizedMatches() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let model = FieldModel(workspace: work, specs: [:])
        let path = "/jobs?assigned=me&q=Noise&include=details"
        let jobs = ["first", "removed", "moved", "changed", "last"].map(job)
        service.request = { request, _ in
            if request == path { return ["items": jobs, "next_cursor": "page-two"] }
            XCTAssertEqual(request, "/jobs/removed")
            throw ServiceError("Access changed", status: 403)
        }
        try await model.open(Route(.find))
        model.fields = ["q": "Noise"]
        model.search(path)
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.results.rows("items").count, 5)
        do {
            try await model.open(Route(.job, "removed"))
            XCTFail()
        } catch let error as ServiceError { XCTAssertEqual(error.status, 403) }
        try work.store("/jobs/moved", job("moved").adding(["version": 2, "assigned_to": "other"]))
        try work.store("/jobs/changed", job("changed").adding(["version": 2, "reported_fault": "Leak"]))
        try work.store("/jobs/last", job("last").adding(["version": 2, "reported_fault": "Fan noise"]))
        model.back()
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.route, Route(.find))
        XCTAssertEqual(model.field("q"), "Noise")
        XCTAssertEqual(model.results.rows("items").map(\.id), ["first", "last"])
        XCTAssertEqual(model.results.rows("items").last?.str("reported_fault"), "Fan noise")
        XCTAssertEqual(model.results.str("next_cursor"), "page-two")
    }

    @MainActor func testLateDirectoryMatchesAreCheckedAgainstTheNewestRecord() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let paths: [(String, Record, Record)] = [
            ("/jobs?q=Noise", job("j"), job("j").adding(["version": 2, "reported_fault": "Leak"])),
            (
                "/assets?q=Noise", ["id": "a", "version": 1, "serial": "Noise1"],
                ["id": "a", "version": 2, "serial": "Quiet2"]
            ),
            (
                "/sites?q=Noise", ["id": "s", "version": 1, "name": "Noise"],
                ["id": "s", "version": 2, "name": "Grove"]
            ),
        ]
        for (path, old, fresh) in paths {
            let detail = ReadFilter(path).path + "/" + old.id
            service.request = { _, _ in
                try work.store(detail, fresh)
                return ["items": [old], "next_cursor": "more"]
            }
            let reply = try await work.get(path)
            XCTAssertTrue(reply.rows("items").isEmpty, path)
            XCTAssertEqual(reply.str("next_cursor"), "more")
            XCTAssertTrue(try work.cached(path).rows("items").isEmpty)
            XCTAssertEqual(try work.cached(detail).int("version"), 2)
        }
    }

    @MainActor func testMatchingSiteMustSurviveOtherRecordsOnTheSamePage() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let unit: Record = ["id": "u", "site_id": "s", "site_name": "West", "site_version": 1, "version": 1]
        let a = job("one").adding(["asset_id": "u", "asset": unit])
        let b = job("two").adding([
            "reported_fault": "West wall", "asset_id": "u",
            "asset": unit.adding(["site_name": "East", "site_version": 2]),
        ])
        service.request = { _, _ in ["items": [a, b]] }
        let result = try await work.get("/jobs?q=West")
        XCTAssertEqual(result.rows("items").map(\.id), ["two"])
        XCTAssertEqual(result.rows("items").first?.obj("asset").str("site_name"), "East")
    }

    @MainActor func testHistoryRemovesRefusedReportAndReopenedJob() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let old: Record = ["items": [job("one").adding(["fix_record_id": "report"]), job("two")]]
        try work.store(historyPath, old)
        try work.store("/jobs/two", job("two").adding(["version": 2, "status": "open"]))
        service.request = { _, _ in throw ServiceError("Missing", status: 404) }
        do {
            _ = try await work.get("/fix-records/report")
            XCTFail()
        } catch let error as ServiceError { XCTAssertEqual(error.status, 404) }
        let rows = try work.restored(historyPath, old).rows("items")
        XCTAssertEqual(rows.map(\.id), ["one"])
        XCTAssertNil(rows.first?["fix_record_id"])
    }

    @MainActor func testIdentifyKeepsEarlierPagesWhenAppendingResults() async throws {
        let work = try ServiceStub().restore()
        let list: Record = ["items": [["id": "one", "name": "Fan", "model_text": "Fan"]]]
        for path in ["/assets?q=Fan", "/sites?q=Fan", "/equipment-models?q=Fan"] {
            try work.store(path, list)
            XCTAssertEqual(try work.restored(path, list).rows("items").map(\.id), ["one"])
        }
    }

    @MainActor func testRefusedSearchDoesNotBlockOrReopenWithAnUnrelatedSearch() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let denied = "/jobs?assigned=me&q=nois"
        let other = "/jobs?assigned=me&q=oise"
        let list: Record = ["items": [job("one")]]
        try work.store(other, list)
        service.request = { _, _ in throw ServiceError("Denied", status: 403) }
        do {
            _ = try await work.get(denied + "&cursor=next")
            XCTFail()
        } catch let error as ServiceError { XCTAssertEqual(error.status, 403) }
        XCTAssertEqual(try work.cached(other).rows("items").count, 1)
        service.request = { _, _ in list }
        _ = try await work.get(other)
        XCTAssertTrue(try work.cached(denied).isEmpty)
        XCTAssertTrue(try work.restored(denied, list).rows("items").isEmpty)
        _ = try await work.get(denied)
        XCTAssertEqual(try work.restored(denied, list).rows("items").count, 1)
    }

    @MainActor func testManualRefusalFiltersEarlierAndLateSearchResultsOnly() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let path = "/library/search?q=coil"
        XCTAssertTrue(try work.restored(path, [:]).isEmpty)
        let matches: Record = [
            "hits": [["id": "first"], ["id": "gone"], ["page_id": "last"]],
            "parts": [["page_id": "gone"]], "fault_codes": [["page_id": "gone"]],
        ]
        service.request = { _, _ in matches }
        let old = try await work.get(path)
        service.request = { request, _ in
            if request == path {
                do {
                    _ = try await work.get("/library/pages/gone")
                    XCTFail()
                } catch let error as ServiceError { XCTAssertEqual(error.status, 410) }
                return matches
            }
            throw ServiceError("Gone", status: 410)
        }
        let late = try await work.get(path)
        for page in [late, try work.restored(path, old)] {
            XCTAssertEqual(page.rows("hits").map { $0.str("page_id").fallback($0.id) }, ["first", "last"])
            XCTAssertTrue(page.rows("parts").isEmpty)
            XCTAssertTrue(page.rows("fault_codes").isEmpty)
        }
        service.request = { _, _ in matches }
        let fresh = try await work.get(path)
        XCTAssertEqual(try work.restored(path, fresh).rows("hits").count, 3)
        XCTAssertEqual(try work.restored(path, old).rows("hits").count, 2)
    }
}
