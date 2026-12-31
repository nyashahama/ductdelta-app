package com.ductdelta.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.flow.first

@Composable
private fun DraftWarning(compact: Boolean = false) {
    Row(
        Modifier.clearAndSetSemantics {
            contentDescription = DraftStrings.noSpace
            liveRegion = LiveRegionMode.Polite
        },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (!compact)
            Icon(Icons.Default.Warning, null, tint = Red, modifier = Modifier.size(20.dp))
        Copy(DraftStrings.freeSpace, Red, 16, true)
    }
}

// A second input window can leave the keyboard on the visit after Back on
// Android 11. Give the editor the activity window until the technician exits.
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun FieldModel.VisitNotePage(target: VisitTools, close: () -> Unit) {
    val input = remember(target) { VisitNoteEditor(target, fields["note"].orEmpty()) }
    val editor = input.field
    fun update() = input.updateDraft(visitTarget, fields["note"].orEmpty()) { set("note", it) }
    fun write(): Boolean {
        val text = editor.text.toString()
        update()
        return text == fields["note"].orEmpty() && flush()
    }
    LaunchedEffect(input) {
        snapshotFlow { editor.text.toString() to fields["note"].orEmpty() }.collect { update() }
    }
    // Pause and the two exit actions can precede collection of the final keystroke.
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { if (update()) flush() }
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = LocalFocusManager.current
    val dismiss = {
        keyboard?.hide()
        focus.clearFocus()
        if (input.finish(VisitNoteEditor.Exit.CLOSE, visitTarget, ::write)) close()
    }
    DisposableEffect(input) { onDispose { input.close() } }
    BackHandler(onBack = dismiss)
    BoxWithConstraints(
        Modifier.fillMaxSize().background(White).safeDrawingPadding().imePadding(),
        contentAlignment = Alignment.TopCenter,
    ) {
        val requester = remember { FocusRequester() }
        val window = LocalWindowInfo.current
        val entry = VisitText(editor.text.toString())
        val typing = WindowInsets.isImeVisible
        var showing by remember(input) { mutableStateOf(false) }
        LaunchedEffect(typing) {
            if (showing && !typing) focus.clearFocus()
            showing = typing
        }
        LaunchedEffect(target) {
            snapshotFlow { window.isWindowFocused }.first { it }
            withFrameNanos {}
            if (input.accepts(visitTarget)) {
                requester.requestFocus()
                withFrameNanos {}
                if (input.accepts(visitTarget)) keyboard?.show()
            }
        }
        val line = with(LocalDensity.current) { 23.sp.toDp() }
        val large = line > 27.dp
        // Keep the field in the same place in the composition when rotating.
        // A gesture keyboard can leave room for just one row of controls.
        val layout = noteLayout(typing, maxWidth.value, maxHeight.value)
        val sideBySide = layout != NoteLayout.STACK
        val singleRow = layout == NoteLayout.ROW
        val compact = typing && (large || sideBySide)
        val warningInHeader = compact && draftWriteFailed
        // The prompt disappears on the first keystroke. Keep the audience in
        // the heading or, if there is no room for a heading, on the button.
        val teamHeading = typing && !singleRow && !warningInHeader
        val saveLabel = if (singleRow) VisitStrings.saveForTeam else VisitStrings.saveNote
        val lines =
            if (sideBySide) ((maxHeight - 52.dp) / line).toInt().coerceIn(1, 5)
            else ((maxHeight - 200.dp) / line).toInt().coerceIn(2, 7)
        val closeButton: @Composable () -> Unit = {
            IconButton(dismiss) { Icon(Icons.Default.Close, VisitStrings.closeNote, tint = Ink) }
        }
        val header: @Composable () -> Unit = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) {
                    if (warningInHeader) DraftWarning(compact = sideBySide)
                    else Heading(if (teamHeading) VisitStrings.noteHint else VisitStrings.note, 22)
                }
                closeButton()
            }
        }
        val actions: @Composable () -> Unit = {
            if (draftWriteFailed) {
                if (!typing) Alert(DraftStrings.noSpace, true)
                else if (!compact) DraftWarning()
                Action(
                    CommonStrings.retryDraft,
                    icon = if (singleRow) Icons.Default.Warning else null,
                    enabled = !busy,
                    shortLabel = if (typing) CommonStrings.retrySaving else null,
                ) {
                    if (input.accepts(visitTarget)) write()
                }
            } else {
                Action(
                    saveLabel,
                    enabled = entry.enabled && !busy,
                    shortLabel = if (compact) saveLabel else null,
                ) {
                    if (input.finish(VisitNoteEditor.Exit.SAVE, visitTarget, ::write)) {
                        saveNote(target)
                        close()
                    }
                }
                if (!typing) Copy(VisitStrings.noteInfo, size = 15)
            }
        }
        val gap = if (typing) 4.dp else 12.dp
        Row(
            Modifier.widthIn(max = if (sideBySide) 720.dp else 560.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(
                    horizontal = if (sideBySide) 12.dp else 16.dp,
                    vertical = if (sideBySide) 2.dp else if (typing) 6.dp else 16.dp,
                ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(gap)) {
                if (!sideBySide) header()
                OutlinedTextField(
                    state = editor,
                    modifier = Modifier.fillMaxWidth().focusRequester(requester).semantics {
                        if (singleRow) {
                            contentDescription = VisitStrings.observation
                            if (draftWriteFailed) {
                                error(DraftStrings.noSpace)
                                liveRegion = LiveRegionMode.Polite
                            }
                        }
                    },
                    label = if (singleRow) null else ({ Copy(VisitStrings.observation) }),
                    contentPadding =
                        if (singleRow) PaddingValues(horizontal = 12.dp, vertical = 2.dp)
                        else OutlinedTextFieldDefaults.contentPaddingWithLabel(),
                    placeholder = if (teamHeading) null else ({ Copy(VisitStrings.noteHint) }),
                    lineLimits =
                        if (typing) TextFieldLineLimits.MultiLine(minOf(3, lines), lines)
                        else TextFieldLineLimits.MultiLine(3, 7),
                    shape = rounded,
                    isError = entry.problem.isNotEmpty() || (singleRow && draftWriteFailed),
                    textStyle =
                        TextStyle(color = Ink, fontFamily = Face, fontSize = 17.sp, lineHeight = 23.sp),
                )
                if (entry.problem.isNotEmpty()) Alert(entry.problem, true)
                if (!sideBySide) actions()
            }
            if (singleRow) {
                Box(Modifier.width(if (large) 264.dp else 168.dp)) { actions() }
                closeButton()
            } else if (sideBySide) {
                Column(
                    Modifier.width(if (large) 264.dp else 196.dp),
                    verticalArrangement = Arrangement.spacedBy(gap),
                ) {
                    header()
                    actions()
                }
            }
        }
    }
}

