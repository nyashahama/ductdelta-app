package com.ductdelta.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

private val pageTypes = listOf("" to "All page types","fault_table" to "Codes","wiring" to "Wiring","parts" to "Parts",
    "procedure" to "Procedure","spec" to "Specs","other" to "Other")

private data class Coverage(val summary:String,val needsDownload:Boolean)

private fun ManualState.coverage(pages:List<Record>):Coverage {
    val count = pages.size
    if (count == 0) return Coverage("",true)
    val text = pages.count { it.str("text").isNotBlank() }
    val scans = pages.filter { it.flag("scan") }
    val saved = scans.count { it.id in available }
    val textStatus = when (text) {
        0 -> "No text saved"
        count -> "Text saved"
        else -> "Text saved for $text of $count"
    }
    val scanStatus = when (scans.size) {
        0 -> ""
        1 -> if (saved == 1) "Scan saved" else "Scan needs a connection"
        else -> "$saved of ${scans.size} scans saved"
    }
    val summary = joined(if (count == 1) "1 page" else "$count pages",textStatus,scanStatus)
    return Coverage(summary,saved < scans.size)
}

private fun ManualState.pageStatus(id:String):String {
    val page = index.byID[id] ?: return ""
    return when {
        id in available -> "Scan saved"
        page.str("text").isNotBlank() -> "Text saved"
        page.flag("scan") -> "Scan needs a connection"
        else -> ""
    }
}

