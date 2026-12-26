import XCTest

@testable import FieldKit

final class VisitRefreshTests: XCTestCase {
    @MainActor func testAssignmentSurvivesRefreshUntilRefusalSoTheRecorderStaysMounted() async throws {
        let service = ServiceStub()
        let model = FieldModel(workspace: try service.restore(), specs: [:])
        model.signedIn = true
        let summary: Record = ["id": "visit", "job_id": "job", "status": "active"]
        let first: Record = ["id": "issue", "seq": 1, "kind": "symptom", "payload": ["text": "Buzz"]]
        let job: Record = [
            "id": "job", "version": 1, "asset_id": "unit", "asset": ["id": "unit"], "assigned_to": "tech",
            "status": "in_progress", "session": summary,
        ]
        var refreshing = false
        var deny = false
        service.request = { path, _ in
            if path == "/jobs/job" {
                if refreshing {
                    let visible = await MainActor.run { model.currentWork.id }
                    XCTAssertEqual(visible, "job")
                }
                if deny { throw ServiceError("No longer assigned", status: 403) }
                return job
            }
            if path == "/sessions/visit" { return summary.adding(["events": [first]]) }
            return ["requests": [Record]()]
        }
        try await model.open(Route(.visit, "visit", "job"))
        XCTAssertEqual(model.record.id, "visit")
        refreshing = true
        try await model.load()
        XCTAssertEqual(model.currentWork.id, "job")
        deny = true
        do {
            try await model.load()
            XCTFail("Expected a refusal")
        } catch { XCTAssertEqual((error as? ServiceError)?.status, 403) }
        XCTAssertTrue(model.currentWork.isEmpty)
        XCTAssertTrue(model.record.isEmpty)
    }
}
