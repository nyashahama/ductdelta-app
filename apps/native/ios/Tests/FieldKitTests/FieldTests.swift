import XCTest

@testable import FieldKit

final class FieldTests: XCTestCase {
    func testNormalizeBuildOriginsAndRejectUnsafeLocations() {
        XCTAssertEqual(
            canonicalOrigin("HTTPS://Field.Example.Test:443/", debug: false), "https://field.example.test")
        XCTAssertEqual(
            canonicalOrigin("https://Field.Example.Test:8443", debug: false), "https://field.example.test:8443")
        XCTAssertEqual(canonicalOrigin("http://127.0.0.1:8787", debug: true), "http://127.0.0.1:8787")
        for invalid in [
            "", "https://localhost", "https://example.test:0", "https://user@field.test",
            "https://field.test:99999",
            "https://127.0.0.1", "https://0.0.0.0", "https://localhost.", "https://field.test/path",
            "https://field.test?hint=yes", "http://field.test",
        ] {
            XCTAssertNil(canonicalOrigin(invalid, debug: false), invalid)
        }
    }

    func testReviewedAudioAndUnrelatedDraftSurvival() {
        let typed = diagnosisRequest("j", "a", "Noise", [], [:])
        let spoken = diagnosisRequest("j", "a", "Noise", [], typed, audio: "clip")
        XCTAssertEqual(spoken.str("source"), "voice")
        XCTAssertEqual(spoken.str("audio_key"), "clip")
        XCTAssertNotEqual(spoken.id, typed.id)
        XCTAssertEqual(diagnosisRequest("j", "a", "Noise", [], spoken, audio: "clip").id, spoken.id)
        XCTAssertNotEqual(diagnosisRequest("j", "a", "Noise", [], spoken).id, spoken.id)
        let fields = ["answer-4": "Typed", "answer-2": "Older", "note": "Private"]
        let answer = event("v", "answer", ["for_card_seq": 4, "text": "Typed"] as Record)
        XCTAssertEqual(remainingVisitFields(fields, answer), ["answer-2": "Older", "note": "Private"])
        let choice = event("v", "answer", ["for_card_seq": 4, "choice": "No"] as Record)
        XCTAssertEqual(remainingVisitFields(fields, choice), fields)
        let photo = event("v", "photo", ["caption": "Private"])
        XCTAssertEqual(remainingVisitFields(fields, photo), ["answer-2": "Older", "answer-4": "Typed"])
        let clip = event("v", "audio", ["for_card_seq": 4])
        XCTAssertEqual(remainingVisitFields(fields, clip), fields)
        let gate = VoiceGate()
        let early = gate.begin(held: true)
        gate.cancel()
        let current = gate.begin(held: false)
        XCTAssertFalse(gate.canStart(early, active: true))
        XCTAssertFalse(gate.canStart(current, active: false))
        XCTAssertTrue(gate.canStart(current, active: true))
        XCTAssertEqual(gate.finish(current, reason: .limit), .review)
        XCTAssertEqual(gate.finish(current, reason: .send), .discard)
        let hold = gate.begin(held: true)
        XCTAssertEqual(gate.finish(hold, reason: .release), .submit)
    }

    func testRecordIDs() {
        XCTAssertNotNil(
            uuid7().range(
                of: "^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
                options: .regularExpression))
    }

