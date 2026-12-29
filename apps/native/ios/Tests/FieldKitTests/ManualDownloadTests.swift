import XCTest

@testable import FieldKit

final class ManualDownloadTests: XCTestCase {
    private let unit = ManualUnit(id: "asset", model: "model", name: "Aero")
    private let text: Record = [
        "id": "text", "document_id": "doc", "document_title": "Aero", "number": 1,
        "text": "Instructions", "warnings": [], "image_url": "",
    ]
    private let address = "https://objects.example.test/scan?temporary=1"
    private var scan: Record {
        text.adding(["id": "scan", "number": 2, "image_url": address, "scan": false, "available": true])
    }
    private func bundle(_ pages: [Record]) -> Record {
        ["equipment_model_id": unit.model, "pages": pages, "fault_codes": [], "parts": []]
    }

    func testTextNeedsNoScanButEmptyOrMissingPagesAreIncomplete() throws {
        let storage = TestStorage()
        let store = ManualStore(storage, "manual")
        for pages: [Record] in [[], [text.adding(["text": " "])]] {
            XCTAssertFalse(try store.replace(bundle(pages), unit.model, unit.name).complete(unit.model))
        }
        let saved = try store.replace(bundle([text]), unit.model, unit.name)
        XCTAssertTrue(saved.available.isEmpty)
        XCTAssertTrue(saved.complete(unit.model))
        XCTAssertTrue(try ManualStore(storage, "manual").load().recent(unit.model))
        let missing = ManualIndex(saved.index.snapshot.adding(["pages": Record()]))
        XCTAssertFalse(ManualState(index: missing, available: [text.id]).recent(unit.model))
        let now = Int(Date().timeIntervalSince1970)
        for checked in [now - 300, now + 60, Int.min] {
            let entry = saved.index.model(unit.model).adding(["checked": checked])
            let index = ManualIndex(saved.index.snapshot.adding(["models": [entry]]))
            XCTAssertFalse(ManualState(index: index).recent(unit.model))
        }
    }

    @MainActor func testDownloadUsesTheShelfOfTheRequestingAccount() async throws {
        let api = ServiceStub()
        let original = try api.restore()
        let other = try api.restore("second")
        api.request = { [self] _, _ in bundle([text]) }
        do {
            try await original.manuals.fetch(unit, other)
            XCTFail("Foreign shelf accepted the download")
        } catch is CancellationError {}
        XCTAssertTrue(original.manuals.state.index.byID.isEmpty)
        XCTAssertTrue(other.manuals.state.index.byID.isEmpty)
    }

    @MainActor func testChangedModelReplacesAnActiveDownloadForTheSameUnit() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let replacement = ManualUnit(id: unit.id, model: "new", name: "Replacement")
        let started = expectation(description: "Original download started")
        let first = bundle([text])
        let next = bundle([text.adding(["id": "new-page", "document_id": "new-doc"])]).adding([
            "equipment_model_id": "new"
        ])
        api.request = { _, _ in
            api.request = { _, _ in next }
            started.fulfill()
            try await Task.sleep(for: .seconds(1))
            return first
        }
        let original = Task { [unit] in try await work.manuals.fetch(unit, work) }
        await fulfillment(of: [started], timeout: 3)
        try await work.manuals.fetch(replacement, work)
        do {
            try await original.value
            XCTFail("An old model cannot satisfy the new request")
        } catch is CancellationError {}
        XCTAssertTrue(work.manuals.downloads.isEmpty)
        XCTAssertTrue(work.manuals.state.index.pages(unit.model).isEmpty)
        XCTAssertEqual(work.manuals.state.index.pages("new").map(\.id), ["new-page"])
        XCTAssertFalse(work.manuals.state.changed.contains(unit.id))
    }

    @MainActor func testMixedBundleRequiresOnlyAdvertisedScansOnDisk() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let response = bundle([text, scan])
        api.request = { _, _ in response }
        let png = try XCTUnwrap(
            Data(
                base64Encoded:
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
        var requests = 0
        api.fetch = { [address] url, token in
            XCTAssertEqual(url, address)
            XCTAssertTrue(token.isEmpty)
            requests += 1
            return requests == 1 ? Data() : png
        }
        try await work.manuals.fetch(unit, work)
        XCTAssertFalse(work.manuals.state.recent(unit.model))
        try await work.manuals.fetch(unit, work)
        XCTAssertEqual(work.manuals.state.available, [scan.id])
        XCTAssertTrue(work.manuals.state.recent(unit.model))
        let restored = try api.restore()
        try await restored.manuals.load()
        XCTAssertTrue(restored.manuals.state.recent(unit.model))
        try await restored.manuals.fetch(unit, restored)
        XCTAssertEqual(requests, 2)
        api.request = { _, _ in throw ServiceError("Gone", status: 410) }
        do {
            _ = try await restored.manuals.page(scan.id, restored)
            XCTFail()
        } catch let error as ServiceError { XCTAssertEqual(error.status, 410) }
        let again = try api.restore()
        try await again.manuals.load()
        XCTAssertTrue(again.manuals.state.available.isEmpty)
        XCTAssertEqual(again.manuals.state.index.pages(unit.model).map(\.id), [text.id])
        XCTAssertFalse(again.manuals.state.recent(unit.model))
    }

    @MainActor func testGonePageStaysOutOfAnOlderDownloadUntilANewRequest() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let part: Record = ["id": "part", "page_id": "scan", "document_id": "doc", "page_number": 2]
        let response = bundle([text, scan]).adding(["parts": [part], "fault_codes": [part]])
        api.request = { path, _ in
            if path == "/library/pages/scan" { throw ServiceError("Gone", status: 410) }
            do {
                _ = try await work.manuals.page("scan", work)
                XCTFail()
            } catch let error as ServiceError { XCTAssertEqual(error.status, 410) }
            return response
        }
        api.fetch = { _, _ in
            XCTFail("Refused scan requested")
            return Data()
        }
        try await work.manuals.fetch(unit, work)
        let saved = work.manuals.state
        XCTAssertEqual(saved.index.pages(unit.model).map(\.id), [text.id])
        XCTAssertTrue(saved.index.model(unit.model).rows("parts").isEmpty)
        XCTAssertTrue(saved.index.model(unit.model).rows("fault_codes").isEmpty)
        XCTAssertFalse(saved.complete(unit.model))
        XCTAssertFalse(saved.recent(unit.model))
        XCTAssertTrue(work.manuals.stale.contains(unit.model))
        api.request = { _, _ in response }
        api.fetch = { _, _ in Data() }
        try await work.manuals.fetch(unit, work)
        XCTAssertEqual(work.manuals.state.index.page(scan.id).id, scan.id)
        XCTAssertFalse(work.manuals.stale.contains(unit.model))
    }

    func testLateDownloadCannotRemoveAReauthorizedSharedPage() throws {
        let store = ManualStore(TestStorage(), "manual")
        let first = try store.replace(bundle([text, scan]), unit.model, unit.name)
        let refused = try store.forget(scan.id)
        XCTAssertFalse(refused.complete(unit.model))
        let fresh = scan.adding(["text": "Revised"])
        _ = try store.replace(
            bundle([fresh]).adding(["equipment_model_id": "other"]), "other", "Other", started: refused.revision)
        let late = try store.replace(bundle([text, scan]), unit.model, unit.name, started: first.revision)
        XCTAssertEqual(late.index.pages(unit.model).map(\.id), [text.id])
        XCTAssertEqual(late.index.pages("other").first?.str("text"), "Revised")
    }
}
