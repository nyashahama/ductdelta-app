package com.ductdelta.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp

@Composable
fun FieldModel.JobMatches(modifier: Modifier, compact: Boolean) {
    val key = lookup
    val list = rememberLazyListState()
    LaunchedEffect(key) {
        list.scrollToItem(0)
        findJobs(key)
    }
    val rows =
        remember(key, results, revision, workspace.queue, lookupFailure, deniedSearch.toList()) {
            lookupMatches
        }
    val dates = remember(rows, zone) { visitDates(rows, zone) }
    val saved = results.flag("saved")
    val more = results.str("next_cursor").isNotEmpty()
    LazyColumn(
        modifier,
        state = list,
        contentPadding = PaddingValues(horizontal = if (compact) 14.dp else 20.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (error.isNotEmpty()) item { Alert(error, true) }
        if (notice.isNotEmpty()) item { Copy(notice, Blue, 15, true) }
        if (lead)
            item {
                Options(listOf("me" to "My work", "anyone" to "All jobs"), key.scope) {
                    set("assigned", it)
                }
            }
        when {
            key.term.isEmpty() ->
                item { Copy("Search by site, address, work order, issue, make, model or serial.") }
            !key.valid -> item { Alert("Use 201 characters or fewer.") }
            lookupFailure.isNotEmpty() -> {
                item { Alert(lookupFailure, true) }
                item { Action("Try again", false) { retryLookup() } }
            }
            else -> {
                item {
                    val count =
                        if (rows.size == 1 && !more) "1 match"
                        else rows.size.toString() + if (more) "+ matches" else " matches"
                    if (checkingJobs)
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            CircularProgressIndicator(
                                Modifier.size(18.dp).clearAndSetSemantics {},
                                color = Blue,
                                strokeWidth = 2.dp,
                            )
                            Copy(
                                if (rows.isEmpty()) "Checking jobs…" else "Saved jobs · Checking…",
                                Blue,
                                15,
                                true,
                            )
                        }
                    else if (rows.isEmpty()) {
                        Copy(
                            if (saved) "No saved matches. Reconnect to search all jobs."
                            else "No matching jobs. Try a shorter search."
                        )
                    } else Copy(if (saved) "Saved jobs" else count, Blue, 15, true)
                }
                items(rows, key = { it.id }) { job -> JobMatch(job, dates[job.id].orEmpty()) }
                if (more && !checkingJobs) item { Action("Show more", false) { search("", true) } }
                if (saved && !checkingJobs)
                    item { Action("Check for updates", false) { retryLookup() } }
            }
        }
    }
}

@Composable
private fun FieldModel.JobMatch(job: Record, date: String) {
    val unit = job.obj("asset")
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Mist).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(
            Modifier.fillMaxWidth().clickable(role = Role.Button) { go(Page.JOB, job.id) },
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Copy(date, OnSecondary, 14, true)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { Heading(unit.title(), 21) }
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Ink)
            }
            Copy(
                joined(
                    job.str("external_ref"),
                    jobStatus(job, workspace.offline),
                    assignedToLabel(job, user.id),
                ),
                Ink,
                15,
                true,
            )
            Copy(unit.str("site_address"), Muted, 15)
            Copy(unit.equipment, Muted, 15)
            Copy(job.str("reported_fault").take(140), Ink, 16)
        }
        val item = workspace.corrections(job.id).firstOrNull()
        if (item != null)
            Action("Open unsent report", false) { go(Page.CORRECT, item.id, item.job) }
    }
}
