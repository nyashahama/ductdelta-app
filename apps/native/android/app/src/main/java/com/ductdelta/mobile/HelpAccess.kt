package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONArray

/** A saved draft names a session, but it doesn't establish who can work on it. */
suspend fun Workspace.loadHelp(id: String, current: () -> Boolean = { true }): Record {
    fun changed(): Nothing = throw ServiceError(403, LeadStrings.checkVisit)
    if (!validReportSession(id)) changed()
    val generation = epoch
    val user = profile.obj("user").id
    val tenant = profile.obj("tenant").id
    fun inScope(row: Record) =
        !row.flag("refused") && (!row.has("tenant_id") || row.str("tenant_id") == tenant)
    val path = "/sessions/$id"
    val history = "$path/help"
    val visit =
        get(path, current) { it.id == id && validReportSession(it.str("job_id")) && inScope(it) }
    val parent = visit.str("job_id")
    if (visit.id != id || !validReportSession(parent) || !inScope(visit)) changed()
    val job =
        if (visit.flag("saved") && offline) cached("/jobs/$parent")
        else get("/jobs/$parent", current) { it.id == parent && inScope(it) }
    currentCoroutineContext().ensureActive()
    val unit = job.str("asset_id")

    // The queue and assignment can both change during the history request.
    fun allowed(checkHistory: Boolean = false): Boolean {
        if (generation != epoch || !signedIn || updateRequired || !validSession(origin, profile))
            return false
        val (order, blocked) = reportContext(parent) ?: return false
        if (
            !validReportSession(unit) ||
                "/assets/$unit" in blocked ||
                checkHistory && history in blocked
        )
            return false
        val current = cached(path)
        val summary = order.obj("session")
        return current.id == id &&
            order.id == parent &&
            order.str("asset_id") == unit &&
            !order.flag("pending") &&
            inScope(order) &&
            inScope(current) &&
            inScope(summary) &&
            visitWritable(order, current, user, queue) &&
            visitWritable(order, summary, user, emptyList())
    }
    fun belongs(row: Record) =
        inScope(row) &&
            validReportSession(row.id) &&
            row.str("requested_by") == user &&
            row.str("session_id") == id &&
            row.str("job_id") == parent

    fun saved(): Record {
        val answers = cached(history).rows("requests").filter(::belongs)
        return helpCopy(obj("requests" to JSONArray(answers)), id, user)
    }

    // Missing history permits a first offline draft. A refusal never does.
    val local = visit.flag("saved") || job.flag("saved")
    if (!allowed(checkHistory = local)) changed()
    if (local) return saved()
    val result =
        try {
            get(history, current) { data ->
                val rows = data.rows("requests")
                data.opt("active") is Boolean &&
                    data.optJSONArray("requests")?.length() == rows.size &&
                    inScope(data) &&
                    data.rows("recipients").all(::inScope) &&
                    rows.all(::belongs) &&
                    allowed()
            }
        } catch (error: IOException) {
            // Connectivity may have failed after both parents were refreshed.
            if (error is ServiceError || !offline) throw error
            obj("saved" to true)
        }
    currentCoroutineContext().ensureActive()
    expireIfNeeded()
    if (!allowed(checkHistory = true)) changed()
    return if (result.flag("saved")) saved() else result
}
