package com.ductdelta.mobile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.PersistableBundle
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val CheckCorrection.assignmentLabel: String
    get() =
        joined(site, if (serial.isEmpty()) "" else UnitStrings.shortSerial(serial)).ifEmpty {
            if (session.isEmpty()) ReportStrings.job else ReportStrings.diagnosis
        }

@Composable
private fun FieldModel.QueuedReportPreview(report: QueuedReport) {
    val context = LocalContext.current
    var result by remember(report) { mutableStateOf("") }
    Copy(ReportStrings.waiting)
    SelectionContainer { Copy(report.office, Ink) }
    Action(ReportStrings.copyOffice, false, enabled = !busy) {
        val text =
            if (route.page == Page.SYNC && !locked && !busy) workspace.queuedOffice(report, specs)
            else null
        result =
            when {
                text == null -> ReportStrings.changed
                copyLocally(context, text) -> ReportStrings.copied
                else -> ReportStrings.selectOffice
            }
    }
    if (result.isNotEmpty()) Copy(result, Blue, 16, true)
}

@Composable
fun FieldModel.UnsentReports() {
    for (item in workspace.corrections()) {
        Link(ReportStrings.openUnsent, Icons.Default.Edit, item.assignmentLabel) {
            go(Page.CORRECT, item.id, item.job)
        }
    }
}

@Composable
private fun FieldModel.CorrectServiceCheck() {
    val item = correction
    if (item != null && item.id == route.id && item.job == route.context) {
        Heading(ReportStrings.correctCheck)
        Panel {
            Kicker(ReportStrings.original)
            Copy(item.assignmentLabel, Ink, 18, true)
            SelectionContainer { Copy(item.text, Ink) }
            ClipboardAction(ReportStrings.copy, item.text)
            if (item.session.isNotEmpty())
                Link(Page.LOG.title, Icons.AutoMirrored.Filled.List) {
                    go(Page.LOG, item.session, item.job)
                }
        }
        val result = field("result")
        val check = singleLine(field(result))
        val tooLong = check.codePointCount(0, check.length) > 500
        val valid = !tooLong && '\u0000' !in check && verificationAllowed(result, check)
        val save = if (workspace.offline) ReportStrings.saveOffline else ReportStrings.saveAndClose
        Heading(ReportStrings.service, 21)
        Copy(ReportStrings.chooseAgain)
        Options(serviceResults, result) { set("result", it) }
        if (result == "restored") Input("restored", ReportStrings.verify, ReportStrings.test, 2)
        if (result == "unverified") Input("unverified", ReportStrings.reason, lines = 2)
        if (tooLong) {
            Alert(ReportStrings.checkTooLong)
        } else if (check.isNotEmpty() && !valid) {
            Alert(
                if (result == "restored") ReportStrings.describeTest
                else ReportStrings.explainMissing
            )
        }
        if (!busy && valid) {
            Confirm(save, ReportStrings.replaceCheck) { perform { saveCorrection() } }
        } else Action(save, enabled = false) {}
    } else {
        Alert(ReportStrings.cannotCorrect)
        Link(AccountStrings.checkSync, Icons.Default.Refresh) { go(Page.SYNC) }
    }
    Action(CommonStrings.cancel, false) { back() }
}

@Composable
private fun FieldModel.PreviousWork() {
    if (workspace.unscopedEarlier) Alert(UpgradeStrings.unknownServer)
    if (workspace.moveProblem.isNotEmpty()) Alert(workspace.moveProblem)
    if (!workspace.earlierClear && workspace.previous == null) {
        if (workspace.moveProblem.isEmpty() && !workspace.unscopedEarlier)
            Copy(UpgradeStrings.reconnect)
        Action(UpgradeStrings.check, false) { perform { workspace.retryEarlier() } }
    }
    val previous = workspace.previous ?: return
    Panel {
        Kicker(UpgradeStrings.version)
        Heading(UpgradeStrings.heading, 21)
        val changes = SyncStrings.changes(previous.changes.size)
        val drafts = SyncStrings.draftsCount(previous.notes.size)
        val captures = SyncStrings.attachments(previous.files.size)
        Copy(joined(changes, drafts, captures))
        Copy(UpgradeStrings.review)
        Confirm(UpgradeStrings.move, UpgradeStrings.confirm) {
            perform {
                workspace.moveEarlier()
                open(Route(Page.SYNC))
                refresh()
            }
        }
    }
}

