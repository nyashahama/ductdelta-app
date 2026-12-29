import XCTest

@testable import FieldKit

final class RecordingTests: XCTestCase {
    let route = Route(.visit, "v", "job")
    let bytes = Data([1, 3, 5])
    let fields = ["note": "Check again", "answer-2": "Typed separately"]
    let active: Record = ["id": "v", "job_id": "job", "status": "active", "step_count": 1]
    var job: Record {
        [
            "id": "job", "assigned_to": "tech", "status": "in_progress", "version": 1,
            "asset_id": "unit", "asset": ["id": "unit"], "session": active,
        ]
    }

    func visit(_ id: String = "step") -> Record {
        let card: Record = [
            "kind": "ask", "title": "Fan running?", "instruction": "Check the display.",
            "choices": ["Yes", "No"], "citations": [Record](),
        ]
        let checks: Record = ["evidence_reviewed": true, "unverified_claims": false, "escalation": false]
        let payload: Record = ["for_seq": 1, "step_number": 1, "card": card, "validation": checks]
        let events: [Record] = [
            ["id": "fault", "seq": 1, "kind": "symptom", "payload": ["text": "Noise"]],
            ["id": id, "seq": 2, "kind": "step_card", "payload": payload],
        ]
        return active.adding(["events": events])
    }

    @MainActor func ready(_ api: ServiceStub, _ id: String = "step") throws -> Workspace {
        let work = try api.restore()
        try work.store(route.path, visit(id))
        try work.store("/jobs/job", job)
        try work.saveDraft(route.draft, fields: fields)
        return work
    }

    func take(_ epoch: Int, _ seq: Int? = 2) throws -> VisitRecording {
        try XCTUnwrap(VisitRecording(visitTools(route, job, visit(), "tech", [], epoch), visit(), seq))
    }

    func testPendingStepCannotAuthorizeAReplyAfterRefresh() {
        var events = visit().rows("events")
        events[1]["pending"] = true
        let shown = visit().adding(["events": events])
        let target = visitTools(route, job, shown, "tech", [], 1)
        XCTAssertNil(VisitRecording(target, shown, 2))
        XCTAssertNil(StepEntry(route, 1, shown, 2).response(.choice("Yes"), visit(), fields, [:]))
    }

    @MainActor func testReassignmentWhileRecordingKeepsAudioOutOfTheJournal() async throws {
        let api = ServiceStub()
        let work = try ready(api)
        let answer = try take(work.epoch)
        let note = try take(work.epoch, nil)
        try work.store("/jobs/job", job.adding(["assigned_to": "other", "version": 2]))
        for clip in [answer, note] {
            XCTAssertThrowsError(try work.commitRecording(clip, route, job, fields, bytes: bytes, duration: 900))
        }
        XCTAssertTrue(work.queue.isEmpty)
        XCTAssertFalse(api.storage.records.keys.contains { $0.contains("\nfiles\n") })
        XCTAssertEqual(work.drafts.obj(route.draft).str("answer-2"), "Typed separately")
    }

    @MainActor func testReplacementAtSameSequenceKeepsOnlyTheVisitNote() async throws {
        let work = try ready(ServiceStub(), "replacement")
        let old = try take(work.epoch - 1, nil)
        let answer = try take(work.epoch)
        let note = try take(work.epoch, nil)
        for clip in [old, answer] {
            XCTAssertThrowsError(try work.commitRecording(clip, route, job, fields, bytes: bytes, duration: 900))
        }
        let row = try work.commitRecording(note, route, job, fields, bytes: bytes, duration: 900)
        XCTAssertEqual(work.queue.map(\.id), [row.id])
        XCTAssertNil(row.obj("body").obj("payload")["for_card_seq"])
        XCTAssertEqual(try work.capture(row), bytes)
        XCTAssertEqual(work.drafts.obj(route.draft).str("note"), "Check again")
    }

    @MainActor func testOfflineAnswerBlocksASecondRecordingUntilTranscribed() async throws {
        let work = try ready(ServiceStub())
        let answer = try take(work.epoch)
        let row = try work.commitRecording(answer, route, job, fields, bytes: bytes, duration: 900)
        XCTAssertThrowsError(try work.commitRecording(answer, route, job, fields, bytes: bytes, duration: 800))
        XCTAssertEqual(work.queue.map(\.id), [row.id])
        XCTAssertEqual(row.obj("body").obj("payload").int("for_card_seq"), 2)
        XCTAssertEqual(try work.capture(row), bytes)
        XCTAssertEqual(work.drafts.obj(route.draft).str("answer-2"), "Typed separately")
    }

    @MainActor func testLocalSafetyStopCancelsAnAnswer() async throws {
        let work = try ready(ServiceStub())
        let answer = try take(work.epoch)
        let stop = event(route.id, "skip", ["for_card_seq": 2, "reason": "unsafe"])
        try work.enqueue([stop])
        XCTAssertThrowsError(try work.commitRecording(answer, route, job, fields, bytes: bytes, duration: 900))
        XCTAssertEqual(work.queue.map(\.id), [stop.id])
    }

    @MainActor func testStaleNoteButtonKeepsTheDraftWhenAnAssignmentChanges() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        api.request = { [self] path, _ in
            if path == "/jobs/job" { return job }
            if path == route.path { return visit() }
            return ["requests": [Record]()]
        }
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        try await model.open(route)
        let target = try XCTUnwrap(model.visitTarget)
        for (name, value) in fields { model.set(name, value) }
        XCTAssertTrue(model.flush())
        try work.store("/jobs/job", job.adding(["assigned_to": "other", "version": 2]))
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        for (name, value) in fields {
            model.saveNote(target, input: name)
            while model.busy { await Task.yield() }
            XCTAssertTrue(work.queue.isEmpty)
            XCTAssertEqual(model.error, VisitStrings.changed)
            XCTAssertEqual(work.drafts.obj(route.draft).str(name), value)
            XCTAssertEqual(model.field(name), value)
        }
    }
}
