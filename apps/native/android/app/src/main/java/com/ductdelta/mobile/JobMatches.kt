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
    val history = key.history
    val opened =
        remember(rows, zone, history) {
            if (history)
                rows
                    .groupBy {
                        format(it.str("closed_at").ifEmpty { it.str("opened_at") }, "yyyy-MM-dd")
                    }
                    .values
                    .flatMap { workLabels(it, zone).entries }
                    .associate { it.key to it.value.detail }
            else emptyMap()
        }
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
            !history && key.term.isEmpty() ->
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
                    val visits =
                        if (rows.size == 1 && !more) "1 visit"
                        else rows.size.toString() + if (more) "+ visits" else " visits"
                    val savedTitle = if (history) "Saved visits only" else "Saved jobs"
                    val checking = if (history) "Checking visits…" else "Checking jobs…"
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
                                if (rows.isEmpty()) checking else "$savedTitle · Checking…",
                                Blue,
                                15,
                                true,
                            )
                        }
                    else if (rows.isEmpty()) {
                        if (history)
                            Copy(
                                if (saved) "No saved visits. Reconnect to check History."
                                else "No completed or cancelled jobs."
                            )
                        else
                            Copy(
                                if (saved) "No saved matches. Reconnect to search all jobs."
                                else "No matching jobs. Try a shorter search."
                            )
                    } else
                        Copy(
                            if (saved) savedTitle else if (history) visits else count,
                            Blue,
                            15,
                            true,
                        )
                }
                items(rows, key = { it.id }) { job ->
                    JobMatch(job, dates[job.id].orEmpty(), opened[job.id].orEmpty())
                }
                if (more && !checkingJobs) item { Action("Show more", false) { moreJobs() } }
                if (saved && !checkingJobs)
                    item { Action("Check for updates", false) { retryLookup() } }
            }
        }
    }
}

@Composable
private fun FieldModel.JobMatch(job: Record, date: String, opened: String) {
    val history = route.page == Page.HISTORY
    val status = jobStatus(job, workspace.offline)
    val simple = history && date.startsWith(status + " ")
    val unit = job.obj("asset")
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Mist).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(
            Modifier.fillMaxWidth().clickable(role = Role.Button) {
                val target =
                    if (history) workspace.historyTarget(job, results.flag("saved"))
                    else Route(Page.JOB, job.id)
                go(target.page, target.id, target.context)
            },
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Copy(date, OnSecondary, 14, true)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { Heading(unit.title(), 21) }
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Ink)
            }
            if (history) {
                val identity = visitUnit(unit)
                if (identity.serial.isNotEmpty())
                    Copy(
                        "S/N " + identity.serial,
                        Ink,
                        16,
                        true,
                        Modifier.clearAndSetSemantics {
                            contentDescription = "Serial number " + identity.serial
                        },
                    )
                Copy(unit.str("site_address"), Muted, 15)
                if (identity.equipment != unit.title()) Copy(identity.equipment, Muted, 15)
                if (opened.isNotEmpty() && date != opened) Copy(opened, Muted, 15)
            }
            Copy(
                joined(
                    job.str("external_ref"),
                    if (simple) "" else status,
                    assignedToLabel(job, user.id),
                ),
                Ink,
                15,
                true,
            )
            if (!history) {
                Copy(unit.str("site_address"), Muted, 15)
                Copy(unit.equipment, Muted, 15)
            }
            Copy(job.str("reported_fault").take(140), Ink, 16)
        }
        val item = workspace.corrections(job.id).firstOrNull()
        if (item != null)
            Action("Open unsent report", false) { go(Page.CORRECT, item.id, item.job) }
    }
}
