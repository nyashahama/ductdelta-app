import XCTest

@testable import FieldKit

final class VisitCorrectionTests: XCTestCase {
    func testLastReadingMovesTheWholeQuantityBelowItsLabel() {
        for (value, unit) in [("54.125", "°F"), ("-0.00001", "in. w.c."), ("0", "Ω")] {
            let caption = CorrectionStrings.lastReading(value, unit)
            XCTAssertEqual(caption.inline, "Last reading · \(value) \(unit)")
            XCTAssertEqual(caption.stacked, "Last reading\n\(value) \(unit)")
        }
    }

    func testLastAnswerKeepsSeparatorsInTheTechniciansWords() {
        let caption = CorrectionStrings.lastAnswer("Low · stage 2")
        XCTAssertEqual(caption.inline, "Last answer · Low · stage 2")
        XCTAssertEqual(caption.stacked, "Last answer\nLow · stage 2")
    }

    let first: Record = [
        "kind": "answer", "id": "a", "seq": 3, "payload": ["for_card_seq": 2, "text": "Running"] as Record,
    ]
    let second: Record = [
        "kind": "answer", "id": "b", "seq": 5, "payload": ["for_card_seq": 4, "text": "Stopped"] as Record,
    ]
    let route = Route(.visit, "visit", "job")

    func testDraftStaysWithItsResultAndOnlyASavedEditIsRemoved() throws {
        let a = try XCTUnwrap(latestResult([first]))
        let b = try XCTUnwrap(latestResult([first, second]))
        let fields = [a.field: "Slow", "correct": "Unbound legacy edit", "answer-4": "Stopped", "note": "Observe"]
        var kept = remainingVisitFields(fields, event("visit", "answer", second.obj("payload")))
        XCTAssertNil(b.payload(kept, [:]))
        XCTAssertEqual(a.payload(kept, [:])?.obj("replacement").str("text"), "Slow")
        kept[b.field] = "Off"
        let payload = try XCTUnwrap(b.payload(kept, [:]))
        XCTAssertEqual(payload.str("expected_result_id"), "b")
        XCTAssertEqual(payload.int("corrects_seq"), 5)
        XCTAssertEqual(payload.obj("replacement").int("for_card_seq"), 4)
        XCTAssertEqual(
            remainingVisitFields(kept, event("visit", "correction", payload)),
            [a.field: "Slow", "correct": "Unbound legacy edit", "note": "Observe"])
    }

    func testRepeatedOfflineEditTargetsOriginalAndExpectsMostRecentResult() throws {
        let original = first.adding(["pending": true])
        let a = try XCTUnwrap(latestResult([original]))
        let payload = try XCTUnwrap(a.payload([a.field: "Slow"], [:]))
        XCTAssertEqual(payload.str("corrects_event_id"), "a")
        XCTAssertNil(payload["corrects_seq"])
        let edit: Record = ["id": "edit", "kind": "correction", "pending": true, "seq": 4, "payload": payload]
        let b = try XCTUnwrap(latestResult([original, edit]))
        XCTAssertNil(b.payload([b.field: "  Slow  "], [:]))
        let next = try XCTUnwrap(b.payload([b.field: "Fast"], [:]))
        XCTAssertEqual(next.str("expected_result_id"), "edit")
        XCTAssertEqual(next.str("corrects_event_id"), "a")
        let synced = try XCTUnwrap(latestResult([first, edit]))
        XCTAssertTrue(synced.matches(b))
        XCTAssertEqual(synced.payload([synced.field: "Fast"], [:])?.int("corrects_seq"), 3)
        XCTAssertNil(latestResult([first, second, edit]))
        let skip: Record = [
            "kind": "skip", "seq": 6, "payload": ["reason": "no_tool", "for_card_seq": 5] as Record,
        ]
        XCTAssertNil(latestResult([skip]))
        XCTAssertEqual(latestResult([first, edit, skip])?.id, "edit")
    }

    private func recorded(_ unit: String) -> Record {
        first.adding([
            "kind": "reading",
            "payload": ["for_card_seq": 2, "quantity": ["value": 42, "unit": unit] as Record] as Record,
        ])
    }

