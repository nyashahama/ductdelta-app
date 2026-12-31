package com.ductdelta.mobile

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd

internal enum class NoteLayout { STACK, COLUMNS, ROW }

// Available dp after system bars and keyboard. Two 48 dp targets,
// a 4 dp gap and 2 dp at each edge require 104 dp in a column.
internal fun noteLayout(typing: Boolean, width: Float, height: Float) =
    when {
        !typing || width < 480f || height >= 224f -> NoteLayout.STACK
        height < 104f -> NoteLayout.ROW
        else -> NoteLayout.COLUMNS
    }

class VisitText(value: String) {
    val text = value.trim()
    val problem =
        when {
            '\u0000' in text -> CommonStrings.unsupported
            text.codePointCount(0, text.length) > 4000 -> VisitStrings.noteLimit
            else -> ""
        }
    val enabled
        get() = text.isNotEmpty() && problem.isEmpty()
}

// The same visit can reopen immediately. An old keyboard callback must belong
// to this opening of the editor as well as the current assignment.
internal class VisitNoteEditor(private val target: VisitTools, initial: String = "") {
    val field = TextFieldState(initial)
    private var previous = initial
    private var open = true

    fun accepts(current: VisitTools?) = open && target == current

    // Leave selection and composition alone for edits from this keyboard.
    // A replacement from the visit starts at the end of its own text.
    fun updateDraft(current: VisitTools?, draft: String, put: (String) -> Unit): Boolean {
        if (!accepts(current)) return false
        val text = field.text.toString()
        if (draft != previous) {
            previous = draft
            if (draft != text) field.setTextAndPlaceCursorAtEnd(draft)
            return false
        }
        if (text == draft) return false
        put(text)
        previous = text
        return true
    }

    enum class Exit { CLOSE, SAVE }

    // Close keeps a failed draft on the visit, where the technician can retry.
    // Save must leave the editor open until the latest text is safe.
    fun finish(exit: Exit, current: VisitTools?, writeDraft: () -> Boolean): Boolean {
        if (!accepts(current)) {
            close()
            return false
        }
        if (!writeDraft() && exit == Exit.SAVE) return false
        close()
        return true
    }

    fun close() {
        open = false
    }
}

// A note belongs to a visit, even if its current question changes.
data class VisitTools(val id: String, val job: String, val unit: String, val epoch: Long) {
    fun note(value: String, current: VisitTools?): Record? {
        val entry = VisitText(value)
        if (current != this || !entry.enabled) return null
        return event(id, "note", obj("text" to entry.text))
    }
}

fun visitTools(
    route: Route,
    job: Record,
    session: Record,
    user: String,
    changes: List<Record>,
    epoch: Long,
): VisitTools? {
    if (
        route.page != Page.VISIT ||
            route.context.isEmpty() ||
            route.context != job.id ||
            route.id != session.id ||
            job.obj("asset").id != job.str("asset_id") ||
            !visitWritable(job, session, user, changes)
    )
        return null
    return VisitTools(route.id, job.id, job.str("asset_id"), epoch)
}

// Called on every edit. Visit permissions depend on the assignment and
// pending changes, never on a replay of the visit's event history.
val FieldModel.visitTarget: VisitTools?
    get() {
        if (
            route.page != Page.VISIT ||
                !workspace.signedIn ||
                locked ||
                workspace.updateRequired ||
                editingResult != null ||
                photo.pending
        )
            return null
        return visitTools(
            route,
            currentWork,
            record,
            user.id,
            workspace.queue,
            workspace.epoch,
        )
    }

fun FieldModel.saveNote(target: VisitTools, input: String = "note") {
    perform {
        val row =
            target.note(field(input), visitTarget) ?: throw ServiceError(0, VisitStrings.checkNote)
        workspace.visitForEntry(target, route, currentWork)
        save(listOf(row.put("input", input)), route)
    }
}

fun FieldModel.visitDestination(page: Page, target: VisitTools) {
    if (visitTarget != target || page !in listOf(Page.REPAIR, Page.PLAN)) return
    perform {
        val job = workspace.get("/jobs/" + target.job)
        if (
            target !=
                visitTools(
                    route,
                    job,
                    record,
                    user.id,
                    workspace.queue,
                    workspace.epoch,
                )
        )
            throw ServiceError(0, VisitStrings.jobChanged)
        open(Route(page, job.id, target.unit, job.int("version")))
    }
}

// A form can outlive the assignment shown when it opened.
fun Workspace.visitForEntry(target: VisitTools, route: Route, original: Record): RepairStart {
    val current = currentDecision(route, original)
    if (target != visitTools(route, current.job, current.visit, profile.obj("user").id, queue, epoch))
        throw ServiceError(0, VisitStrings.changed)
    return current
}
