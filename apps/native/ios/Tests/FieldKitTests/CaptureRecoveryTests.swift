import XCTest

@testable import FieldKit

final class CaptureRecoveryTests: XCTestCase {
    func testOnlyOneDefinitiveMatchingUploadReceiptReleasesItsKey() throws {
        let row = event("visit", "photo", ["key": "remote"]).adding(["blob": "photo"])
        let gone: Record = ["id": row.id, "status": 404, "problem": ["code": "upload_not_found"]]
        let wrong: [Record] = [
            gone.adding(["id": "other"]), gone.adding(["status": 503]),
            gone.adding(["problem": ["code": "not_found"]]),
            gone.adding(["problem": ["code": "upload_not_found", "status": 409] as Record]),
        ]
        for replies in [[], [gone, gone]] + wrong.map({ [$0] }) {
            XCTAssertEqual(captureKey(try XCTUnwrap(reconcile([row], replies).first)), "remote")
        }
        for bad in [
            row.adding(["blob": "audio"]), row.adding(["method": "PATCH"]),
            row.adding(["resource_id": "other"]), row.adding(["body": row.obj("body").adding(["id": ""])]),
            row.adding(["body": row.obj("body").adding(["kind": "reading"])]),
        ] {
            XCTAssertEqual(captureKey(try XCTUnwrap(reconcile([bad], [gone]).first)), "remote")
        }
        let held = try XCTUnwrap(reconcile([row], [gone]).first)
        XCTAssertTrue(captureKey(held).isEmpty)
        XCTAssertEqual(held.int("status"), 404)
        XCTAssertFalse(held.str("error").isEmpty)
        XCTAssertTrue(sendable([held, event("visit", "note", [:])]).isEmpty)
    }

    @MainActor func testOnlyOriginalAssignedOpenVisitCanRetryItsRefusedPhoto() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let visit: Record = ["id": "visit", "job_id": "job", "status": "active"]
        let job: Record = [
            "id": "job", "status": "in_progress", "assigned_to": "tech", "version": 3, "asset_id": "unit",
            "asset": ["id": "unit"], "session": visit,
        ]
        let row = event("visit", "photo", ["key": "remote"])
        try work.enqueueWithCapture([row], row: row.id, bytes: Data([2]), kind: "photo")
        service.request = { _, _ in
            ["results": [["id": row.id, "status": 409, "problem": ["code": "invalid_transition"]] as Record]]
        }
        try await work.sync()
        XCTAssertEqual(captureKey(try XCTUnwrap(work.queue.first)), "remote")
        XCTAssertEqual(work.queueReview("visit")?.retryID, "")
        let saved = try XCTUnwrap(work.queue.first)
        XCTAssertNil(try work.capture(saved))
        try work.store("/jobs/job", job)
        try work.store("/sessions/visit", visit)
        let review = try XCTUnwrap(work.queueReview("visit"))
        XCTAssertEqual(review.retryID, row.id)
        XCTAssertEqual(try work.capture(saved), Data([2]))
        XCTAssertNil(try work.capture(replacingCaptureKey(saved, "different")))
        XCTAssertNil(try work.capture(saved.adding(["body": saved.obj("body").adding(["id": uuid7()])])))
        try work.store("/jobs/job", job.adding(["assigned_to": "other", "version": 4]))
        XCTAssertThrowsError(try work.retry(row.id, review))
        XCTAssertNil(try work.capture(saved))
        XCTAssertEqual(work.queue.first?.int("status"), 409)
        try work.store("/jobs/job", job.adding(["version": 5]))
        var requests = [String]()
        service.request = { path, _ in
            requests.append(path)
            return path == "/jobs/job" ? job.adding(["version": 5]) : visit
        }
        try await work.retryCapture(try XCTUnwrap(work.queueReview("visit")))
        XCTAssertEqual(requests, ["/jobs/job", "/sessions/visit"])
        XCTAssertEqual(sendable(work.queue).map(\.id), [row.id])
        XCTAssertEqual(captureKey(try XCTUnwrap(work.queue.first)), "remote")
    }
}