    func testOnlyReviewedCurrentAdviceIsUsable() {
        let ref: Record = ["source": "page", "id": "page", "claim": "Example", "verified": true]
        let card: Record = [
            "kind": "inspect", "title": "Check", "instruction": "Read the display", "safety": [String](),
            "citations": [ref],
        ]
        let validation: Record = ["evidence_reviewed": true, "unverified_claims": false, "escalation": false]
        func example(_ change: Record = [:]) -> Record {
            let payload: Record = ["step_number": 1, "for_seq": 1, "card": card, "validation": validation]
            let step: Record = ["seq": 2, "kind": "step_card", "payload": payload.adding(change)]
            let symptom: Record = ["seq": 1, "kind": "symptom", "payload": ["text": "No cooling"]]
            return ["id": "visit", "status": "active", "events": [symptom, step]]
        }
        XCTAssertNotNil(currentCard(example()))
        let gap = example().adding(["step_count": 2])
        XCTAssertNil(currentCard(gap))
        XCTAssertEqual(visitPreview(gap, ""), "Update visit · New check available")
        let lastAnswer = gap.adding([
            "events": gap.rows("events") + [["kind": "answer", "seq": 3, "payload": ["for_card_seq": 2]]]
        ])
        XCTAssertTrue(awaitingCheck(lastAnswer))
        XCTAssertEqual(visitPreview(lastAnswer, ""), progressLabel(""))
        XCTAssertNotNil(currentCard(example(["step_number": 3]).adding(["step_count": 2])))
        for edit: Record in [["verified": false], ["source": "unknown"], ["id": "../other"]] {
            XCTAssertNil(currentCard(example(["card": card.adding(["citations": [ref.adding(edit)]])])))
        }
        XCTAssertNil(currentCard(example(["card": card.adding(["kind": "test"])])))
        for edit: Record in [
            ["unverified_claims": "false"], ["evidence_reviewed": NSNumber(value: 1)], ["escalation": true],
            ["technician_stopped": true],
        ] {
            XCTAssertNil(currentCard(example(["validation": validation.adding(edit)])))
        }
        XCTAssertNil(currentCard(example(["for_seq": 4])))
        let clip: Record = [
            "id": "a", "kind": "audio", "seq": 3, "payload": ["for_card_seq": 2, "duration_ms": 2100],
        ]
        let spoken = example().adding(["events": example().rows("events") + [clip]])
        XCTAssertNotNil(currentCard(spoken))
        XCTAssertTrue(waitingForSpeech(spoken, 2))
        let typed: Record = [
            "id": "answer", "kind": "answer", "seq": 4, "payload": ["for_card_seq": 2, "text": "Off"] as Record,
        ]
        let second = example().rows("events")[1]
        let later = second.adding([
            "seq": 5, "payload": second.obj("payload").adding(["for_seq": 4, "step_number": 2]),
        ])
        let late: Record = [
            "id": "spoken", "kind": "transcript", "seq": 6, "payload": ["audio_seq": 3, "text": "Off"] as Record,
        ]
        let next = spoken.adding(["events": spoken.rows("events") + [typed, later, late]])
        XCTAssertEqual(currentCard(next)?.int("seq"), 5)
        XCTAssertFalse(waitingForSpeech(next, 5))
        XCTAssertFalse(awaitingCheck(next))
        let spokenAnswer = spoken.adding(["events": spoken.rows("events") + [late.adding(["seq": 4])]])
        XCTAssertNil(currentCard(spokenAnswer))
        XCTAssertTrue(awaitingCheck(spokenAnswer))
        let unsafe = sessionView(example(), [event("visit", "skip", ["reason": "unsafe", "for_card_seq": 2])])
        XCTAssertNil(currentCard(unsafe))
        XCTAssertFalse(awaitingCheck(unsafe))
        let answered = sessionView(example(), [event("visit", "answer", ["for_card_seq": 2, "text": "Blank"])])
        XCTAssertNil(currentCard(answered))
        XCTAssertFalse(awaitingCheck(answered))
        var events = answered.rows("events")
        events[2].removeValue(forKey: "pending")
        XCTAssertTrue(awaitingCheck(answered.adding(["events": events])))
    }
}

extension FieldTests {
    func testOfflineJobAndEquipmentStayTogether() {
        let queue = [
            change("job", "/jobs", ["id": "job", "reported_fault": "Rattle"]),
            change("job", "/sites", ["id": "s", "name": "Gym"]),
            change("job", "/assets", ["id": "a", "site_id": "s", "model_text": "ABC"]),
            change("job", "/jobs/job", ["asset_id": "a"], method: "PATCH", version: 1),
        ]
        let visible = jobView(["id": "job"], queue)
        XCTAssertTrue(visible.flag("pending"))
        XCTAssertEqual(visible.str("reported_fault"), "Rattle")
        XCTAssertEqual(visible.obj("asset").str("site_name"), "Gym")
        XCTAssertEqual(visible.obj("asset").str("model_text"), "ABC")
        XCTAssertFalse(jobView(["id": "other"], queue).flag("pending"))
        let changed = jobView(["id": "job", "version": 3, "asset_id": "b"], Array(queue.dropFirst()))
        XCTAssertEqual(changed.str("asset_id"), "b")
        XCTAssertTrue(changed.flag("pending"))
    }

