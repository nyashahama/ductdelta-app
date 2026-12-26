import Foundation

func triggersCheck(_ row:Record, _ events:[Record]) -> Bool {
    let payload = row.obj("payload")
    switch row.str("kind") {
    case "photo": return payload.int("for_card_seq") > 0
    case "transcript":
        return events.contains { $0.int("seq") == payload.int("audio_seq") && $0.obj("payload").int("for_card_seq") > 0 }
    case "feedback": return payload.flag("request_alternative")
    default: return ["symptom","reading","answer","skip","correction","resumed","conclusion_rejected"].contains(row.str("kind"))
    }
}

func awaitingCheck(_ visit:Record) -> Bool {
    let events = visit.rows("events")
    guard visit.str("status") == "active", !events.contains(where:safetyStop) else { return false }
    let last = events.last { row in
        !["photo","transcript","note","audio","feedback"].contains(row.str("kind")) || triggersCheck(row,events)
    }
    guard let last, !last.flag("pending") else { return false }
    return triggersCheck(last,events)
}

func acceptedCause(_ visit:Record) -> String? {
    let events = visit.rows("events")
    guard visit.str("status") == "concluded", !events.contains(where:safetyStop),
          let index = events.lastIndex(where:{ !["note","audio","photo","transcript"].contains($0.str("kind")) }),
          events[index].str("kind") == "conclusion_accepted",
          let proposal = currentCard(visit.adding(["events":Array(events.prefix(index))])) else { return nil }
    let target = events[index].obj("payload").int("card_seq")
    guard target > 0, target == proposal.int("seq"), proposal.str("kind") == "conclude" else { return nil }
    let cause = proposal.obj("conclusion").str("cause")
    return cause.isEmpty ? nil : cause
}

func progressLabel(_ stage:String) -> String {
    switch stage {
    case "looking_up_fault_code": return "Looking up the fault code…"
    case "searching_manual": return "Searching the manual…"
    case "reading_pages": return "Reading reference pages…"
    case "checking_prior_fixes": return "Checking prior repairs…"
    case "checking_asset_history": return "Checking unit history…"
    case "writing": return "Preparing the next check…"
    default: return "Waiting for the next check…"
    }
}

func visitPreview(_ visit:Record,_ stage:String) -> String {
    let events = visit.rows("events")
    if events.contains(where:safetyStop) { return "Safety stop · Consult your lead" }
    if acceptedCause(visit) != nil { return "Cause confirmed" }
    if let card = currentCard(visit) { return "Step \(card.int("step")) · \(card.str("title"))" }
    if awaitingCheck(visit) { return progressLabel(stage) }
    if events.contains(where:{ $0.flag("pending") || $0.str("kind") == "pending" }) { return "Waiting to sync" }
    return events.isEmpty ? "" : "Open visit to review"
}
