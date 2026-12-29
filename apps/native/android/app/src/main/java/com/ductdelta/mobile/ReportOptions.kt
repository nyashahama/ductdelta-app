package com.ductdelta.mobile

import java.time.Instant

class ReportOptions(
    val source: ReportLink?,
    val current: ReportLink?,
    val earlier: List<ReportLink>,
    val logs: List<Record>,
    val needsConnection: Boolean,
)

fun Workspace.reportOptions(
    jobID: String,
    from: Record? = null,
    offline: Boolean = this.offline,
): ReportOptions? {
    if (!signedIn || updateRequired || !validReportSession(jobID)) return null
    val (job, blocked) = reportContext(jobID) ?: return null
    val all = reportHistory(job, profile, from, blocked) ?: return null
    fun available(link: ReportLink): Boolean {
        if (!offline) return true
        val saved = runCatching { cached("/fix-records/" + link.id) }.getOrNull() ?: return false
        return link.verified(saved, profile) != null
    }
    val current = all.current?.takeIf(::available)
    val earlier = all.earlier.filter(::available)
    var missing =
        earlier.size != all.earlier.size || from == null && all.current != null && current == null
    val logs = mutableListOf<Record>()
    val confirmed = from?.let { runCatching { Instant.parse(it.str("confirmed_at")) }.getOrNull() }
    if (from != null && confirmed != null) {
        for (item in job.rows("ended_diagnoses")) {
            val end = runCatching { Instant.parse(item.str("ended_at")) }.getOrNull() ?: continue
            if (
                !validReportSession(item.id) ||
                    item.id == from.str("session_id") ||
                    item.str("job_id") != jobID ||
                    "/sessions/" + item.id in blocked ||
                    end > confirmed
            )
                continue
            if (offline) {
                val saved = runCatching { cached("/sessions/" + item.id) }.getOrNull()
                if (saved?.id != item.id || saved.str("job_id") != jobID) {
                    missing = true
                    continue
                }
            }
            logs.add(item)
        }
        logs.sortByDescending { Instant.parse(it.str("ended_at")) }
    }
    return ReportOptions(all.source, current, earlier, logs, missing)
}
