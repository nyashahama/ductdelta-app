package com.ductdelta.mobile

// The API scopes jobs and repairs to the signed-in company. Bind a selection
// to that account too, so a delayed read cannot cross an account change.
data class ReportLink(
    val id: String,
    val job: String,
    val asset: String,
    val number: Int,
    val total: Int,
    val current: Boolean,
    private val scope: String,
) {
    val label
        get() = ReportStrings.position(number, total)

    fun verified(record: Record, profile: Record): Record? {
        if (
            reportScope(profile) != scope ||
                record.id != id ||
                record.str("job_id") != job ||
                record.str("asset_id") != asset ||
                !sameCompany(record, profile) ||
                record.flag("refused")
        )
            return null
        // A cached copy may predate reopening. Never promote it to current.
        return if (current) record else record.adding(obj("current_for_job" to false))
    }
}

data class ReportHistory(
    val current: ReportLink?,
    val source: ReportLink?,
    val earlier: List<ReportLink>,
)

private fun reportScope(profile: Record): String? {
    val origin = profile.str("origin")
    if (
        origin.isEmpty() ||
            !validReportSession(profile.obj("tenant").id) ||
            !validReportSession(profile.obj("user").id)
    )
        return null
    return runCatching { profileScope(origin, profile) }.getOrNull()
}

internal fun sameCompany(row: Record, profile: Record) =
    !row.has("tenant_id") || row.str("tenant_id") == profile.obj("tenant").id

// Use the complete job detail before removing inaccessible or unsaved reports.
// Number from the oldest confirmation, regardless of which report is open.
fun reportHistory(
    assignment: Record,
    profile: Record,
    fromReport: Record? = null,
    blocked: Set<String> = emptySet(),
): ReportHistory? {
    val scope = reportScope(profile) ?: return null
    val job = runCatching { checkedJob(assignment) }.getOrNull() ?: return null
    val owner = profile.obj("user").id
    val asset = job.str("asset_id")
    val status = job.str("status")
    val unit = job.obj("asset")
    val assignee = job.obj("assignee")
    val latest = job.str("fix_record_id")
    if (
        !validReportSession(job.id) ||
            !validReportSession(asset) ||
            job.str("assigned_to") != owner ||
            assignment.str("assigned_to") != owner ||
            assignment.str("asset_id") != asset ||
            assignment.str("status") != status ||
            job.has("asset") && unit.id != asset ||
            job.has("assignee") && assignee.id != owner ||
            assignee.has("active") && !assignee.flag("active") ||
            !listOf(assignment, job, unit, assignee).all { sameCompany(it, profile) } ||
            status !in listOf("closed", "open", "in_progress") ||
            job.flag("refused") ||
            "/jobs/${job.id}" in blocked ||
            "/assets/$asset" in blocked
    )
        return null

    // Legacy details can carry just the single explicit latest ID. A malformed
    // or contradictory list must never fall back to that shortcut.
    val ids = if (!job.has("fix_record_ids")) listOf(latest) else job.strings("fix_record_ids")
    if (
        job.has("fix_record_ids") && job.optJSONArray("fix_record_ids")?.length() != ids.size ||
            ids.firstOrNull() != latest ||
            ids.distinctBy { it.lowercase() }.size != ids.size ||
            ids.any { !validReportSession(it) || "/fix-records/$it" in blocked }
    )
        return null
    val closed = status == "closed"
    fun link(index: Int) =
        ReportLink(
            ids[index],
            job.id,
            asset,
            ids.size - index,
            ids.size,
            closed && index == 0,
            scope,
        )
    var start = if (closed) 1 else 0
    var source: ReportLink? = null
    if (fromReport != null) {
        val index = ids.indexOf(fromReport.id)
        if (index < 0 || link(index).verified(fromReport, profile) == null) return null
        source = link(index)
        start = index + 1
    }
    return ReportHistory(if (closed) link(0) else null, source, (start until ids.size).map(::link))
}
