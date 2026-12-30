package com.ductdelta.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.flow.first

// A reopened draft starts at the end. While typing, leave both selection and
// composing text to the keyboard. A different draft never inherits either.
internal fun noteEditorValue(text: String, current: TextFieldValue?): TextFieldValue =
    current?.takeIf { it.text == text } ?: TextFieldValue(text, TextRange(text.length))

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

/** Focus is local to this window. Closing it cancels any delayed keyboard request. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FieldModel.VisitNoteDialog(target: VisitTools, close: () -> Unit) {
    val input = remember(target) { VisitNoteEditor(target) }
    val editor = remember(target) { TextFieldState(fields["note"].orEmpty()) }
    fun record() {
        if (!input.accepts(visitTarget)) return
        val value = editor.text.toString()
        if (value != fields["note"].orEmpty()) set("note", value)
    }
    fun write(): Boolean {
        record()
        return flush()
    }
    LaunchedEffect(input) {
        snapshotFlow { editor.text.toString() }.collect { record() }
    }
    val dismiss = {
        if (input.finish(VisitNoteEditor.Exit.CLOSE, visitTarget, ::write)) close()
    }
    DisposableEffect(input) { onDispose { input.close() } }
    val hostImeVisible = WindowInsets.isImeVisible
    FieldDialog(onDismissRequest = dismiss) {
        val keyboard = LocalSoftwareKeyboardController.current
        val requester = remember { FocusRequester() }
        val window = LocalWindowInfo.current
        val entry = VisitText(editor.text.toString())
        val typing = hostImeVisible || WindowInsets.isImeVisible
        val focus = androidx.compose.ui.platform.LocalFocusManager.current
        var showing by remember(input) { mutableStateOf(false) }
        LaunchedEffect(typing) {
            if (showing && !typing) focus.clearFocus()
            showing = typing
        }
        val scale = LocalDensity.current.fontScale
        LaunchedEffect(editor,scale) {
            snapshotFlow { editor.selection }.collect {
                android.util.Log.i("DuctCaret", "scale=$scale selection=$it length=${editor.text.length}")
            }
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
            Modifier.fillMaxWidth().imePadding().background(White, rounded).verticalScroll(rememberScrollState())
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
                modifier = Modifier.fillMaxWidth().focusRequester(requester),
                label = { Copy(VisitStrings.observation) },
                placeholder = { Copy(VisitStrings.observationHint) },
                lineLimits = if (typing) TextFieldLineLimits.MultiLine(2, 2) else TextFieldLineLimits.MultiLine(3, 7),
                shape = rounded,
                isError = entry.problem.isNotEmpty(),
                textStyle =
                    TextStyle(color = Ink, fontFamily = Face, fontSize = 17.sp, lineHeight = 23.sp),
            )
            if (entry.problem.isNotEmpty()) Alert(entry.problem, true)
            if (draftWriteFailed) {
                if (!typing) Alert(DraftStrings.noSpace, true)
                else if (!large) DraftWarning()
                Action(CommonStrings.retryDraft, enabled = !busy, shortLabel = if (typing) CommonStrings.retrySaving else null) {
                    if (input.accepts(visitTarget)) write()
                }
            } else {
                Action(VisitStrings.saveNote, enabled = entry.enabled && !busy, shortLabel = if (typing && large) VisitStrings.saveNote else null) {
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
