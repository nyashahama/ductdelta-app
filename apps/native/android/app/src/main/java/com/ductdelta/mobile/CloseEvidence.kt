package com.ductdelta.mobile

class CloseEvidence(val visit: Record, val refused: Boolean)

fun validReportSession(id: String) = id.matches(Regex("[A-Za-z0-9_-]{1,100}"))

// Compare the displayed work with the journal again after any late decision.
fun Workspace.closeEvidence(route: Route, displayed: Record): CloseEvidence {
    expireIfNeeded()
    fun changed(): Nothing =
        throw ServiceError(
            0,
            "The assignment, equipment or visit changed. Return to the work order to review it.",
        )
    if (!signedIn || updateRequired || route.page != Page.REPAIR || route.id != displayed.id)
        changed()
    if (displayed.flag("pending")) {
        if (firstUnitRepairRoute(displayed, closing = true) != route) changed()
        return CloseEvidence(obj(), false)
    }
    val job = cached(route.path)
    val summary = job.obj("session")
    val previous = displayed.obj("session")
    val active = setOf("active", "concluded")
    if (
        job.id != route.id ||
            job.int("version") != route.version ||
            !assignedWork(job, profile.obj("user").id) ||
            route.context.isEmpty() ||
            job.str("asset_id") != route.context ||
            job.obj("asset").id != route.context ||
            summary.id != previous.id ||
            (summary.str("status") in active) != (previous.str("status") in active) ||
            job.strings("fix_record_ids") != displayed.strings("fix_record_ids") ||
            job.str("fix_record_id") != displayed.str("fix_record_id") ||
            queue.any {
                it.str("resource_id") == route.id &&
                    !separateCancellation(it, route.id) &&
                    !previousClose(it, job)
            }
    )
        changed()
    if (summary.str("status") !in active) return CloseEvidence(obj(), false)
    if (!validReportSession(summary.id) || summary.str("job_id") != route.id) changed()
    val rows = queue.filter { it.str("resource_id") == summary.id }
    if (rows.any { it.str("path").endsWith("/close") || it.str("path").endsWith("/abandon") })
        changed()
    val cachedVisit = cached("/sessions/" + summary.id)
    val visit =
        if (cachedVisit.length() == 0) {
            displayVisit(obj("id" to summary.id, "job_id" to route.id, "missing" to true))
        } else {
            if (!visitWritable(job, cachedVisit, profile.obj("user").id, queue)) changed()
            val current = displayVisit(keepingSteps(cachedVisit, summary))
            if (missingStep(current)) current.adding(obj("missing" to true)) else current
        }
    return CloseEvidence(visit, rows.any { it.has("error") })
}

fun changedReading(fields: Map<String, String>, input: String): Map<String, String> =
    if (fields["after"].orEmpty() == input) fields else fields - "result" - "confirmAfter"

fun FieldModel.reconcileRepair() {
    val latest = workspace.closeEvidence(route, record)
    results = latest.visit
    val reviewed = reviewRepair(fields, evidenceKey, stopped || results.flag("missing"))
    val changed = fields != reviewed
    if (changed) {
        fields = reviewed
        workspace.saveDraft(route.draft, Record(reviewed))
    }
    if (latest.refused)
        throw ServiceError(
            0,
            "A visit change needs attention. Review it in Sync before closing this job.",
        )
    if (changed)
        throw ServiceError(
            0,
            "The visit changed. Review the evidence and choose the service result again.",
        )
}
