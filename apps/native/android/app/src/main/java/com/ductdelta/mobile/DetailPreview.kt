package com.ductdelta.mobile

// A preview never becomes the working record. Keep instructions, private
// notes, menu targets and mutation preconditions out of this value.
data class DetailPreview(
    val stamp: String,
    val title: String,
    val subtitle: String,
    val text: String,
)

internal fun Workspace.previewFacts(route: Route, row: Record): DetailPreview? {
    val stamp = savedDetail(route, route.markSaved(row))
    val jobID = if (route.page == Page.JOB) row.id else row.str("job_id")
    if (stamp.isEmpty() || !validEditID(jobID)) return null
    val context = reportContext(jobID) ?: return null
    if ("/jobs/" + jobID in context.second) return null
    val owner = profile.obj("user").id
    val job = if (route.page == Page.JOB) row else context.first
    if (
        owner.isEmpty() ||
            profile.obj("tenant").id.isEmpty() ||
            job.id != jobID ||
            job.str("assigned_to") != owner ||
            job.flag("refused") ||
            jobView(job, queue).flag("pending") ||
            !listOf(job, row, job.obj("asset"), row.obj("equipment_at_start")).all {
                sameCompany(it, profile)
            }
    )
        return null
    if (route.page == Page.REPORT) {
        if (!readableReport(row, route.id)) return null
        val source = reportOptions(job.id, row, offline = false)?.source ?: return null
        if (source.verified(row, profile) == null || row.str("root_cause").isBlank()) return null
        return DetailPreview(
            stamp,
            visitSymptomPreview(row.str("root_cause")),
            source.label,
            visitSymptomPreview(row.str("action")),
        )
    }
    val asset = withJobSite(job).obj("asset")
    if (asset.id != job.str("asset_id")) return null
    var identity = visitUnit(asset)
    var detail = job.str("reported_fault")
    if (route.page == Page.VISIT || route.page == Page.LOG) {
        if (job.id != route.context) return null
        if (route.page == Page.VISIT) {
            if (!visitWritable(job, row, owner, queue)) return null
        } else {
            identity = visitUnit(row.obj("equipment_at_start"))
            detail = ""
        }
        row.rows("events")
            .firstOrNull { it.str("kind") == "symptom" && !it.flag("pending") }
            ?.let { detail = it.obj("payload").str("text") }
    }
    return DetailPreview(
        stamp,
        identity.title,
        joined(job.str("external_ref"), identity.caption),
        visitSymptomPreview(detail),
    )
}