@Composable fun FieldModel.Library() {
    val shelf = workspace.manuals
    val state = shelf.state
    val source = unitLibrary
    if (source != null && !manualAccess) {
        if (state.revision == 0 && busy) Copy("Checking unit references…")
        else {
            Alert("The manual match has changed. Check this unit before using its references.")
            Action("Refresh unit") { go(Page.UNIT,source.id) }
        }
        return
    }
    if (route.page == Page.DOCUMENT) {
        if (route.id.isEmpty() || record.id != route.id) return
        val number = record.int("number")
        val saved = route.id in state.available
        Kicker(joined("Page $number",record.str("kind").words(),state.pageStatus(route.id)))
        Heading(record.str("document_title"))
        record.strings("warnings").forEach { Alert(it) }
        if (record.flag("temporary")) Copy("Showing recently opened text. Reconnect to check for updates and diagrams.")
        if (record.flag("saved")) Copy("Showing the last saved copy. Reconnect to check for updates.")
        if (saved || record.str("image_url").isNotBlank()) MediaImage(route.id,record.str("image_url"),manual = true)
        else if (record.flag("scan")) Copy("This scan needs a connection.")
        SelectionContainer { Copy(record.str("text"),Ink,17) }
        val previous = state.index.neighbour(route.id,-1,route.context)
        val next = state.index.neighbour(route.id,1,route.context)
        if (previous != null || next != null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (previous != null) Box(Modifier.weight(1f)) { Action("Previous page",false) { turnPage(previous.id) } }
            if (next != null) Box(Modifier.weight(1f)) { Action("Next page",false) { turnPage(next.id) } }
        }
        return
    }
    val model = libraryModel
    if (route.id.isEmpty()) { Heading("Library",34); UnsentReports() }
    val title = field("filterName").ifEmpty { shelf.assigned.firstOrNull { it.model == model }?.name ?: state.index.model(model).str("title") }
    if (route.context.isEmpty()) ModelPicker(title)
    else Heading(title.ifEmpty { "Unit references" },24)
    if (model.isNotEmpty()) {
        val ids = state.index.model(model).strings("ids")
        val coverage = state.coverage(ids.mapNotNull { state.index.byID[it] })
        val active = shelf.isDownloading(model)
        if (model in shelf.stale && !active) Alert("Couldn’t refresh these manuals. Saved copies may be out of date.")
        if (ids.isNotEmpty()) Copy(coverage.summary)
        val unit = if (route.id.isEmpty()) shelf.assigned.firstOrNull { it.model == model } else workspace.linkedManual(route)
        if (active) Copy("Updating unit references…",Blue,15,true)
        else if (unit != null) Action(if (model in shelf.stale || coverage.needsDownload) "Retry download" else "Update references",false) { saveManuals(unit) }
    }
    val term = field("q")
    val document = field("document")
    if (document.isNotEmpty()) {
        val book = remember(state.index,model,document) { state.index.pages(model,document).firstOrNull() }
        if (book != null) {
            Kicker("Searching this saved manual")
            Copy(book.str("document_title"),Ink,17,true)
        } else Alert("This manual is no longer saved.")
        Action("Search all manuals",false) {
            set("document","")
            set("jump","")
            if (term.isNotEmpty()) search(libraryRequest)
        }
    }
    val find = { if (term.isNotEmpty() && document.isEmpty()) search(libraryRequest) else results = obj() }
    Input("q","Search manuals","Fault code, part or keyword",onSearch = find)
    LibraryMenu("Page type",pageTypes,field("kind")) { set("kind",it) }
    if (term.isNotEmpty() && document.isEmpty()) Action("Search",icon = Icons.Default.Search,onClick = find)
    if (libraryRequest in deniedSearch) {
        Alert("Reconnect and retry to check access to these references.")
    } else if (term.isEmpty() && field("kind").isEmpty()) {
        Manuals(state,model)
    } else {
        val local = document.isNotEmpty() || results.length() == 0
        val kind = field("kind")
        var matches by remember(term,kind,model,document,state.index) { mutableStateOf<List<Record>?>(null) }
        LaunchedEffect(term,kind,model,document,state.index) {
            if (term.isNotEmpty()) delay(220)
            matches = withContext(Dispatchers.Default) { state.index.matches(model,term,kind,document) }
        }
        val rows = if (local) matches else results.rows("fault_codes") + results.rows("parts") + results.rows("hits")
        Kicker(if (local) "Saved on this phone" else "Search results")
        if (rows == null) Copy("Checking saved pages…")
        else if (rows.isEmpty()) {
            Copy(when {
                document.isNotEmpty() -> "No matching pages in this manual."
                local -> "No saved matches. Search online or try another keyword."
                else -> "No matching references. Try another code or keyword."
            })
            if (!local) Action("Find the manual contact",false) { perform {
                val person = workspace.get("/library/contact",false)
                notice = person.str("name").let { if (it.isEmpty()) "Ask your administrator to add the manual." else "Ask $it to add the manual." }
            } }
        } else ReferenceRows(rows,model)
        Action("Clear search",false) { set("q",""); set("kind",""); focusRequest = "q" }
    }
}

