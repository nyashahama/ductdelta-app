import Foundation

typealias Record = [String: Any]

extension Dictionary where Key == String, Value == Any {
    func str(_ key: String) -> String { self[key] as? String ?? "" }
    func int(_ key: String) -> Int { self[key] as? Int ?? 0 }
    func flag(_ key: String) -> Bool { self[key] as? Bool == true }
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

// Never expose old instructions while waiting for a replacement or a safety review.
func currentCard(_ session: Record) -> Record? {
    let events = session.rows("events").sorted { $0.int("seq") < $1.int("seq") }
    guard ["active","concluded"].contains(session.str("status")), !events.contains(where: safetyStop) else { return nil }
    var current: Record?
    for event in events {
        let payload = event.obj("payload")
        switch event.str("kind") {
        case "step_card":
            let card = payload.obj("card"), validation = payload.obj("validation")
            let citations = card.rows("citations")
            guard event.int("seq") > 0, ["ask", "test", "inspect", "conclude"].contains(card.str("kind")),
                  validation.flag("evidence_reviewed"), !validation.flag("unverified_claims"),
                  !validation.flag("escalation"), card["citations"] is [Record],
                  card.str("kind") == "ask" || !citations.isEmpty,
                  citations.allSatisfy({ $0.flag("verified") }) else {
                current = nil
                continue
            }
            current = card.adding(["seq": event.int("seq"), "step": payload.int("step_number")])
        case "note": continue
        case "audio", "photo", "transcript":
            if payload.int("for_card_seq") != 0 { current = nil }
        case "feedback":
            if payload.flag("request_alternative") { current = nil }
        default: current = nil
        }
    }
    return current
}

struct UnitSpec: Decodable {
    let label: String
    let dimension: String
    let normal: [Double]
    let hard: [Double]

    func parse(_ text: String) -> Double? {
        let input = text.replacingOccurrences(of: ",", with: ".")
        guard input.filter(\.isNumber).count <= 15,
              input.range(of: #"^-?([0-9]+\.?[0-9]*|\.[0-9]+)$"#, options: .regularExpression) != nil,
              let value = Double(input), value >= hard[0], value <= hard[1] else { return nil }
        return value
    }
    func unusual(_ value: Double) -> Bool { value < normal[0] || value > normal[1] }
}
