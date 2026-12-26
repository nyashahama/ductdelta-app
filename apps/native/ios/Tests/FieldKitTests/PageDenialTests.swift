import XCTest

@testable import FieldKit

private final class PageStorage: Storage {
    let base: TestStorage
    var blockIndex = false
    var failedWrites = 0
    init(_ base: TestStorage) { self.base = base }
    func read(_ key: String) -> Data? { base.read(key) }
    func clear(_ scope: String) { base.clear(scope) }
    func write(_ key: String, _ data: Data?) throws {
        if blockIndex && key.hasSuffix("\nlibrary\nindex") {
            failedWrites += 1
            throw CocoaError(.fileWriteOutOfSpace)
        }
        base.write(key, data)
    }
}

final class PageDenialTests: XCTestCase {
    @MainActor func testLiveScanRequiresTheSamePageAndNoLaterDenial() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let other = try api.restore("other")
        let url = "https://objects.example.test/scan"
        let page: Record = [
            "id": "p", "document_id": "doc", "document_title": "Aero", "number": 2,
            "text": "", "warnings": [], "image_url": url,
        ]
        api.request = { _, _ in page }
        api.fetch = { _, _ in Data([1]) }
        _ = try await work.manuals.page("p", work)
        let scan = try await work.manuals.image("p", url, work)
        XCTAssertEqual(scan, Data([1]))
        do {
            _ = try await work.manuals.image("p", url, other)
            XCTFail("A different account must open the page again")
        } catch {}
        do {
            _ = try await work.manuals.image("p", url + "/other", work)
            XCTFail("A different URL needs a page response")
        } catch {}
        api.request = { _, _ in throw ServiceError("Gone", status: 410) }
        api.fetch = { _, _ in
            do {
                _ = try await work.manuals.page("p", work)
                XCTFail()
            } catch let issue as ServiceError { XCTAssertEqual(issue.status, 410) }
            return Data([2])
        }
        do {
            _ = try await work.manuals.image("p", url, work)
            XCTFail("Returned a late scan after denial")
        } catch {}
        api.fetch = { _, _ in
            XCTFail("Reused the old URL")
            return Data()
        }
        do {
            _ = try await work.manuals.image("p", url, work)
            XCTFail("Reused the old scan")
        } catch {}
        api.request = { _, _ in page }
        api.fetch = { _, _ in Data([3]) }
        _ = try await work.manuals.page("p", work)
        let renewed = try await work.manuals.image("p", url, work)
        XCTAssertEqual(renewed, Data([3]))
    }

    @MainActor func testGonePageStaysHiddenAcrossFailedIndexWriteAndOfflineRestart() async throws {
        let api = ServiceStub()
        let disk = PageStorage(api.storage)
        _ = try api.restore()
        let work = Workspace(origin: api.origin, api: api, storage: disk)
        try work.restore()
        let unit = ManualUnit(id: "asset", model: "model", name: "Aero")
        let ids = ["gone", "kept"]
        let pages: [Record] = ids.enumerated().map { number, id in
            [
                "id": id, "document_id": "doc", "document_title": "Aero", "number": number + 1,
                "text": "Instructions " + id, "warnings": [], "image_url": "https://objects.example.test/" + id,
            ]
        }
        let links: [Record] = pages.map {
            ["page_id": $0.id, "document_id": "doc", "page_number": $0.int("number")]
        }
        let bundle: Record = [
            "equipment_model_id": unit.model, "pages": pages,
            "parts": links.map { $0.adding(["id": "part-" + $0.str("page_id")]) },
            "fault_codes": links.map { $0.adding(["id": "code-" + $0.str("page_id")]) },
        ]
        let png = try XCTUnwrap(
            Data(
                base64Encoded:
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
        api.request = { _, _ in bundle }
        api.fetch = { _, _ in png }
        try await work.manuals.fetch(unit, work)
        XCTAssertEqual(work.manuals.state.available, Set(ids))

        disk.blockIndex = true
        api.request = { _, _ in throw ServiceError("Gone", status: 410) }
        do {
            _ = try await work.manuals.page("gone", work)
            XCTFail()
        } catch let error as ServiceError { XCTAssertEqual(error.status, 410) }
        XCTAssertEqual(disk.failedWrites, 1)
        XCTAssertTrue(work.manuals.state.index.page("gone").isEmpty)
        XCTAssertEqual(work.manuals.state.available, ["kept"])
        work.manuals.close()

        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        let restart = Workspace(origin: api.origin, api: api, storage: disk)
        try restart.restore()
        do {
            try await restart.manuals.load()
            XCTFail("Cleanup still blocked")
        } catch let error as CocoaError { XCTAssertEqual(error.code, .fileWriteOutOfSpace) }
        XCTAssertTrue(restart.manuals.state.index.pages().isEmpty)
        disk.blockIndex = false
        do {
            _ = try await restart.manuals.page("gone", restart)
            XCTFail("Served denied text")
        } catch is URLError {}
        let saved = restart.manuals.state
        XCTAssertEqual(saved.index.pages().map(\.id), ["kept"])
        XCTAssertEqual(saved.index.model(unit.model).rows("fault_codes").map(\.id), ["code-kept"])
        XCTAssertEqual(saved.index.model(unit.model).rows("parts").map(\.id), ["part-kept"])
        XCTAssertFalse(saved.complete(unit.model))
        XCTAssertEqual(saved.available, ["kept"])
        XCTAssertFalse(api.storage.records.keys.contains { $0.hasSuffix("\nscans\ngone") })
        let kept = try await restart.manuals.page("kept", restart)
        XCTAssertEqual(kept.str("text"), "Instructions kept")
        let scan = try await restart.manuals.image("kept", "", restart)
        XCTAssertEqual(scan, png)

        api.request = { _, _ in bundle }
        try await restart.manuals.fetch(unit, restart)
        let again = try api.restore()
        try await again.manuals.load()
        XCTAssertEqual(again.manuals.state.available, Set(ids))
    }
}
