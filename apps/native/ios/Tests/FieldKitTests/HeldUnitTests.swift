import XCTest

@testable import FieldKit

final class HeldUnitTests: XCTestCase {
    private let order: Record = ["id": "job", "status": "open", "assigned_to": "tech", "version": 2]

    private func rows(_ held: Bool = true) throws -> [Record] {
        let body: Record = [
            "id": "unit", "site_id": "site", "manufacturer_text": "Green", "model_text": "Q2", "serial": "440",
            "nameplate_photo_key": "old",
        ]
        let refused = change("job", "/assets", body).adding(["status": 404, "blob": "photo"] as Record)
        let plate = try XCTUnwrap(refusedCapture(refused, ["code": "upload_not_found"]))
        let link = change("job", "/jobs/job", ["asset_id": "unit"], method: "PATCH", version: 2)
            .adding(["unit_preview": body, "error": "Waiting", "status": 424])
        let report = change(
            "job", "/jobs/job/close",
            [
                "expected_asset_id": "unit", "expected_fix_count": 0,
                "fix_record": ["id": "fix", "root_cause": "Leak"],
            ]
        )
        .adding(["error": "Waiting", "status": 424])
        return held ? [plate, link, report] : [plate, link]
    }

    @MainActor func testRemovalProtectsAWaitingRepair() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        try work.store("/jobs/job", order)
        let items = try rows()
        try work.enqueue(items)
        let shown = try XCTUnwrap(work.queueReview("job"))
        XCTAssertEqual(shown.retryID, items[0].id)
        XCTAssertThrowsError(try work.discard(shown))
        XCTAssertEqual(work.queue.map(\.id), items.map(\.id))
        XCTAssertEqual(shown.heldReport, items[2].id)
        XCTAssertEqual(work.syncSelection(items[1].id), items[0].id)
        XCTAssertEqual(work.syncSelection(items[2].id), items[2].id)
        try work.discardHeldReport(shown)
        XCTAssertThrowsError(try work.discard(shown))
        XCTAssertEqual(work.queue.map(\.id), Array(items.prefix(2)).map(\.id))
        try work.discard(try XCTUnwrap(work.queueReview("job")))
        XCTAssertTrue(work.queue.isEmpty)
    }

    @MainActor func testOmitOnlyAnAbsentPlateAndPreserveTheOriginalRequests() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        try work.store("/jobs/job", order)
        let items = try rows()
        let id = items[0].id
        try work.enqueue(items)
        let shown = try XCTUnwrap(work.queueReview("job"))
        XCTAssertThrowsError(try work.retry(id, shown))
        XCTAssertThrowsError(try work.retry(id, withoutPhoto: true))
        let path = try XCTUnwrap(profileScope(service.origin, work.profile)) + "\nfiles\n" + id
        service.storage.write(path, Data([1, 2]))
        XCTAssertThrowsError(try work.retry(id, shown, withoutPhoto: true))
        service.storage.write(path, nil)
        let job = order
        service.request = { path, _ in
            XCTAssertEqual(path, "/jobs/job")
            return job
        }
        try await work.retryCapture(shown, withoutPhoto: true)
        let restored = try service.restore()
        let ready = sendable(restored.queue)
        XCTAssertEqual(ready.map(\.id), items.map(\.id))
        XCTAssertEqual(ready.count, 3)
        guard ready.count == 3 else { return }
        XCTAssertNil(ready[0]["blob"])
        XCTAssertNil(ready[0]["capture_issue"])
        XCTAssertNil(ready[1].obj("unit_preview")["nameplate_photo_key"])
        XCTAssertEqual(ready[1].str("if_match"), "\"2\"")
        XCTAssertEqual(ready[2].obj("body").obj("fix_record").str("root_cause"), "Leak")
        XCTAssertTrue(ready.allSatisfy { $0["error"] == nil })
    }

    @MainActor func testLinkAndCurrentJobVersionMustStillMatch() async throws {
        let work = try ServiceStub().restore()
        try work.store("/jobs/job", order)
        var items = try rows(false)
        try work.enqueue(items)
        let shown = try XCTUnwrap(work.queueReview("job"))
        try work.store("/jobs/job", order.adding(["version": 3]))
        XCTAssertThrowsError(try work.retry(items[0].id, shown, withoutPhoto: true))
        XCTAssertEqual(work.queueReview("job")?.retryID, "")
        try work.discard("job")
        items[1]["if_match"] = "\"3\""
        items[1]["body"] = ["asset_id": "other"]
        try work.enqueue(items)
        XCTAssertEqual(work.queueReview("job")?.retryID, "")
    }
}
