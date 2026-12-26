package com.ductdelta.mobile

import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import android.content.Context
import android.content.ClipData
import android.content.ClipboardManager
import android.os.PersistableBundle
import org.json.JSONArray

@Composable private fun FieldModel.PreviousWork() {
    if (workspace.moveProblem.isNotEmpty()) {
        Alert(workspace.moveProblem)
        Action("Check earlier work",false) { perform { refresh() } }
    }
    val previous = workspace.previous ?: return
    Panel {
        Kicker("Earlier version")
        Heading("Unsent work on this phone",21)
        val changes = if (previous.changes.size == 1) "1 change" else previous.changes.size.toString()+" changes"
        val drafts = if (previous.notes.size == 1) "1 draft" else previous.notes.size.toString()+" drafts"
        val captures = if (previous.files.size == 1) "1 attachment" else previous.files.size.toString()+" attachments"
        Copy(joined(changes,drafts,captures))
        Copy("You can review older notes in Saved drafts. Any newer drafts stay unchanged.")
        Confirm("Move and sync","Move this account’s work into DuctDelta, remove the earlier copies and send waiting changes when connected?") {
            perform {
                workspace.moveEarlier()
                open(Route(Page.SYNC))
                refresh()
            }
        }
    }
}

@Composable fun FieldModel.Profile() {
    val changes = workspace.queue
    val drafts = workspace.drafts.keys().asSequence().toList()
    val pending = "${changes.size} waiting · " + if (drafts.size == 1) "1 draft" else "${drafts.size} drafts"
    when (route.page) {
        Page.PROFILE -> {
            Heading("Profile",34)
            Panel(Navy) {
                Kicker(company.str("name"),Mint)
                Heading(user.str("name"),25,White)
                Copy(joined(user.str("email"),user.str("role").words()),White)
            }
            PreviousWork()
            Link("Sync",Icons.Default.Refresh,pending) { go(Page.SYNC) }
            Link("Saved drafts", Icons.Default.Edit) { go(Page.DRAFTS) }
            Link("Job history",Icons.Default.DateRange) { go(Page.HISTORY) }
            if (lead) Link("Lead inbox",Icons.Default.Email) { go(Page.INBOX) }
            Link("Saved manuals",Icons.AutoMirrored.Filled.List) { go(Page.LIBRARY) }
            Link("Signed-in devices",Icons.Default.Lock) { go(Page.DEVICES) }
            Link("App details",Icons.Default.Info) { go(Page.ACCOUNT) }
            Link("Sign out",Icons.AutoMirrored.Filled.ExitToApp,danger = true) { go(Page.SIGNOUT) }
        }
        Page.ACCOUNT -> {
            Heading("DuctDelta")
            Copy("Android · ${BuildConfig.VERSION_NAME}")
            Copy(joined(company.str("name"),zone.id,company.str("unit_system").words()))
            Copy(origin)
        }
        Page.SIGNOUT -> {
            Heading("Sign out of DuctDelta?")
            Copy(pending)
            PreviousWork()
            if (changes.isNotEmpty() || drafts.isNotEmpty()) {
                Alert("Signing out removes unsent work and drafts from this phone. Sync or finish them first.")
                Action("Check sync") { go(Page.SYNC) }
            }
            Confirm("Sign out","Remove this account’s saved data and unsent changes from this phone?",true) { logout() }
        }
        Page.DEVICES -> record.rows("items").forEach { device ->
            Panel {
                Kicker(if (device.flag("current")) "This device" else device.str("kind").words())
                Copy(device.str("user_agent").ifEmpty { "Device" },Ink)
                Copy("Last active " + format(device.str("last_seen_at")))
                if (!device.flag("current")) Confirm("Revoke access","Sign this device out?",true) {
                    perform { workspace.request("/auth/sessions/${device.id}","DELETE"); load() }
                }
            }
        }
        Page.DRAFTS -> {
            PreviousWork()
            if (drafts.isEmpty()) Copy("No unfinished drafts on this phone.")
            for (key in drafts) {
                if (key.startsWith("earlier:")) {
                    val note = EarlierNote(workspace.drafts.obj(key))
                    var expanded by remember(key) { mutableStateOf(false) }
                    Panel {
                        Kicker("Earlier draft")
                        Link(note.title,Icons.Default.Edit) { expanded = !expanded }
                        if (expanded) {
                            SelectionContainer { Copy(note.text,Ink) }
                            ClipboardAction("Copy draft",note.text)
                            workspace.recovery(key)?.let { snapshot ->
                                androidx.compose.runtime.key(key,note.text,workspace.epoch) {
                                    Confirm("Resume draft","Check your current assignment and copy these entries to a new draft? The earlier copy stays here. Nothing is sent.") {
                                        perform { open(workspace.recoverNote(snapshot,specs)) }
                                    }
                                }
                            }
                            Confirm("Discard earlier draft","Remove this copy from this phone?",true) {
                                perform { workspace.saveDraft(key,null) }
                            }
                        }
                    }
                    continue
                }
                val next = Route.fromDraft(key) ?: continue
                Panel {
                    val draft = workspace.drafts.obj(key)
                    Link(next.page.title, Icons.Default.Edit,
                        if (next.page in listOf(Page.HELP,Page.REPLY)) "Unsent · " + next.id.takeLast(8)
                        else listOf("fault","symptom","root_cause","summary","note","site","reading")
                            .map { draft.str(it) }.firstOrNull { it.isNotBlank() }.orEmpty().take(120)) { perform { open(next) } }
                    Confirm("Discard draft","Remove this draft from this phone?",true) { perform { workspace.saveDraft(key,null) } }
                }
            }
        }
        Page.SYNC -> {
            PreviousWork()
            val failed = changes.count { it.has("error") }
            if (workspace.previous == null)
            Heading(if (failed > 0) (if (failed == 1) "1 needs attention" else "$failed need attention") else if (workspace.waitingOnSpeech) "Saved recordings" else if (changes.isEmpty()) "All changes sent" else "${changes.size} waiting")
            if (drafts.isNotEmpty()) Link("Saved drafts",Icons.Default.Edit,drafts.size.toString()) { go(Page.DRAFTS) }
            Copy(if (workspace.offline) "Offline · Changes are saved on this phone." else "Connected to ${company.str("name")}")
            if (workspace.lastSync.isNotEmpty()) Copy("Last sent " + format(workspace.lastSync),Muted,15)
            if (retrySeconds > 0) Alert("The server asked us to wait. Retrying in $retrySeconds s.")
            Action("Sync now",icon = Icons.Default.Refresh,enabled = retrySeconds == 0) { perform { workspace.retrySpeech(); refresh() } }
            for ((resource,group) in changes.groupBy { it.str("resource_id") }) {
                Panel {
                    for (row in group) {
                        val body = row.obj("body")
                        val contents = body.adding(body.obj("payload")).adding(body.obj("fix_record"))
                        Kicker(if (row.has("error")) "Needs attention" else "Waiting to send",if (row.has("error")) Red else Blue)
                        val label = if (body.str("kind") == "audio") voiceTitle(contents) else body.str("kind").ifBlank {
                            row.str("path").substringAfterLast('/').takeUnless { it == resource } ?: "Job change" }.words()
                        val names = mapOf("/v1/jobs" to "New job","/v1/sites" to "New site","/v1/assets" to "New unit")
                        val review = conflictReview(row)
                        Copy(review?.title ?: names[row.str("path")] ?: label,Ink,18,true)
                        if (row.str("blob") == "photo") MediaImage(row.id,"",queued = row)
                        if (row.has("speech_after")) Copy("Saved. Waiting for a transcript. You can type instead.")
                        if (review != null) key(row.id,review.text,workspace.epoch) {
                            val generation = workspace.epoch
                            Alert(row.str("error"),true)
                            if (review.text != review.title) {
                                SelectionContainer { Copy(review.text,Ink) }
                                ClipboardAction("Copy details",review.text)
                            }
                            if (review.canRecover) Confirm("Move to draft","Move this rejected work into an editable draft? Any linked unit selection moves with it. Nothing is sent.") {
                                perform { open(workspace.recoverChange(row,generation),replace = true) }
                            }
                            if (review.report.isNotEmpty()) Link("Review latest report") { go(Page.REPORT,review.report) }
                            if (review.job.isNotEmpty()) Link("Review latest job") { go(Page.JOB,review.job) }
                            if (row.int("status") !in listOf(409,412)) Action("Retry this change",false) { perform { workspace.retry(row.id); refresh() } }
                        } else {
                            SelectionContainer { Copy(listOf("name","manufacturer_text","model_text","reported_fault","text","reason","choice","symptom","root_cause","action","notes")
                                .map { contents.str(it) }.filter { it.isNotBlank() }.joinToString("\n")) }
                            if (contents.has("quantity")) Copy(contents.obj("quantity").optDouble("value").toString() + " " + contents.obj("quantity").str("unit"))
                        }
                    }
                    Confirm("Discard unsent changes","Remove all ${group.size} listed changes for this record? This cannot be undone.",true) {
                        perform { workspace.discard(resource) }
                    }
                }
            }
        }
        else -> Unit
    }
}

fun copyLocally(context: Context,text: String): Boolean = runCatching {
    val clip = ClipData.newPlainText("DuctDelta",text)
    clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE",true) }
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
    true
}.getOrDefault(false)

@Composable fun ClipboardAction(label: String, text: String) {
    val context = LocalContext.current
    var copied by remember(text) { mutableStateOf<Boolean?>(null) }
    Action(if (copied == true) "Copied" else label,false) { copied = copyLocally(context,text) }
    if (copied == false) {
        Copy("Select the text below to copy it.")
        SelectionContainer { Copy(text,Ink) }
    }
}
