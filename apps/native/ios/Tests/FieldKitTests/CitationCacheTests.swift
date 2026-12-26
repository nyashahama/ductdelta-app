import XCTest

@testable import FieldKit

final class CitationCacheTests: XCTestCase {
    private let source: Record = [
        "id": "p", "document_id": "doc", "document_title": "Service", "number": 3, "kind": "wiring",
        "text": "Inspect the panel.", "warnings": ["Isolate power.", "Wait for the fan to stop."],
        "image_url": "https://files.example.test/scan?temporary=1",
    ]
    @MainActor private func missing(_ work: Workspace, _ id: String = "p") async throws {
        do {
            _ = try await work.manuals.page(id, work)
            XCTFail("Unexpected offline page \(id)")
        } catch is URLError {}
    }

    @MainActor func testRecentTextAndAllWarningsAreTemporaryAndBelongToOneLogin() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        api.request = { [source] path, _ in
            XCTAssertEqual(path, "/library/pages/p")
            return source.adding(["extra": source.str("image_url")])
        }
        let live = try await work.manuals.page("p", work)
        XCTAssertEqual(live.str("image_url"), source.str("image_url"))
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        let copy = try await work.manuals.page("p", work)
        XCTAssertTrue(copy.flag("temporary"))
        XCTAssertFalse(copy.flag("saved"))
        XCTAssertNil(copy["image_url"])
        XCTAssertNil(copy["extra"])
        XCTAssertEqual(copy.strings("warnings"), source.strings("warnings"))
        XCTAssertEqual(copy.str("text"), source.str("text"))
        XCTAssertTrue(work.manuals.state.index.pages().isEmpty)
        XCTAssertFalse(
            api.storage.records.values.contains {
                String(decoding: $0, as: UTF8.self).contains("Inspect the panel.")
            })
        let other = try api.restore("other")
        try await missing(other)
        do {
            _ = try await work.manuals.page("p", other)
            XCTFail("Different login")
        } catch is CancellationError {}
        let previous = work.manuals
        api.request = { [source] _, _ in
            await MainActor.run { previous.close() }
            return source
        }
        do {
            _ = try await previous.page("p", work)
            XCTFail("Late response after close")
        } catch is CancellationError {}
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        try work.restore()
        do {
            _ = try await previous.page("p", work)
            XCTFail("Closed shelf")
        } catch is CancellationError {}
        try await missing(work)
        try await missing(api.restore())
    }

    @MainActor func testRefusalFromAnyReadRevokesTemporaryPageAndLateSuccess() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        for status in [403, 404, 410] {
            api.request = { [source] _, _ in source }
            _ = try await work.manuals.page("p", work)
            api.request = { _, _ in throw ServiceError("Gone", status: status) }
            do {
                _ = try await work.manuals.page("p", work)
                XCTFail()
            } catch let error as ServiceError { XCTAssertEqual(error.status, status) }
            api.request = { _, _ in throw URLError(.notConnectedToInternet) }
            try await missing(work)
        }
        api.request = { [source] _, _ in source }
        _ = try await work.manuals.page("p", work)
        api.request = { [source] path, _ in
            api.request = { _, _ in throw ServiceError("Gone", status: 403) }
            do {
                _ = try await work.get(path, save: false)
                XCTFail()
            } catch let error as ServiceError { XCTAssertEqual(error.status, 403) }
            return source
        }
        do {
            _ = try await work.manuals.page("p", work)
            XCTFail("Late page")
        } catch {}
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        try await missing(work)
    }

    @MainActor func testInvalidResponsesCannotSupplyOfflineText() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        for change: Record in [
            ["id": "other"], ["document_id": "../doc"], ["document_id": "another"], ["number": 2],
            ["number": 0], ["warnings": ["One", 3] as [Any]], ["text": false],
        ] {
            api.request = { [source] _, _ in source }
            _ = try await work.manuals.page("p", work)
            api.request = { [source] _, _ in source.adding(change) }
            do {
                _ = try await work.manuals.page("p", work)
                XCTFail()
            } catch is ServiceError {}
            api.request = { _, _ in throw URLError(.notConnectedToInternet) }
            try await missing(work)
        }
        api.request = { _, _ in
            XCTFail("Unsafe page path")
            return [:]
        }
        do {
            _ = try await work.manuals.page("../doc", work)
            XCTFail()
        } catch is ServiceError {}
    }

    @MainActor func testNewDownloadSupersedesTemporaryTextEvenAfterRemoval() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        api.request = { [source] _, _ in source }
        _ = try await work.manuals.page("p", work)
        api.request = { [source] _, _ in source.adding(["id": "sibling", "number": 2]) }
        _ = try await work.manuals.page("sibling", work)
        let unit = ManualUnit(id: "asset", model: "model", name: "Test")
        var pages = [source.adding(["image_url": "", "text": "Revised", "warnings": ["Revised warning."]])]
        let download: (String, Record?) async throws -> Record = { _, _ in
            ["equipment_model_id": unit.model, "pages": pages, "parts": [], "fault_codes": []]
        }
        api.request = { [source] _, _ in
            api.request = download
            try await work.manuals.fetch(unit, work)
            return source
        }
        let late = try await work.manuals.page("p", work)
        XCTAssertEqual(late.str("text"), "Revised")
        api.request = { _, _ in throw ServiceError("Temporary", status: 503) }
        let copy = try await work.manuals.page("p", work)
        XCTAssertTrue(copy.flag("saved"))
        XCTAssertFalse(copy.flag("temporary"))
        XCTAssertEqual(copy.strings("warnings"), ["Revised warning."])
        XCTAssertEqual(copy.str("text"), "Revised")
        pages = []
        api.request = download
        try await work.manuals.fetch(unit, work)
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        try await missing(work)
        try await missing(work, "sibling")
    }

    @MainActor func testEvictsLeastRecentlyUsedAndNeverTruncatesWarnings() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        api.request = { [source] path, _ in source.adding(["id": String(path.dropFirst("/library/pages/".count))]) }
        let read = api.request
        for i in 1...12 { _ = try await work.manuals.page("p\(i)", work) }
        api.request = { _, _ in throw ServiceError("Temporary", status: 503) }
        _ = try await work.manuals.page("p1", work)
        api.request = read
        _ = try await work.manuals.page("p13", work)
        api.request = { [source] _, _ in source.adding(["warnings": [String(repeating: "!", count: 200_000)]]) }
        _ = try await work.manuals.page("p", work)
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        try await missing(work, "p2")
        try await missing(work)
        _ = try await work.manuals.page("p1", work)
        _ = try await work.manuals.page("p13", work)
    }
}
