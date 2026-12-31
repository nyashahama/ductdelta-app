import Foundation

/// The work order and event log arrive independently. Never step back to
/// an older instruction, or borrow a count from a different diagnosis.
func keepingSteps(_ visit: Record, _ summary: Record) -> Record {
    guard !visit.id.isEmpty, visit.id == summary.id, visit.str("job_id") == summary.str("job_id"),
        summary.int("step_count") > visit.int("step_count")
    else { return visit }
    return visit.adding(["step_count": summary.int("step_count")])
}

func missingStep(_ visit: Record) -> Bool {
    guard ["active", "concluded"].contains(visit.str("status")), visit.int("step_count") > 0 else { return false }
    let events = visit.rows("events")
    let latest = events.last(where: { $0.str("kind") == "step_card" })?.obj("payload").int("step_number") ?? 0
    return latest < visit.int("step_count") && !awaitingCheck(visit)
}

func triggersCheck(_ row: Record, _ events: [Record]) -> Bool {
    let payload = row.obj("payload")
    switch row.str("kind") {
    case "photo": return payload.int("for_card_seq") > 0
    case "transcript":
        guard
            let audio = events.first(where: {
                $0.str("kind") == "audio" && $0.int("seq") == payload.int("audio_seq")
            })
        else { return false }
        let card = audio.obj("payload").int("for_card_seq")
        guard card > 0, card < audio.int("seq"), audio.int("seq") < row.int("seq") else { return false }
        // A later answer or a new card already moved the visit forward.
        return !events.contains { event in
            guard event.int("seq") > card && event.int("seq") < row.int("seq") else { return false }
            if event.str("kind") == "photo" { return event.obj("payload").int("for_card_seq") == card }
            if event.str("kind") == "transcript" {
                return event.obj("payload").int("audio_seq") == audio.int("seq")
            }
            return !["note", "audio", "feedback"].contains(event.str("kind"))
        }
    case "feedback": return payload.flag("request_alternative")
    default:
        return ["symptom", "reading", "answer", "skip", "correction", "resumed", "conclusion_rejected"].contains(
            row.str("kind"))
    }
}

func awaitingCheck(_ visit: Record) -> Bool {
    let events = visit.rows("events")
    guard visit.str("status") == "active", !events.contains(where: safetyStop) else { return false }
    let last = events.last { row in
        !["photo", "transcript", "note", "audio", "feedback"].contains(row.str("kind"))
            || triggersCheck(row, events)
    }
    guard let last, !last.flag("pending") else { return false }
    return triggersCheck(last, events)
}

// A proposal and a repair comparison both require an ordered, unstopped log.
func reviewableEvents(_ visit: Record) -> [Record]? {
    guard let events = visit["events"] as? [Record] else { return nil }
    var previous = 0
    for row in events {
        let seq = row.int("seq")
        guard seq > previous, !safetyStop(row) else { return nil }
        previous = seq
    }
    return events
}

func acceptedProposal(_ visit: Record) -> Record? {
    guard visit.str("status") == "concluded", let events = reviewableEvents(visit),
        let index = events.lastIndex(where: {
            !["note", "audio", "photo", "transcript", "feedback"].contains($0.str("kind"))
                || triggersCheck($0, events)
        }),
        events[index].str("kind") == "conclusion_accepted",
        let proposal = currentCard(visit.adding(["events": Array(events.prefix(index))]))
    else { return nil }
    let target = events[index].obj("payload").int("card_seq")
    guard target > 0, target == proposal.int("seq"), proposal.str("kind") == "conclude" else { return nil }
    let cause = proposal.obj("conclusion").str("cause")
    return cause.trimmed.isEmpty ? nil : proposal
}

func acceptedCause(_ visit: Record) -> String? {
    acceptedProposal(visit)?.obj("conclusion").str("cause")
}

func acceptedIdentity(_ visit: Record) -> String {
    guard let card = acceptedProposal(visit) else { return "" }
    return String(card.int("seq")) + ":" + card.obj("conclusion").str("cause")
}

func progressLabel(_ stage: String) -> String {
    switch stage {
    case "looking_up_fault_code": return VisitStrings.findingCode
    case "searching_manual": return VisitStrings.searchingManual
    case "reading_pages": return VisitStrings.readingPages
    case "checking_prior_fixes": return VisitStrings.checkingRepairs
    case "checking_asset_history": return VisitStrings.checkingUnit
    case "writing": return VisitStrings.preparing
    default: return VisitStrings.waiting
    }
}

func visitPreview(_ visit: Record, _ stage: String) -> String {
    let events = visit.rows("events")
    if events.contains(where: safetyStop) { return VisitStrings.stopped }
    if missingStep(visit) { return VisitStrings.nextCheck }
    if acceptedCause(visit) != nil { return VisitStrings.causeConfirmed }
    if let card = currentCard(visit) { return VisitStrings.step(card.int("step"), card.str("title")) }
    if awaitingCheck(visit) { return progressLabel(stage) }
    if events.contains(where: { $0.flag("pending") || $0.str("kind") == "pending" }) { return VisitStrings.pending }
    return events.isEmpty ? "" : VisitStrings.review
}

func waitingForSpeech(_ visit: Record, _ card: Int) -> Bool {
    let events = visit.rows("events")
    guard currentCard(visit)?.int("seq") == card else { return false }
    return events.contains { row in
        row.str("kind") == "audio" && row.obj("payload").int("for_card_seq") == card
            && !events.contains {
                $0.str("kind") == "transcript" && $0.obj("payload").int("audio_seq") == row.int("seq")
            }
    }
}

func voiceTitle(_ payload: Record) -> String {
    let ms = payload.int("duration_ms")
    let label = payload.int("for_card_seq") > 0 ? VoiceStrings.answer : VoiceStrings.note
    guard (1...120000).contains(ms) else { return label }
    if ms < 1000 { return VoiceStrings.underSecond(label) }
    let seconds = (ms + 500) / 1000
    return label + String(format: " · %d:%02d", seconds / 60, seconds % 60)
}
