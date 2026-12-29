// A lead can review a report without deciding its outcome, and vice versa.
struct ReviewDecision {
    let label: String
    let reviewedAt: String?
    let teamNote: String?

    init(_ report: Record) {
        let lead = report.str("outcome_source") == "lead"
        switch report.str("outcome") {
        case "held" where lead: label = ReportStrings.held
        case "callback": label = lead ? ReportStrings.confirmedCallback : ReportStrings.possibleCallback
        case "pending": label = ReportStrings.waitingOutcome
        default: label = ReportStrings.unknownOutcome
        }
        let date = report.str("reviewed_at")
        reviewedAt = reportTime(date) == nil ? nil : date
        let note = report.str("team_note").trimmed
        teamNote = note.isEmpty ? nil : note
    }
}
