package com.ductdelta.mobile

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

private data class Coverage(val summary: String, val needsDownload: Boolean)

private fun ManualState.coverage(pages: List<Record>): Coverage {
    val count = pages.size
    if (count == 0) return Coverage("", true)
    val text = pages.count { it.str("text").isNotBlank() }
    val scans = pages.filter { it.flag("scan") }
    val saved = scans.count { it.id in available }
    val textStatus =
        when (text) {
            0 -> ManualStrings.noText
            count -> ManualStrings.textSaved
            else -> ManualStrings.textCount(text, count)
        }
    val scanStatus =
        when (scans.size) {
            0 -> ""
            1 -> if (saved == 1) ManualStrings.scanSaved else ManualStrings.scanOnline
            else -> ManualStrings.scanCount(saved, scans.size)
        }
    val summary = joined(ManualStrings.pages(count), textStatus, scanStatus)
    return Coverage(summary, saved < scans.size)
}

private fun ManualState.pageStatus(id: String): String {
    val page = index.byID[id] ?: return ""
    return when {
        id in available -> ManualStrings.scanSaved
        page.str("text").isNotBlank() -> ManualStrings.textSaved
        page.flag("scan") -> ManualStrings.scanOnline
        else -> ""
    }
}

@Composable
fun FieldModel.ManualHelp() {
    val upload = workspace.manualUpload
    val opener = androidx.compose.ui.platform.LocalUriHandler.current
    if (workspace.offline) Copy(ManualStrings.askLead)
    else if (upload != null) {
        Link(ManualStrings.upload, Icons.Default.Add, ManualStrings.signIn) {
            if (workspace.manualUpload == upload && !workspace.offline) {
                runCatching { opener.openUri(upload) }
                    .onFailure { error = ManualStrings.cannotUpload }
            }
        }
    } else Action(ManualStrings.contact, false) { perform { notice = workspace.manualAdvice() } }
}

