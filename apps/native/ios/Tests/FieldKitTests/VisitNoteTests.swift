import XCTest

@testable import FieldKit

final class VisitNoteTests: XCTestCase {
    private let route = Route(.visit, "visit", "job")
    private let visit: Record = ["id": "visit", "job_id": "job", "status": "active"]
    private var job: Record {
        [
            "id": "job", "assigned_to": "tech", "status": "in_progress",
            "asset_id": "unit", "asset": ["id": "unit"], "session": visit,
        ]
    }

    func testVisitNoteMakesRoomForSaveAndRetryAtTheLargestTextSize() {
        let review = VisitNoteLayout(typing: false, height: 400, line: 72, retry: true)
        XCTAssertFalse(review.compact)
        XCTAssertEqual(review.lines, 3...7)
        let roomy = VisitNoteLayout(typing: true, height: 500, line: 23, retry: false)
        XCTAssertFalse(roomy.compact)
        XCTAssertEqual(roomy.lines, 3...7)

        // Leave the active row visible below the title or two lines of
        // storage guidance. Hiding the keyboard restores the full editor.
        let large = VisitNoteLayout(typing: true, height: 370, line: 72, retry: false)
        XCTAssertTrue(large.compact)
        XCTAssertEqual(large.lines, 2...2)
        let retry = VisitNoteLayout(typing: true, height: 370, line: 72, retry: true)
        XCTAssertEqual(retry.lines, 1...1)
        let opening = VisitNoteLayout(typing: true, height: 0, line: 72, retry: false)
        XCTAssertEqual(opening.lines, 1...1)
    }

    func testVisitNoteExplainsTheAudienceWithoutLeavingHalfALineAboveTheKeyboard() {
        let large = VisitNoteLayout(typing: true, height: 510, line: 72, retry: false)
        XCTAssertFalse(large.showsNoteInfo)
        XCTAssertEqual(large.title, "Team note")
        let short = VisitNoteLayout(typing: true, height: 390, line: 23, retry: false)
        XCTAssertFalse(short.compact)
        XCTAssertFalse(short.showsNoteInfo)
        XCTAssertTrue(VisitNoteLayout(typing: true, height: 500, line: 23, retry: false).showsNoteInfo)
        let review = VisitNoteLayout(typing: false, height: 390, line: 72, retry: false)
        XCTAssertTrue(review.showsNoteInfo)
        XCTAssertEqual(review.title, "Visit note")
    }

    @MainActor func testFullStorageKeepsTheLastNoteAndRetryOnlyWritesTheVisitDraft() async throws {
        let (service, storage, work, model) = try await openNote()
        let target = try XCTUnwrap(model.visitTarget)
        let input = VisitNoteEditor(target)
        storage.full = true
        model.set("note", "Vent clear")
        XCTAssertFalse(input.finish(.save, current: model.visitTarget, writeDraft: model.flush))
        XCTAssertTrue(input.accepts(target))
        XCTAssertTrue(input.finish(.close, current: model.visitTarget, writeDraft: model.flush))
        XCTAssertTrue(model.draftWriteFailed)
        model.back()
        let stale = try XCTUnwrap(model.draftExit)
        XCTAssertTrue(model.draftWriteFailed)
        XCTAssertEqual(work.drafts.obj(route.draft).str("note"), "Vent")
        model.draftExit = nil
        model.set("note", "Vent clear now")
        XCTAssertFalse(model.leaveFailedDraft(stale))
        storage.full = false
        XCTAssertTrue(model.flush())
        XCTAssertFalse(model.draftWriteFailed)
        XCTAssertTrue(model.error.isEmpty)
        let restored = try service.restore()
        let draft = restored.drafts.obj(route.draft)
        XCTAssertEqual(draft.str("note"), "Vent clear now")
        XCTAssertEqual(draft.str("answer-2"), "Ice")
        XCTAssertTrue(restored.queue.isEmpty)
    }

    @MainActor func testContinuousTypingSavesLocallyBeforeLeavingTheVisit() async throws {
        let (service, _, work, model) = try await openNote()
        var text = "Vent"
        // Keep restarting the quiet timer. The first checkpoint should
        // arrive while the keyboard is still supplying changes.
        let stop = ContinuousClock.now + .seconds(5)
        while work.drafts.obj(route.draft).str("note") == "Vent", ContinuousClock.now < stop {
            text.append("x")
            model.set("note", text)
            try await Task.sleep(for: .milliseconds(70))
        }
        let restored = try service.restore()
        let draft = restored.drafts.obj(route.draft)
        XCTAssertEqual(draft.str("note"), text)
        XCTAssertNotEqual(draft.str("note"), "Vent")
        XCTAssertEqual(draft.str("answer-2"), "Ice")
        XCTAssertTrue(restored.queue.isEmpty)

        model.set("note", text + " cleared")
        model.pause()
        XCTAssertEqual(try service.restore().drafts.obj(route.draft).str("note"), text + " cleared")
    }

