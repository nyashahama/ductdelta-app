import XCTest

@testable import FieldKit

final class CardReviewTests: XCTestCase {
    private func visit(_ edits: Record = [:], version: Any = 1) -> Record {
        let source: Record = ["source": "page", "id": "p", "verified": true, "claim": "Use A1, (B2) or FAN-440.1."]
        let card: Record = [
            "kind": "inspect", "title": "Panel", "instruction": "Read display",
            "safety": ["Leave guards in place"], "hypotheses": [], "citations": [source],
        ]
        let review = ["evidence_reviewed": true, "escalation": false, "unverified_claims": false]
        let payload: Record = [
            "v": version, "for_seq": 1, "step_number": 1, "validation": review, "card": card.adding(edits),
        ]
        let events: [Record] = [
            ["seq": 1, "kind": "symptom"], ["seq": 2, "kind": "step_card", "payload": payload],
        ]
        return ["status": "active", "events": events]
    }

    func testOnlyCompletePartsCanReachARepairProposal() {
        let proposal: Record = ["cause": "Worn belt", "action": "Replace", "confidence": 0.8]
        let part: Record = ["part_number": "A1", "description": "Belt"]
        func check(_ edits: Record) -> Record? {
            currentCard(visit(["kind": "conclude", "conclusion": proposal.adding(edits)]))
        }
        XCTAssertNotNil(check([:]))
        XCTAssertNotNil(check(["parts": [part, part.adding(["part_number": "B2", "description": ""])]]))
        XCTAssertNil(check(["confidence": "0.8"]))
        for number in ["FAN", "FAN-440", "440.1", "FAN-440.2", "a1", "A1 "] {
            XCTAssertNil(check(["parts": [part.adding(["part_number": number])]]), number)
        }
        XCTAssertNotNil(check(["parts": [part.adding(["part_number": "FAN-440.1"])]]))
        let history: Record = ["source": "fix_record", "id": "f", "verified": true, "claim": "Use A1."]
        XCTAssertNil(
            currentCard(
                visit([
                    "kind": "conclude", "conclusion": proposal.adding(["parts": [part]]), "citations": [history],
                ])))
        for bad: Any in [
            "A1", [part, "missing"], [["part_number": "A1"]], [part.adding(["description": 1])],
            [part.adding(["part_number": " "])], [part.adding(["part_number": String(repeating: "A", count: 61)])],
            [part.adding(["description": String(repeating: "🧊", count: 201)])],
        ] {
            XCTAssertNil(check(["parts": bad]))
        }
    }

    func testTextFollowsServerScalarLimitsAndVersion() {
        XCTAssertNotNil(currentCard(visit(["title": String(repeating: "🧊", count: 120)])))
        XCTAssertNil(currentCard(visit(["title": String(repeating: "e\u{301}", count: 61)])))
        XCTAssertNil(currentCard(visit(["safety": ["Check\0guard"]])))
        XCTAssertNil(currentCard(visit(["hypotheses": [["cause": "Loose belt", "likelihood": "0.5"]]])))
        XCTAssertNil(currentCard(visit(version: 2)))
        XCTAssertNil(currentCard(visit(version: true)))
        let original = visit()
        let damaged: [Any] = original.rows("events") + ["unreadable"]
        XCTAssertNil(currentCard(original.adding(["events": damaged])))
    }

    func testExpectedReadingsMatchTheCatalogAtBothLimits() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../shared/units.json")
        let specs = try JSONDecoder().decode([String: UnitSpec].self, from: Data(contentsOf: url))
        XCTAssertEqual(Set(specs.keys), Set(measurementUnits))
        for (name, spec) in specs {
            func advertised(_ target: Double) -> Bool {
                let expected: Record = ["unit": name, "value": target]
                return currentCard(visit(["kind": "test", "expected": expected])) != nil
            }
            XCTAssertTrue(advertised(spec.hard[0]), name)
            XCTAssertTrue(advertised(spec.hard[1]), name)
            XCTAssertFalse(advertised(spec.hard[0].nextDown), name)
            XCTAssertFalse(advertised(spec.hard[1].nextUp), name)
        }
        let huge: Record = ["unit": "psig", "value": 1, "tolerance": Double.greatestFiniteMagnitude]
        XCTAssertNil(currentCard(visit(["kind": "test", "expected": huge])))
        XCTAssertNil(meterScale(huge, "kPa", 2))
        let overflow: Record = ["unit": "inWC", "value": 1, "tolerance": 1e307]
        XCTAssertNotNil(meterScale(overflow, "inWC", nil))
        XCTAssertNil(meterScale(overflow, "Pa", nil))
        XCTAssertNil(currentCard(visit(["kind": "test", "expected": overflow])))
    }

    func testADamagedReplacementNeverRestoresAPreviousInstruction() {
        let original = visit()
        var events = original.rows("events")
        let replacement = events[1].adding(["seq": 3, "payload": events[1].obj("payload").adding(["v": 2])])
        events.append(replacement)
        XCTAssertNil(currentCard(original.adding(["events": events])))
        events.append(["seq": 4, "kind": "skip", "payload": ["reason": "unsafe"]])
        events.append(events[1].adding(["seq": 5]))
        XCTAssertNil(currentCard(original.adding(["events": events])))
    }
}