@Composable
fun FieldModel.Library() {
    val shelf = workspace.manuals
    val state = shelf.state
    val source = unitLibrary
    if (source != null && !manualAccess) {
        if (state.revision == 0 && busy) Copy(ManualStrings.checking)
        else {
            Alert(ManualStrings.matchChanged)
            Action(ManualStrings.refresh) { go(Page.UNIT, source.id) }
        }
        return
    }
    if (route.page == Page.DOCUMENT) {
        if (route.id.isEmpty() || record.id != route.id) return
        val number = record.int("number")
        val saved = route.id in state.available
        Kicker(
            joined(
                ManualStrings.page(number),
                manualPageType(record.str("kind")),
                state.pageStatus(route.id),
            )
        )
        Heading(record.str("document_title"))
        record.strings("warnings").forEach { Alert(it) }
        if (record.flag("temporary")) Copy(ManualStrings.recentText)
        if (record.flag("saved")) Copy(ManualStrings.savedText)
        if (saved || record.str("image_url").isNotBlank())
            MediaImage(route.id, record.str("image_url"), manual = true)
        else if (record.flag("scan")) Copy(ManualStrings.scanUnavailable)
        SelectionContainer { Copy(record.str("text"), Ink, 17) }
        val previous = state.index.neighbour(route.id, -1, route.context)
        val next = state.index.neighbour(route.id, 1, route.context)
        if (previous != null && next != null) {
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                // Give each label its own row when the body type outgrows two buttons.
                if (maxWidth < with(LocalDensity.current) { 17.sp.toDp() * 18 }) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Action(ManualStrings.previousPage, false) { turnPage(previous.id) }
                        Action(ManualStrings.nextPage, false) { turnPage(next.id) }
                    }
                } else
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.weight(1f)) {
                            Action(ManualStrings.previousPage, false) { turnPage(previous.id) }
                        }
                        Box(Modifier.weight(1f)) {
                            Action(ManualStrings.nextPage, false) { turnPage(next.id) }
                        }
                    }
            }
        } else if (previous != null)
            Action(ManualStrings.previousPage, false) { turnPage(previous.id) }
        else if (next != null) Action(ManualStrings.nextPage, false) { turnPage(next.id) }
        return
    }
    val model = libraryModel
    if (route.id.isEmpty()) {
        Heading(Page.LIBRARY.title, 30)
        UnsentReports()
    }
    val title =
        field("filterName").ifEmpty {
            shelf.assigned.firstOrNull { it.model == model }?.name
                ?: state.index.model(model).str("title")
        }
    if (route.context.isEmpty()) ModelPicker(title)
    else Heading(title.ifEmpty { ManualStrings.references }, 24)
    if (model.isNotEmpty()) {
        val ids = state.index.model(model).strings("ids")
        val coverage = state.coverage(ids.mapNotNull { state.index.byID[it] })
        val active = shelf.isDownloading(model)
        if (model in shelf.stale && !active) Alert(ManualStrings.stale)
        if (coverage.summary.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(
                    if (coverage.needsDownload) Icons.Default.Refresh else Icons.Default.Info,
                    null, Modifier.size(20.dp), tint = Muted,
                )
                Copy(coverage.summary, Muted, 15)
            }
        }
        val unit =
            if (route.id.isEmpty()) shelf.assigned.firstOrNull { it.model == model }
            else workspace.linkedManual(route)
        if (active) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(Modifier.size(18.dp), color = Blue, strokeWidth = 2.dp)
                Copy(ManualStrings.updating, Blue, 15, true)
            }
        } else if (unit != null)
            Action(
                if (model in shelf.stale || coverage.needsDownload) ManualStrings.retryDownload
                else ManualStrings.update,
                primary = false,
                icon = Icons.Default.Refresh,
            ) {
                saveManuals(unit)
            }
    }
    val term = field("q")
    val document = field("document")
    if (document.isNotEmpty()) {
        val book =
            remember(state.index, model, document) {
                state.index.pages(model, document).firstOrNull()
            }
        if (book != null) {
            Kicker(ManualStrings.searchingSaved)
            Copy(book.str("document_title"), Ink, 17, true)
        } else Alert(ManualStrings.removed)
        Action(ManualStrings.searchAll, false) {
            set("document", "")
            set("jump", "")
            if (validManualQuery(term)) search(libraryRequest)
        }
    }
    val valid = validManualQuery(term)
    val keyboard = LocalSoftwareKeyboardController.current
    var submitted by remember(term, model, document) { mutableStateOf(false) }
    val find = {
        if (valid && document.isEmpty()) {
            focusRequest = ""
            submitted = true
            search(libraryRequest)
        } else results = obj()
    }
    Input("q", ManualStrings.searchTitle, ManualStrings.hint, onSearch = find)
    LibraryMenu(ManualStrings.pageType, manualPageTypes, field("kind")) { set("kind", it) }
    if (valid && document.isEmpty())
        Action(ManualStrings.search, icon = Icons.Default.Search, onClick = find)
    if (term.isNotEmpty() && !valid) {
        Alert(ManualStrings.limit)
        Action(CommonStrings.clearSearch, false) { clearManualSearch() }
    } else if (libraryRequest in deniedSearch) {
        Alert(ManualStrings.reconnect)
    } else if (term.isEmpty() && field("kind").isEmpty()) {
        Manuals(state, model)
    } else {
        val local = document.isNotEmpty() || results.length() == 0
        val kind = field("kind")
        var matches by
            remember(term, kind, model, document, state.index) {
                mutableStateOf<List<Record>?>(null)
            }
        LaunchedEffect(term, kind, model, document, state.index) {
            if (term.isNotEmpty()) delay(220)
            matches =
                withContext(Dispatchers.Default) {
                    state.index.matches(model, term, kind, document)
                }
        }
        val rows =
            if (local) matches
            else results.rows("fault_codes") + results.rows("parts") + results.rows("hits")
        // Clearing focus alone lets older Android refocus the first input
        // when the search completes and the form is enabled again.
        val resultsHeading = remember { FocusRequester() }
        Box(
            Modifier.focusRequester(resultsHeading)
                .semantics(mergeDescendants = true) { heading() }
                .focusable()
        ) {
            Kicker(if (local) ManualStrings.saved else ManualStrings.results)
        }
        if (submitted && !busy) {
            LaunchedEffect(Unit) {
                withFrameNanos {}
                if (submitted && !busy) {
                    resultsHeading.requestFocus()
                    keyboard?.hide()
                    submitted = false
                }
            }
        }
        if (rows == null) Copy(ManualStrings.checkingSaved)
        else if (rows.isEmpty()) {
            Copy(
                when {
                    document.isNotEmpty() -> ManualStrings.noMatch
                    local -> ManualStrings.noSavedMatches
                    else -> ManualStrings.noResults
                }
            )
            if (!local) ManualHelp()
        } else ReferenceRows(rows, model)
        Action(CommonStrings.clearSearch, false) { clearManualSearch() }
    }
}

