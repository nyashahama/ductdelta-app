import XCTest

@testable import FieldKit

final class OfflineCancelTests: XCTestCase {
    private let id = uuid7()
    private var site: String { Route(.identify, id, "", 1).draft }

    @MainActor func testCancellationFollowsCreationThroughRestartAndPartialReply() async throws {
        let api = ServiceStub()
        let original = try api.restore()
        try original.queueNewJob(["site": "Depot", "fault": "Rattle"], id: id)
        let work = try api.restore()
        let job = jobView(["id": id], work.queue)
        XCTAssertTrue(work.canCancelNewJob(job))
        XCTAssertFalse(try api.restore("other").canCancelNewJob(job))
        XCTAssertThrowsError(try work.queueNewJobCancellation(job, epoch: work.epoch + 1))
        try work.queueNewJobCancellation(job, epoch: work.epoch)
        XCTAssertThrowsError(try work.queueNewJobCancellation(job, epoch: work.epoch))

        let reopened = try api.restore()
        let pending = try XCTUnwrap(listJobs([], reopened.queue, .day, "", false).first)
        XCTAssertTrue(pending.flag("cancelling"))
        XCTAssertFalse(pending.flag("can_identify"))
        XCTAssertFalse(reopened.canCancelNewJob(pending))
        XCTAssertTrue(listJobs([], reopened.queue, .history, "", false).isEmpty)
        let create = try XCTUnwrap(original.queue.first)
        let cancel = try XCTUnwrap(reopened.queue.last)
        XCTAssertNotEqual(create.id, cancel.id)
        let open: Record = ["id": id, "assigned_to": "tech", "version": 1, "status": "open"]
        api.request = { [self] path, body in
            XCTAssertEqual(path, "/sync")
            let sent = body?.rows("mutations") ?? []
            XCTAssertEqual(sent.map(\.id), [create.id, cancel.id])
            XCTAssertEqual(sent.map { $0.str("path") }, ["/v1/jobs", "/v1/jobs/\(id)/cancel"])
            let row = try XCTUnwrap(sent.last)
            XCTAssertEqual(row.str("method"), "POST")
            XCTAssertEqual(row.str("resource_id"), id)
            XCTAssertEqual(row.str("idempotency_key"), cancel.id)
            XCTAssertEqual(row.str("if_match"), "\"1\"")
            XCTAssertEqual((row["body"] as? Record)?.count, 0)
            return ["results": [["id": create.id, "status": 201, "body": open] as Record]]
        }
        try await reopened.sync()
        let retry = try api.restore()
        XCTAssertEqual(retry.queue.map(\.id), [cancel.id])
        XCTAssertTrue(jobView(open, retry.queue).flag("cancelling"))
        XCTAssertEqual(retry.drafts.obj(site).str("site"), "Depot")
        api.request = { _, body in
            XCTAssertEqual(body?.rows("mutations").first?.str("idempotency_key"), cancel.id)
            let closed = open.adding(["status": "cancelled", "version": 2, "closed_at": "2026-04-01T10:00:00Z"])
            return ["results": [["id": cancel.id, "status": 200, "body": closed] as Record]]
        }
        try await retry.sync()
        let confirmed = try api.restore()
        XCTAssertTrue(confirmed.queue.isEmpty)
        XCTAssertNil(confirmed.drafts[site])
        let history = try confirmed.cached(historyPath).rows("items")
        XCTAssertEqual(history.map(\.id), [id])
        XCTAssertEqual(history.first?.str("status"), "cancelled")
    }

    @MainActor func testCreationRefusalStopsCancellationQueuedDuringSync() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.queueNewJob([:], id: id)
        let job = jobView(["id": id], work.queue)
        let create = try XCTUnwrap(work.queue.first)
        api.request = { _, body in
            XCTAssertEqual(body?.rows("mutations").map(\.id), [create.id])
            try work.queueNewJobCancellation(job, epoch: work.epoch)
            return ["results": [["id": create.id, "status": 409] as Record]]
        }
        try await work.sync()
        let reopened = try api.restore()
        XCTAssertEqual(reopened.queue.count, 2)
        XCTAssertTrue(sendable(reopened.queue).isEmpty)
        XCTAssertFalse(reopened.canCancelNewJob(job))
        XCTAssertFalse(jobView(["id": id], reopened.queue).flag("cancelling"))
    }

    @MainActor func testConfirmationRechecksDraftsChangesAndCreationIdentity() async throws {
        let work = try ServiceStub().restore()
        try work.queueNewJob([:], id: id)
        let job = jobView(["id": id], work.queue)
        try work.saveDraft(Route(.identify, uuid7(), "", 1).draft, fields: ["serial": "A"])
        XCTAssertTrue(work.canCancelNewJob(job))
        for key in [site, Route(.repair, id, "asset", 1).draft, Route(.visit, "session", id).draft] {
            try work.saveDraft(key, fields: ["serial": "A"])
            XCTAssertFalse(work.canCancelNewJob(job))
            XCTAssertThrowsError(try work.queueNewJobCancellation(job, epoch: work.epoch))
            try work.saveDraft(key, fields: nil)
        }
        try work.enqueue([change(id, "/jobs/" + id, ["asset_id": "a"], method: "PATCH", version: 1)])
        XCTAssertFalse(work.canCancelNewJob(job))
        try work.discard(id)
        try work.queueNewJob([:], id: id)
        XCTAssertFalse(work.canCancelNewJob(job))
        let current = jobView(["id": id], work.queue)
        try work.store("/jobs/" + id, ["id": id, "status": "open", "assigned_to": "other", "version": 1])
        XCTAssertFalse(work.canCancelNewJob(current))
    }

    @MainActor func testRefusalOrWorkUnderAnotherResourceBlocksCancellation() async throws {
        let create = change(id, "/jobs", ["id": id])
        for rows in [
            [create.adding(["error": "Refused", "status": 409])],
            [create.adding(["method": "PATCH"])],
            [create.adding(["body": ["id": id, "assigned_to": "other"]])],
            [create, change("visit", "/sessions", ["job_id": id])],
            [
                create,
                change(id, "/jobs/\(id)/cancel", [:], version: 1).adding(["error": "Changed", "status": 412]),
            ],
        ] {
            let work = try ServiceStub().restore()
            try work.enqueue(rows)
            let job = jobView(["id": id], work.queue)
            XCTAssertFalse(work.canCancelNewJob(job))
            XCTAssertFalse(job.flag("cancelling"))
            XCTAssertThrowsError(try work.queueNewJobCancellation(job, epoch: work.epoch))
        }
    }
}
