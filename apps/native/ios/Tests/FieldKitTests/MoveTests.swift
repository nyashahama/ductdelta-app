import XCTest

@testable import FieldKit

private final class OldPhone: EarlierSource {
    let owner = "#https%3A%2F%2Ffield.example.test#tech"
    let job = uuid7()
    var reads = 0
    var removals = 0
    var fail = true
    var removed = false
    var unscoped = false
    var otherServer = false
    func hasOtherServerWork(_ origin: String) throws -> Bool { otherServer }
    var events = [Record]()
    var failProbe = false
    var probes = 0
    func hasUnscopedWork(_ userID: String) throws -> Bool {
        probes += 1
        XCTAssertEqual(userID, "tech")
        if failProbe { throw earlierFailure }
        return unscoped
    }
    func read(_ owner: String) throws -> EarlierWork {
        reads += 1
        guard owner == self.owner && !removed else { return try EarlierWork([], [], owner: owner) }
        let row: Record = [
            "id": job, "resource_id": job, "method": "POST", "path": "/v1/jobs", "status": "syncing",
            "body_json": #"{"id":"\#(job)","reported_fault":"Noise"}"#,
        ]
        return try EarlierWork(
            [row] + events, [["key": "new-job", "value": #"{"fault":"Older work"}"#]], owner: owner)
    }
    func bytes(_ file: EarlierFile) throws -> Data? { nil }
    func finish(_ owner: String, _ work: EarlierWork) throws {
        XCTAssertEqual(owner, self.owner)
        XCTAssertEqual(work.changes.first?.id, job)
        removals += 1
        if fail { throw earlierFailure }
        removed = true
    }
}

final class MoveTests: XCTestCase {
    @MainActor func testEarlierServerReminderUsesNoAccountData() async throws {
        let api = ServiceStub()
        let source = OldPhone()
        let work = Workspace(origin: api.origin, api: api, storage: api.storage, earlier: source)
        source.otherServer = true
        try work.restore()
        XCTAssertTrue(work.serverChanged)
        XCTAssertEqual(source.reads, 0)
        XCTAssertEqual(source.probes, 0)
    }

    @MainActor func testMoveReservesOriginalJobAndChosenSiteRevision() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let id = uuid7()
        let site = uuid7()
        let value: Record = [
            "id": id, "fault": "Fan",
            "site": ["kind": "existing", "id": site, "version": 7, "name": "Clinic", "address": "Main"] as Record,
        ]
        let note: Record = [
            "key": "new-job",
            "value": String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self),
        ]
        let form = try EarlierWork([], [note]).mergeDrafts([:]).obj(Route(.new).draft)
        try work.saveDraft(Route(.new).draft, fields: form)
        let restored = try api.restore()
        XCTAssertEqual(restored.newWorkID, id)
        let fields = restored.drafts.obj(Route(.new).draft)
        XCTAssertEqual(fields.str("siteId"), site)
        XCTAssertEqual(fields.str("siteVersion"), "7")
        try restored.saveDraft(
            Route(.new).draft, fields: fields.adding(["fault": "Fan stopped", "_newID": uuid7()]))
        XCTAssertEqual(restored.newWorkID, id)
    }

    @MainActor func testEarlierSafetyStopsApplyBeforeMoveAndSurviveOfflineStartup() async throws {
        for failProbe in [false, true] {
            let source = OldPhone()
            let service = ServiceStub()
            let account = try service.restore().profile
            let visit = uuid7()
            let other = uuid7()
            let unaffected = uuid7()
            func pending(_ id: String, _ kind: String, _ reason: String, _ state: String) throws -> Record {
                let body = event(id, kind, ["for_card_seq": 2, "reason": reason]).obj("body")
                let data = try JSONSerialization.data(withJSONObject: body)
                return [
                    "id": uuid7(), "resource_id": id, "method": "POST", "path": "/v1/sessions/" + id + "/events",
                    "status": state, "body_json": String(decoding: data, as: UTF8.self),
                ]
            }
            source.events = try [
                pending(visit, "skip", "unsafe", "pending"),
                pending(other, "feedback", "unsafe_suggestion", "needs_attention"),
                pending(unaffected, "skip", "no_tool", "syncing"),
            ]
            source.failProbe = failProbe
            service.request = { path, _ in
                XCTAssertEqual(path, "/me")
                return account
            }
            let work = Workspace(origin: service.origin, api: service, storage: service.storage, earlier: source)
            try work.restore()
            XCTAssertTrue(work.displayVisit(["id": visit]).rows("events").isEmpty)
            try await work.refreshAccount()
            XCTAssertEqual(work.previous == nil, failProbe)
            XCTAssertEqual(source.removals, 0)
            for phone in [work, try service.restore()] {
                XCTAssertTrue(phone.queue.isEmpty)
                XCTAssertTrue(phone.drafts.isEmpty)
                for id in [visit, other] {
                    XCTAssertTrue(phone.displayVisit(["id": id]).rows("events").contains(where: safetyStop))
                }
                XCTAssertTrue(phone.displayVisit(["id": unaffected]).rows("events").isEmpty)
            }
            let different = try service.restore("other")
            XCTAssertTrue(different.displayVisit(["id": visit]).rows("events").isEmpty)
        }
    }

    @MainActor func testEarlierWarningCannotInspectBeforeVerificationOrSyncOnRetry() async throws {
        let service = ServiceStub()
        let source = OldPhone()
        let account = try service.restore().profile
        let work = Workspace(origin: service.origin, api: service, storage: service.storage, earlier: source)
        try work.restore()
        source.unscoped = true
        XCTAssertEqual(source.probes, 0)
        XCTAssertFalse(work.earlierClear)
        try work.enqueue([event("visit", "note", ["text": "Do not send"])])
        service.request = { path, _ in
            XCTAssertEqual(path, "/me")
            return account
        }
        try await work.refreshAccount()
        XCTAssertNotNil(work.previous)
        XCTAssertTrue(work.unscopedEarlier)
        XCTAssertFalse(work.earlierClear)
        source.removed = true
        try await work.retryEarlier()
        XCTAssertNil(work.previous)
        XCTAssertTrue(work.unscopedEarlier)
        XCTAssertFalse(work.earlierClear)
        source.failProbe = true
        try await work.retryEarlier()
        XCTAssertFalse(work.moveProblem.isEmpty)
        XCTAssertFalse(work.earlierClear)
        source.failProbe = false
        source.unscoped = false
        try await work.retryEarlier()
        XCTAssertTrue(work.earlierClear)
        XCTAssertFalse(work.unscopedEarlier)
        XCTAssertEqual(work.queue.count, 1)
        XCTAssertEqual(source.removals, 0)
        service.request = { path, _ in
            XCTAssertEqual(path, "/auth/sign-out")
            return [:]
        }
        _ = try await work.signOut()
        XCTAssertFalse(work.unscopedEarlier)
    }

    @MainActor func testOnlyAfterVerificationAndConsentAndResumeInterruptedMove() async throws {
        let service = ServiceStub()
        let source = OldPhone()
        let account = try service.restore().profile
        let work = Workspace(origin: service.origin, api: service, storage: service.storage, earlier: source)
        try work.restore()
        XCTAssertEqual(source.reads, 0)
        try work.saveDraft(Route(.new).draft, fields: ["fault": "Newer work"])
        service.request = { path, _ in
            XCTAssertEqual(path, "/me")
            return account
        }
        try await work.refreshAccount()
        XCTAssertEqual(work.previous?.changes.first?.id, source.job)
        XCTAssertTrue(work.queue.isEmpty)
        XCTAssertEqual(source.removals, 0)
        try await work.moveEarlier()
        XCTAssertFalse(work.moveProblem.isEmpty)
        XCTAssertEqual(work.queue.map(\.id), [source.job])
        XCTAssertEqual(work.drafts.obj(Route(.new).draft).str("fault"), "Newer work")
        XCTAssertEqual(work.drafts.count, 2)
        source.fail = false
        let restarted = Workspace(origin: service.origin, api: service, storage: service.storage, earlier: source)
        try restarted.restore()
        try await restarted.refreshAccount()
        XCTAssertEqual(source.removals, 2)
        XCTAssertNil(restarted.previous)
        XCTAssertEqual(restarted.queue.map(\.id), [source.job])
        XCTAssertEqual(restarted.drafts.count, 2)
        XCTAssertTrue(restarted.moveProblem.isEmpty)
        try await restarted.refreshAccount()
        XCTAssertEqual(source.removals, 2)
    }

    @MainActor func testDifferentServerProfileCannotExposeEarlierWork() async throws {
        let service = ServiceStub()
        let source = OldPhone()
        let account = try service.restore().profile
        let work = Workspace(origin: service.origin, api: service, storage: service.storage, earlier: source)
        try work.restore()
        service.request = { _, _ in account.adding(["tenant": ["id": "other"]]) }
        do {
            try await work.refreshAccount()
            XCTFail("Unexpected access")
        } catch {}
        XCTAssertEqual(source.reads, 0)
        XCTAssertFalse(work.signedIn)
        XCTAssertNil(work.previous)
    }
}
