package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.*
import org.json.JSONArray

data class JobLookup(
    val term: String,
    val scope: String,
    val epoch: Long,
    val attempt: Int,
    val history: Boolean = false,
) {
    val valid
        get() =
            if (history) term.isEmpty()
            else term.isNotEmpty() && term.codePointCount(0, term.length) <= 201

    val path
        get() =
            query(
                "/jobs",
                "assigned" to scope,
                "q" to term,
                "view" to if (history) "history" else "",
                "include" to "details",
                "limit" to "50",
            )
}

fun Workspace.jobLookup(
    text: String,
    scope: String,
    attempt: Int,
    history: Boolean = false,
): JobLookup {
    val team = scope == "anyone" && profile.obj("user").str("role") in listOf("lead", "admin")
    return JobLookup(text.trim(), if (team) "anyone" else "me", epoch, attempt, history)
}

private fun Workspace.current(key: JobLookup) =
    signedIn &&
        !updateRequired &&
        key.valid &&
        key == jobLookup(key.term, key.scope, key.attempt, key.history)

// The task belongs to the search field. Keep the keyboard usable while
// a slow request is in flight. A cancelled task cannot publish a preview.
suspend fun Workspace.lookupJobs(
    key: JobLookup,
    pause: Long = 250,
    previewAfter: Long = 400,
    preview: (Record) -> Unit,
): Record = coroutineScope {
    if (!key.history) delay(pause)
    ensureActive()
    expireIfNeeded()
    if (!current(key)) throw CancellationException()
    val local = launch {
        delay(if (offline) 0 else previewAfter)
        try {
            val saved = savedDirectoryPage(key.path)
            ensureActive()
            if (current(key) && saved.has("items")) preview(saved)
        } catch (_: IOException) {
            /* The live request still determines the final state. */
        }
    }
    try {
        val result = get(key.path)
        ensureActive()
        if (!current(key)) throw CancellationException()
        result
    } finally {
        local.cancel()
    }
}

// Only jump straight to the report the technician actually selected.
fun Workspace.historyTarget(row: Record, saved: Boolean): Route {
    if (row.str("status") == "closed" && !row.flag("pending") && !row.flag("refused")) {
        val link = reportOptions(row.id, offline = saved || offline)?.current
        if (
            link != null && link.id == row.str("fix_record_id") && link.asset == row.str("asset_id")
        )
            return Route(Page.REPORT, link.id, link.job)
    }
    return Route(Page.JOB, row.id)
}

suspend fun Workspace.appendJobs(key: JobLookup, previous: Record): Record {
    if (!current(key)) throw CancellationException()
    val cursor = previous.str("next_cursor")
    if (cursor.isEmpty()) return previous
    val path = key.path + "&" + query("", "cursor" to cursor).drop(1)
    val page = get(path)
    currentCoroutineContext().ensureActive()
    if (!current(key)) throw CancellationException()
    // Offline paging starts from a saved offset. Never use its first
    // page as a continuation of a server cursor or discard earlier hits.
    if (page.flag("saved") && !ReadFilter(path).savedCursor)
        throw ServiceError(0, "Reconnect to load more jobs.")
    val combined =
        page.adding(obj("items" to JSONArray(previous.rows("items") + page.rows("items"))))
    return restored(key.path, combined)
}

// Project a locally chosen site before filtering queued work. An absent
// page (cleared query or refusal) must also suppress unsubmitted matches.
fun Workspace.lookupRows(key: JobLookup, page: Record): List<Record> {
    if (!current(key) || !page.has("items")) return emptyList()
    val rows = page.rows("items")
    if (key.history) return listJobs(rows, queue, Page.HISTORY, "", true).map(::withJobSite)
    val serverIDs = rows.map { it.id }.toSet()
    return listJobs(rows, queue, Page.FIND, "", true).map(::withJobSite).filter {
        it.id in serverIDs || matchesFieldRecord(it, key.term)
    }
}
