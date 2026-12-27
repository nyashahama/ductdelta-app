package com.ductdelta.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FieldModel.NewJobForm() {
    if (field("siteMode") == "find") {
        JobSiteSearch()
        return
    }
    val saved = workspace.savedNewWork
    val saving = newWorkFields(fields) != saved
    Heading("What’s the issue?", 30)
    Input("fault", "Reported issue", "What did the customer notice?", 3)
    if (draftWriteFailed) {
        Copy("Draft not saved. Keep this form open until it saves.", Red, 15, true)
        Link("Leave without saving", danger = true) { reviewDraftExit() }
    } else {
        Copy(
            if (saving) "Saving draft…"
            else if (saved.isEmpty()) "Drafts stay on this phone" else "Draft saved on this phone",
            Muted,
            15,
        )
    }
    if (workspace.offline) Copy("Offline. Your job will send when you reconnect.", Blue, 15, true)
    Kicker("Common reports")
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val lines = fields["fault"].orEmpty().split('\n')
        for (label in commonReports) {
            val checked = label in lines
            val color = if (checked) White else Ink
            Row(
                Modifier.clip(pill)
                    .background(if (checked) Blue else Mist)
                    .toggleable(checked, enabled = !busy, role = Role.Checkbox) {
                        toggleNewReport(label)
                    }
                    .heightIn(min = 48.dp)
                    .padding(horizontal = 13.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    if (checked) Icons.Default.Check else Icons.Default.Add,
                    null,
                    Modifier.size(18.dp),
                    tint = if (checked) White else Blue,
                )
                Copy(label, color, 15, true)
            }
        }
    }
    ReportGroup("section-selected-site") {
        Kicker("Site · optional")
        JobSiteChoice()
    }
    if (saved.isNotEmpty()) RestartNewJob()
}

@Composable
fun FieldModel.NewJobFooter() {
    val action = newWorkAction(workspace.offline, field("siteMode") == "find", draftWriteFailed)
    HorizontalDivider(color = Border)
    Box(
        Modifier.widthIn(max = 680.dp).fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
    ) {
        when (action) {
            NewWorkAction.RETRY -> Action("Retry saving draft", enabled = !busy) { flush() }
            NewWorkAction.SEARCH ->
                Action("Search sites", icon = Icons.Default.Search, enabled = !busy) {
                    findJobSites()
                }
            NewWorkAction.CREATE,
            NewWorkAction.OFFLINE ->
                Action(
                    if (action == NewWorkAction.OFFLINE) "Create job offline" else "Create job",
                    enabled = !busy,
                ) {
                    createNewWork()
                }
        }
    }
}

@Composable
private fun FieldModel.JobSiteChoice() {
    if (
        field("siteId").isNotEmpty() ||
            field("site").isNotEmpty() ||
            field("address").isNotEmpty() ||
            field("siteMode") == "new"
    ) {
        Panel {
            if (field("siteId").isEmpty()) {
                Input("site", "New site name")
                Input("address", "Address", "Optional")
            } else {
                Heading(field("site"), 20)
                Copy(field("address"))
            }
            Copy("Saved on this phone with the job until you link equipment.", Muted, 15)
            Link("Change site", Icons.Default.LocationOn) { findJobSites() }
            Link("Clear site", Icons.Default.Close) { pickJobSite() }
        }
    } else {
        Action("Choose a site", false, Icons.Default.LocationOn, enabled = !busy) { findJobSites() }
    }
}

@Composable
private fun FieldModel.JobSiteSearch() {
    Input("siteQuery", "Find a site", "Site name or address", onSearch = { findJobSites() })
    val typing = LocalTypingHeight.current > 0
    if (!typing) JobSiteActions()
    if (results.has("items") && results.str("term") == field("siteQuery")) {
        val sites = results.rows("items")
        if (results.flag("saved")) {
            Copy("Showing only sites saved on this phone.", Blue, 15, true)
            Action("Retry full list", false, enabled = !busy) { findJobSites(retry = true) }
        }
        if (sites.isEmpty())
            Copy(
                if (results.flag("saved")) "No saved matches. Reconnect to search all sites."
                else "No matching sites."
            )
        for (site in sites) {
            Link(site.str("name"), Icons.Default.LocationOn, site.str("address")) {
                pickJobSite(site)
            }
        }
        if (results.str("next_cursor").isNotEmpty())
            Action("More sites", false, enabled = !busy) { findJobSites(more = true) }
    }
    if (typing) JobSiteActions()
}

@Composable
private fun FieldModel.JobSiteActions() {
    Link("New site", Icons.Default.Add) { pickJobSite(new = true) }
    Link("Cancel search") { cancelJobSiteSearch() }
}

private data class RestartRequest(
    val fields: Map<String, String>,
    val epoch: Long,
    val key: String,
)

@Composable
private fun FieldModel.RestartNewJob() {
    var request by remember(route, workspace.epoch) { mutableStateOf<RestartRequest?>(null) }
    Link("Start over", Icons.Default.Delete, danger = true) {
        if (!busy && flush())
            request = RestartRequest(newWorkFields(fields), workspace.epoch, workspace.newWorkID)
    }
    val snapshot = request ?: return
    AlertDialog(
        onDismissRequest = { request = null },
        title = { Heading("Discard this draft?") },
        text = { Copy("This removes the site choice and reported issue from this phone.") },
        confirmButton = {
            TextButton({
                request = null
                perform {
                    if (route.page != Page.NEW || newWorkFields(fields) != snapshot.fields)
                        return@perform
                    val changed =
                        workspace.restartNewWork(snapshot.fields, snapshot.epoch, snapshot.key)
                    clearForm()
                    if (changed != null) {
                        fields = changed
                        error = "The draft changed. Review the latest details before starting over."
                    }
                }
            }) {
                Copy("Discard draft", Red, bold = true)
            }
        },
        dismissButton = { TextButton({ request = null }) { Copy("Keep draft", Blue, bold = true) } },
    )
}
