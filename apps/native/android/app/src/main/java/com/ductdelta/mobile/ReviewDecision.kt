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
                "held" -> if (lead) "Lead confirmed fix held" else "Outcome unknown"
                "callback" -> if (lead) "Confirmed callback" else "Possible callback"
                "pending" -> "Waiting on outcome"
                else -> "Outcome unknown"
            }
    }
}
