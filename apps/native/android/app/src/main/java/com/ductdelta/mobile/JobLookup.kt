package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.*

data class JobLookup(val term: String, val scope: String, val epoch: Long, val attempt: Int) {
    val valid
        get() = term.isNotEmpty() && term.codePointCount(0, term.length) <= 201

    val path
        get() =
            query(
                "/jobs",
                "assigned" to scope,
                "q" to term,
                "include" to "details",
                "limit" to "50",
            )
}

fun Workspace.jobLookup(text: String, scope: String, attempt: Int): JobLookup {
    val team = scope == "anyone" && profile.obj("user").str("role") in listOf("lead", "admin")
    return JobLookup(text.trim(), if (team) "anyone" else "me", epoch, attempt)
}

private fun Workspace.current(key: JobLookup) =
    signedIn && !updateRequired && key.valid && key == jobLookup(key.term, key.scope, key.attempt)

// The task belongs to the search field. Keep the keyboard usable while
// a slow request is in flight. A cancelled task cannot publish a preview.
suspend fun Workspace.lookupJobs(
    key: JobLookup,
    pause: Long = 250,
    previewAfter: Long = 400,
    preview: (Record) -> Unit,
): Record = coroutineScope {
    delay(pause)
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

// Project a locally chosen site before filtering queued work. An absent
// page (cleared query or refusal) must also suppress unsubmitted matches.
fun Workspace.lookupRows(key: JobLookup, page: Record): List<Record> {
    if (!current(key) || !page.has("items")) return emptyList()
    val rows = page.rows("items")
    val serverIDs = rows.map { it.id }.toSet()
    return listJobs(rows, queue, Page.FIND, "", true).map(::withJobSite).filter {
        it.id in serverIDs || matchesFieldRecord(it, key.term)
    }
}