@Composable
fun FieldModel.VisitMenu(target: VisitTools, note: () -> Unit) {
    var menu by remember(target) { mutableStateOf(false) }
    IconButton({ go(Page.LOG, target.id, target.job) }, enabled = !busy) {
        Icon(Icons.AutoMirrored.Filled.List, Page.LOG.title, tint = Ink)
    }
    IconButton(note, enabled = !busy) {
        Icon(Icons.Default.Edit, VisitStrings.noteTitle, tint = Blue)
    }
    Box {
        IconButton({ menu = true }, enabled = !busy) {
            Icon(Icons.Default.MoreVert, VisitStrings.more, tint = Ink)
        }
        DropdownMenu(menu, { menu = false }) {
            DropdownMenuItem(
                { Copy(VisitStrings.addNote, Ink) },
                {
                    menu = false
                    note()
                },
            )
            DropdownMenuItem(
                { Copy(Page.HELP.title, Ink) },
                {
                    menu = false
                    go(Page.HELP, target.id)
                },
            )
            DropdownMenuItem(
                { Copy(ReportStrings.followUp, Ink) },
                {
                    menu = false
                    visitDestination(Page.PLAN, target)
                },
            )
            val repairs = workspace.repairLinks(currentWork)
            DropdownMenuItem(
                { Copy(repairs.title, Ink) },
                {
                    menu = false
                    visitDestination(Page.REPAIR, target)
                },
            )
            for (source in repairs.earlier) {
                DropdownMenuItem(
                    { Copy(JobStrings.earlierRepair, Ink) },
                    {
                        menu = false
                        if (visitTarget == target)
                            go(Page.REPAIR, source.id, source.context, source.version)
                    },
                )
            }
            DropdownMenuItem(
                { Copy(CommonStrings.refresh, Ink) },
                {
                    menu = false
                    perform { refresh() }
                },
            )
        }
    }
}
