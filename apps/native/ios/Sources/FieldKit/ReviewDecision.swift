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

// Called only after a save, once the destination has loaded. Opening history
// or finding a cached report must never acknowledge delivery.
func deliveredReport(_ route: Route, _ report: Record, _ rows: [Record], waiting: Bool) -> Bool {
    guard !waiting, route.page == .report, validReportSession(route.id), report.id == route.id,
        report.int("version") > 0, report.bool("current_for_job") == true,
        !report.flag("saved"), reportTime(report.str("confirmed_at")) != nil,
        rows.count == 1, let row = rows.first, row.str("method") == "POST",
        row.obj("body").obj("fix_record").id == route.id
    else { return false }
    let id = row.str("resource_id")
    guard validReportSession(id) else { return false }
    switch row.str("path") {
    case "/v1/jobs/\(id)/close": return report.str("job_id") == id
    case "/v1/sessions/\(id)/close": return report.str("session_id") == id
    default: return false
    }
}
