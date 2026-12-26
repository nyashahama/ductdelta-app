import XCTest

@testable import FieldKit

private final class PhotoStore: Storage {
    let base: TestStorage
    var fail = ""
    init(_ base: TestStorage) { self.base = base }
    func read(_ key: String) -> Data? { base.read(key) }
    func clear(_ scope: String) { base.clear(scope) }
    func write(_ key: String, _ data: Data?) throws {
        if data != nil && !fail.isEmpty && key.contains(fail) { throw ServiceError("Storage full") }
        base.write(key, data)
    }
}

final class PhotoCommitTests: XCTestCase {
    private let job: Record = [
        "id": "job", "assigned_to": "tech", "status": "open", "version": 1,
        "asset_id": "unit", "asset": ["id": "unit"],
    ]
    private let bytes = Data([5, 4, 3, 2, 1])

    @MainActor func testPreviewRetriesBothMediaAndJournalWritesBeforeRelease() async throws {
        let api = ServiceStub()
        let initial = try api.restore()
        try initial.store("/jobs/job", job)
        let disk = PhotoStore(api.storage)
        let work = Workspace(origin: api.origin, api: api, storage: disk)
        try work.restore()
        let route = Route(.start, "job", "unit", 1)
        let fields = ["symptom": "Buzzing"]
        try work.saveDraft(route.draft, fields: fields)
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        try await model.open(route)
        let scope = PhotoScope(epoch: work.epoch, route: route, purpose: .issue)
        let selecting = model.photo.begin(scope)
        let token = try XCTUnwrap(selecting.token)
        model.photo = selecting.complete(token, scope, bytes)
        model.back()
        XCTAssertEqual(model.route, route)
        XCTAssertTrue(model.photo.hasPreview)
        for key in ["\nstaged\n", "\nwork"] {
            disk.fail = key
            model.usePhoto()
            while model.busy { await Task.yield() }
            XCTAssertEqual(model.photo.preview, bytes)
            XCTAssertEqual(work.issueFields(route), fields)
            XCTAssertTrue(work.queue.isEmpty)
            XCTAssertTrue(work.drafts.obj(route.draft).str("_issuePhoto0").isEmpty)
        }
        disk.fail = ""
        model.usePhoto()
        while model.busy { await Task.yield() }
        XCTAssertFalse(model.photo.pending)
        let again = try api.restore()
        let saved = again.issueFields(route)
        XCTAssertEqual(issuePhotos(saved), ["issuePhoto0"])
        XCTAssertEqual(try again.stagedMedia(saved["_issuePhoto0"] ?? ""), bytes)
    }

    @MainActor func testPhotoWithoutExplicitCaptionNeverConsumesTheDraftNote() async throws {
        for text in ["For the lead", String(repeating: "🔧", count: 501)] {
            let api = ServiceStub()
            let work = try api.restore()
            let visit: Record = ["id": "v", "job_id": "job", "status": "active", "events": [Record]()]
            try work.store("/jobs/job", job.adding(["status": "in_progress", "session": visit]))
            try work.store("/sessions/v", visit)
            let route = Route(.visit, "v", "job")
            let scope = PhotoScope(epoch: work.epoch, route: route, purpose: .visitNote)
            let picking = PhotoReview().begin(scope)
            let review = picking.complete(try XCTUnwrap(picking.token), scope, bytes)
            let fields = ["note": text, "answer-1": "Unsent answer"]
            try work.saveDraft(route.draft, fields: fields)
            let row = try XCTUnwrap(work.commitPhoto(review, route, fields).row)
            XCTAssertNil(row.obj("body").obj("payload")["caption"])
            let stored = try api.restore()
            XCTAssertEqual(stored.drafts.obj(route.draft).str("note"), text)
            XCTAssertEqual(stored.drafts.obj(route.draft).str("answer-1"), "Unsent answer")
            XCTAssertEqual(stored.queue.map(\.id), [row.id])
        }
    }

    @MainActor func testVisitPhotoRechecksTheSavedAssignmentAndPreservesTheNoteUntilCommit() async throws {
        let api = ServiceStub()
        let visit: Record = ["id": "v", "job_id": "job", "status": "active", "events": [Record]()]
        let active = job.adding(["status": "in_progress", "session": visit])
        let start = try api.restore()
        try start.store("/jobs/job", active)
        try start.store("/sessions/v", visit)
        let disk = PhotoStore(api.storage)
        let work = Workspace(origin: api.origin, api: api, storage: disk)
        try work.restore()
        let route = Route(.visit, "v", "job")
        let fields = ["note": "Fan stopped", "reason": "My reason"]
        try work.saveDraft(route.draft, fields: fields)
        let scope = PhotoScope(epoch: work.epoch, route: route, purpose: .visitNote)
        let picking = PhotoReview().begin(scope)
        let token = try XCTUnwrap(picking.token)
        let review = picking.complete(token, scope, bytes)
        for key in ["\nfiles\n", "\nwork"] {
            disk.fail = key
            XCTAssertThrowsError(try work.commitPhoto(review, route, fields))
            XCTAssertTrue(work.queue.isEmpty)
            XCTAssertEqual(work.drafts.obj(route.draft).str("note"), "Fan stopped")
        }
        disk.fail = ""
        try work.store("/jobs/job", active.adding(["assigned_to": "other", "version": 2]))
        XCTAssertThrowsError(try work.commitPhoto(review, route, fields))
        XCTAssertTrue(work.queue.isEmpty)
        try work.store("/jobs/job", active.adding(["version": 3]))
        let oversized = String(repeating: "🔧", count: 501)
        XCTAssertTrue(validVisitCaption(String(oversized.dropLast())))
        XCTAssertFalse(validVisitCaption(oversized))
        XCTAssertThrowsError(try work.commitPhoto(review, route, ["note": oversized], caption: oversized))
        XCTAssertThrowsError(try work.commitPhoto(review, route, fields, caption: "Earlier note"))
        XCTAssertTrue(work.queue.isEmpty)
        let commit = try work.commitPhoto(review, route, fields, caption: fields["note"])
        XCTAssertTrue(work.drafts.obj(route.draft).str("note").isEmpty)
        let row = try XCTUnwrap(commit.row)
        XCTAssertEqual(row.obj("body").obj("payload").str("caption"), "Fan stopped")
        XCTAssertEqual(work.queue.map(\.id), [row.id])
        XCTAssertEqual(try work.capture(row), bytes)
        XCTAssertEqual(work.drafts.obj(route.draft).str("reason"), "My reason")
    }
}
