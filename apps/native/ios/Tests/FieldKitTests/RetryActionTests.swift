import XCTest

@testable import FieldKit

final class RetryActionTests: XCTestCase {
    func testCountdownKeepsEachActionIdentifiableAndRespectsFormValidity() {
        let waiting = RetryAction("Read nameplate", wait: 8)
        XCTAssertEqual(waiting.label, "Read nameplate in 8 s")
        XCTAssertFalse(waiting.enabled)
        XCTAssertFalse(RetryAction("Find units", wait: 1).enabled)
        XCTAssertFalse(RetryAction("Start diagnosis", wait: 0, enabled: false).enabled)
        let ready = RetryAction("Start diagnosis", wait: 0)
        XCTAssertEqual(ready.label, "Start diagnosis")
        XCTAssertTrue(ready.enabled)
    }

    @MainActor func testRecordingDuringStartWaitStaysOnDevice() async throws {
        let api = ServiceStub()
        let workspace = try api.restore()
        let model = FieldModel(workspace: workspace, specs: [:])
        model.signedIn = true
        let route = Route(.start, "job", "unit", 3)
        api.request = { _, _ in
            [
                "id": "job", "status": "open", "assigned_to": "tech", "asset_id": "unit", "asset": ["id": "unit"],
                "version": 3,
            ]
        }
        try await model.open(route)
        model.set("symptom", "Fan stopped")
        var requests = [String]()
        api.request = { path, _ in
            requests.append(path)
            throw ServiceError("Wait", status: 429, retryAfter: 30)
        }
        model.startDiagnosis()
        while model.busy { await Task.yield() }
        XCTAssertGreaterThan(model.actionWait, 0)
        let audio = Data([4, 8])
        model.transcribe(audio)
        while model.busy { await Task.yield() }
        model.transcribe()
        while model.busy { await Task.yield() }
        XCTAssertEqual(requests, ["/sessions"])
        let restored = try api.restore()
        let fields = restored.issueFields(route)
        XCTAssertTrue(reviewingAudio(fields))
        XCTAssertEqual(fields["symptom"], "Fan stopped")
        XCTAssertEqual(try restored.stagedMedia(fields["_issueAudio"] ?? ""), audio)
    }
}
