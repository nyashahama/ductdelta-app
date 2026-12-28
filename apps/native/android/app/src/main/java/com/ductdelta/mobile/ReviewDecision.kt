package com.ductdelta.mobile

// A lead can review a report without deciding its outcome, and vice versa.
class ReviewDecision(report: Record) {
    val label: String
    val reviewedAt = report.str("reviewed_at").takeIf { reportTime(it) != null }
    val teamNote = report.str("team_note").trim().ifEmpty { null }

    init {
        val lead = report.str("outcome_source") == "lead"
        label =
            when (report.str("outcome")) {
                "held" -> if (lead) ReportStrings.held else ReportStrings.unknownOutcome
                "callback" ->
                    if (lead) ReportStrings.confirmedCallback else ReportStrings.possibleCallback
                "pending" -> ReportStrings.waitingOutcome
                else -> ReportStrings.unknownOutcome
            }
    }
}
