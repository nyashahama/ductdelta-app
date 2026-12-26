import Foundation

/// A repair is only described as working when the technician explicitly confirmed
/// service and supplied evidence. Later team notes may describe a different visit.
func verificationAllowed(_ result: String, _ text: String, measured: Bool = false) -> Bool {
    let clean = singleLine(text).lowercased()
    if clean.isEmpty { return measured && result == "restored" }
    if !clean.contains(where: { $0.isNumber || $0.isLetter })
        || ["n/a", "n.a"].contains(clean.trimmingCharacters(in: CharacterSet(charactersIn: ". ")))
    {
        return false
    }
    if result == "unverified" { return true }
    let subject = "(?:service|repair|unit|system|operation|heating|cooling|it)"
    let unable =
        #"^(?:(?:i|we) )?(?:unable to|not able to|cannot|can not|could not|did not|can['’]t|couldn['’]t|didn['’]t) (?:test|verify|check)(?: (?:the )?"#
        + subject + ")?$"
    let negative =
        "^(?:(?:the )?" + subject
        + #" )?(?:(?:is |was )?(?:still )?not|(?:still )?(?:isn|wasn)['’]t|has(?: not|n['’]t) been) (?:tested|verified|checked|restored|working|heating|cooling)$"#
    let failed = [
        "no test", "no test possible", "no test performed", "no test done", "test failed", "final test failed",
        "verification failed", "test did not pass", "test unsuccessful",
    ]
    return result == "restored"
        && !clean.components(separatedBy: CharacterSet(charactersIn: ".!?:;,()–—-")).contains { sentence in
            let clause = sentence.replacingOccurrences(
                of: " (?:because|due to) .*", with: "", options: .regularExpression
            ).trimmed
            return failed.contains(clause) || clause.range(of: unable, options: .regularExpression) != nil
                || clause.range(of: negative, options: .regularExpression) != nil
        }
}

func singleLine(_ text: String) -> String { text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ") }

func amount(_ input: String) -> Double? {
    let text = input.replacingOccurrences(of: ",", with: ".")
    guard text.range(of: #"^(?:[0-9]+(?:\.[0-9]{1,2})?|\.[0-9]{1,2})$"#, options: .regularExpression) != nil,
        let number = Double(text), number.isFinite
    else { return nil }
    return number
}

func plainNumber(_ value: Double) -> String {
    guard value.isFinite, let number = Decimal(string: String(value), locale: Locale(identifier: "en_US_POSIX"))
    else { return "" }
    return NSDecimalNumber(decimal: number).stringValue
}

struct RepairEvidence {
    let card: Record
    let unit: String
    let spec: UnitSpec
    let before: Double
    var title: String { card.str("title") }
    private func prefix(_ legacy: Bool) -> String {
        let step = legacy ? String(card.int("seq")) : "\(card.int("step")), ref \(card.int("seq"))"
        return "Repair check (step \(step)): \(plainNumber(before)) \(spec.label) before, "
    }
    private var suffix: String { " \(spec.label) after." }
    func read(_ notes: String) -> Double? {
        let line = notes.components(separatedBy: "\n").first ?? ""
        guard let head = [prefix(false), prefix(true)].first(where: { line.hasPrefix($0) }),
            line.hasSuffix(suffix), line.count > head.count + suffix.count
        else { return nil }
        return spec.parse(String(line.dropFirst(head.count).dropLast(suffix.count)))
    }
    func line(_ after: Double, original: String = "") -> String {
        if read(original) == after { return original.components(separatedBy: "\n")[0] }
        return prefix(false) + plainNumber(after) + suffix
    }
    var identity: String { prefix(false) }
}

func repairReading(_ session: Record, _ specs: [String: UnitSpec]) -> RepairEvidence? {
    guard !missingStep(session) else { return nil }
    let events = session.rows("events")
    guard !events.contains(where: safetyStop) else { return nil }
    guard let response = events.last(where: { $0.str("kind") == "reading" }) else { return nil }
    let corrected = events.last {
        $0.str("kind") == "correction" && $0.obj("payload").int("corrects_seq") == response.int("seq")
    }
    let reading = corrected?.obj("payload").obj("replacement") ?? response.obj("payload")
    let cardID = reading.int("for_card_seq")
    guard !response.flag("pending"), corrected?.flag("pending") != true,
        cardID == response.obj("payload").int("for_card_seq"),
        cardID < response.int("seq"), let source = events.first(where: { $0.int("seq") == cardID }),
        let card = reviewedCard(source), card.str("kind") == "test"
    else { return nil }
    let quantity = reading.obj("quantity")
    let unit = quantity.str("unit")
    guard let spec = specs[unit], let number = quantity.number("value")?.doubleValue,
        spec.parse(plainNumber(number)) != nil,
        convertReading(number, unit, card.obj("expected").str("unit")) != nil
    else { return nil }
    return RepairEvidence(card: card, unit: unit, spec: spec, before: number)
}

func serviceCheck(_ notes: String, _ evidence: RepairEvidence?) -> (
    after: Double?, verification: String, notes: String
) {
    var lines = notes.components(separatedBy: "\n")
    let after = evidence?.read(notes)
    if after != nil { lines.removeFirst() }
    var verification = ""
    if lines.first?.hasPrefix("Verification: ") == true {
        verification = String(lines.removeFirst().dropFirst("Verification: ".count))
    }
    return (after, verification, lines.joined(separator: "\n"))
}

func confirmedResult(_ report: Record, _ evidence: RepairEvidence? = nil) -> String {
    let selection = report.str("service_result")
    let check = serviceCheck(report.str("notes"), evidence)
    if selection == "restored" && !verificationAllowed(selection, check.verification, measured: check.after != nil)
    {
        return ""
    }
    return selection
}

func customerReport(_ report: Record, _ evidence: RepairEvidence? = nil) -> String {
    let work = "Work performed: " + report.str("action")
    switch confirmedResult(report, evidence) {
    case "restored": return work + "\nService was working when we checked it during this visit."
    case "unverified": return work + "\nWe were unable to verify service during this visit."
    default: return work
    }
}
