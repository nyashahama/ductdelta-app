package com.ductdelta.mobile

internal fun firstRepairHistory(job: Record): Boolean {
    val session = job.obj("session")
    return job.isNull("fix_record_id") &&
        (job.isNull("fix_record_ids") || job.optJSONArray("fix_record_ids")?.length() == 0) &&
        job.isNull("closed_at") &&
        (job.isNull("session") ||
            session.str("status") == "abandoned" &&
                session.str("job_id") == job.id &&
                validReportSession(session.id))
}

// The draft belongs to the revision the queued selection will produce.
// Keep the real job version for If-Match and for all other job actions.
fun Workspace.firstUnitRepairRoute(job: Record, closing: Boolean = false): Route? {
    val id = job.id
    val unit = job.str("asset_id")
    val asset = job.obj("asset")
    val site = asset.str("site_id")
    val user = profile.obj("user").id
    val tenant = profile.obj("tenant").id
    val creation = job.str("pending_creation")
    val selection = job.str("first_unit_link")
    val version = job.int("version")
    fun allowed(row: Record) =
        !row.flag("refused") && (!row.has("tenant_id") || row.str("tenant_id") == tenant)
    if (
        !signedIn ||
            updateRequired ||
            !validSession(origin, profile) ||
            !job.flag("pending") ||
            job.flag("cancelling") ||
            !validReportSession(id) ||
            !validReportSession(unit) ||
            asset.id != unit ||
            !validReportSession(selection) ||
            version <= 0 ||
            !firstRepairHistory(job) ||
            !listOf(profile, profile.obj("user"), job, asset, job.obj("assignee")).all(::allowed) ||
            job.str("status") !in listOf("open", "in_progress") ||
            job.str("assigned_to") != user &&
                (closing || creation.isEmpty() || job.has("assigned_to"))
    )
        return null
    val (saved, blocked) = reportContext(id) ?: return null
    if ("/jobs/$id" in blocked || "/assets/$unit" in blocked || "/sites/$site" in blocked)
        return null
    val before = if (closing) version - 1 else version
    if (before !in 1 until Int.MAX_VALUE) return null
    val target = Route(Page.REPAIR, id, unit, before + 1)
    val session = job.obj("session").id
    val path = "/v1/jobs/$id"
    val rows =
        queue
            .filter { row ->
                val route = row.str("path")
                val body = row.obj("body")
                row.str("resource_id") == id ||
                    body.str("job_id") == id ||
                    route == path ||
                    route.startsWith("$path/") ||
                    route == "/v1/jobs" && body.id == id ||
                    route == "/v1/assets" && body.id == unit ||
                    route == "/v1/sites" && site.isNotEmpty() && body.id == site ||
                    session.isNotEmpty() &&
                        row.str("resource_id") == session &&
                        (route.endsWith("/close") || route.endsWith("/abandon"))
            }
            .toMutableList()

    // A create may have synced since opening the form. Its receipt must
    // agree on the owner even when the unsent POST omitted assigned_to.
    if (saved.length() > 0) {
        if (
            saved.id != id ||
                !assignedWork(saved, user) ||
                saved.str("status") != job.str("status") ||
                !firstRepairHistory(saved) ||
                saved.obj("session").id != session ||
                saved.flag("pending") ||
                !listOf(saved, saved.obj("assignee"), saved.obj("asset")).all(::allowed)
        )
            return null
        if (closing && rows.isEmpty()) {
            if (
                saved.int("version") != target.version ||
                    saved.str("asset_id") != unit ||
                    saved.obj("asset").id != unit
            )
                return null
            return target
        }
        if (
            saved.int("version") != before ||
                saved.str("asset_id").isNotEmpty() ||
                saved.obj("asset").length() > 0
        )
            return null
    }

    // Only the remaining suffix of create job → create site → create unit
    // → select unit may precede this close in the same dependency group.
    if (
        rows.any {
            it.str("resource_id") != id ||
                it.has("error") ||
                it.int("status") >= 400 ||
                !allowed(it.obj("body"))
        }
    )
        return null
    val link = rows.removeLastOrNull() ?: return null
    if (
        link.id != selection ||
            link.str("method") != "PATCH" ||
            link.str("path") != path ||
            link.str("if_match") != "\"$before\"" ||
            link.obj("body").length() != 1 ||
            link.obj("body").str("asset_id") != unit ||
            rows.any { it.str("method") != "POST" }
    )
        return null
    val preview = link.obj("unit_preview")
    fun matches(candidate: Record) =
        candidate.id == unit &&
            allowed(candidate) &&
            listOf("site_id", "manufacturer_text", "model_text", "serial").all {
                candidate.str(it) == asset.str(it)
            }
    if (link.has("unit_preview") && !matches(preview)) return null
    if (rows.lastOrNull()?.str("path") == "/v1/assets") {
        if (!matches(rows.removeAt(rows.lastIndex).obj("body"))) return null
        if (rows.lastOrNull()?.str("path") == "/v1/sites") {
            if (site.isEmpty() || rows.removeAt(rows.lastIndex).obj("body").id != site) return null
        }
    } else if (preview.length() == 0) return null
    if (saved.length() == 0) {
        val row = rows.removeLastOrNull() ?: return null
        if (
            before != 1 ||
                creation.isEmpty() ||
                row.id != creation ||
                row.str("path") != "/v1/jobs" ||
                row.obj("body").id != id ||
                row.obj("body").str("asset_id").isNotEmpty() ||
                row.obj("body").has("assigned_to") && row.obj("body").str("assigned_to") != user ||
                job.str("status") != "open" ||
                !firstRepairHistory(row.obj("body"))
        )
            return null
    }
    return target.takeIf { rows.isEmpty() }
}
