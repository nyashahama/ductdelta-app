package com.ductdelta.mobile

// The account's queued POST establishes ownership before an assignment
// exists. A site carried forward from New job is not an equipment edit.
fun Workspace.canCancelNewJob(job: Record): Boolean {
    val id = job.id
    val creation = job.str("pending_creation")
    if (
        creation.isEmpty() ||
            !identifier.matches(id) ||
            !job.flag("pending") ||
            job.flag("refused") ||
            job.str("status") != "open" ||
            job.int("version") != 1 ||
            job.str("asset_id").isNotEmpty() ||
            job.obj("asset").id.isNotEmpty() ||
            job.obj("session").length() > 0 ||
            job.rows("ended_diagnoses").isNotEmpty() ||
            job.str("fix_record_id").isNotEmpty() ||
            job.strings("fix_record_ids").isNotEmpty() ||
            !signedIn ||
            updateRequired ||
            !validSession(origin, profile)
    )
        return false
    val (saved, blocked) = reportContext(id) ?: return false
    if (saved.length() > 0 || "/jobs/$id" in blocked) return false

    val row =
        queue.singleOrNull {
            val path = it.str("path")
            val body = it.obj("body")
            it.str("resource_id") == id ||
                body.str("job_id") == id ||
                path == "/v1/jobs" && body.id == id ||
                path == "/v1/jobs/$id" ||
                path.startsWith("/v1/jobs/$id/")
        } ?: return false
    if (
        row.id != creation ||
            row.has("error") ||
            row.str("resource_id") != id ||
            row.str("method") != "POST" ||
            row.str("path") != "/v1/jobs" ||
            row.obj("body").id != id ||
            row.obj("body").str("asset_id").isNotEmpty()
    )
        return false
    val assignee = row.obj("body").str("assigned_to")
    if (
        assignee != job.str("assigned_to") ||
            assignee.isNotEmpty() && assignee != profile.obj("user").id
    )
        return false
    val site = Route(Page.IDENTIFY, id, "", 1).draft
    return drafts.keys().asSequence().none { key ->
        val route = Route.fromDraft(key) ?: return@none false
        (route.id == id || route.context == id) &&
            (key != site || !jobSiteOnly(drafts.obj(key), id))
    }
}

// Recheck the original creation, drafts and account without suspending
// between confirmation and the single journal write.
fun Workspace.queueNewJobCancellation(job: Record, generation: Long) {
    expireIfNeeded()
    if (generation != epoch || !canCancelNewJob(job))
        throw ServiceError(0, "This job changed. Review it before cancelling.")
    enqueue(listOf(change(job.id, "/jobs/${job.id}/cancel", obj(), version = 1)))
}