@Composable private fun LibraryMenu(label:String,choices:List<Pair<String,String>>,selection:String,select:(String)->Unit) {
    var expanded by remember { mutableStateOf(false) }
    val current = choices.firstOrNull { it.first == selection }?.second ?: label
    Box {
        Row(Modifier.fillMaxWidth().clip(rounded).background(Sky)
            .clickable(role = Role.Button,onClickLabel = "Choose ${label.lowercase()}") { expanded = true }
            .heightIn(min = 48.dp).padding(horizontal = 15.dp,vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Copy(current,OnSecondary,16,true,Modifier.weight(1f))
            Icon(Icons.Default.KeyboardArrowDown,null,tint = OnSecondary)
        }
        DropdownMenu(expanded,{ expanded = false }) {
            for ((key,name) in choices) {
                val active = key == selection
                DropdownMenuItem(text = { Copy(name,Ink,16,active) },modifier = Modifier.semantics { selected = active },
                    trailingIcon = { if (active) Icon(Icons.Default.Check,null,tint = Blue) },
                    onClick = { expanded = false; if (!active) select(key) })
            }
        }
    }
}

@Composable private fun FieldModel.ModelPicker(title:String) {
    val shelf = workspace.manuals
    val open = field("selectModel") == "yes"
    Link(title.ifEmpty { "All models" },Icons.Default.Build, if (open) "Hide filters" else "Filter by equipment") { set("selectModel",if (open) "" else "yes") }
    if (!open) return
    fun select(id:String,name:String) {
        set("filter",id)
        set("filterName",name)
        set("document","")
        set("jump","")
        set("selectModel","")
        set("modelQuery","")
    }
    if (libraryModel.isNotEmpty()) Link("All models") { select("","") }
    Input("modelQuery","Make or model","Manufacturer and family",onSearch = { otherModels() })
    Action("Find model",false,enabled = field("modelQuery").isNotEmpty()) { otherModels() }
    val options = modelOptions.map { it.id to listOf(it.str("manufacturer"),it.str("family")).joinToString(" ") } +
        shelf.assigned.map { it.model to it.name } + shelf.state.index.models.map { it.id to it.str("title") }
    options.distinctBy { it.first }.filter { it.second.contains(field("modelQuery"),true) }.forEach { (id,name) ->
        Link(name) { select(id,name) }
    }
}

@Composable private fun FieldModel.Manuals(state:ManualState,model:String) {
    val pages = remember(state.index,model) { state.index.pages(model) }
    val books = pages.distinctBy { it.str("document_id") }
    val selected = field("document")
    val book = books.firstOrNull { selected.isEmpty() || it.str("document_id") == selected }
    if (book == null) {
        if (selected.isNotEmpty()) return
        Kicker("Saved on this phone")
        Copy(if (workspace.manuals.downloads.isEmpty()) "No saved manual yet. Open a unit with a linked model to download its references." else "Downloading unit references…")
        return
    }
    val doc = book.str("document_id")
    val rows = pages.filter { it.str("document_id") == doc }
    fun openSavedPage(number:Int?,expected:String? = null) {
        if (route.page != Page.LIBRARY || model != libraryModel || libraryRequest in deniedSearch) return
        val target = number?.let { workspace.manuals.state.index.exact(model,doc,it) }
        if (target == null || expected != null && target.id != expected) error = "That page is not saved in this manual."
        else go(Page.DOCUMENT,target.id,model)
    }
    Panel(Navy,onClick = { openSavedPage(book.int("number"),book.id) }) {
        Heading(book.str("document_title"),22,White)
        Copy(state.coverage(rows).summary,Sky,15)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Copy("Open manual",Mint,16,true,Modifier.weight(1f))
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight,null,tint = Mint)
        }
    }
    if (books.size > 1) {
        val choices = listOf("" to "All saved manuals") + books.map { it.str("document_id") to it.str("document_title") }
        LibraryMenu("Manual",choices,selected) {
            set("document",it)
            set("jump","")
            set("pageCount","")
        }
    }
    if (rows.size > 6) {
        val jump = { openSavedPage(field("jump").toIntOrNull()) }
        Input("jump","Go to page","Page number",keyboard = KeyboardType.Number,onDone = jump)
        if (field("jump").isNotEmpty()) Action("Open page",false,onClick = jump)
    }
    ReferenceRows(rows,model)
}

@Composable private fun FieldModel.ReferenceRows(rows:List<Record>,model:String) {
    val count = field("pageCount").toIntOrNull()?.coerceIn(1,100000) ?: 12
    for (item in rows.take(count)) {
        val page = item.str("page_id").ifEmpty { item.id }
        val status = workspace.manuals.state.pageStatus(page)
        val number = maxOf(item.int("number"),item.int("page_number"))
        Panel(onClick = { go(Page.DOCUMENT,page,model) }) {
            Kicker(joined("Page $number",item.str("kind").words(),status))
            Heading(joined(item.str("code"),item.str("part_number"),item.str("document_title")),18)
            Copy(joined(item.str("meaning"),item.str("description"),item.str("snippet"),item.str("text").take(140)))
            item.strings("probable_causes").forEach { Copy(it) }
        }
    }
    if (rows.size > count) Action("Show more",false) { set("pageCount",(count+12).toString()) }
}
