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
        joined(site, if (serial.isEmpty()) "" else "S/N $serial").ifEmpty {
            if (session.isEmpty()) "Job report" else "Diagnosis report"
        }

@Composable
private fun FieldModel.QueuedReportPreview(report: QueuedReport) {
    val context = LocalContext.current
    var result by remember(report) { mutableStateOf("") }
    Copy("Saved on this phone. The server hasn’t confirmed this repair yet.")
    SelectionContainer { Copy(report.office, Ink) }
    Action("Copy office notes", false, enabled = !busy) {
        val text =
            if (route.page == Page.SYNC && !locked && !busy) workspace.queuedOffice(report, specs)
            else null
        result =
            when {
                text == null -> "The report changed. Review Sync before copying."
                copyLocally(context, text) -> "Office notes copied"
                else -> "Select the notes above to copy them."
            }
    }
    if (result.isNotEmpty()) Copy(result, Blue, 16, true)
}

@Composable
fun FieldModel.UnsentReports() {
    for (item in workspace.corrections()) {
        Link("Open unsent report", Icons.Default.Edit, item.assignmentLabel) {
            go(Page.CORRECT, item.id, item.job)
        }
    }
}

@Composable
private fun FieldModel.CorrectServiceCheck() {
    val item = correction
    if (item != null && item.id == route.id && item.job == route.context) {
        Heading("Correct service check")
        Panel {
            Kicker("Original report")
            Copy(item.assignmentLabel, Ink, 18, true)
            SelectionContainer { Copy(item.text, Ink) }
            ClipboardAction("Copy report", item.text)
            if (item.session.isNotEmpty())
                Link("Visit log", Icons.AutoMirrored.Filled.List) {
                    go(Page.LOG, item.session, item.job)
                }
        }
        val result = field("result")
        val check = singleLine(field(result))
        val tooLong = check.codePointCount(0, check.length) > 500
        val valid = !tooLong && '\u0000' !in check && verificationAllowed(result, check)
        val save = if (workspace.offline) "Save report offline" else "Close & save report"
        Heading("Service at visit", 21)
        Copy(
            "Choose the result again. Enter a new test or reason, even if the report includes a reading."
        )
        Options(serviceResults, result) { set("result", it) }
        if (result == "restored")
            Input("restored", "How did you verify service?", "Test performed and result", 2)
        if (result == "unverified")
            Input("unverified", "Why couldn’t you verify service?", lines = 2)
        if (tooLong) {
            Alert("Shorten the check to 500 characters or fewer.")
        } else if (check.isNotEmpty() && !valid) {
            Alert(
                if (result == "restored") "Describe the successful test or choose Unable to verify."
                else "Explain why service could not be checked."
            )
        }
        if (!busy && valid) {
            Confirm(
                save,
                "Replace the service check and close the job when this report syncs? Your work, readings, parts and team notes stay the same.",
            ) {
                perform { saveCorrection() }
            }
        } else Action(save, enabled = false) {}
    } else {
        Alert("This report is no longer available to correct. Review the saved changes in Sync.")
        Link("Check sync", Icons.Default.Refresh) { go(Page.SYNC) }
    }
    Action("Cancel", false) { back() }
}

@Composable
private fun FieldModel.PreviousWork() {
    if (workspace.unscopedEarlier)
        Alert(
            "Earlier work has no confirmed server. Keep this app installed. Ask your lead to help recover it before changing phones."
        )
    if (workspace.moveProblem.isNotEmpty()) Alert(workspace.moveProblem)
    if (!workspace.earlierClear && workspace.previous == null) {
        if (workspace.moveProblem.isEmpty() && !workspace.unscopedEarlier)
            Copy("Reconnect to check for earlier work.")
        Action("Check earlier work", false) { perform { workspace.retryEarlier() } }
    }
    val previous = workspace.previous ?: return
    Panel {
        Kicker("Earlier version")
        Heading("Unsent work on this phone", 21)
        val changes =
            if (previous.changes.size == 1) "1 change"
            else previous.changes.size.toString() + " changes"
        val drafts =
            if (previous.notes.size == 1) "1 draft" else previous.notes.size.toString() + " drafts"
        val captures =
            if (previous.files.size == 1) "1 attachment"
            else previous.files.size.toString() + " attachments"
        Copy(joined(changes, drafts, captures))
        Copy("You can review older notes in Saved drafts. Any newer drafts stay unchanged.")
        Confirm(
            "Move and sync",
            "Move this account’s work into DuctDelta, remove the earlier copies and send waiting changes when connected?",
        ) {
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
            Box(Modifier.weight(1f)) { Kicker(if (workspace.offline) "Sync · Offline" else "Sync") }
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Ink)
        }
        Row(
            Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = counts.summary },
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            SyncNumber("Waiting", counts.waiting)
            SyncNumber("Needs attention", counts.attention, counts.attention > 0)
            SyncNumber("Drafts", counts.drafts)
        }
    }
}