    @MainActor private func openNote() async throws -> (ServiceStub, DraftStorageStub, Workspace, FieldModel) {
        let service = ServiceStub()
        let first: Record = ["id": "issue", "seq": 1, "kind": "symptom", "payload": ["text": "Noise"]]
        service.request = { [job, visit] path, _ in
            if path == "/jobs/job" { return job.adding(["version": 1]) }
            if path == "/sessions/visit" { return visit.adding(["events": [first]]) }
            return ["requests": [Record]()]
        }
        let prior = try service.restore()
        try prior.saveDraft(route.draft, fields: ["note": "Vent", "answer-2": "Ice"])
        let storage = DraftStorageStub(service.storage)
        storage.full = false
        let work = Workspace(origin: service.origin, api: service, storage: storage)
        try work.restore()
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        try await model.open(route)
        return (service, storage, work, model)
    }

    func testFailedWriteBlocksSaveButCloseCanReturnToTheVisit() {
        let target = VisitTools(id: "visit", job: "job", unit: "unit", epoch: 7)
        let editor = VisitNoteEditor(target)
        var writes = 0
        func write() -> Bool {
            writes += 1
            return false
        }
        XCTAssertFalse(editor.finish(.save, current: target, writeDraft: write))
        XCTAssertTrue(editor.accepts(target))
        XCTAssertTrue(editor.finish(.close, current: target, writeDraft: write))
        XCTAssertFalse(editor.accepts(target))
        XCTAssertFalse(editor.finish(.close, current: target, writeDraft: write))
        let stale = VisitNoteEditor(target)
        let changed = VisitTools(id: "visit", job: "job", unit: "unit", epoch: 8)
        XCTAssertFalse(stale.finish(.close, current: changed, writeDraft: write))
        XCTAssertFalse(stale.finish(.save, current: target, writeDraft: write))
        let next = VisitNoteEditor(target)
        XCTAssertTrue(next.finish(.save, current: target) { true })
        XCTAssertFalse(next.finish(.close, current: target, writeDraft: write))
        XCTAssertEqual(writes, 2)
    }

    func testLateKeyboardUpdateCannotRestoreASavedNoteOrReplaceNewWork() {
        let visit = VisitTools(id: "visit", job: "job", unit: "unit", epoch: 7)
        let editor = VisitNoteEditor(visit)
        var draft = ""
        func update(_ text: String) {
            if editor.accepts(visit) { draft = text }
        }
        update("Vent checked")
        XCTAssertEqual(draft, "Vent checked")
        XCTAssertFalse(editor.accepts(nil))
        XCTAssertFalse(editor.accepts(VisitTools(id: "visit", job: "job", unit: "unit", epoch: 8)))
        editor.close()
        draft = ""
        update("Vent checked")
        XCTAssertEqual(draft, "")
        let next = VisitNoteEditor(visit)
        XCTAssertTrue(next.accepts(visit))
        draft = "Belt replaced"
        editor.close()
        update("Vent checked!")
        XCTAssertEqual(draft, "Belt replaced")
        XCTAssertTrue(next.accepts(visit))
    }

    func testNoToolsOnLogsOrAfterAnAssignmentChange() throws {
        let current = try XCTUnwrap(visitTools(route, job, visit, "tech", [], 7))
        XCTAssertNil(visitTools(Route(.log, "visit", "job"), job, visit, "tech", [], 7))
        XCTAssertNil(visitTools(Route(.visit, "visit", "other"), job, visit, "tech", [], 7))
        XCTAssertNil(visitTools(route, job, visit, "other", [], 7))
        XCTAssertNil(visitTools(route, job.adding(["asset": ["id": "other"]]), visit, "tech", [], 7))
        XCTAssertNil(visitTools(route, job, visit.adding(["status": "closed"]), "tech", [], 7))
        XCTAssertNil(visitTools(route, job, visit, "tech", [change("visit", "/sessions/visit/abandon", [:])], 7))
        let newLogin = try XCTUnwrap(visitTools(route, job, visit, "tech", [], 8))
        XCTAssertNil(current.note("Vent checked", newLogin))
        let row = try XCTUnwrap(current.note("  Vent checked ", current))
        XCTAssertEqual(row.str("resource_id"), "visit")
        XCTAssertEqual(row.obj("body").obj("payload").str("text"), "Vent checked")
    }

    func testCountCodePointsBeforeSendingNotesAndAnswers() throws {
        let target = try XCTUnwrap(visitTools(route, job, visit, "tech", [], 7))
        let limit = String(repeating: "🧰", count: 4000)
        XCTAssertNotNil(target.note(limit, target))
        XCTAssertTrue(VisitText(limit).enabled)
        for text in [" \n", "A\u{0}B", limit + "a"] {
            XCTAssertFalse(VisitText(text).enabled)
            XCTAssertNil(target.note(text, target))
        }
        XCTAssertFalse(VisitText(limit + "a").problem.isEmpty)
    }
}
