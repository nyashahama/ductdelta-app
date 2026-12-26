package com.ductdelta.mobile

enum class StartAction {
    HIDDEN,
    BEGIN,
    ADD,
}

// The form can be replaced by a comparison after a conflicting start.
// Keep the footer in step with the assignment, unit and loaded visit.
fun startAction(
    route: Route,
    job: Record,
    visit: Record,
    user: String,
    changes: List<Record>,
    fields: Map<String, String>,
): StartAction {
    if (
        route.page != Page.START ||
            route.id.isEmpty() ||
            job.id != route.id ||
            route.context.isEmpty() ||
            job.str("asset_id") != route.context ||
            job.obj("asset").id != route.context ||
            !assignedWork(job, user) ||
            job.flag("pending") ||
            reviewingAudio(fields)
    )
        return StartAction.HIDDEN
    val status = job.obj("session").str("status")
    if (status == "active" || status == "concluded") {
        if (
            status != "active" ||
                visit.str("status") != "active" ||
                !visitWritable(job, visit, user, changes)
        )
            return StartAction.HIDDEN
        return StartAction.ADD
    }
    return if (job.int("version") == route.version) StartAction.BEGIN else StartAction.HIDDEN
}
