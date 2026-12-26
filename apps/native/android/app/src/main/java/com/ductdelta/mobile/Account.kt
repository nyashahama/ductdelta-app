package com.ductdelta.mobile

import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import android.content.Context
import android.content.ClipData
import android.content.ClipboardManager
import android.os.PersistableBundle
import org.json.JSONArray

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
            Link("Sync",Icons.Default.Refresh,pending) { go(Page.SYNC) }
            Link("Saved drafts", Icons.Default.Edit) { go(Page.DRAFTS) }
            Link("Job history",Icons.Default.DateRange) { go(Page.HISTORY) }
            if (lead) Link("Lead inbox",Icons.Default.Email) { go(Page.INBOX) }
            Link("Saved manuals",Icons.Default.List) { go(Page.LIBRARY) }
            Link("Signed-in devices",Icons.Default.Lock) { go(Page.DEVICES) }
            Link("App details",Icons.Default.Info) { go(Page.ACCOUNT) }
            Link("Sign out",Icons.Default.ExitToApp,danger = true) { go(Page.SIGNOUT) }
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
            if (drafts.isEmpty()) Copy("No unfinished drafts on this phone.")
            for (key in drafts) {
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
            Heading(if (workspace.waitingOnSpeech) "Saved recordings" else if (changes.isEmpty()) "All changes sent" else "${changes.size} waiting")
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
                        Copy(label,Ink,18,true)
                        if (row.has("speech_after")) Copy("Saved. Waiting for a transcript. You can type instead.")
                        SelectionContainer { Copy(listOf("name","manufacturer_text","model_text","reported_fault","text","reason","choice","symptom","root_cause","action","notes")
                            .map { contents.str(it) }.filter { it.isNotBlank() }.joinToString("\n")) }
                        if (contents.has("quantity")) Copy("${contents.obj("quantity").optDouble("value")} ${contents.obj("quantity").str("unit")}")
                        if (row.has("error")) {
                            Alert(row.str("error"),true)
                            if (row.int("status") !in listOf(409,412)) Action("Retry this change",false) { perform { workspace.retry(row.id); refresh() } }
                            else if (row.str("path").startsWith("/v1/fix-records/"))
                                Link("Review latest report") { go(Page.REPORT,resource) }
                            else if (row.str("path").startsWith("/v1/jobs/"))
                                Link("Review latest job") { go(Page.JOB,resource) }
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

@Composable fun FieldModel.Library() {
    if (route.page == Page.DOCUMENT) {
        Kicker("Page ${record.int("number")}  /  ${record.str("kind").words()}")
        Heading(record.str("document_title"))
        record.strings("warnings").forEach { Alert(it) }
        if (record.str("image_url").isNotBlank()) MediaImage(route.id,record.str("image_url"))
        SelectionContainer { Copy(record.str("text"), Ink,17) }
        return
    }
    if (route.id.isEmpty()) Heading("Library",34)
    else {
        if (route.context.isEmpty()) Alert("No model linked. Searching the company library.")
        Action("Download unit references", false) { saveManuals(route.id) }
    }
    val find = {
        val term = field("q")
        if (term.isBlank()) results = obj()
        else search(query("/library/search","q" to term,"equipment_model_id" to route.context,"kind" to field("kind")))
    }
    Input("q","Search manuals","Fault code, part or keyword",onDone = find)
    Options(listOf("" to "All","fault_table" to "Codes","wiring" to "Wiring","parts" to "Parts",
        "procedure" to "Procedure","spec" to "Specs","other" to "Other"),field("kind")) { set("kind",it); results = obj() }
    Action("Search",icon = Icons.Default.Search,onClick = find)
    val local = workspace.offline || results.length() == 0
    val data = if (local) record else results
    val term = field("q")
    val rows = (data.rows("fault_codes") + data.rows("parts") + data.rows(if (local) "pages" else "hits")).filter { item ->
        !local || (term.isEmpty() || listOf("document_title","text","code","meaning","part_number","description").any { item.str(it).contains(term,true) }) &&
            (field("kind").isEmpty() || item.str("kind") == field("kind"))
    }
    Kicker(if (local) "Saved on this phone" else "Search results")
    if (rows.isEmpty()) {
        if (local && !workspace.offline && term.isEmpty()) StudioPhoto(1,0,140.dp)
        Copy(if (local && term.isEmpty()) "Download references from a unit to read them offline." else "No matching references. Try another code or keyword.")
        if (!local) Action("Find the manual contact",false) { perform {
            val person = workspace.get("/library/contact",false)
            notice = person.str("name").let { if (it.isEmpty()) "Ask your administrator to add the manual." else "Ask $it to add the manual." }
        } }
    }
    for (item in rows) {
        val page = item.str("page_id").ifEmpty { item.id }
        Panel(onClick = { go(Page.DOCUMENT,page) }) {
            Kicker("Page ${item.int("number").takeIf { it > 0 } ?: item.int("page_number")}  ${item.str("kind").words()}")
            Heading(joined(item.str("code"),item.str("part_number"),item.str("document_title")),19)
            Copy(joined(item.str("meaning"),item.str("description"),item.str("snippet"),item.str("text").take(160)))
            item.strings("probable_causes").forEach { Copy(it) }
        }
    }
}