@Composable
fun FieldModel.TechnicianBadge() {
    val initials = technicianInitials(user.str("name"))
    val density = LocalDensity.current
    Box(
        Modifier.size(48.dp).background(Sky, CircleShape).clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        if (initials.isEmpty()) Icon(Icons.Default.Person, null, tint = OnSecondary)
        else
            Text(
                initials,
                fontFamily = Face,
                fontSize = (17f / density.fontScale.coerceAtLeast(1f)).sp,
                fontWeight = FontWeight.SemiBold,
                color = OnSecondary,
                maxLines = 1,
            )
    }
}

@Composable
private fun RowScope.SyncNumber(title: String, count: Int, danger: Boolean = false) {
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Heading(count.toString(), 23, if (danger) Red else Ink)
        Copy(title, if (danger) Red else Muted, 14, true)
    }
}

@Composable
private fun FieldModel.SyncStatus() {
    val counts = workspace.counts
    Panel(Mist, { go(Page.SYNC) }) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) {
                Kicker(if (workspace.offline) SyncStrings.offlineTitle else Page.SYNC.title)
            }
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Ink)
        }
        Row(
            Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = counts.summary },
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            SyncNumber(SyncStrings.waiting, counts.waiting)
            SyncNumber(SyncStrings.attention, counts.attention, counts.attention > 0)
            SyncNumber(SyncStrings.drafts, counts.drafts)
        }
    }
}

@Composable
private fun FieldModel.SignedInDevices() {
    val review = devices.review
    if (review != null) {
        val button = RetryAction(DevicesStrings.confirm, devices.wait, !workspace.offline)
        Heading(DevicesStrings.signOutQuestion, 26)
        Panel {
            Copy(review.target.name, Ink, 18, true)
            Copy(deviceDetail(review.target))
        }
        Copy(DevicesStrings.signOutInfo)
        if (workspace.offline) Alert(DevicesStrings.reconnect)
        Action(button.label, danger = true, enabled = button.enabled && !busy) {
            signOutDevice(review)
        }
        Action(DevicesStrings.keepSignedIn, false, enabled = !busy) { back() }
        return
    }
    val rows = remember(record) { deviceRows(record) }
    if (rows == null) {
        Alert(DevicesStrings.unverified)
        Action(CommonStrings.tryAgain) { perform { load() } }
        return
    }
    val mine = rows.first()
    Panel {
        Kicker(DevicesStrings.thisDevice)
        Copy(mine.name, Ink, 18, true)
        Copy(deviceDetail(mine))
    }
    if (rows.size > 1) {
        Heading(DevicesStrings.others, 22)
        Copy(DevicesStrings.select)
        for (device in rows.drop(1)) {
            Link(device.name, detail = deviceDetail(device)) { selectDevice(device.id) }
        }
    } else Copy(DevicesStrings.onlyDevice)
}

@Composable
private fun FieldModel.DiscardControl(name: String, context: String, earlier: Boolean = false) {
    val review = workspace.draftRemoval(name) ?: return
    key(review, context) {
        Confirm(
            if (earlier) DraftStrings.discardEarlier else DraftStrings.discard,
            DraftStrings.discardQuestion,
            true,
            removalContext = context,
        ) {
            perform { workspace.discardDraft(review) }
        }
    }
}