@Composable
private fun FieldModel.SignedInDevices() {
    val review = devices.review
    if (review != null) {
        val button = RetryAction("Sign it out", devices.wait, !workspace.offline)
        Heading("Sign this device out?", 26)
        Panel {
            Copy(review.target.name, Ink, 18, true)
            Copy(deviceDetail(review.target))
        }
        Copy("They’ll need a new code to sign in. You’ll stay signed in here.")
        if (workspace.offline) Alert("Reconnect to sign this device out.")
        Action(button.label, danger = true, enabled = button.enabled && !busy) {
            signOutDevice(review)
        }
        Action("Keep signed in", false, enabled = !busy) { back() }
        return
    }
    val rows = remember(record) { deviceRows(record) }
    if (rows == null) {
        Alert("Couldn’t verify the device list.")
        Action("Try again") { perform { load() } }
        return
    }
    val mine = rows.first()
    Panel {
        Kicker("This device")
        Copy(mine.name, Ink, 18, true)
        Copy(deviceDetail(mine))
    }
    if (rows.size > 1) {
        Heading("Other devices", 22)
        Copy("Select a device to review and sign it out.")
        for (device in rows.drop(1)) {
            Link(device.name, detail = deviceDetail(device)) { selectDevice(device.id) }
        }
    } else Copy("You’re only signed in on this phone.")
}

@Composable
private fun FieldModel.DiscardControl(name: String, earlier: Boolean = false) {
    val review = workspace.draftRemoval(name) ?: return
    key(review) {
        Confirm(
            if (earlier) "Discard earlier draft" else "Discard draft",
            "Remove this draft from this phone?",
            true,
        ) {
            perform { workspace.discardDraft(review) }
        }
    }
}

