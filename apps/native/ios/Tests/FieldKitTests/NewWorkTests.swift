import XCTest

@testable import FieldKit

final class NewWorkTests: XCTestCase {
    let form = Route(.new).draft
    let site = uuid7(), job = uuid7()
    var destination: String { Route(.identify, job, "", 1).draft }
    var fields: [String: String] {
        [
            "site": "North", "address": "1 Road", "siteId": site, "selectedSite": "North", "siteVersion": "2",
            "fault": "  Fan stopped  ",
        ]
    }

    func testReportsToggleWholeLinesAndKeepTypingWithinLimit() throws {
        let words = "No cooling after lunch  "
        let one = try toggledReport(words, "No cooling")
        XCTAssertEqual(one, words + "\nNo cooling")
        XCTAssertEqual(try toggledReport(toggledReport(one, "No heat"), "No cooling"), words + "\nNo heat")
        XCTAssertThrowsError(try toggledReport(String(repeating: "a", count: 2000), "No heat"))
    }

    @MainActor func testOfflineJobHandsOffOnlySiteAndClearsOnlyItsOwnDraft() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.saveDraft("other", fields: ["text": "keep"])
        try work.saveDraft(form, fields: fields)
        try work.queueNewJob(fields, id: job)
        let reopened = try api.restore()
        let row = try XCTUnwrap(reopened.queue.first)
        XCTAssertEqual(row.str("resource_id"), job)
        XCTAssertEqual(row.obj("body").str("reported_fault"), "Fan stopped")
        XCTAssertEqual(Set(row.obj("body").keys), ["id", "reported_fault"])
        XCTAssertNil(wireMutation(row)["site_preview"])
        XCTAssertNil(reopened.drafts[form])
        XCTAssertNil(reopened.drafts.obj(destination)["fault"])
        XCTAssertEqual(reopened.drafts.obj(destination).str("siteId"), site)
        let preview = reopened.withJobSite(jobView(["id": job], reopened.queue))
        XCTAssertEqual(preview.obj("asset").str("site_name"), "North")
        XCTAssertTrue(preview.obj("asset").id.isEmpty)
        XCTAssertThrowsError(try reopened.queueNewJob(fields, id: job))
        XCTAssertTrue(try api.restore("other").drafts.isEmpty)
        try reopened.discard(job)
        XCTAssertNil(reopened.drafts[destination])
        XCTAssertEqual(reopened.drafts.obj("other").str("text"), "keep")
    }

    @MainActor func testOptionalIssueAndInvalidEntries() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        for invalid in [
            ["fault": String(repeating: "a", count: 2001)], ["address": "2 Road"],
            ["site": "South", "siteId": site, "selectedSite": "North"],
        ] {
            XCTAssertThrowsError(try work.queueNewJob(invalid, id: job))
        }
        XCTAssertTrue(work.queue.isEmpty)
        try work.queueNewJob(["fault": " \n "], id: job)
        XCTAssertEqual(work.queue.first?.obj("body").count, 1)
        XCTAssertNil(work.drafts[destination])
    }

    @MainActor func testRestartRechecksDraftAccountAndLatestSite() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.saveDraft(form, fields: fields)
        var changed = fields
        changed["fault"] = "Rattle"
        try work.saveDraft(form, fields: changed)
        XCTAssertEqual(try work.restartNewWork(fields, epoch: work.epoch), changed)
        XCTAssertThrowsError(try work.restartNewWork(changed, epoch: work.epoch + 1))
        try work.store("/sites/" + site, ["id": site, "version": 3, "name": "Annex"])
        let latest = try XCTUnwrap(work.restartNewWork(changed, epoch: work.epoch))
        XCTAssertEqual(latest["site"], "Annex")
        XCTAssertEqual(latest["address"], "")
        XCTAssertEqual(latest["selectedSite"], "Annex")
        XCTAssertNotNil(work.drafts[form])
        XCTAssertNil(try work.restartNewWork(latest, epoch: work.epoch))
        XCTAssertNil(work.drafts[form])
    }

    @MainActor func testSiteStaysUntilConfirmedCancellation() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.queueNewJob(["site": "Depot"], id: job)
        let open: Record = ["id": job, "status": "open", "assigned_to": "tech", "version": 1]
        var receipt = open
        api.request = { _, body in
            [
                "results": [
                    ["id": body?.rows("mutations").first?.id ?? "", "status": 200, "body": receipt] as Record
                ]
            ]
        }
        try await work.sync()
        XCTAssertEqual(work.withJobSite(open).obj("asset").str("site_name"), "Depot")
        XCTAssertTrue(work.withJobSite(open.adding(["assigned_to": "other"])).obj("asset").isEmpty)
        XCTAssertTrue(work.withJobSite(open.adding(["asset_id": "unit"])).obj("asset").isEmpty)
        try work.enqueue([change(job, "/jobs/" + job + "/cancel", [:], version: 1)])
        XCTAssertNotNil(work.drafts[destination])
        receipt = open.adding(["status": "cancelled", "version": 2])
        try await work.sync()
        XCTAssertNil(work.drafts[destination])
    }
}

private final class NewWorkStorage: Storage {
    let base: TestStorage
    var full = true
    init(_ storage: TestStorage) { base = storage }
    func read(_ key: String) -> Data? { base.read(key) }
    func clear(_ scope: String) { base.clear(scope) }
    func write(_ key: String, _ data: Data?) throws {
        if full && key.hasSuffix("\nwork") { throw ServiceError("Storage full") }
        base.write(key, data)
    }
}