@Composable
fun FieldModel.Profile() {
    val changes =
        if (route.page == Page.SYNC && route.id.isNotEmpty()) {
            val selection = workspace.syncSelection(route.id)
            workspace.queue.sortedByDescending { it.id == selection }
        } else workspace.queue
    val drafts = workspace.drafts.keys().asSequence().toList()
    val pending = workspace.counts.summary
    when (route.page) {
        Page.PROFILE -> {
            Heading(Page.PROFILE.title, 30)
            Panel(Navy) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    TechnicianBadge()
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Kicker(company.str("name"), Mint)
                        Heading(user.str("name"), 23, White)
                    }
                }
                Copy(joined(user.str("email"), user.str("role").words()), White)
            }
            PreviousWork()
            UnsentReports()
            SyncStatus()
            Link(Page.DRAFTS.title, Icons.Default.Edit) { go(Page.DRAFTS) }
            Link(AccountStrings.history, Icons.Default.DateRange) { go(Page.HISTORY) }
            if (lead) Link(Page.INBOX.title, Icons.Default.Email) { go(Page.INBOX) }
            Link(AccountStrings.manuals, Icons.AutoMirrored.Filled.List) { go(Page.LIBRARY) }
            Link(Page.DEVICES.title, Icons.Default.Lock) { go(Page.DEVICES) }
            Link(Page.ACCOUNT.title, Icons.Default.Info) { go(Page.ACCOUNT) }
            Link(Page.SIGNOUT.title, Icons.AutoMirrored.Filled.ExitToApp, danger = true) {
                go(Page.SIGNOUT)
            }
        }
        Page.ACCOUNT -> {
            Heading(AccountStrings.appName)
            Copy(AccountStrings.android(BuildConfig.VERSION_NAME))
            Copy(AccountStrings.buildNumber(BuildConfig.VERSION_CODE.toString()))
            Copy(joined(company.str("name"), zone.id, company.str("unit_system").words()))
            Copy(origin)
            DataUse()
            var reading by remember { mutableStateOf(false) }
            Link(
                if (reading) AccountStrings.hideFontLicense else AccountStrings.fontLicense,
                Icons.Default.Info,
            ) {
                reading = !reading
            }
            if (reading) {
                val resources = LocalContext.current.resources
                val license = remember {
                    resources.openRawResource(R.raw.geist_license).bufferedReader().use {
                        it.readText()
                    }
                }
                SelectionContainer { Copy(license, Ink, 15) }
            }
        }
        Page.SIGNOUT -> {
            Heading(AccountStrings.signOutQuestion)
            Copy(pending)
            PreviousWork()
            workspace.counts.signOutWarning?.let { risk ->
                Alert(risk)
                if (changes.isNotEmpty())
                    Action(AccountStrings.checkSync) {
                        perform { open(Route(Page.SYNC), replace = true) }
                    }
                if (drafts.isNotEmpty())
                    Action(Page.DRAFTS.title, primary = changes.isEmpty()) {
                        perform { open(Route(Page.DRAFTS), replace = true) }
                    }
            }
            Confirm(Page.SIGNOUT.title, AccountStrings.signOutWarning, true) { logout() }
        }
        Page.DEVICES -> SignedInDevices()
        Page.DRAFTS -> {
            val choices = workspace.draftChoices(zone)
            PreviousWork()
            if (drafts.isEmpty() && workspace.earlierClear) Copy(DraftStrings.empty)
            for (key in orderedDraftKeys(workspace.drafts)) {
                if (key.startsWith("earlier:")) {
                    val note = EarlierNote(workspace.drafts.obj(key))
                    var expanded by remember(key) { mutableStateOf(false) }
                    Panel {
                        Kicker(DraftStrings.earlier)
                        Link(note.title, Icons.Default.Edit) { expanded = !expanded }
                        if (expanded) {
                            SelectionContainer { Copy(note.text, Ink) }
                            if (note.canCopy) ClipboardAction(DraftStrings.copy, note.text)
                            workspace.recovery(key)?.let { snapshot ->
                                androidx.compose.runtime.key(key, note.text, workspace.epoch) {
                                    Confirm(DraftStrings.resume, DraftStrings.copyQuestion) {
                                        perform { open(workspace.recoverNote(snapshot, specs)) }
                                    }
                                }
                            }
                            DiscardControl(key, note.title, earlier = true)
                        }
                    }
                    continue
                }
                val choice = choices[key] ?: continue
                Panel {
                    val next = choice.route
                    if (next != null) {
                        Link(
                            choice.title,
                            if (next.page == Page.JOB) Icons.AutoMirrored.Filled.List
                            else Icons.Default.Edit,
                            choice.detail,
                        ) {
                            perform { open(next) }
                        }
                    } else Alert(choice.detail)
                    DiscardControl(key, choice.removalContext)
                }
            }
        }
        Page.CORRECT -> CorrectServiceCheck()
        Page.SYNC -> {
            val labels = workspace.queueLabels(zone)
            PreviousWork()
            val failed = changes.count { it.has("error") }
            if (workspace.earlierClear || changes.isNotEmpty())
                Heading(
                    if (failed > 0) SyncStrings.issues(failed)
                    else if (workspace.waitingOnSpeech) SyncStrings.recordings
                    else if (changes.isEmpty()) SyncStrings.sent
                    else SyncStrings.waitingCount(changes.size)
                )
            if (drafts.isNotEmpty())
                Link(Page.DRAFTS.title, Icons.Default.Edit, drafts.size.toString()) {
                    go(Page.DRAFTS)
                }
            Copy(
                if (workspace.offline) SyncStrings.offline
                else SyncStrings.connected(company.str("name"))
            )
            if (workspace.lastSync.isNotEmpty())
                Copy(SyncStrings.sentAt(format(workspace.lastSync)), Muted, 15)
            if (retrySeconds > 0) Alert(SyncStrings.retryAfter(retrySeconds))
            if (workspace.counts.waiting > 0)
                Action(SyncStrings.now, icon = Icons.Default.Refresh, enabled = retrySeconds == 0) {
                    perform {
                        workspace.retrySpeech()
                        refresh()
                    }
                }
            for ((resource, group) in changes.groupBy { it.str("resource_id") }) {
                val snapshot = workspace.queueReview(resource)
                val discard = group.firstNotNullOfOrNull { workspace.refusedEvent(it) }
                Panel {
                    workspace.unitReplacement(resource)?.let { match ->
                        key(match.approval) { MatchingUnit(match) }
                    }
                    for (row in group) {
                        val body = row.obj("body")
                        val contents =
                            body.adding(body.obj("payload")).adding(body.obj("fix_record"))
                        Kicker(
                            when {
                                row.has("error") -> SyncStrings.attention
                                row.flag("awaiting_confirmation") -> SyncStrings.awaiting
                                else -> SyncStrings.queued
                            },
                            if (row.has("error")) Red else Blue,
                        )
                        val label = labels[row.id] ?: continue
                        val review = conflictReview(row)
                        val ending = endRequest(row)
                        val closing =
                            row.str("path").endsWith("/close") &&
                                row.str("method") == "POST" &&
                                body.has("fix_record")
                        val report =
                            if (closing && review == null) workspace.queuedReport(row.id, specs)
                            else null
                        Column(
                            Modifier.fillMaxWidth().clearAndSetSemantics {
                                contentDescription = label.summary
                            },
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Copy(label.title, Ink, 18, true)
                            if (label.assignment.isNotEmpty()) Copy(label.assignment, Ink, 16, true)
                            if (label.saved.isNotEmpty()) Copy(label.saved, Muted, 15)
                        }
                        if (refusedCancellation(row, resource)) {
                            Confirm(
                                SyncStrings.dismissCancellation,
                                SyncStrings.confirmDismiss,
                                true,
                            ) {
                                perform { workspace.dismissCancellation(row.id, resource) }
                            }
                        }
                        if (
                            !row.has("existing_unit") &&
                                (row.str("blob") == "photo" || row.has("capture_issue"))
                        )
                            key(row.id, snapshot) { SavedUpload(row, snapshot) }
                        if (row.has("speech_after")) Copy(SyncStrings.transcriptPending)
                        if (snapshot != null && snapshot.heldReport == row.id)
                            key(snapshot) { WaitingReport(row, snapshot) }
                        else if (review != null)
                            key(row.id, review.text, workspace.epoch) {
                                val generation = workspace.epoch
                                val refused = refusedCheck(row)
                                val item = if (refused) workspace.correction(row.id) else null
                                if (item != null) Copy(item.assignmentLabel, Ink, 17, true)
                                val comparison = workspace.repairComparison(row)
                                val refusedClose = closing && row.int("status") == 409
                                if (comparison != null) {
                                    Alert(comparison.message, true)
                                    Panel(Sky) {
                                        Kicker(ReportStrings.confirmedReport)
                                        Copy(
                                            format(comparison.confirmed, "d MMM yyyy · HH:mm:ss"),
                                            Ink,
                                            15,
                                        )
                                        Copy(comparison.cause, Ink, 17, true)
                                        Copy(comparison.action, Ink)
                                    }
                                    Kicker(ReportStrings.unsent)
                                } else if (refusedClose) {
                                    Alert(ReportStrings.checkWorkOrder, true)
                                } else if (!row.has("capture_issue")) Alert(row.str("error"), true)
                                if (item != null) {
                                    Action(ReportStrings.correctCheck, icon = Icons.Default.Edit) {
                                        go(Page.CORRECT, item.id, item.job)
                                    }
                                } else if (refused) {
                                    Copy(ReportStrings.unmatched)
                                }
                                if (review.text != review.title) {
                                    SelectionContainer { Copy(review.text, Ink) }
                                    if (ending != null && ending.note.isNotBlank())
                                        ClipboardAction(ReportStrings.copyEndNote, ending.note)
                                    else
                                        ClipboardAction(
                                            if (refusedClose) ReportStrings.copyUnsent
                                            else ReportStrings.copyDetails,
                                            review.text,
                                        )
                                }
                                if (!refused && review.canRecover && !row.has("existing_unit"))
                                    Confirm(SyncStrings.moveToDraft, SyncStrings.confirmMove) {
                                        perform {
                                            open(
                                                workspace.recoverChange(row, generation),
                                                replace = true,
                                            )
                                        }
                                    }
                                if (review.report.isNotEmpty())
                                    Link(ReportStrings.reviewReport) {
                                        go(Page.REPORT, review.report)
                                    }
                                if (comparison != null) {
                                    Link(ReportStrings.viewJob) { go(Page.JOB, comparison.job) }
                                } else if (review.job.isNotEmpty() && !refusedClose)
                                    Link(ReportStrings.reviewJob) { go(Page.JOB, review.job) }
                                if (repairConflict(row) != null)
                                    key(row.id, label) {
                                        Confirm(
                                            ReportStrings.discard,
                                            ReportStrings.confirmDiscard,
                                            true,
                                            removalContext = label.summary,
                                        ) {
                                            perform { workspace.discardReport(row.id, generation) }
                                        }
                                    }
                                if (
                                    snapshot != null &&
                                        snapshot.retryID == row.id &&
                                        !row.has("capture_issue")
                                )
                                    Action(SyncStrings.retry, false) {
                                        perform {
                                            workspace.retry(row.id, snapshot)
                                            refresh()
                                        }
                                    }
                                if (discard != null && discard.id == row.id)
                                    key(discard, label) {
                                        val file =
                                            if (row.has("blob")) SyncStrings.removeFile else null
                                        val stop =
                                            if (safetyStop(body)) SyncStrings.paused else null
                                        val detail =
                                            listOfNotNull(
                                                    ending?.reason,
                                                    file,
                                                    stop,
                                                    SyncStrings.keepOthers,
                                                )
                                                .joinToString("\n")
                                        Confirm(
                                            if (ending == null)
                                                SyncStrings.discardItem(review.title.lowercase())
                                            else SyncStrings.discardEnd,
                                            detail,
                                            true,
                                            removalContext = label.summary,
                                        ) {
                                            perform {
                                                workspace.discardRefusedEvent(discard)
                                                if (
                                                    !workspace.offline &&
                                                        sendable(workspace.queue).isNotEmpty()
                                                )
                                                    refresh()
                                            }
                                        }
                                    }
                            }
                        else if (ending != null) {
                            Copy(ending.reason, Ink)
                            if (ending.note.isNotBlank()) {
                                SelectionContainer { Copy(ending.note) }
                                ClipboardAction(ReportStrings.copyEndNote, ending.note)
                            }
                        } else if (report != null) {
                            QueuedReportPreview(report)
                        } else {
                            if (closing) Copy(ReportStrings.unmatchedBeforeSharing)
                            SelectionContainer {
                                Copy(
                                    listOf(
                                            "name",
                                            "manufacturer_text",
                                            "model_text",
                                            "reported_fault",
                                            "text",
                                            "reason",
                                            "choice",
                                            "symptom",
                                            "root_cause",
                                            "action",
                                            "notes",
                                        )
                                        .map { contents.str(it) }
                                        .filter { it.isNotBlank() }
                                        .joinToString("\n")
                                )
                            }
                            if (contents.has("quantity"))
                                Copy(
                                    contents.obj("quantity").optDouble("value").toString() +
                                        " " +
                                        contents.obj("quantity").str("unit")
                                )
                        }
                    }
                    val first = labels[group.first().id]
                    if (
                        snapshot != null &&
                            snapshot.heldReport.isEmpty() &&
                            first != null &&
                            discard == null &&
                            group.none {
                                refusedCancellation(it, resource) || repairConflict(it) != null
                            }
                    ) {
                        key(snapshot, first) {
                            Confirm(
                                snapshot.title,
                                snapshot.consequences,
                                true,
                                removalContext = snapshot.removalContext(first),
                            ) {
                                perform { workspace.discard(snapshot) }
                            }
                        }
                    }
                }
            }
        }
        else -> Unit
    }
}

fun copyLocally(context: Context, text: String): Boolean =
    runCatching {
            val clip = ClipData.newPlainText(AccountStrings.appName, text)
            clip.description.extras =
                PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
            context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
            true
        }
        .getOrDefault(false)

@Composable
fun ClipboardAction(label: String, text: String) {
    val context = LocalContext.current
    var copied by remember(text) { mutableStateOf<Boolean?>(null) }
    Action(if (copied == true) CommonStrings.copied else label, false) {
        copied = copyLocally(context, text)
    }
    if (copied == false) {
        Copy(CommonStrings.selectText)
        SelectionContainer { Copy(text, Ink) }
    }
}
