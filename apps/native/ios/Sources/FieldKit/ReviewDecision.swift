// A lead can review a report without deciding its outcome, and vice versa.
struct ReviewDecision {
    let label: String
    let reviewedAt: String?
    let teamNote: String?

    init(_ report: Record) {
        let lead = report.str("outcome_source") == "lead"
        switch report.str("outcome") {
        case "held" where lead: label = "Lead confirmed fix held"
        case "callback": label = lead ? "Confirmed callback" : "Possible callback"
        case "pending": label = "Waiting on outcome"
        default: label = "Outcome unknown"
        }
        let date = report.str("reviewed_at")
        reviewedAt = reportTime(date) == nil ? nil : date
        let note = report.str("team_note").trimmed
        teamNote = note.isEmpty ? nil : note
    }
}
