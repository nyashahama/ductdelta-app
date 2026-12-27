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
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.flow.first

// A reopened draft starts at the end. While typing, leave both selection and
// composing text to the keyboard. A different draft never inherits either.
internal fun noteEditorValue(text: String, current: TextFieldValue?): TextFieldValue =
    current?.takeIf { it.text == text } ?: TextFieldValue(text, TextRange(text.length))

/** Focus is local to this window. Closing it cancels any delayed keyboard request. */
@Composable
private fun FieldModel.VisitNoteDialog(target: VisitTools, close: () -> Unit) {
    Dialog(onDismissRequest = close) {
        val keyboard = LocalSoftwareKeyboardController.current
        val requester = remember { FocusRequester() }
        val window = LocalWindowInfo.current
        val text = fields["note"].orEmpty()
        val entry = VisitText(text)
        var editor by remember(target) { mutableStateOf<TextFieldValue?>(null) }
        LaunchedEffect(target) {
            snapshotFlow { window.isWindowFocused }.first { it }
            withFrameNanos {}
            if (visitTarget == target) {
                requester.requestFocus()
                withFrameNanos {}
                keyboard?.show()
            }
        }
        Column(
            Modifier.fillMaxWidth()
                .imePadding()
                .background(White, rounded)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { Heading("Visit note", 22) }
                IconButton(close) { Icon(Icons.Default.Close, "Close note", tint = Ink) }
            }
            OutlinedTextField(
                noteEditorValue(text, editor),
                { next ->
                    if (visitTarget == target) {
                        editor = next
                        if (next.text != fields["note"].orEmpty()) set("note", next.text)
                    }
                },
                Modifier.fillMaxWidth().focusRequester(requester),
                label = { Copy("Observation") },
                placeholder = { Copy("What did you notice?") },
                minLines = 3,
                maxLines = 7,
                shape = rounded,
                isError = entry.problem.isNotEmpty(),
                textStyle =
                    TextStyle(color = Ink, fontFamily = Face, fontSize = 17.sp, lineHeight = 23.sp),
            )
            if (entry.problem.isNotEmpty()) Alert(entry.problem, true)
            Action("Save note", enabled = entry.enabled && !busy) {
                if (visitTarget == target) saveNote(target)
                close()
            }
            Copy(
                "Closing keeps this draft on your phone. Saved notes appear in the visit log.",
                size = 15,
            )
        }
    }
}

@Composable
fun FieldModel.VisitMenu(target: VisitTools) {
    var menu by remember(target) { mutableStateOf(false) }
    var writing by remember(target) { mutableStateOf(false) }
    IconButton({ go(Page.LOG, target.id, target.job) }, enabled = !busy) {
        Icon(Icons.AutoMirrored.Filled.List, "Visit log", tint = Ink)
    }
    IconButton({ writing = true }, enabled = !busy) {
        Icon(Icons.Default.Edit, "Note", tint = Blue)
    }
    Box {
        IconButton({ menu = true }, enabled = !busy) {
            Icon(Icons.Default.MoreVert, "More actions", tint = Ink)
        }
        DropdownMenu(menu, { menu = false }) {
            DropdownMenuItem(
                { Copy("Add note", Ink) },
                {
                    menu = false
                    writing = true
                },
            )
            DropdownMenuItem(
                { Copy("Ask a lead", Ink) },
                {
                    menu = false
                    go(Page.HELP, target.id)
                },
            )
            DropdownMenuItem(
                { Copy("Plan a follow-up", Ink) },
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
                    { Copy("Earlier repair draft", Ink) },
                    {
                        menu = false
                        if (visitTarget == target)
                            go(Page.REPAIR, source.id, source.context, source.version)
                    },
                )
            }
            DropdownMenuItem(
                { Copy("Refresh", Ink) },
                {
                    menu = false
                    perform { refresh() }
                },
            )
        }
    }
    if (writing) VisitNoteDialog(target) { writing = false }
}
