import XCTest

@testable import FieldKit

final class StreamRefreshTests: XCTestCase {
    private let route = Route(.visit, "visit", "job")
    private let header: Record = ["id": "visit", "job_id": "job", "status": "active"]
    private let issue: Record = ["id": "issue", "seq": 1, "kind": "symptom", "payload": ["text": "Rattle"]]
    private var waiting: Record { header.adding(["events": [issue]]) }
    private var next: Record {
        let ref: Record = ["source": "page", "id": "page", "claim": "Example", "verified": true]
        let card: Record = [
            "kind": "inspect", "title": "Check", "instruction": "Read the display", "safety": [String](),
            "citations": [ref],
        ]
        let validation: Record = ["evidence_reviewed": true, "unverified_claims": false, "escalation": false]
        let payload: Record = ["for_seq": 1, "step_number": 1, "card": card, "validation": validation]
        let step: Record = ["id": "card", "seq": 2, "kind": "step_card", "payload": payload]
        return header.adding(["events": [issue, step], "step_count": 1])
    }

    @MainActor func testCardArrivesWhileVisitIsStillLoadingHelp() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let model = FieldModel(workspace: work, specs: [:])
        let job: Record = [
            "id": "job", "version": 1, "asset_id": "unit", "asset": ["id": "unit"],
            "assigned_to": "tech", "status": "in_progress", "session": header,
        ]
        let started = expectation(description: "Loading visit help")
        let release = AsyncStream<Void>.makeStream()
        defer { release.continuation.finish() }
        var streamed = false
        api.request = { [self] path, _ in
            switch path {
            case "/jobs/job": return job
            case route.path: return streamed ? next : waiting
            case route.path + "/help":
                started.fulfill()
                for await _ in release.stream {}
                return ["requests": [Record]()]
            default: throw ServiceError("Unexpected request " + path)
            }
        }
        api.stream = { id, cursor, _ in
            XCTAssertEqual(id, "visit")
            XCTAssertEqual(cursor, 1)
            streamed = true
        }
        model.go(.visit, "visit", "job")
        await fulfillment(of: [started], timeout: 3)
        XCTAssertTrue(model.busy)
        let stream = StreamRefresh(route: route, epoch: work.epoch)
        var deferred: StreamRefresh?
        try await work.observeVisit(route.id, job: route.context, initial: model.record, progress: { _ in }) {
            data in
            if model.busy && stream.advances(data, model.record) { deferred = stream }
        }
        let refresh = try XCTUnwrap(deferred)
        XCTAssertNil(try refresh.latest(work, model.route, model.record, busy: model.busy))
        XCTAssertTrue(awaitingCheck(model.record))
        release.continuation.finish()
        while model.busy { await Task.yield() }
        let visible = try XCTUnwrap(refresh.latest(work, model.route, model.record, busy: model.busy))
        XCTAssertEqual(currentCard(visible)?.int("seq"), 2)
        XCTAssertFalse(awaitingCheck(visible))
    }

    @MainActor func testDeferredReadUsesLatestReceiptAndRespectsRefusal() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let refresh = StreamRefresh(route: route, epoch: work.epoch)
        try work.store(route.path, next)
        let note: Record = ["id": "note", "seq": 3, "kind": "note", "payload": ["text": "Display off"]]
        try work.store(route.path, header.adding(["events": [note]]))
        let visible = try XCTUnwrap(refresh.latest(work, route, waiting, busy: false))
        XCTAssertEqual(visible.rows("events").map(\.id), ["issue", "card", "note"])
        api.request = { _, _ in throw ServiceError("No access", status: 403) }
        do {
            _ = try await work.get(route.path)
            XCTFail()
        } catch { XCTAssertEqual((error as? ServiceError)?.status, 403) }
        XCTAssertNil(try refresh.latest(work, route, waiting, busy: false))
    }

    @MainActor func testDeferredReadCannotRevertAnAnswerOrCrossVisits() throws {
        let work = try ServiceStub().restore()
        try work.store(route.path, next)
        let refresh = StreamRefresh(route: route, epoch: work.epoch)
        let answer: Record = [
            "id": "reply", "seq": 3, "kind": "answer", "payload": ["text": "Off", "for_card_seq": 2] as Record,
        ]
        let advanced = next.adding(["events": next.rows("events") + [answer]])
        XCTAssertNil(try refresh.latest(work, route, advanced, busy: false))
        XCTAssertNil(try refresh.latest(work, Route(.visit, "visit", "other"), waiting, busy: false))
        XCTAssertNil(try refresh.latest(work, route, waiting.adding(["id": "other"]), busy: false))
        XCTAssertNil(
            try StreamRefresh(route: route, epoch: work.epoch - 1).latest(work, route, waiting, busy: false))
        try work.enqueue([event("visit", "answer", answer.obj("payload"))])
        XCTAssertNil(try refresh.latest(work, route, waiting, busy: false))
    }
}