    @MainActor func testOnlyTheDisplayedQuantityCanBeConfirmedAndSaved() async throws {
        let work = try ServiceStub().restore()
        let observation = recorded("VAC")
        let visit: Record = ["id": "visit", "job_id": "job", "status": "active", "events": [observation]]
        let job: Record = [
            "id": "job", "assigned_to": "tech", "version": 1, "status": "in_progress", "asset_id": "unit",
            "asset": ["id": "unit"], "session": visit,
        ]
        try work.store(route.path, visit)
        try work.store("/jobs/job", job)
        let specs = ["VAC": UnitSpec(label: "V AC", dimension: "voltage_ac", normal: [0, 660], hard: [0, 15000])]
        let edit = try XCTUnwrap(latestResult([observation]))
        let normal = try XCTUnwrap(edit.entry([edit.field: "70"], specs))
        let fields = [edit.field: "700"]
        let high = try XCTUnwrap(edit.entry(fields, specs))
        XCTAssertFalse(normal.unusual)
        XCTAssertTrue(high.unusual)
        XCTAssertNil(try work.queueCorrection(route, job, edit, [edit.field: "71"], specs, shown: normal))
        XCTAssertNil(try work.queueCorrection(route, job, edit, fields, specs, shown: normal))
        XCTAssertNil(try work.queueCorrection(route, job, edit, fields, specs, shown: high))
        XCTAssertNil(
            try work.queueCorrection(route, job, edit, [edit.field: "700.0"], specs, shown: high, confirmed: true))
        XCTAssertTrue(work.queue.isEmpty)
        let row = try XCTUnwrap(work.queueCorrection(route, job, edit, fields, specs, shown: high, confirmed: true))
        let replacement = row.obj("body").obj("payload").obj("replacement")
        XCTAssertTrue(replacement.flag("confirmed_out_of_range"))
        XCTAssertEqual(replacement.obj("quantity").number("value")?.doubleValue, 700)
        XCTAssertEqual(replacement.obj("quantity").str("unit"), "VAC")
    }

    func testUnitOnlyCorrectionUsesSelectedLimitsAndKeepsOtherDrafts() throws {
        let edit = try XCTUnwrap(latestResult([recorded("Pa")]))
        let specs = [
            "Pa": UnitSpec(
                label: "Pa", dimension: "pressure_diff", normal: [-5000, 15000], hard: [-100000, 250000]),
            "inWC": UnitSpec(label: "in. WC", dimension: "pressure_diff", normal: [-20, 60], hard: [-400, 1000]),
            "kPa": UnitSpec(
                label: "kPa", dimension: "pressure_gauge", normal: [-101.3, 4500], hard: [-101.3, 20700]),
        ]
        let fields = [edit.field: "42.00", edit.unitField: "inWC", "unit-correct-b": "Pa", "correct-b": "12"]
        XCTAssertEqual(edit.units(specs), ["Pa", "inWC"])
        for source in ["Pa", "inWC"] {
            XCTAssertEqual(meterUnits(source, specs), edit.units(specs))
        }
        XCTAssertEqual(meterUnits("kPa", specs), ["kPa"])
        XCTAssertTrue(meterUnits("unknown", specs).isEmpty)
        XCTAssertNil(edit.entry([edit.field: "42.00"], specs))
        XCTAssertNil(edit.entry([edit.field: "43", edit.unitField: "kPa"], specs))
        XCTAssertNil(edit.entry([edit.field: "43", edit.unitField: "unknown"], specs))
        XCTAssertNil(edit.entry([edit.field: "1001", edit.unitField: "inWC"], specs))
        let shown = try XCTUnwrap(edit.entry(fields, specs))
        let payload = try XCTUnwrap(edit.payload(fields, specs, shown: shown))
        let replacement = payload.obj("replacement")
        XCTAssertEqual(replacement.obj("quantity").str("unit"), "inWC")
        XCTAssertEqual(replacement.obj("quantity").number("value")?.doubleValue, 42)
        XCTAssertEqual(replacement.bool("confirmed_out_of_range"), false)
        XCTAssertEqual(
            remainingVisitFields(fields, event("visit", "correction", payload)),
            ["unit-correct-b": "Pa", "correct-b": "12"])
        let pascals = try XCTUnwrap(edit.entry([edit.field: "50"], specs))
        XCTAssertNil(edit.payload([edit.field: "50", edit.unitField: "inWC"], specs, shown: pascals))
        let high = [edit.field: "70", edit.unitField: "inWC"]
        let unusual = try XCTUnwrap(edit.entry(high, specs))
        XCTAssertTrue(unusual.unusual)
        XCTAssertNil(edit.payload([edit.field: "70"], specs, shown: unusual, confirmed: true))
    }