    func testScopeAndExpiry() {
        let server = "https://field.example.test"
        let profile: Record = [
            "origin": server, "token": "synthetic", "expires_at": "2025-01-01T00:00:00Z",
            "tenant": ["id": "a"], "user": ["id": "b", "role": "tech", "active": true],
        ]
        XCTAssertTrue(validSession(server, profile, now: Date(timeIntervalSince1970: 0)))
        XCTAssertFalse(validSession("https://other.example.test", profile, now: Date(timeIntervalSince1970: 0)))
        XCTAssertFalse(validSession(server, profile, now: Date(timeIntervalSince1970: 2_000_000_000)))
        XCTAssertNotEqual(
            profileScope(server, profile), profileScope(server, profile.adding(["tenant": ["id": "c"]])))
        XCTAssertFalse(allowedOrigin("https://user@example.test", debug: true))
        XCTAssertFalse(allowedOrigin("http://127.0.0.1:8787", debug: false))
        XCTAssertTrue(allowedOrigin("http://127.0.0.1:8787", debug: true))
    }

    func testReplayOnlyConfirmedChanges() {
        let a = change("a", "/jobs/a", ["asset_id": "b"], method: "PATCH", version: 3)
        let b = change("a", "/jobs/a/close", [:])
        let c = event("c", "note", ["text": "test"])
        let ok: Record = [
            "id": a.id, "status": 200,
            "body": ["id": "a", "asset_id": "b", "version": 4, "status": "open"] as Record,
        ]
        let wrong = ok.adding(["body": ["id": "wrong"]])
        XCTAssertEqual(reconcile([a], [wrong]).first?.id, a.id)
        let unrelated: Record = ["id": c.id, "status": 201, "body": ["session": ["id": "d"]]]
        XCTAssertEqual(reconcile([c], [unrelated]).first?.id, c.id)
        XCTAssertEqual(a.str("if_match"), "\"3\"")
        XCTAssertEqual(reconcile([a], [ok, ok]).first?.id, a.id)
        XCTAssertEqual(reconcile([a], []).first?.id, a.id)
        XCTAssertTrue(reconcile([a], [ok]).isEmpty)
        let remaining = reconcile([a, b, c], [["id": a.id, "status": 412], ["id": b.id, "status": 424]])
        XCTAssertEqual(sendable(remaining).map(\.id), [c.id])
        XCTAssertEqual(remaining.first?.str("idempotency_key"), a.id)
    }

    func testConversionAndPrecision() throws {
        XCTAssertEqual(preferredUnit("degF", "metric"), "degC")
        XCTAssertEqual(preferredUnit("Pa", "imperial"), "inWC")
        XCTAssertNil(convertReading(1, "ohm", "degC"))
        XCTAssertEqual(try XCTUnwrap(convertReading(100, "psig", "kPa")), 689.4757293168, accuracy: 1e-9)
        XCTAssertEqual(try XCTUnwrap(convertReading(1, "inWC", "Pa")), 249.08891, accuracy: 1e-9)
        let expected: Record = ["unit": "degF", "value": 68, "tolerance": 9]
        let boundary = try XCTUnwrap(meterScale(expected, "degC", 25))
        XCTAssertEqual(boundary.target, 20, accuracy: 1e-10)
        XCTAssertEqual(try XCTUnwrap(boundary.tolerance), 5, accuracy: 1e-10)
        XCTAssertEqual(boundary.comparison("°C"), "Within range")
        XCTAssertEqual(meterScale(expected, "degC", 27)?.comparison("°C"), "2 °C above range")
        XCTAssertEqual(meterScale(expected, "degC", 14.8)?.comparison("°C"), "0.2 °C below range")
        XCTAssertEqual(pressMeterKey("-", "."), "-0.")
        XCTAssertEqual("12345678901234567".reduce("", pressMeterKey), "1234567890123456")
        XCTAssertEqual(pressMeterKey("42", "±"), "-42")
        XCTAssertEqual(formatReading(1e-8), "0.00000001")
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
