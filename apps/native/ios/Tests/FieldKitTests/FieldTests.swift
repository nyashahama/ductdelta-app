import XCTest
@testable import FieldKit

final class FieldTests: XCTestCase {
    func testRecordIDs() {
        XCTAssertNotNil(uuid7().range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", options: .regularExpression))
    }

    func testOnlyReviewedCurrentAdviceIsUsable() {
        let ref: Record = ["source":"page","id":"page","claim":"Example","verified":true]
        let card: Record = ["kind":"inspect","title":"Check","instruction":"Read the display","safety":[String](),"citations":[ref]]
        let validation: Record = ["evidence_reviewed":true,"unverified_claims":false,"escalation":false]
        func example(_ change:Record = [:]) -> Record {
            let payload:Record = ["step_number":1,"for_seq":1,"card":card,"validation":validation]
            let step:Record = ["seq":2,"kind":"step_card","payload":payload.adding(change)]
            let symptom:Record = ["seq":1,"kind":"symptom","payload":["text":"No cooling"]]
            return ["id":"visit","status":"active","events":[symptom,step]]
        }
        XCTAssertNotNil(currentCard(example()))
        for edit:Record in [["verified":false],["source":"unknown"],["id":"../other"]] {
            XCTAssertNil(currentCard(example(["card":card.adding(["citations":[ref.adding(edit)]])])))
        }
        XCTAssertNil(currentCard(example(["card":card.adding(["kind":"test"])])))
        for edit:Record in [["unverified_claims":"false"],["evidence_reviewed":NSNumber(value:1)],["escalation":true],["technician_stopped":true]] {
            XCTAssertNil(currentCard(example(["validation":validation.adding(edit)])))
        }
        XCTAssertNil(currentCard(example(["for_seq":4])))
        let unsafe = sessionView(example(),[event("visit","skip",["reason":"unsafe","for_card_seq":2])])
        XCTAssertNil(currentCard(unsafe))
        XCTAssertFalse(awaitingCheck(unsafe))
        let answered = sessionView(example(),[event("visit","answer",["for_card_seq":2,"text":"Blank"])])
        XCTAssertNil(currentCard(answered))
        XCTAssertFalse(awaitingCheck(answered))
        var events = answered.rows("events")
        events[2].removeValue(forKey:"pending")
        XCTAssertTrue(awaitingCheck(answered.adding(["events":events])))
    }
}

extension FieldTests {
    func testScopeAndExpiry() {
        let server = "https://field.example.test"
        let profile: Record = ["origin": server, "token": "synthetic", "expires_at": "2025-01-01T00:00:00Z",
            "tenant": ["id": "a"], "user": ["id": "b", "role": "tech", "active": true]]
        XCTAssertTrue(validSession(server, profile, now: Date(timeIntervalSince1970: 0)))
        XCTAssertFalse(validSession("https://other.example.test", profile, now: Date(timeIntervalSince1970: 0)))
        XCTAssertFalse(validSession(server, profile, now: Date(timeIntervalSince1970: 2_000_000_000)))
        XCTAssertNotEqual(profileScope(server, profile), profileScope(server, profile.adding(["tenant": ["id": "c"]])))
        XCTAssertFalse(allowedOrigin("https://user@example.test", debug: true))
        XCTAssertFalse(allowedOrigin("http://127.0.0.1:8787", debug: false))
        XCTAssertTrue(allowedOrigin("http://127.0.0.1:8787", debug: true))
    }

    func testReplayOnlyConfirmedChanges() {
        let a = change("a", "/jobs/a", ["asset_id": "b"], method: "PATCH", version: 3)
        let b = change("a", "/jobs/a/close", [:])
        let c = event("c", "note", ["text": "test"])
        let ok: Record = ["id": a.id, "status": 200,"body":["id":"a","asset_id":"b","version":4,"status":"open"] as Record]
        let wrong = ok.adding(["body":["id":"wrong"]])
        XCTAssertEqual(reconcile([a],[wrong]).first?.id, a.id)
        let unrelated: Record = ["id":c.id,"status":201,"body":["session":["id":"d"]]]
        XCTAssertEqual(reconcile([c],[unrelated]).first?.id,c.id)
        XCTAssertEqual(a.str("if_match"), "\"3\"")
        XCTAssertEqual(reconcile([a], [ok, ok]).first?.id, a.id)
        XCTAssertEqual(reconcile([a], []).first?.id, a.id)
        XCTAssertTrue(reconcile([a], [ok]).isEmpty)
        let remaining = reconcile([a, b, c], [["id": a.id, "status": 412], ["id": b.id, "status": 424]])
        XCTAssertEqual(sendable(remaining).map(\.id), [c.id])
        XCTAssertEqual(remaining.first?.str("idempotency_key"), a.id)
    }

    func testReadings() throws {
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../shared/units.json")
        let specs = try JSONDecoder().decode([String: UnitSpec].self, from: Data(contentsOf: path))
        XCTAssertEqual(specs.count, 14)
        for spec in specs.values {
            XCTAssertNil(spec.parse("1e2"))
            XCTAssertNil(spec.parse("NaN"))
            XCTAssertNil(spec.parse(String(spec.hard[0] - 1)))
            XCTAssertNil(spec.parse(String(spec.hard[1] + 1)))
            XCTAssertFalse(spec.unusual(spec.normal[0]))
            XCTAssertFalse(spec.unusual(spec.normal[1]))
        }
        XCTAssertEqual(specs["degC"]?.parse("-1,5"), -1.5)
        XCTAssertEqual(specs["VAC"]?.unusual(700), true)
    }
}
