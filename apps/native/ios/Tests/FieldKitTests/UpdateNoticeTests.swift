import XCTest

@testable import FieldKit

final class UpdateNoticeTests: XCTestCase {
    func testMissingOrDamagedRowsCannotProduceAnEmptyNotice() throws {
        XCTAssertNil(verifiedUpdateWork(["drafts": [:] as Record], [], [:]))
        XCTAssertNil(verifiedUpdateWork(["queue": [false], "drafts": [:] as Record], [], [:]))
        XCTAssertNil(verifiedUpdateWork(["queue": [], "drafts": ["v": false]], [], ["v": false]))
        XCTAssertNil(verifiedUpdateWork([:], [["id": "one"]], [:]))
        XCTAssertNil(verifiedUpdateWork(["queue": [["id": "two"]], "drafts": [:] as Record], [["id": "one"]], [:]))
        XCTAssertEqual(verifiedUpdateWork([:], [], [:])?.description, "No waiting changes or drafts.")
    }

    func testLatestSaveIncludesReadingsAndUsesTheCompanyDate() throws {
        let edits = ["v": ["_saved_at": "2026-03-16T22:11:45.456Z"]]
        let rows = [["id": "one", "queued_at": "2026-03-15T14:15:11Z"]]
        let notice = try XCTUnwrap(verifiedUpdateWork(["queue": rows, "drafts": edits], rows, edits))
        XCTAssertEqual(notice.description, "1 change waiting to sync · 1 saved draft")
        XCTAssertTrue(
            notice.savedAt(try XCTUnwrap(TimeZone(identifier: "Asia/Tokyo"))).hasPrefix("17 Mar 2026 · 07:11:45 "))
    }

    @MainActor func testRetirementReadsOnlyCountsAndLatestSaveAndThawsOnCheck() async throws {
        let api = ServiceStub()
        let w = try api.restore()
        let before = w.profile
        let queue = ["2026-03-16T22:11:45Z", "2026-03-15T22:11:45Z"].map { stamp in
            event("visit", "note", ["text": "Private"]).adding(["queued_at": stamp])
        }
        try w.enqueue(queue)
        try w.saveDraft(Route(.new).draft, fields: ["fault": "Private fault"])
        XCTAssertNil(w.updateWork)
        api.request = { _, _ in throw ServiceError("Update", status: 426) }
        do {
            try await w.refreshAccount()
            XCTFail()
        } catch {}
        XCTAssertTrue(w.updateRequired)
        let notice = try XCTUnwrap(w.updateWork)
        XCTAssertEqual(notice.pending, 2)
        XCTAssertEqual(notice.drafts, 1)
        XCTAssertEqual(notice.latest, timestamp("2026-03-16T22:11:45Z"))
        XCTAssertFalse(notice.description.contains("Private"))
        try w.restore()
        XCTAssertEqual(w.updateWork, notice)
        XCTAssertEqual(w.queue.map(\.id), queue.map(\.id))
        api.request = { _, _ in before }
        try await w.refreshAccount()
        XCTAssertNil(w.updateWork)
        XCTAssertEqual(w.queue.count, 2)
    }

    @MainActor func testBadReadNeverClaimsTheEarlierCountIsCurrent() async throws {
        let api = ServiceStub()
        let w = try api.restore()
        try w.enqueue([event("v", "note", ["text": "Original"])])
        let key = try XCTUnwrap(api.storage.records.keys.first { $0.hasSuffix("\nwork") })
        let journal = api.storage.records[key]
        api.storage.records[key] = Data("broken".utf8)
        api.request = { _, _ in throw ServiceError("Update", status: 426) }
        do {
            try await w.refreshAccount()
            XCTFail()
        } catch {}
        XCTAssertTrue(w.updateRequired)
        XCTAssertNil(w.updateWork)
        api.storage.records[key] = journal
        try w.restore()
        XCTAssertEqual(w.updateWork?.pending, 1)
        XCTAssertNotNil(w.updateWork?.latest)
    }
}
