package com.ductdelta.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

@Composable fun FieldModel.Library() {
    val shelf = workspace.manuals
    val state = shelf.state
    if (route.page == Page.DOCUMENT) {
        val number = record.int("number")
        val saved = route.id in state.available
        Kicker(joined("Page $number",record.str("kind").words(),if (saved) "Available offline" else ""))
        Heading(record.str("document_title"))
        record.strings("warnings").forEach { Alert(it) }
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
    else if (model.isEmpty()) Alert("No model linked. Searching the company library.")
    val title = field("filterName").ifEmpty { shelf.assigned.firstOrNull { it.model == model }?.name ?: state.index.model(model).str("title") }
    if (route.context.isEmpty()) ModelPicker(title)
    else Heading(title.ifEmpty { "Unit references" },24)
    if (model.isNotEmpty()) {
        val ids = state.index.model(model).strings("ids")
        val scans = ids.count { it in state.available }
        val active = model in shelf.downloads
        if (model in shelf.stale && !active) Alert("Couldn’t refresh these manuals. Saved copies may be out of date.")
        val count = ids.size
        if (count > 0) Copy(if (scans == count) "$count pages available offline" else "$scans of $count scans on this phone. Other diagrams need a connection.")
        val unit = if (route.id.isEmpty()) shelf.assigned.firstOrNull { it.model == model } else ManualUnit(route.id,model,title)
        if (active) Copy("Updating unit references…",Blue,15,true)
        else if (unit != null) Action(if (count == 0 || model in shelf.stale || scans < count) "Retry download" else "Update references",false) { saveManuals(unit) }
    }
    val term = field("q")
    val find = { if (term.isNotEmpty()) search(libraryRequest) else results = obj() }
    Input("q","Search manuals","Fault code, part or keyword",onDone = find)
    Options(listOf("" to "All","fault_table" to "Codes","wiring" to "Wiring","parts" to "Parts",
        "procedure" to "Procedure","spec" to "Specs","other" to "Other"),field("kind")) { set("kind",it) }
    if (term.isNotEmpty()) Action("Search",icon = Icons.Default.Search,onClick = find)
    if (libraryRequest in deniedSearch) {
        Alert("Reconnect and retry to check access to these references.")
    } else if (term.isEmpty() && field("kind").isEmpty()) {
        Manuals(state,model)
    } else {
        val local = results.length() == 0
        val kind = field("kind")
        var matches by remember(term,kind,model,state.index) { mutableStateOf<List<Record>?>(null) }
        LaunchedEffect(term,kind,model,state.index) {
            if (term.isNotEmpty()) delay(220)
            matches = withContext(Dispatchers.Default) { state.index.matches(model,term,kind) }
        }
        val rows = if (local) matches else results.rows("fault_codes") + results.rows("parts") + results.rows("hits")
        Kicker(if (local) "Saved on this phone" else "Search results")
        if (rows == null) Copy("Checking saved pages…")
        else if (rows.isEmpty()) {
            Copy(if (local) "No saved matches. Search online or try another keyword." else "No matching references. Try another code or keyword.")
            if (!local) Action("Find the manual contact",false) { perform {
                val person = workspace.get("/library/contact",false)
                notice = person.str("name").let { if (it.isEmpty()) "Ask your administrator to add the manual." else "Ask $it to add the manual." }
            } }
        } else ReferenceRows(rows,model)
        Action("Clear search",false) { set("q",""); set("kind","") }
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
        set("selectModel","")
        set("modelQuery","")
    }
    if (libraryModel.isNotEmpty()) Link("All models") { select("","") }
    Input("modelQuery","Make or model","Manufacturer and family",onDone = { otherModels() })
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
    val book = books.firstOrNull { it.str("document_id") == field("document") } ?: books.firstOrNull()
    Kicker("Saved on this phone")
    if (book == null) {
        Copy(if (workspace.manuals.downloads.isEmpty()) "No saved manual yet. Open a unit with a linked model to download its references." else "Downloading unit references…")
        return
    }
    val doc = book.str("document_id")
    val rows = pages.filter { it.str("document_id") == doc }
    if (books.size > 1) {
        Options(books.map { it.str("document_id") to it.str("document_title") },doc) { set("document",it); set("jump",""); set("pageCount","") }
    }
    Panel(Navy) {
        Heading(book.str("document_title"),22,White)
        val scans = rows.count { it.id in state.available }
        val count = rows.size
        Copy("$count pages · $scans scans saved",Sky,15)
    }
    if (rows.size > 6) {
        val jump = {
            val target = field("jump").toIntOrNull()?.let { state.index.exact(model,doc,it) }
            if (target == null) error = "That page is not saved in this manual."
            else go(Page.DOCUMENT,target.id,model)
        }
        Input("jump","Go to page","Page number",keyboard = KeyboardType.Number,onDone = jump)
        if (field("jump").isNotEmpty()) Action("Open page",false,onClick = jump)
    }
    ReferenceRows(rows,model)
}

@Composable private fun FieldModel.ReferenceRows(rows:List<Record>,model:String) {
    val count = field("pageCount").toIntOrNull()?.coerceIn(1,100000) ?: 12
    for (item in rows.take(count)) {
        val page = item.str("page_id").ifEmpty { item.id }
        val status = if (page in workspace.manuals.state.available) "Offline" else ""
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
