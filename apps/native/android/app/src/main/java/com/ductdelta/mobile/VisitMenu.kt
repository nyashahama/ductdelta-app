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
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreInterceptKeyBeforeSoftKeyboard
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalFocusManager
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
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FieldModel.VisitNoteDialog(target: VisitTools, close: () -> Unit) {
    val input = remember(target) { VisitNoteEditor(target) }
    val dismiss = {
        if (input.finish(VisitNoteEditor.Exit.CLOSE, visitTarget) { flush() }) close()
    }
    DisposableEffect(input) { onDispose { input.close() } }
    val host = androidx.compose.ui.platform.LocalView.current
    val hostShowsIme = WindowInsets.isImeVisible
    FieldDialog(onDismissRequest = dismiss) {
        val keyboard = LocalSoftwareKeyboardController.current
        val focus = LocalFocusManager.current
        val imeVisible = WindowInsets.isImeVisible
        val view = androidx.compose.ui.platform.LocalView.current
        val im = view.context.getSystemService(android.view.inputmethod.InputMethodManager::class.java)
        fun seesIme(v: android.view.View): Boolean? = if (android.os.Build.VERSION.SDK_INT >= 30)
            v.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) else null
        fun endTyping(kind: String) {
            val dh=seesIme(view)
            val ah=seesIme(host)
            val active=im.isActive(view)
            android.util.Log.i("DuctIme", "End $kind dialog=$imeVisible host=$hostShowsIme platform=$dh owner=$ah active=$active")
            if (android.os.Build.VERSION.SDK_INT == 30 && dh == true) {
                val owner = if (kind=="Close") host else view
                owner.postOnAnimation {
                    android.util.Log.i("DuctIme", "Signal $kind focused=${owner.hasWindowFocus()} current=${seesIme(owner)}")
                    owner.windowInsetsController?.hide(android.view.WindowInsets.Type.ime())
                }
            }
        }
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
            Modifier.fillMaxWidth()
                .imePadding()
                .background(White, rounded)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { Heading(VisitStrings.note, 22) }
                IconButton({endTyping("Close");dismiss()}) {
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
                Modifier.fillMaxWidth().focusRequester(requester)
                    .onPreInterceptKeyBeforeSoftKeyboard { event ->
                        if (event.key != Key.Back || seesIme(view) != true) return@onPreInterceptKeyBeforeSoftKeyboard false
                        if (event.type == KeyEventType.KeyUp && !event.nativeKeyEvent.isCanceled) endTyping("Back")
                        true
                    },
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