extension NewWorkTests {
    func testKeepDraftRetryAndSiteSearchSeparateFromJobCreation() {
        XCTAssertEqual(newWorkAction(offline: true, choosing: true, saveFailed: true), .retry)
        XCTAssertEqual(newWorkAction(offline: false, choosing: false, saveFailed: true), .retry)
        XCTAssertEqual(newWorkAction(offline: false, choosing: true, saveFailed: false), .search)
        XCTAssertEqual(newWorkAction(offline: true, choosing: false, saveFailed: false), .offline)
        XCTAssertEqual(newWorkAction(offline: false, choosing: false, saveFailed: false), .create)
    }

    @MainActor func testJobDraftRecoversWhenLocalStorageIsAvailableAgain() async throws {
        let api = ServiceStub()
        let initial = try api.restore()
        try initial.saveDraft(form, fields: ["fault": "Leaking"])
        let storage = NewWorkStorage(api.storage)
        let work = Workspace(origin: api.origin, api: api, storage: storage)
        try work.restore()
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = work.signedIn
        try await model.open(Route(.new))
        model.set("fault", "Leaking drain")
        XCTAssertFalse(model.flush())
        XCTAssertTrue(model.draftWriteFailed)
        XCTAssertEqual(work.savedNewWork["fault"], "Leaking")
        XCTAssertEqual(model.field("fault"), "Leaking drain")
        storage.full = false
        XCTAssertTrue(model.flush())
        XCTAssertFalse(model.draftWriteFailed)
        XCTAssertTrue(model.error.isEmpty)
        XCTAssertEqual(work.savedNewWork["fault"], "Leaking drain")
        XCTAssertTrue(work.queue.isEmpty)
    }

    @MainActor func testBackAfterStorageFailureCanKeepEditingOrLeaveTheOlderDraft() async throws {
        let api = ServiceStub()
        let initial = try api.restore()
        try initial.saveDraft(form, fields: ["fault": "Original description"])
        let storage = NewWorkStorage(api.storage)
        let work = Workspace(origin: api.origin, api: api, storage: storage)
        try work.restore()
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = work.signedIn
        try await model.open(Route(.new))
        model.set("fault", "Not saved")
        model.back()
        let stale = try XCTUnwrap(model.draftExit)
        model.draftExit = nil
        model.set("fault", "Latest")
        model.back()
        let review = try XCTUnwrap(model.draftExit)
        XCTAssertFalse(model.leaveFailedDraft(stale))
        XCTAssertEqual(model.field("fault"), "Latest")
        XCTAssertTrue(model.leaveFailedDraft(review))
        XCTAssertTrue(work.queue.isEmpty)
        XCTAssertEqual(work.savedNewWork["fault"], "Original description")
        XCTAssertFalse(model.leaveFailedDraft(review))
    }

    @MainActor func testWriteFailureLeavesDraftAndQueueTogetherForRetry() async throws {
        let api = ServiceStub()
        let initial = try api.restore()
        try initial.saveDraft(form, fields: fields)
        let storage = NewWorkStorage(api.storage)
        let work = Workspace(origin: api.origin, api: api, storage: storage)
        try work.restore()
        let key = work.newWorkID
        XCTAssertThrowsError(try work.queueNewJob(fields, id: key))
        XCTAssertEqual(work.savedNewWork, fields)
        XCTAssertTrue(work.queue.isEmpty)
        let again = try api.restore()
        XCTAssertEqual(again.newWorkID, key)
        XCTAssertNil(again.drafts[Route(.identify, key, "", 1).draft])
        storage.full = false
        try work.queueNewJob(fields, id: key)
        XCTAssertEqual(work.queue.first?.obj("body").id, key)
        XCTAssertNil(work.drafts[form])
    }

    @MainActor func testTransientSearchAndRecreatedDraftWithSameWords() async throws {
        let work = try ServiceStub().restore()
        try work.saveDraft(form, fields: ["siteQuery": "West", "siteMode": "find"])
        XCTAssertNil(work.drafts[form])
        try work.saveDraft(form, fields: ["siteQuery": "West", "fault": "Buzzing"])
        XCTAssertNil(work.drafts.obj(form)["siteQuery"])
        let previous = work.newWorkID
        try work.saveDraft(form, fields: nil)
        let same = ["fault": "Buzzing"]
        try work.saveDraft(form, fields: same)
        XCTAssertNotEqual(work.newWorkID, previous)
        XCTAssertEqual(try work.restartNewWork(same, epoch: work.epoch, key: previous), same)
        XCTAssertEqual(work.savedNewWork, same)
    }

    @MainActor func testAssignmentKeepsSiteUntilMatchingReceipt() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.queueNewJob(fields, id: job)
        let patch = change(job, "/jobs/" + job, ["asset_id": "unit"], method: "PATCH", version: 1)
        try work.enqueue([patch], draft: destination)
        XCTAssertTrue(jobSiteOnly(work.drafts.obj(destination), job))
        let open: Record = ["id": job, "version": 1, "status": "open", "assigned_to": "tech"]
        api.request = { _, body in
            let receipts: [Record] = (body?.rows("mutations") ?? []).map { row in
                let result = row.id == patch.id ? open.adding(["asset_id": "unit", "version": 2]) : open
                return ["id": row.id, "status": 200, "body": result]
            }
            return ["results": receipts]
        }
        try await work.sync()
        XCTAssertTrue(work.queue.isEmpty)
        XCTAssertNil(work.drafts[destination])
    }
}
