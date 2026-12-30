package com.ductdelta.mobile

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
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.flow.first

@Composable
private fun DraftWarning() {
    Row(
        Modifier.clearAndSetSemantics {
            contentDescription = DraftStrings.noSpace
            liveRegion = LiveRegionMode.Polite
        },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(Icons.Default.Warning, null, tint = Red, modifier = Modifier.size(20.dp))
        Copy(DraftStrings.freeSpace, Red, 16, true)
    }
}

// Use the activity's usable height. The dialog itself wraps the content, so
// measuring it to decide how many lines to show would feed back into layout.
@Composable
private fun noteLines(): Int {
    val window = LocalWindowInfo.current.containerSize
    val safe = WindowInsets.safeDrawing
    return with(LocalDensity.current) {
        // Keep space for Close, the field label and padding, a warning and Retry.
        val height = window.height - safe.getTop(this) - safe.getBottom(this)
        ((height.toDp() - 200.dp) / 23.sp.toDp()).toInt().coerceIn(2, 7)
    }
}

/** Focus is local to this window. Closing it cancels any delayed keyboard request. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FieldModel.VisitNoteDialog(target: VisitTools, close: () -> Unit) {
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
    val dismiss = {
        if (input.finish(VisitNoteEditor.Exit.CLOSE, visitTarget, ::write)) close()
    }
    DisposableEffect(input) { onDispose { input.close() } }
    // A floating dialog can miss the keyboard insets reported by its activity.
    val hostImeVisible = WindowInsets.isImeVisible
    val lines = noteLines()
    FieldDialog(onDismissRequest = dismiss) {
        val keyboard = LocalSoftwareKeyboardController.current
        val requester = remember { FocusRequester() }
        val window = LocalWindowInfo.current
        val entry = VisitText(editor.text.toString())
        val typing = hostImeVisible || WindowInsets.isImeVisible
        val focus = LocalFocusManager.current
        var showing by remember(input) { mutableStateOf(false) }
        val dialogIme = WindowInsets.isImeVisible
        val size = LocalDensity.current.fontScale
        LaunchedEffect(hostImeVisible, dialogIme, size, lines) {
            android.util.Log.i("DuctCaret", "host=$hostImeVisible dialog=$dialogIme font=$size lines=$lines")
        }
        LaunchedEffect(typing) {
            android.util.Log.i("DuctCaret", "showing=$showing typing=$typing")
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
        val large = with(LocalDensity.current) { 23.sp.toDp() > 27.dp }
        Column(
            Modifier.fillMaxWidth()
                .imePadding()
                .background(White, rounded)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = if (typing) 6.dp else 16.dp),
            verticalArrangement = Arrangement.spacedBy(if (typing) 4.dp else 12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) {
                    if (typing && large && draftWriteFailed) DraftWarning()
                    else Heading(VisitStrings.note, 22)
                }
                IconButton(dismiss) {
                    Icon(Icons.Default.Close, VisitStrings.closeNote, tint = Ink)
                }
            }
            OutlinedTextField(
                state = editor,
                modifier = Modifier.fillMaxWidth().focusRequester(requester).onFocusChanged {
                    android.util.Log.i("DuctCaret", "focused=${it.isFocused}")
                },
                label = { Copy(VisitStrings.observation) },
                placeholder = { Copy(VisitStrings.observationHint) },
                lineLimits =
                    if (typing) TextFieldLineLimits.MultiLine(minOf(3, lines), lines)
                    else TextFieldLineLimits.MultiLine(3, 7),
                shape = rounded,
                isError = entry.problem.isNotEmpty(),
                textStyle =
                    TextStyle(color = Ink, fontFamily = Face, fontSize = 17.sp, lineHeight = 23.sp),
            )
            if (entry.problem.isNotEmpty()) Alert(entry.problem, true)
            if (draftWriteFailed) {
                if (!typing) Alert(DraftStrings.noSpace, true)
                else if (!large) DraftWarning()
                Action(
                    CommonStrings.retryDraft,
                    enabled = !busy,
                    shortLabel = if (typing) CommonStrings.retrySaving else null,
                ) {
                    if (input.accepts(visitTarget)) write()
                }
            } else {
                Action(
                    VisitStrings.saveNote,
                    enabled = entry.enabled && !busy,
                    shortLabel = if (typing && large) VisitStrings.saveNote else null,
                ) {
                    if (input.finish(VisitNoteEditor.Exit.SAVE, visitTarget, ::write)) {
                        saveNote(target)
                        close()
                    }
                }
                if (!typing) Copy(VisitStrings.noteInfo, size = 15)
            }
        }
    }
}

@Composable
fun FieldModel.VisitMenu(target: VisitTools) {
    var menu by remember(target) { mutableStateOf(false) }
    var writing by remember(target) { mutableStateOf(false) }
    IconButton({ go(Page.LOG, target.id, target.job) }, enabled = !busy) {
        Icon(Icons.AutoMirrored.Filled.List, Page.LOG.title, tint = Ink)
    }
    IconButton({ writing = true }, enabled = !busy) {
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
                    writing = true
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
    if (writing) VisitNoteDialog(target) { writing = false }
}
