import XCTest

@testable import FieldKit

final class StepLockTests: XCTestCase {
    private let summary: Record = ["id": "visit", "job_id": "job", "status": "active", "step_count": 1]
    private var job: Record {
        [
            "id": "job", "version": 1, "asset_id": "unit", "asset": ["id": "unit"], "assigned_to": "tech",
            "status": "in_progress", "session": summary,
        ]
    }
    private func visit(_ count: Int) -> Record {
        let ref: Record = ["source": "page", "id": "page", "claim": "Example", "verified": true]
        let card: Record = [
            "kind": "test", "title": "Temperature", "instruction": "Read the display",
            "expected": ["value": 20, "unit": "degC"] as Record, "citations": [ref],
        ]
        let validation: Record = ["evidence_reviewed": true, "unverified_claims": false, "escalation": false]
        var events: [Record] = [["id": "issue", "seq": 1, "kind": "symptom", "payload": ["text": "Rattle"]]]
        for step in 1...count {
            if step > 1 {
                events.append([
                    "id": "skip-\(step)", "seq": step * 2 - 1, "kind": "skip",
                    "payload": ["reason": "other", "for_card_seq": step * 2 - 2] as Record,
                ])
            }
            let payload: Record = [
                "step_number": step, "for_seq": step * 2 - 1, "card": card, "validation": validation,
            ]
            events.append(["id": "check-\(step)", "seq": step * 2, "kind": "step_card", "payload": payload])
        }
        return summary.adding(["step_count": count, "events": events])
    }

    @MainActor private func open(_ api: ServiceStub, _ page: Page) async throws -> FieldModel {
        let spec = UnitSpec(label: "°C", dimension: "temperature", normal: [-40, 100], hard: [-100, 300])
        let model = FieldModel(workspace: try api.restore(), specs: ["degC": spec])
        api.request = { [self] path, _ in
            if path == "/jobs/job" { return job }
            if path == "/sessions/visit" { return visit(1) }
            return ["requests": [Record]()]
        }
        try await model.open(Route(page, "visit", "job", page == .reading ? 2 : 0))
        XCTAssertEqual(currentCard(model.record)?.int("seq"), 2)
        XCTAssertTrue(visitWritable(model.currentWork, model.record, "tech", []))
        return model
    }

    @MainActor func testNewSummaryLocksCheckBeforeFailedReadAndRetryRestoresOnlyLatestCheck() async throws {
        for page in [Page.visit, .reading] {
            let api = ServiceStub()
            let model = try await open(api, page)
            let advanced = job.adding(["session": summary.adding(["step_count": 2])])
            api.request = { path, _ in
                if path == "/jobs/job" { return advanced }
                XCTAssertEqual(path, "/sessions/visit")
                await MainActor.run {
                    XCTAssertTrue(model.busy)
                    XCTAssertTrue(missingStep(model.record))
                }
                if page == .visit { throw ServiceError("Conflict", status: 409) }
                return ["id": "wrong-visit", "job_id": "job"]
            }
            model.perform { try await model.load() }
            while model.busy { await Task.yield() }
            XCTAssertFalse(model.error.isEmpty)
            XCTAssertTrue(missingStep(model.record))
            XCTAssertNil(currentCard(model.workspace.displayVisit(model.record)))
            XCTAssertEqual(model.record.rows("events").count, 2)
            api.request = { [self] path, _ in
                if path == "/jobs/job" { return advanced }
                if path == "/sessions/visit" { return visit(2) }
                return ["requests": [Record]()]
            }
            try await model.load()
            XCTAssertFalse(missingStep(model.record))
            XCTAssertEqual(currentCard(model.record)?.int("seq"), 4)
        }
    }

    @MainActor func testFailedRefreshCannotKeepAnOldAssignmentWritable() async throws {
        for changed in [
            job.adding(["status": "closed"]), job.adding(["assigned_to": "other"]),
            job.adding(["session": summary.adding(["status": "closed"])]),
            job.adding(["session": summary.adding(["id": "other", "step_count": 5])]),
            job.adding(["session": Record()]), job.adding(["id": "wrong-job"]),
        ] {
            let api = ServiceStub()
            let model = try await open(api, .visit)
            api.request = { path, _ in
                if path == "/jobs/job" { return changed }
                throw ServiceError("Conflict", status: 409)
            }
            do {
                try await model.load()
                XCTFail("Expected a failed refresh")
            } catch is ServiceError {}
            XCTAssertFalse(visitWritable(model.currentWork, model.record, "tech", []))
            XCTAssertLessThan(model.record.int("step_count"), 5)
        }
    }

