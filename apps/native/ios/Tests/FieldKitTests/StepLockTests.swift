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
        let model = FieldModel(workspace: try api.restore(), specs: [:])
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
}