@Composable
private fun LibraryMenu(
    label: String,
    choices: List<Pair<String, String>>,
    selection: String,
    select: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val current = choices.firstOrNull { it.first == selection }?.second ?: label
    Box {
        Row(
            Modifier.fillMaxWidth()
                .clip(rounded)
                .background(Sky)
                .clickable(
                    role = Role.Button,
                    onClickLabel = ManualStrings.choose(label.lowercase()),
                ) {
                    expanded = true
                }
                .heightIn(min = 48.dp)
                .padding(horizontal = 15.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Copy(current, OnSecondary, 16, true, Modifier.weight(1f))
            Icon(Icons.Default.KeyboardArrowDown, null, tint = OnSecondary)
        }
        DropdownMenu(expanded, { expanded = false }) {
            for ((key, name) in choices) {
                val active = key == selection
                DropdownMenuItem(
                    text = { Copy(name, Ink, 16, active) },
                    modifier = Modifier.semantics { selected = active },
                    trailingIcon = { if (active) Icon(Icons.Default.Check, null, tint = Blue) },
                    onClick = {
                        expanded = false
                        if (!active) select(key)
                    },
                )
            }
        }
    }
}

@Composable
private fun FieldModel.ModelPicker(title: String) {
    val shelf = workspace.manuals
    val open = field("selectModel") == "yes"
    Link(
        title.ifEmpty { ManualStrings.allModels },
        Icons.Default.Build,
        if (open) ManualStrings.hideFilters else ManualStrings.filterByEquipment,
        expanded = open,
    ) {
        set("selectModel", if (open) "" else "yes")
    }
    if (!open) return
    fun select(id: String, name: String) {
        set("filter", id)
        set("filterName", name)
        set("document", "")
        set("jump", "")
        set("selectModel", "")
        set("modelQuery", "")
    }
    if (libraryModel.isNotEmpty()) Link(ManualStrings.allModels) { select("", "") }
    Input("modelQuery", ManualStrings.modelHint, ManualStrings.family, onSearch = { otherModels() })
    Action(ManualStrings.findModel, false, enabled = field("modelQuery").isNotEmpty()) {
        otherModels()
    }
    val options =
        modelOptions.map {
            it.id to listOf(it.str("manufacturer"), it.str("family")).joinToString(" ")
        } +
            shelf.assigned.map { it.model to it.name } +
            shelf.state.index.models.map { it.id to it.str("title") }
    options
        .distinctBy { it.first }
        .filter { it.second.contains(field("modelQuery"), true) }
        .forEach { (id, name) -> Link(name) { select(id, name) } }
}

@Composable
private fun FieldModel.Manuals(state: ManualState, model: String) {
    val pages = remember(state.index, model) { state.index.pages(model) }
    val books = pages.distinctBy { it.str("document_id") }
    val selected = field("document")
    if (model.isNotEmpty() && pages.size < state.index.byID.size) {
        Action(ManualStrings.savedPages, false) {
            if (route.id.isEmpty()) {
                listOf("filter", "filterName", "document", "jump", "selectModel", "modelQuery")
                    .forEach { set(it, "") }
            } else go(Page.LIBRARY)
        }
    }
    val book = books.firstOrNull { selected.isEmpty() || it.str("document_id") == selected }
    if (book == null) {
        if (selected.isNotEmpty()) return
        Kicker(ManualStrings.saved)
        when {
            model.isNotEmpty() ->
                if (!workspace.manuals.isDownloading(model)) {
                    Copy(ManualStrings.emptyModel)
                    ManualHelp()
                }
            workspace.manuals.downloads.isNotEmpty() -> Copy(ManualStrings.downloading)
            workspace.offline -> Copy(ManualStrings.noReferences)
            companyManuals == ManualPresence.PROCESSING -> Copy(ManualStrings.processing)
            !busy -> {
                Copy(
                    if (companyManuals == ManualPresence.EMPTY) ManualStrings.noManuals
                    else ManualStrings.noPages
                )
                ManualHelp()
            }
        }
        return
    }
    val doc = book.str("document_id")
    val rows = pages.filter { it.str("document_id") == doc }
    fun openSavedPage(number: Int?, expected: String? = null) {
        if (route.page != Page.LIBRARY || model != libraryModel || libraryRequest in deniedSearch)
            return
        val target = number?.let { workspace.manuals.state.index.exact(model, doc, it) }
        if (target == null || expected != null && target.id != expected)
            error = ManualStrings.pageMissing
        else go(Page.DOCUMENT, target.id, model)
    }
    Panel(Navy, onClick = { openSavedPage(book.int("number"), book.id) }) {
        Heading(book.str("document_title"), 22, White)
        Copy(state.coverage(rows).summary, Sky, 15)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Copy(ManualStrings.open, Mint, 16, true, Modifier.weight(1f))
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Mint)
        }
    }
    if (books.size > 1) {
        val choices =
            listOf("" to ManualStrings.allSaved) +
                books.map { it.str("document_id") to it.str("document_title") }
        LibraryMenu(ManualStrings.manual, choices, selected) {
            set("document", it)
            set("jump", "")
            set("pageCount", "")
        }
    }
    if (rows.size > 6) {
        val jump = { openSavedPage(field("jump").toIntOrNull()) }
        Input(
            "jump",
            ManualStrings.goToPage,
            ManualStrings.pageNumber,
            keyboard = KeyboardType.Number,
            onDone = jump,
        )
        if (field("jump").isNotEmpty()) Action(ManualStrings.openPage, false, onClick = jump)
    }
    ReferenceRows(rows, model, inBook = true)
}

