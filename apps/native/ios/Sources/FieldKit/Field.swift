import CoreFoundation
import Foundation

typealias Record = [String: Any]

extension Dictionary where Key == String, Value == Any {
    func str(_ key: String) -> String { self[key] as? String ?? "" }
    func number(_ key: String) -> NSNumber? {
        guard let value = self[key] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else { return nil }
        return value
    }
    func decimalText(_ key: String) -> String {
        guard let value = number(key)?.doubleValue, value.isFinite else { return "" }
        return plainNumber(value)
    }
    func int(_ key: String) -> Int { number(key) as? Int ?? 0 }
    func bool(_ key: String) -> Bool? {
        guard let value = self[key] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
        return value.boolValue
    }
    func flag(_ key: String) -> Bool { bool(key) == true }
    func obj(_ key: String) -> Record { self[key] as? Record ?? [:] }
    func rows(_ key: String) -> [Record] { self[key] as? [Record] ?? [] }
    func strings(_ key: String) -> [String] { self[key] as? [String] ?? [] }
    var id: String { str("id") }
    var equipment: String { [str("manufacturer_text"), str("model_text"), str("serial")].joinedNonEmpty() }
    func adding(_ other: Record) -> Record { merging(other) { _, latest in latest } }
}

extension Array where Element == String {
    func joinedNonEmpty(_ separator: String = " · ") -> String {
        filter { !$0.isEmpty }.joined(separator: separator)
    }
}

func uuid7() -> String {
    var bytes = UUID().uuid
    let timestamp = UInt64(Date().timeIntervalSince1970 * 1000)
    withUnsafeMutableBytes(of: &bytes) { raw in
        for i in 0..<6 { raw[i] = UInt8(truncatingIfNeeded: timestamp >> (8 * (5 - i))) }
        raw[6] = 0x70 | (raw[6] & 0x0f)
    }
    return UUID(uuid: bytes).uuidString.lowercased()
}

func safetyStop(_ event: Record) -> Bool {
    let p = event.obj("payload")
    return (event.str("kind") == "skip" && p.str("reason") == "unsafe")
        || (event.str("kind") == "feedback" && p.str("reason") == "unsafe_suggestion")
        || p.obj("validation").flag("technician_stopped")
}

// Re-check the server verdict and the fields used by the UI, including when offline.
let measurementUnits: Set<String> = [
    "VAC", "VDC", "A", "ohm", "uF", "psig", "kPa", "inWC", "Pa", "degF", "degC", "RPM", "percent", "Hz",
]
extension Dictionary where Key == String, Value == Any {
    fileprivate func validText(_ key: String, _ limit: Int) -> Bool {
        !str(key).trimmed.isEmpty && str(key).count <= limit
    }
}

func reviewedCard(_ event: Record) -> Record? {
    let p = event.obj("payload")
    let seq = event.int("seq")
    let step = p.int("step_number")
    let card = p.obj("card")
    let v = p.obj("validation")
    guard event.str("kind") == "step_card", p.int("for_seq") > 0, p.int("for_seq") < seq,
        (1...40).contains(step), v.flag("evidence_reviewed"), v.bool("unverified_claims") == false,
        v.bool("escalation") == false, v["technician_stopped"] == nil || v.bool("technician_stopped") == false
    else { return nil }
    let kind = card.str("kind")
    guard card.validText("title", 120), card.validText("instruction", 1500),
        let refs = card["citations"] as? [Record], refs.count <= 8, kind == "ask" || !refs.isEmpty,
        refs.allSatisfy({
            $0.flag("verified") && ["page", "fix_record"].contains($0.str("source"))
                && $0.id.range(of: "^[A-Za-z0-9_-]{1,100}$", options: .regularExpression) != nil
                && $0.validText("claim", 300)
        })
    else { return nil }
    let notes = card.strings("safety")
    let choices = card.strings("choices")
    let hypotheses = card.rows("hypotheses")
    guard card["safety"] == nil || card["safety"] is [String], notes.count <= 5,
        notes.allSatisfy({ !$0.trimmed.isEmpty && $0.count <= 400 }),
        card["choices"] == nil || card["choices"] is [String], choices.count <= 6,
        Set(choices).count == choices.count,
        choices.allSatisfy({ !$0.trimmed.isEmpty && $0.count <= 200 }), kind != "ask" || choices.count != 1,
        card["hypotheses"] == nil || card["hypotheses"] is [Record], hypotheses.count <= 5,
        hypotheses.allSatisfy({
            $0.validText("cause", 200) && (0...1).contains($0.number("likelihood")?.doubleValue ?? -1)
        }),
        (kind == "test") == (card["expected"] != nil), (kind == "conclude") == (card["conclusion"] != nil)
    else { return nil }
    switch kind {
    case "test":
        let expected = card.obj("expected")
        guard choices.isEmpty, measurementUnits.contains(expected.str("unit")),
            expected.number("value")?.doubleValue.isFinite == true
        else { return nil }
        if expected["tolerance"] != nil {
            guard let tolerance = expected.number("tolerance")?.doubleValue, tolerance.isFinite, tolerance >= 0
            else { return nil }
        }
    case "conclude":
        let result = card.obj("conclusion")
        guard choices.isEmpty, result.validText("cause", 500), result.validText("action", 2000),
            (0...1).contains(result.number("confidence")?.doubleValue ?? -1), result.rows("parts").count <= 10
        else { return nil }
    case "ask", "inspect": break
    default: return nil
    }
    return card.adding(["seq": seq, "step": step])
}

// An earlier check cannot reappear while later evidence is waiting for review.
func currentCard(_ session: Record) -> Record? {
    let events = session.rows("events")
    guard ["active", "concluded"].contains(session.str("status")), !events.contains(where: safetyStop) else {
        return nil
    }
    var current: Record?
    var previous = 0
    var trigger = 0
    for event in events {
        let seq = event.int("seq")
        guard seq > previous else { return nil }
        previous = seq
        let payload = event.obj("payload")
        switch event.str("kind") {
        case "step_card": current = payload.int("for_seq") == trigger ? reviewedCard(event) : nil
        case "note": continue
        case "audio": continue
        case "photo", "transcript", "feedback":
            if triggersCheck(event, events) {
                current = nil
                trigger = seq
            }
        default:
            current = nil
            trigger = triggersCheck(event, events) ? seq : 0
        }
    }
    guard let current, current.int("step") >= session.int("step_count") else { return nil }
    return current
}

struct UnitSpec: Decodable {
    let label: String
    let dimension: String
    let normal: [Double]
    let hard: [Double]

    func parse(_ text: String) -> Double? {
        guard let value = decimalValue(text), value >= hard[0], value <= hard[1] else { return nil }
        return value
    }

    func decimalValue(_ text: String) -> Double? {
        let input = text.replacingOccurrences(of: ",", with: ".")
        guard input.filter(\.isNumber).count <= 15,
            input.range(of: #"^-?([0-9]+\.?[0-9]*|\.[0-9]+)$"#, options: .regularExpression) != nil
        else { return nil }
        return Double(input)
    }
    func unusual(_ value: Double) -> Bool { value < normal[0] || value > normal[1] }
}
