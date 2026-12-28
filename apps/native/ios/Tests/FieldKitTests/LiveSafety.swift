import XCTest

@testable import FieldKit

extension LiveTests {
    @MainActor func stopOffline(_ field: Workspace, _ unit: String, _ offline: Workspace, restart: () -> Workspace)
        async throws
    {
        let symptom = "Outdoor fan will not start. No cooling."
        let job = uuid7()
        try field.enqueue([change(job, "/jobs", ["id": job, "asset_id": unit, "reported_fault": symptom])])
        try await field.syncFieldChanges()
        XCTAssertTrue(field.queue.isEmpty)
        let visit = try await field.beginDiagnosis(diagnosisRequest(job, unit, symptom, [], [:]))
        let route = Route(.visit, visit, job)
        let order = try await field.get("/jobs/" + job)
        for _ in 0..<20 {
            if currentCard(try await field.get(route.path)) != nil { break }
            try await Task.sleep(for: .milliseconds(600))
        }

        // Use the same saved record, step form and report action as a phone.
        try offline.restore()
        let saved = try offline.cached(route.path)
        let card = try XCTUnwrap(currentCard(saved))
        let draft = StepDraft(card.int("seq"))
        let note = "Access panel RTU_2 is damaged."
        let fields = [draft.feedback: "unsafe_suggestion", draft.details: note]
        let report = try XCTUnwrap(draft.report("feedback", saved, fields))
        let queued = try offline.queueStepReport(route, order, report, fields)
        let stopped = offline.displayVisit(saved)
        XCTAssertNil(currentCard(stopped))
        XCTAssertEqual(VisitDelivery(stopped, offline.queue).safety, VisitStrings.safetyWaiting)
        do {
            try await offline.sync()
            XCTFail("The offline phone cannot have a receipt")
        } catch { XCTAssertTrue(offline.offline) }
        let before = try await field.get(route.path, save: false)
        XCTAssertFalse(before.rows("events").contains(where: safetyStop))
        let phone = restart()
        try phone.restore()
        let pending = phone.displayVisit(try phone.cached(route.path))
        XCTAssertEqual(phone.queue.map(\.id), [queued.id])
        XCTAssertNil(currentCard(pending))
        XCTAssertEqual(VisitDelivery(pending, phone.queue).safety, VisitStrings.safetyAwaiting)

        // The service records the concern once. A later note is still allowed
        // and must not restart checks or send a question to a lead.
        try await phone.syncFieldChanges()
        XCTAssertTrue(phone.queue.isEmpty)
        let observation = event(visit, "note", ["text": "Waiting for assistance."])
        try phone.enqueue([observation])
        try await phone.syncFieldChanges()
        XCTAssertTrue(phone.queue.isEmpty)
        let updated = try await phone.get(route.path)
        let events = updated.rows("events")
        let reports = events.filter { $0.str("kind") == "feedback" }
        XCTAssertEqual(reports.map(\.id), [queued.obj("body").id])
        XCTAssertEqual(reports.first?.obj("payload").str("note"), note)
        XCTAssertTrue(events.contains { $0.id == observation.obj("body").id })
        XCTAssertTrue(events.contains { $0.str("kind") == "step_card" && safetyStop($0) })
        XCTAssertFalse(events.contains { reviewedCard($0)?.int("seq") == draft.seq })
        XCTAssertNil(currentCard(updated))
        XCTAssertEqual(VisitDelivery(updated, phone.queue).safety, VisitStrings.safetyRecorded)
        let help = try await phone.get(route.path + "/help", save: false)
        XCTAssertTrue(help.rows("requests").isEmpty)
        let again = restart()
        try again.restore()
        XCTAssertTrue(again.queue.isEmpty)
        XCTAssertNil(currentCard(again.displayVisit(saved)))
    }
}