@Composable
private fun FieldModel.ReferenceRows(rows: List<Record>, model: String, inBook: Boolean = false) {
    val count = field("pageCount").toIntOrNull()?.coerceIn(1, 100000) ?: 12
    val shown = rows.take(count)
    val selected = field("manualResult")
    val target = if (busy) null else manualResultIndex(shown, selected)
    for ((index, item) in shown.withIndex()) {
        val page = item.str("page_id").ifEmpty { item.id }
        val label = ManualReference(item, inBook, workspace.manuals.state.pageStatus(page))
        Box(if (index == target) Modifier.returningResult(this, selected) else Modifier) {
            Panel(
                onClick = {
                    set("manualResult", manualResultKey(item))
                    go(Page.DOCUMENT, page, model)
                }
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) { Heading(label.title, 18) }
                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = Muted)
                }
                Kicker(label.locator)
                if (label.source.isNotEmpty()) Copy(label.source, Ink, 16, true)
                Copy(
                    joined(
                        item.str("meaning"),
                        item.str("description"),
                        item.str("snippet"),
                        searchPreview(item.str("text")),
                    )
                )
                item.strings("probable_causes").forEach { Copy(it) }
            }
        }
    }
    if (rows.size > count)
        Action(CommonStrings.showMore, false) { set("pageCount", (count + 12).toString()) }
}

internal data class ManualViewport(val scroll: ScrollState, val top: Int)

internal val LocalManualViewport = compositionLocalOf<ManualViewport?> { null }

// Measure the entire panel, even when only its first line is currently visible.
// Use the scroll container's actual viewport after the visit shortcut has laid out.
@Composable
private fun Modifier.returningResult(model: FieldModel, key: String): Modifier {
    val list = LocalManualViewport.current ?: return this
    var row by remember(key) { mutableStateOf<ManualRowPosition?>(null) }
    fun measuredOffset() = row?.scrollOffset(list.scroll.viewportSize, list.scroll.maxValue)
    val offset = measuredOffset()
    val dragged by list.scroll.interactionSource.collectIsDraggedAsState()
    val waiting = awaitingDayVisit(model.dayOrder, model.dayVisit, model.dayFailed)
    LaunchedEffect(key, offset, dragged, waiting) {
        fun selected() = model.route.page == Page.LIBRARY && model.field("manualResult") == key
        if (!selected()) return@LaunchedEffect
        if (!dragged) {
            if (offset == null) return@LaunchedEffect
            // The first measure may precede the visit shortcut or new text metrics.
            // Keep the row attached through placement and the following frame.
            // A changed offset restarts this effect. A drag always takes priority.
            withFrameNanos {}
            if (!selected() || measuredOffset() != offset) return@LaunchedEffect
            list.scroll.scrollTo(offset)
            withFrameNanos {}
            withFrameNanos {}
            // The saved or live visit can arrive long after the list. Let it
            // change the viewport without holding up the initial scroll.
            if (waiting || measuredOffset() != offset) return@LaunchedEffect
            if (BuildConfig.DEBUG)
                android.util.Log.i(
                    "DuctDeltaList",
                    "row=${row?.top} height=${row?.height} view=${list.scroll.viewportSize} max=${list.scroll.maxValue} target=$offset scroll=${list.scroll.value}",
                )
        }
        if (selected()) model.set("manualResult", "")
    }
    return onGloballyPositioned {
        val top = it.positionInRoot().y.roundToInt() - list.top + list.scroll.value
        row = ManualRowPosition(top, it.size.height)
    }
}
