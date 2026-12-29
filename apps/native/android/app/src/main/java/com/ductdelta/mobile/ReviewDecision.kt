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
fun deliveredReport(route: Route, report: Record, rows: List<Record>, waiting: Boolean): Boolean {
    val row = rows.singleOrNull() ?: return false
    if (
        waiting || route.page != Page.REPORT || !validReportSession(route.id) || report.id != route.id ||
            report.int("version") <= 0 || report.opt("current_for_job") != true ||
            report.flag("saved") || reportTime(report.str("confirmed_at")) == null ||
            row.str("method") != "POST" || row.obj("body").obj("fix_record").id != route.id
    ) return false
    val id = row.str("resource_id")
    if (!validReportSession(id)) return false
    return when (row.str("path")) {
        "/v1/jobs/$id/close" -> report.str("job_id") == id
        "/v1/sessions/$id/close" -> report.str("session_id") == id
        else -> false
    }
}
