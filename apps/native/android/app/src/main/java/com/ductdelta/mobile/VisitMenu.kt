package com.ductdelta.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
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

/** Focus is local to this window. Closing it cancels any delayed keyboard request. */
@Composable
internal fun FieldModel.VisitNotePage(target: VisitTools, close: () -> Unit) {
    val input = remember(target) { VisitNoteEditor(target) }
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = androidx.compose.ui.platform.LocalFocusManager.current
    val dismiss = {
        keyboard?.hide()
        focus.clearFocus()
        if (input.finish(VisitNoteEditor.Exit.CLOSE, visitTarget) { flush() }) close()
    }
    DisposableEffect(input) { onDispose { input.close() } }
    androidx.activity.compose.BackHandler(onBack = dismiss)
    Box(
        Modifier.fillMaxSize().background(White).safeDrawingPadding().imePadding(),
        contentAlignment = Alignment.TopCenter,
    ) {
        val requester = remember { FocusRequester() }
        val window = LocalWindowInfo.current
        val text = fields["note"].orEmpty()
        val entry = VisitText(text)
        var editor by remember(target) { mutableStateOf<TextFieldValue?>(null) }
        LaunchedEffect(target) {
            snapshotFlow { window.isWindowFocused }.first { it }
            withFrameNanos {}
            if (input.accepts(visitTarget)) {
                requester.requestFocus()
                withFrameNanos {}
                if (input.accepts(visitTarget)) keyboard?.show()
            }
        }
        Column(
            Modifier.widthIn(max = 560.dp).fillMaxWidth()
                .background(White, rounded)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { Heading(VisitStrings.note, 22) }
                IconButton(dismiss) {
                    Icon(Icons.Default.Close, VisitStrings.closeNote, tint = Ink)
                }
            }
            OutlinedTextField(
                noteEditorValue(text, editor),
                { next ->
                    if (input.accepts(visitTarget)) {
                        editor = next
                        if (next.text != fields["note"].orEmpty()) set("note", next.text)
                    }
                },
                Modifier.fillMaxWidth().focusRequester(requester),
                label = { Copy(VisitStrings.observation) },
                placeholder = { Copy(VisitStrings.observationHint) },
                minLines = 3,
                maxLines = 7,
                shape = rounded,
                isError = entry.problem.isNotEmpty(),
                textStyle =
                    TextStyle(color = Ink, fontFamily = Face, fontSize = 17.sp, lineHeight = 23.sp),
            )
            if (entry.problem.isNotEmpty()) Alert(entry.problem, true)
            if (draftWriteFailed) {
                Alert(DraftStrings.noSpace, true)
                Action(CommonStrings.retryDraft, enabled = !busy) {
                    if (input.accepts(visitTarget)) flush()
                }
            } else {
                Action(VisitStrings.saveNote, enabled = entry.enabled && !busy) {
                    if (input.finish(VisitNoteEditor.Exit.SAVE, visitTarget) { flush() }) {
                        saveNote(target)
                        close()
                    }
                }
                Copy(VisitStrings.noteInfo, size = 15)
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