    @MainActor func testSaveRechecksTheActiveStepBeforeConsumingDigits() async throws {
        for change in ["answered", "reassigned", "safety", "advanced", "concluded", "edited"] {
            let api = ServiceStub()
            let model = try await open(api, .reading)
            let work = model.workspace
            model.signedIn = true
            model.set("unit", "degC")
            model.set("reading", "20.00")
            XCTAssertTrue(model.flush())
            switch change {
            case "answered": try work.store(model.route.path, visit(2))
            case "reassigned": try work.store("/jobs/job", job.adding(["version": 2, "assigned_to": "other"]))
            case "safety": try work.rememberSafetyHold("visit", ["technician_stopped": true])
            case "advanced": try work.store("/jobs/job", job.adding(["session": summary.adding(["step_count": 2])]))
            case "concluded":
                let ended = job.adding(["session": summary.adding(["status": "concluded"])])
                try work.store("/jobs/job", ended)
                XCTAssertTrue(visitWritable(ended, visit(2), "tech", []))
            default: break
            }
            api.request = { _, _ in
                XCTFail("Sent a stale reading after \(change)")
                throw URLError(.notConnectedToInternet)
            }
            let entry = StepEntry(model.route, work.epoch, model.record, 2)
            model.submitStep(entry, .reading("20.00", "degC", confirmed: false))
            if change == "edited" { model.set("reading", "20.01") }
            while model.busy { await Task.yield() }
            XCTAssertTrue(work.queue.isEmpty, change)
            XCTAssertEqual(model.route.page, .reading, change)
            XCTAssertFalse(model.error.isEmpty, change)
            XCTAssertTrue(model.flush())
            let again = try api.restore()
            let draft = again.drafts.obj(Route(.reading, "visit", "job", 2).draft)
            XCTAssertEqual(draft.str("reading"), change == "edited" ? "20.01" : "20.00", change)
            XCTAssertEqual(draft.str("unit"), "degC", change)
        }
    }

    @MainActor func testCurrentReadingStillQueuesOfflineWithTheDisplayedUnit() async throws {
        let api = ServiceStub()
        let model = try await open(api, .reading)
        model.signedIn = true
        model.set("unit", "degC")
        model.set("reading", "20.00")
        let entry = StepEntry(model.route, model.workspace.epoch, model.record, 2)
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        model.submitStep(entry, .reading("20.00", "degC", confirmed: false))
        while model.busy { await Task.yield() }
        let again = try api.restore()
        XCTAssertEqual(again.queue.count, 1)
        let payload = try XCTUnwrap(again.queue.first).obj("body").obj("payload")
        XCTAssertEqual(payload.int("for_card_seq"), 2)
        XCTAssertEqual(payload.obj("quantity").str("unit"), "degC")
        XCTAssertEqual(payload.obj("quantity").int("value"), 20)
        XCTAssertEqual(model.route.page, .visit)
    }

    func testAnswerRequiresTheDisplayedCheckAndInput() throws {
        var events = visit(1).rows("events")
        let question: Record = [
            "kind": "ask", "title": "Fan", "instruction": "Is it running?",
            "choices": ["Yes", "No"], "citations": [Record](),
        ]
        events[1]["payload"] = events[1].obj("payload").adding(["card": question])
        let current = summary.adding(["events": events])
        let shown = StepEntry(Route(.visit, "visit", "job"), 1, current, 2)
        let fields = ["answer-2": "  Fan hums  "]
        let row = try XCTUnwrap(shown.response(.choice("No"), current, fields, [:]))
        let payload = row.obj("body").obj("payload")
        XCTAssertEqual(payload.str("choice"), "No")
        XCTAssertNil(payload["text"])
        XCTAssertNotNil(shown.response(.text("Fan hums"), current, fields, [:]))
        XCTAssertNil(shown.response(.text("Fan runs"), current, fields, [:]))
        XCTAssertNil(shown.response(.choice("Unknown"), current, fields, [:]))
        events[1]["id"] = "other"
        XCTAssertNil(shown.response(.choice("No"), summary.adding(["events": events]), fields, [:]))
    }
}
