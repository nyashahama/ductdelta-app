import XCTest

@testable import FieldKit

extension LiveTests {
    @MainActor func offlineNotes(
        _ field: Workspace, _ unit: String, _ offline: Workspace,
        loseReply: Bool, restart: () -> Workspace
    ) async throws {
        let symptom = "Outdoor fan will not start. No cooling."
        let job = uuid7()
        try field.enqueue([change(job, "/jobs", ["id": job, "asset_id": unit, "reported_fault": symptom])])
        try await field.sync()
        XCTAssertTrue(field.queue.isEmpty)
        let visit = try await field.beginDiagnosis(diagnosisRequest(job, unit, symptom, [], [:]))
        let path = "/sessions/" + visit
        try offline.restore()
        let notes = (1...20).map { event(visit, "note", ["text": "Inspection note \($0)"]) }
        for note in notes { try offline.enqueue([note]) }
        do {
            try await offline.sync()
            XCTFail("An offline phone must keep the changes")
        } catch { XCTAssertTrue(offline.offline) }
        XCTAssertEqual(offline.counts.status(offline.offline), "Offline · 20 waiting")
        let before = try await field.get(path, save: false)
        XCTAssertFalse(before.rows("events").contains { $0.str("kind") == "note" })

        func checkExactlyOnce(_ source: Workspace) async throws {
            let updated = try await source.get(path, save: false)
            let actual = updated.rows("events").filter { $0.str("kind") == "note" }
            XCTAssertEqual(actual.map(\.id), notes.map { $0.obj("body").id })
            XCTAssertEqual(actual.map { $0.obj("payload").str("text") }, (1...20).map { "Inspection note \($0)" })
        }
        if loseReply {
            // Exit after the committed request, before reconciling the response.
            let connected = restart()
            try connected.restore()
            XCTAssertEqual(connected.queue.map(\.id), notes.map(\.id))
            let batch = sendable(connected.queue)
            XCTAssertEqual(batch.count, 20)
            _ = try await connected.request("/sync", method: "POST", body: ["mutations": batch.map(wireMutation)])
            try await checkExactlyOnce(field)
        }

        let phone = restart()
        try phone.restore()
        XCTAssertEqual(phone.queue.map(\.id), notes.map(\.id))
        let start = ContinuousClock.now
        try await phone.sync()
        XCTAssertEqual(phone.counts.status(phone.offline), "All changes sent")
        let elapsed = start.duration(to: .now)
        print("Swift 20-note", loseReply ? "retry" : "drain", elapsed)
        XCTAssertLessThanOrEqual(elapsed, .seconds(10))
        let final = restart()
        try final.restore()
        XCTAssertTrue(final.queue.isEmpty)
        try await checkExactlyOnce(final)
    }
}