    @MainActor func testSafetyStopAllowsCorrectionWithoutRevivingGuidance() async throws {
        let work = try ServiceStub().restore()
        let stop: Record = [
            "kind": "skip", "seq": 5, "payload": ["reason": "unsafe", "for_card_seq": 4] as Record,
        ]
        let visit: Record = ["id": "visit", "job_id": "job", "status": "active", "events": [first, stop]]
        let job: Record = [
            "id": "job", "assigned_to": "tech", "version": 1, "status": "in_progress", "asset_id": "unit",
            "asset": ["id": "unit"], "session": visit,
        ]
        try work.store(route.path, visit)
        try work.store("/jobs/job", job)
        let edit = try XCTUnwrap(latestResult(visit.rows("events")))
        let row = try XCTUnwrap(work.queueCorrection(route, job, edit, [edit.field: "Slow"], [:]))
        XCTAssertEqual(row.obj("body").obj("payload").int("corrects_seq"), 3)
        let view = work.displayVisit(visit)
        XCTAssertEqual(latestResult(view.rows("events"))?.text, "Slow")
        XCTAssertTrue(view.rows("events").contains(where: safetyStop))
        XCTAssertNil(currentCard(view))
        XCTAssertFalse(awaitingCheck(view))
        XCTAssertThrowsError(try work.queueDecision(route, job, visit, 4, true, [:]))
    }

    @MainActor func testBackKeepsDraftAndCacheChangeStopsStaleButton() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let visit: Record = ["id": "visit", "job_id": "job", "status": "active", "events": [first]]
        let job: Record = [
            "id": "job", "assigned_to": "tech", "version": 1, "status": "in_progress", "asset_id": "unit",
            "asset": ["id": "unit"], "session": visit,
        ]
        service.request = { path, _ in path == "/jobs/job" ? job : path == "/sessions/visit" ? visit : [:] }
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        try await model.open(route)
        let a = try XCTUnwrap(latestResult(model.record.rows("events")))
        model.editingResult = a
        model.set(a.field, "Slow")
        model.back()
        XCTAssertEqual(model.route, route)
        XCTAssertNil(model.editingResult)
        XCTAssertTrue(model.flush())
        XCTAssertEqual(work.drafts.obj(route.draft).str(a.field), "Slow")
        model.editingResult = a
        try work.store(route.path, visit.adding(["events": [first, second]]))
        model.saveCorrection(a, shown: try XCTUnwrap(a.entry(model.fields, [:])))
        while model.busy { await Task.yield() }
        XCTAssertTrue(work.queue.isEmpty)
        XCTAssertEqual(model.editingResult, a)
        XCTAssertEqual(model.field(a.field), "Slow")
        XCTAssertEqual(latestResult(model.record.rows("events"))?.id, "b")
    }

    @MainActor func testSaveRechecksAssignmentAndLatestResultBeforeEnqueue() async throws {
        let work = try ServiceStub().restore()
        let visit: Record = ["id": "visit", "job_id": "job", "status": "active", "events": [first]]
        let job: Record = [
            "id": "job", "assigned_to": "tech", "version": 1, "status": "in_progress", "asset_id": "unit",
            "asset": ["id": "unit"], "session": visit,
        ]
        let edit = try XCTUnwrap(latestResult([first]))
        let fields = [edit.field: "Slow", "note": "Keep"]
        try work.store(route.path, visit)
        try work.store("/jobs/job", job.adding(["assigned_to": "other"]))
        XCTAssertThrowsError(try work.queueCorrection(route, job, edit, fields, [:]))
        try work.store("/jobs/job", job)
        try work.store(route.path, visit.adding(["events": [first, second]]))
        XCTAssertNil(try work.queueCorrection(route, job, edit, fields, [:]))
        XCTAssertTrue(work.queue.isEmpty)
        let current = try XCTUnwrap(latestResult([first, second]))
        let row = try XCTUnwrap(
            work.queueCorrection(route, job, current, [current.field: "Off", "note": "Keep"], [:]))
        XCTAssertEqual(row.obj("body").obj("payload").str("expected_result_id"), "b")
        XCTAssertEqual(work.drafts.obj(route.draft).str("note"), "Keep")
        XCTAssertNil(work.drafts.obj(route.draft)[current.field])
        XCTAssertNil(try work.queueCorrection(route, job, current, [current.field: "Off"], [:]))
        XCTAssertEqual(work.queue.count, 1)
    }
}