@Composable
fun FieldModel.Profile() {
    val changes =
        if (route.page == Page.SYNC && route.id.isNotEmpty())
            workspace.queue.sortedByDescending { it.id == route.id }
        else workspace.queue
    val drafts = workspace.drafts.keys().asSequence().toList()
    val pending = workspace.counts.summary
    when (route.page) {
        Page.PROFILE -> {
            Heading("Profile", 30)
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
            Link("Saved drafts", Icons.Default.Edit) { go(Page.DRAFTS) }
            Link("Job history", Icons.Default.DateRange) { go(Page.HISTORY) }
            if (lead) Link("Lead inbox", Icons.Default.Email) { go(Page.INBOX) }
            Link("Saved manuals", Icons.AutoMirrored.Filled.List) { go(Page.LIBRARY) }
            Link("Signed-in devices", Icons.Default.Lock) { go(Page.DEVICES) }
            Link("App details", Icons.Default.Info) { go(Page.ACCOUNT) }
            Link("Sign out", Icons.AutoMirrored.Filled.ExitToApp, danger = true) {
                go(Page.SIGNOUT)
            }
        }
        Page.ACCOUNT -> {
            Heading("DuctDelta")
            Copy("Android · ${BuildConfig.VERSION_NAME}")
            Copy("Build " + BuildConfig.VERSION_CODE)
            Copy(joined(company.str("name"), zone.id, company.str("unit_system").words()))
            Copy(origin)
            DataUse()
            var reading by remember { mutableStateOf(false) }
            Link(if (reading) "Hide font license" else "Geist font license", Icons.Default.Info) {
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
            Heading("Sign out of DuctDelta?")
            Copy(pending)
            PreviousWork()
            workspace.counts.signOutWarning?.let { risk ->
                Alert(risk)
                if (changes.isNotEmpty())
                    Action("Check sync") { perform { open(Route(Page.SYNC), replace = true) } }
                if (drafts.isNotEmpty())
                    Action("Saved drafts", primary = changes.isEmpty()) {
                        perform { open(Route(Page.DRAFTS), replace = true) }
                    }
            }
            Confirm(
                "Sign out",
                "Remove this account’s saved data and unsent changes from this phone?",
                true,
            ) {
                logout()
            }
        }
        Page.DEVICES -> SignedInDevices()
        Page.DRAFTS -> {
            val choices = workspace.draftChoices(zone)
            PreviousWork()
            if (drafts.isEmpty() && workspace.earlierClear)
                Copy("No unfinished drafts on this phone.")
            for (key in orderedDraftKeys(workspace.drafts)) {
                if (key.startsWith("earlier:")) {
                    val note = EarlierNote(workspace.drafts.obj(key))
                    var expanded by remember(key) { mutableStateOf(false) }
                    Panel {
                        Kicker("Earlier draft")
                        Link(note.title, Icons.Default.Edit) { expanded = !expanded }
                        if (expanded) {
                            SelectionContainer { Copy(note.text, Ink) }
                            if (note.canCopy) ClipboardAction("Copy draft", note.text)
                            workspace.recovery(key)?.let { snapshot ->
                                androidx.compose.runtime.key(key, note.text, workspace.epoch) {
                                    Confirm(
                                        "Resume draft",
                                        "Check your current assignment and copy these entries to a new draft? The earlier copy stays here. Nothing is sent.",
                                    ) {
                                        perform { open(workspace.recoverNote(snapshot, specs)) }
                                    }
                                }
                            }
                            DiscardControl(key, earlier = true)
                        }
                    }
                    continue
                }
                val choice = choices[key] ?: continue
                Panel {
                    val next = choice.route
                    if (next != null) {
                        Link(next.page.title, Icons.Default.Edit, choice.detail) {
                            perform { open(next) }
                        }
                    } else Alert(choice.detail)
                    DiscardControl(key)
                }
            }
        }
        Page.CORRECT -> CorrectServiceCheck()
        Page.SYNC -> {
            PreviousWork()
            val failed = changes.count { it.has("error") }
            if (workspace.earlierClear || changes.isNotEmpty())
                Heading(
                    if (failed > 0)
                        (if (failed == 1) "1 needs attention" else "$failed need attention")
                    else if (workspace.waitingOnSpeech) "Saved recordings"
                    else if (changes.isEmpty()) "All changes sent" else "${changes.size} waiting"
                )
            if (drafts.isNotEmpty())
                Link("Saved drafts", Icons.Default.Edit, drafts.size.toString()) { go(Page.DRAFTS) }
            Copy(
                if (workspace.offline) "Offline · Changes are saved on this phone."
                else "Connected to ${company.str("name")}"
            )
            if (workspace.lastSync.isNotEmpty())
                Copy("Last sent " + format(workspace.lastSync), Muted, 15)
            if (retrySeconds > 0) Alert("The server asked us to wait. Retrying in $retrySeconds s.")
            if (workspace.counts.waiting > 0)
                Action("Sync now", icon = Icons.Default.Refresh, enabled = retrySeconds == 0) {
                    perform {
                        workspace.retrySpeech()
                        refresh()
                    }
                }
            for ((resource, group) in changes.groupBy { it.str("resource_id") }) {
                val discard = group.firstNotNullOfOrNull { workspace.refusedEvent(it) }
                Panel {
                    for (row in group) {
                        val body = row.obj("body")
                        val contents =
                            body.adding(body.obj("payload")).adding(body.obj("fix_record"))
                        Kicker(
                            when {
                                row.has("error") -> "Needs attention"
                                row.flag("awaiting_confirmation") -> "Awaiting confirmation"
                                else -> "Waiting to send"
                            },
                            if (row.has("error")) Red else Blue,
                        )
                        val label =
                            if (body.str("kind") == "audio") voiceTitle(contents)
                            else
                                body
                                    .str("kind")
                                    .ifBlank {
                                        row.str("path").substringAfterLast('/').takeUnless {
                                            it == resource
                                        } ?: "Job change"
                                    }
                                    .words()
                        val names =
                            mapOf(
                                "/v1/jobs" to "New job",
                                "/v1/sites" to "New site",
                                "/v1/assets" to "New unit",
                            )
                        val review = conflictReview(row)
                        val ending = endRequest(row)
                        val closing =
                            row.str("path").endsWith("/close") &&
                                row.str("method") == "POST" &&
                                body.has("fix_record")
                        val report =
                            if (closing && review == null) workspace.queuedReport(row.id, specs)
                            else null
                        Copy(
                            review?.title
                                ?: ending?.let { "End diagnosis" }
                                ?: names[row.str("path")]
                                ?: if (closing) "Repair report" else label,
                            Ink,
                            18,
                            true,
                        )
                        if (refusedCancellation(row, resource)) {
                            Confirm(
                                "Dismiss cancellation",
                                "Remove this refused cancellation? The job and all other changes stay.",
                                true,
                            ) {
                                perform { workspace.dismissCancellation(row.id, resource) }
                            }
                        }
                        if (row.str("blob") == "photo") MediaImage(row.id, "", queued = row)
                        if (row.has("speech_after"))
                            Copy("Saved. Waiting for a transcript. You can type instead.")
                        if (review != null)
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
                                        Kicker("Confirmed report")
                                        Copy(
                                            format(comparison.confirmed, "d MMM yyyy · HH:mm:ss"),
                                            Ink,
                                            15,
                                        )
                                        Copy(comparison.cause, Ink, 17, true)
                                        Copy(comparison.action, Ink)
                                    }
                                    Kicker("Your unsent report")
                                } else if (refusedClose) {
                                    Alert(
                                        "This repair wasn’t sent. Check the work order in Day before starting another report.",
                                        true,
                                    )
                                } else Alert(row.str("error"), true)
                                if (item != null) {
                                    Action("Correct service check", icon = Icons.Default.Edit) {
                                        go(Page.CORRECT, item.id, item.job)
                                    }
                                } else if (refused) {
                                    Copy(
                                        "We couldn’t confirm this report matches a saved assignment. Check the latest visit."
                                    )
                                }
                                if (review.text != review.title) {
                                    SelectionContainer { Copy(review.text, Ink) }
                                    if (ending != null && ending.note.isNotBlank())
                                        ClipboardAction("Copy end note", ending.note)
                                    else
                                        ClipboardAction(
                                            if (refusedClose) "Copy unsent report"
                                            else "Copy details",
                                            review.text,
                                        )
                                }
                                if (!refused && review.canRecover)
                                    Confirm(
                                        "Move to draft",
                                        "Move this rejected work into an editable draft? Any linked unit selection moves with it. Nothing is sent.",
                                    ) {
                                        perform {
                                            open(
                                                workspace.recoverChange(row, generation),
                                                replace = true,
                                            )
                                        }
                                    }
                                if (review.report.isNotEmpty())
                                    Link("Review latest report") { go(Page.REPORT, review.report) }
                                if (comparison != null) {
                                    Link("View job") { go(Page.JOB, comparison.job) }
                                } else if (review.job.isNotEmpty() && !refusedClose)
                                    Link("Review latest job") { go(Page.JOB, review.job) }
                                if (repairConflict(row) != null)
                                    Confirm(
                                        "Discard unsent report",
                                        "Remove only this unsent report? The confirmed repair and any newer work stay.",
                                        true,
                                    ) {
                                        perform { workspace.discardReport(row.id, generation) }
                                    }
                                if (
                                    !refused &&
                                        !refusedCancellation(row, resource) &&
                                        row.int("status") !in listOf(409, 412)
                                )
                                    Action("Retry this change", false) {
                                        perform {
                                            workspace.retry(row.id)
                                            refresh()
                                        }
                                    }
                                if (discard != null && discard.id == row.id)
                                    key(discard) {
                                        val saved =
                                            runCatching {
                                                    java.time.Instant.parse(
                                                        body.str("client_created_at")
                                                    )
                                                }
                                                .getOrNull()
                                                ?.let {
                                                    "Saved " +
                                                        format(
                                                            it.toString(),
                                                            "d MMM yyyy · HH:mm:ss",
                                                        )
                                                }
                                        val file =
                                            if (row.has("blob"))
                                                "This also removes its file from this phone."
                                            else null
                                        val stop =
                                            if (safetyStop(body))
                                                "Guidance stays paused for safety."
                                            else null
                                        val detail =
                                            listOfNotNull(
                                                    saved,
                                                    ending?.reason,
                                                    file,
                                                    stop,
                                                    "Your other changes and drafts stay saved. This cannot be undone.",
                                                )
                                                .joinToString("\n")
                                        Confirm(
                                            if (ending == null)
                                                "Discard this " + review.title.lowercase()
                                            else "Discard end request",
                                            detail,
                                            true,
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
                                ClipboardAction("Copy end note", ending.note)
                            }
                        } else if (report != null) {
                            QueuedReportPreview(report)
                        } else {
                            if (closing)
                                Copy(
                                    "We couldn’t match this report to a saved assignment. Check the latest visit before sharing."
                                )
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
                    if (
                        discard == null &&
                            group.none {
                                refusedCancellation(it, resource) || repairConflict(it) != null
                            }
                    )
                        Confirm(
                            "Discard unsent changes",
                            "Remove all ${group.size} listed changes for this record? This cannot be undone.",
                            true,
                        ) {
                            perform { workspace.discard(resource) }
                        }
                }
            }
        }
        else -> Unit
    }
}

fun copyLocally(context: Context, text: String): Boolean =
    runCatching {
            val clip = ClipData.newPlainText("DuctDelta", text)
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
    Action(if (copied == true) "Copied" else label, false) { copied = copyLocally(context, text) }
    if (copied == false) {
        Copy("Select the text below to copy it.")
        SelectionContainer { Copy(text, Ink) }
    }
}
