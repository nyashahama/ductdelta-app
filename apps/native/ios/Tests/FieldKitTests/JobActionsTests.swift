import XCTest

@testable import FieldKit

final class JobActionsTests: XCTestCase {
    private let id = uuid7()
    private var job: Record {
        [
            "id": id, "assigned_to": "tech", "status": "open", "version": 3, "external_ref": "WO-14",
            "reported_fault": "No heat", "opened_at": "2026-12-11T06:04:37.218Z",
        ]
    }

    @MainActor func testCancellationUsesReviewedJobAndSurvivesRestart() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let unit = uuid7()
        let order = job.adding(["asset_id": unit, "asset": ["id": unit, "site_name": "Depot"]])
        try work.store("/jobs/" + id, order)
        let actions = work.jobActions(order)
        XCTAssertTrue(actions.canCancel)
        XCTAssertFalse(actions.local)
        XCTAssertTrue(actions.context.contains("WO-14"))
        XCTAssertTrue(actions.context.contains("Depot"))
        XCTAssertTrue(actions.context.contains("Opened 11 Dec 2026, 06:04:37"))
        try work.queueJobCancellation(actions, order)
        XCTAssertThrowsError(try work.queueJobCancellation(actions, order))
        let again = try api.restore()
        XCTAssertEqual(again.queue.count, 1)
        let cancel = try XCTUnwrap(again.queue.first)
        XCTAssertEqual(cancel.str("if_match"), "\"3\"")
        XCTAssertEqual(cancel.str("path"), "/v1/jobs/\(id)/cancel")
        let visible = jobView(order, again.queue)
        XCTAssertFalse(again.jobActions(visible).canCancel)
        XCTAssertEqual(again.jobActions(visible).status, "Cancelling")
        XCTAssertEqual(jobStatus(visible, offline: true), "Cancelling · Waiting to send")
    }

    @MainActor func testConfirmationRechecksAccountVersionAssignmentAndHistory() async throws {
        let work = try ServiceStub().restore()
        try work.store("/jobs/" + id, job)
        let actions = work.jobActions(job)
        XCTAssertTrue(actions.context.contains("No heat"))
        XCTAssertTrue(actions.canCancel)
        for extra: Record in [
            ["status": "in_progress"], ["assigned_to": "other"], ["tenant_id": "another"],
            ["session": ["job_id": id, "status": "abandoned"]], ["ended_diagnoses": [["id": "v", "job_id": id]]],
            ["fix_record_ids": ["r"]], ["fix_record_id": "r"], ["pending": true], ["refused": true],
            ["session": "unreadable"], ["fix_record_ids": [42]], ["ended_diagnoses": ["v"]],
        ] {
            XCTAssertFalse(work.jobActions(job.adding(extra)).canCancel)
        }
        try work.store("/jobs/" + id, job.adding(["version": 4]))
        XCTAssertThrowsError(try work.queueJobCancellation(actions, job))
        XCTAssertThrowsError(try work.queueJobCancellation(actions, job.adding(["version": 4])))
        let other = try ServiceStub().restore("other")
        let reassigned = job.adding(["assigned_to": "other"])
        try other.store("/jobs/" + id, reassigned)
        XCTAssertTrue(other.jobActions(reassigned).canCancel)
        XCTAssertThrowsError(try other.queueJobCancellation(actions, reassigned))
        let fresh = other.jobActions(reassigned)
        try other.restore()
        XCTAssertThrowsError(try other.queueJobCancellation(fresh, reassigned))
        XCTAssertTrue(other.queue.isEmpty)
        XCTAssertTrue(work.queue.isEmpty)
    }

    @MainActor func testOnlyMatchingRefusedCancellationLeavesConfirmedWorkAvailable() async throws {
        let work = try ServiceStub().restore()
        try work.store("/jobs/" + id, job)
        let before = work.jobActions(job)
        let refusal = change(id, "/jobs/\(id)/cancel", [:], version: 3).adding(["error": "Conflict", "status": 412])
        let other = uuid7()
        try work.enqueue([
            change(other, "/jobs/\(other)/cancel", [:]).adding(["error": "Conflict", "status": 409]), refusal,
        ])
        let visible = jobView(job, work.queue)
        let actions = work.jobActions(visible)
        XCTAssertEqual(actions.refusalID, refusal.id)
        XCTAssertTrue(actions.reviewLabel.contains("changed"))
        XCTAssertFalse(visible.flag("pending"))
        XCTAssertFalse(actions.canCancel)
        XCTAssertThrowsError(try work.queueJobCancellation(before, job))
        let visit: Record = ["id": "v", "job_id": id, "status": "active"]
        let active = job.adding(["asset_id": "a", "status": "in_progress", "session": visit])
        XCTAssertTrue(visitWritable(active, visit, "tech", work.queue))
        let patch = change(id, "/jobs/" + id, [:], method: "PATCH").adding(["error": "Conflict"])
        XCTAssertTrue(jobView(job, [refusal, patch]).flag("pending"))
        XCTAssertFalse(visitWritable(active, visit, "tech", [refusal, patch]))
        XCTAssertTrue(jobView(job, [refusal.adding(["status": 403])]).flag("pending"))
        XCTAssertTrue(jobView(["id": id], [change(id, "/jobs", ["id": id]), refusal]).flag("pending"))
        try work.discard(id)
        XCTAssertTrue(work.jobActions(job).canCancel)
    }

    @MainActor func testNewJobUsesOriginalCreationAndSite() async throws {
        let work = try ServiceStub().restore()
        try work.queueNewJob(["site": "Warehouse"], id: id)
        let order = jobView(["id": id], work.queue)
        let actions = work.jobActions(order)
        XCTAssertTrue(actions.local && actions.canCancel)
        XCTAssertTrue(actions.context.contains("Warehouse"))
        XCTAssertTrue(actions.context.contains("Opened "))
        try work.saveDraft(Route(.repair, id, "asset", 1).draft, fields: ["cause": "Loose"])
        XCTAssertThrowsError(try work.queueJobCancellation(actions, order))
        try work.saveDraft(Route(.repair, id, "asset", 1).draft, fields: nil)
        try work.queueJobCancellation(actions, order)
        XCTAssertEqual(work.queue.count, 2)
        XCTAssertEqual(work.queue.last?.str("if_match"), "\"1\"")
    }

    @MainActor func testStorageFailureKeepsJobOpenForOfflineRetry() async throws {
        let api = ServiceStub()
        let initial = try api.restore()
        try initial.store("/jobs/" + id, job)
        let storage = CancellationStorage(api.storage)
        let work = Workspace(origin: api.origin, api: api, storage: storage)
        try work.restore()
        let model = FieldModel(workspace: work, specs: [:])
        try await model.open(Route(.job, id))
        let review = work.jobActions(model.record)
        model.cancelJob(review)
        while model.busy { await Task.yield() }
        XCTAssertFalse(model.error.isEmpty)
        XCTAssertEqual(model.route, Route(.job, id))
        XCTAssertTrue(work.queue.isEmpty)
        storage.full = false
        model.cancelJob(review)
        model.cancelJob(review)
        while model.busy { await Task.yield() }
        XCTAssertEqual(model.route, Route(.day))
        XCTAssertTrue(model.notice.isEmpty)
        XCTAssertEqual(work.queue.count, 1)
    }
}

private final class CancellationStorage: Storage {
    private let base: TestStorage
    var full = true
    init(_ base: TestStorage) { self.base = base }
    func read(_ key: String) -> Data? { base.read(key) }
    func clear(_ scope: String) { base.clear(scope) }
    func write(_ key: String, _ data: Data?) throws {
        if full && key.hasSuffix("\nwork") { throw CocoaError(.fileWriteOutOfSpace) }
        base.write(key, data)
    }
}
