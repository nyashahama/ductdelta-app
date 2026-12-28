package com.ductdelta.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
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
    Heading(NewJobStrings.issue, 30)
    Input("fault", JobStrings.issue, NewJobStrings.symptomHint, 3)
    if (draftWriteFailed) {
        Copy(NewJobStrings.draftFailed, Red, 15, true)
        Link(DraftStrings.leaveWithoutSaving, danger = true) { reviewDraftExit() }
    } else {
        Copy(
            if (saving) NewJobStrings.saving
            else if (saved.isEmpty()) NewJobStrings.draftsLocal else NewJobStrings.saved,
            Muted,
            15,
        )
    }
    if (workspace.offline) Copy(NewJobStrings.offline, Blue, 15, true)
    Kicker(NewJobStrings.commonReports)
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
    ReportGroup("section-selected-site", focusHeading = NewJobStrings.site) { JobSiteChoice() }
    if (saved.isNotEmpty()) RestartNewJob()
}

@Composable
fun FieldModel.NewJobFooter(tight: Boolean) {
    val action = newWorkAction(workspace.offline, field("siteMode") == "find", draftWriteFailed)
    HorizontalDivider(color = Border)
    Box(
        Modifier.widthIn(max = 680.dp)
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = if (tight) 2.dp else 6.dp)
    ) {
        when (action) {
            NewWorkAction.RETRY ->
                Action(
                    CommonStrings.retryDraft,
                    enabled = !busy,
                    shortLabel = if (tight) CommonStrings.retrySaving else null,
                ) {
                    flush()
                }
            NewWorkAction.SEARCH ->
                Action(
                    NewJobStrings.searchSites,
                    icon = Icons.Default.Search,
                    enabled = !busy,
                    shortLabel = if (tight) NewJobStrings.searchSites else null,
                ) {
                    findJobSites()
                }
            NewWorkAction.CREATE,
            NewWorkAction.OFFLINE ->
                Action(
                    if (action == NewWorkAction.OFFLINE) NewJobStrings.createOffline
                    else NewJobStrings.create,
                    enabled = !busy,
                    shortLabel =
                        if (!tight) null
                        else if (action == NewWorkAction.OFFLINE) NewJobStrings.createCompact
                        else NewJobStrings.create,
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
                Input("site", NewJobStrings.name)
                Input("address", NewJobStrings.address, NewJobStrings.optional)
            } else {
                Heading(field("site"), 20)
                Copy(field("address"))
            }
            Copy(NewJobStrings.savedUntilLinked, Muted, 15)
            Link(NewJobStrings.change, Icons.Default.LocationOn) { findJobSites() }
            Link(NewJobStrings.clear, Icons.Default.Close) { pickJobSite() }
        }
    } else {
        Action(NewJobStrings.choose, false, Icons.Default.LocationOn, enabled = !busy) {
            findJobSites()
        }
    }
}

@Composable
private fun FieldModel.JobSiteSearch() {
    Input("siteQuery", NewJobStrings.find, NewJobStrings.siteHint, onSearch = { findJobSites() })
    val typing = LocalTypingHeight.current > 0
    if (!typing) JobSiteActions()
    if (results.has("items") && results.str("term") == field("siteQuery")) {
        val sites = results.rows("items")
        if (results.flag("saved")) {
            Copy(UnitStrings.offlineSites, Blue, 15, true)
            Action(UnitStrings.retryList, false, enabled = !busy) { findJobSites(retry = true) }
        }
        if (sites.isEmpty())
            Copy(
                if (results.flag("saved")) NewJobStrings.noSavedMatches else NewJobStrings.noMatches
            )
        for (site in sites) {
            Link(site.str("name"), Icons.Default.LocationOn, site.str("address")) {
                pickJobSite(site)
            }
        }
        if (results.str("next_cursor").isNotEmpty())
            Action(NewJobStrings.moreSites, false, enabled = !busy) { findJobSites(more = true) }
    }
    if (typing) JobSiteActions()
}

@Composable
private fun FieldModel.JobSiteActions() {
    Link(NewJobStrings.newSite, Icons.Default.Add) { pickJobSite(new = true) }
    Link(NewJobStrings.cancelSearch) { cancelJobSiteSearch() }
}

private data class RestartRequest(
    val fields: Map<String, String>,
    val epoch: Long,
    val key: String,
)

@Composable
private fun FieldModel.RestartNewJob() {
    var request by remember(route, workspace.epoch) { mutableStateOf<RestartRequest?>(null) }
    Link(NewJobStrings.startOver, Icons.Default.Delete, danger = true) {
        if (!busy && flush())
            request = RestartRequest(newWorkFields(fields), workspace.epoch, workspace.newWorkID)
    }
    val snapshot = request ?: return
    FieldAlert(
        onDismissRequest = { request = null },
        title = { Heading(NewJobStrings.discard) },
        text = { Copy(NewJobStrings.removal) },
        confirmButton = {
            AlertChoice(DraftStrings.discard, danger = true) {
                request = null
                perform {
                    if (route.page != Page.NEW || newWorkFields(fields) != snapshot.fields)
                        return@perform
                    val changed =
                        workspace.restartNewWork(snapshot.fields, snapshot.epoch, snapshot.key)
                    clearForm()
                    if (changed != null) {
                        fields = changed
                        error = NewJobStrings.changed
                    }
                }
            }
        },
        dismissButton = { AlertChoice(NewJobStrings.keep) { request = null } },
    )
}
