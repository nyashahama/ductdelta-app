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

// A history navigation or a cache hit is never a delivery acknowledgement.
fun deliveredReport(route: Route, report: Record, waiting: Boolean): Boolean =
    !waiting && route.page == Page.REPORT && route.id.isNotEmpty() && report.id == route.id &&
        report.int("version") > 0 && report.opt("current_for_job") == true &&
        !report.flag("saved") && reportTime(report.str("confirmed_at")) != null
