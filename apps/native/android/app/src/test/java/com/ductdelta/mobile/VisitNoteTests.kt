package com.ductdelta.mobile

import androidx.compose.ui.text.TextRange
import org.junit.Assert.*
import org.junit.Test

class VisitNoteTests {
    private val route = Route(Page.VISIT, "visit", "job")
    private val visit = obj("id" to "visit", "job_id" to "job", "status" to "active")
    private val job =
        obj(
            "id" to "job",
            "assigned_to" to "tech",
            "status" to "in_progress",
            "asset_id" to "unit",
            "asset" to obj("id" to "unit"),
            "session" to visit,
        )

    @Test
    fun landscapeUsesOneRowWhenCloseAndSaveCannotStackAboveTheKeyboard() {
        // 568 x 320 dp, 200% text. Gestures put the navigation area
        // below the keyboard, while three buttons occupy the right edge.
        assertEquals(NoteLayout.ROW, noteLayout(true, 568f, 64f))
        assertEquals(NoteLayout.COLUMNS, noteLayout(true, 520f, 110f))
        assertEquals(NoteLayout.ROW, noteLayout(true, 480f, 103.5f))
        assertEquals(NoteLayout.COLUMNS, noteLayout(true, 480f, 104f))
        assertEquals(NoteLayout.STACK, noteLayout(false, 568f, 103f))
        assertEquals(NoteLayout.STACK, noteLayout(true, 320f, 260f))
        assertEquals(NoteLayout.STACK, noteLayout(true, 568f, 224f))
    }

    @Test
    fun failedWriteBlocksSaveButCloseCanReturnToTheVisit() {
        val target = VisitTools("visit", "job", "unit", 7)
        val editor = VisitNoteEditor(target)
        var writes = 0
        fun write(): Boolean {
            writes++
            return false
        }
        assertFalse(editor.finish(VisitNoteEditor.Exit.SAVE, target, ::write))
        assertTrue(editor.accepts(target))
        assertTrue(editor.finish(VisitNoteEditor.Exit.CLOSE, target, ::write))
        assertFalse(editor.accepts(target))
        assertFalse(editor.finish(VisitNoteEditor.Exit.CLOSE, target, ::write))
        val stale = VisitNoteEditor(target)
        assertFalse(stale.finish(VisitNoteEditor.Exit.CLOSE, target.copy(epoch = 8), ::write))
        assertFalse(stale.finish(VisitNoteEditor.Exit.SAVE, target, ::write))
        val next = VisitNoteEditor(target)
        assertTrue(next.finish(VisitNoteEditor.Exit.SAVE, target) { true })
        assertFalse(next.finish(VisitNoteEditor.Exit.CLOSE, target, ::write))
        assertEquals(2, writes)
    }

    @Test
    fun localRetryKeepsTheOtherVisitFieldsAndSendsNothing() {
        val api = ServiceStub()
        val prior = api.restore()
        val original = obj("note" to "Vent", "answer-2" to "Ice")
        prior.saveDraft(route.draft, original)
        var full = true
        val storage =
            object : Storage by api.storage {
                override fun save(key: String, data: Record) {
                    if (full && key.endsWith("\nwork")) throw ServiceError(0, "Storage full")
                    api.storage.save(key, data)
                }
            }
        val work = Workspace(api.origin, api, storage)
        work.restore()
        val latest = obj("note" to "Vent clear", "answer-2" to "Ice")
        assertThrows(ServiceError::class.java) { work.saveDraft(route.draft, latest) }
        assertEquals("Vent", work.drafts.obj(route.draft).str("note"))
        assertTrue(work.queue.isEmpty())
        full = false
        work.saveDraft(route.draft, latest)
        val restored = api.restore()
        assertEquals("Vent clear", restored.drafts.obj(route.draft).str("note"))
        assertEquals("Ice", restored.drafts.obj(route.draft).str("answer-2"))
        assertTrue(restored.queue.isEmpty())
    }

    @Test
    fun continueNoteAtEndAndKeepDeliberateSelections() {
        val target = VisitTools("visit", "job", "unit", 7)
        val raw = "Vent #7\n22 °C 💧  "
        val input = VisitNoteEditor(target, raw)
        val field = input.field
        assertEquals(raw, field.text.toString())
        assertEquals(TextRange(raw.length), field.selection)
        field.edit { selection = TextRange(4, 0) }
        assertFalse(input.updateDraft(target, raw) { fail() })
        assertEquals(TextRange(4, 0), field.selection)
        assertFalse(input.updateDraft(target, "Fan") { fail() })
        assertEquals("Fan", field.text.toString())
        assertEquals(TextRange(3), field.selection)
        assertFalse(input.updateDraft(target, "") { fail() })
        assertEquals(TextRange(0), field.selection)
    }

    @Test
    fun immediateCloseReadsTheLastEditOnlyForThisVisit() {
        val target = VisitTools("visit", "job", "unit", 7)
        var draft = "Vent"
        val input = VisitNoteEditor(target, draft)
        input.field.edit { append(" clear") }
        assertFalse(input.updateDraft(target.copy(epoch = 8), draft) { fail() })
        assertTrue(input.finish(VisitNoteEditor.Exit.CLOSE, target) {
            input.updateDraft(target, draft) { draft = it }
        })
        assertEquals("Vent clear", draft)
        input.field.edit { append(" late") }
        assertFalse(input.updateDraft(target, draft) { fail() })
        assertEquals("Vent clear", draft)
    }

    @Test
    fun publishingEachEditLeavesTheKeyboardInChargeOfTheSelection() {
        val target = VisitTools("visit", "job", "unit", 7)
        val input = VisitNoteEditor(target, "Supply panel")
        input.field.edit {
            replace(0, 6, "Return")
            selection = TextRange(3)
        }
        var draft = "Supply panel"
        assertTrue(input.updateDraft(target, draft) { draft = it })
        assertFalse(input.updateDraft(target, draft) { fail() })
        assertEquals("Return panel", draft)
        assertEquals(TextRange(3), input.field.selection)
    }

    @Test
    fun aLateKeyboardUpdateCannotRestoreASavedNoteOrReplaceNewWork() {
        val visit = VisitTools("visit", "job", "unit", 7)
        val editor = VisitNoteEditor(visit)
        var draft = ""
        fun update(text: String) {
            if (editor.accepts(visit)) draft = text
        }
        update("Vent checked")
        assertEquals("Vent checked", draft)
        assertFalse(editor.accepts(null))
        assertFalse(editor.accepts(visit.copy(epoch = 8)))
        editor.close()
        draft = ""
        update("Vent checked")
        assertEquals("", draft)
        val next = VisitNoteEditor(visit)
        assertTrue(next.accepts(visit))
        draft = "Belt replaced"
        editor.close()
        update("Vent checked!")
        assertEquals("Belt replaced", draft)
        assertTrue(next.accepts(visit))
    }

    @Test
    fun noToolsOnLogsOrAfterAnAssignmentChange() {
        val current = checkNotNull(visitTools(route, job, visit, "tech", emptyList(), 7))
        assertNull(visitTools(Route(Page.LOG, "visit", "job"), job, visit, "tech", emptyList(), 7))
        assertNull(
            visitTools(Route(Page.VISIT, "visit", "other"), job, visit, "tech", emptyList(), 7)
        )
        assertNull(visitTools(route, job, visit, "other", emptyList(), 7))
        assertNull(
            visitTools(
                route,
                job.adding(obj("asset" to obj("id" to "other"))),
                visit,
                "tech",
                emptyList(),
                7,
            )
        )
        assertNull(
            visitTools(route, job, visit.adding(obj("status" to "closed")), "tech", emptyList(), 7)
        )
        assertNull(
            visitTools(
                route,
                job,
                visit,
                "tech",
                listOf(change("visit", "/sessions/visit/abandon", obj())),
                7,
            )
        )
        val newLogin = checkNotNull(visitTools(route, job, visit, "tech", emptyList(), 8))
        assertNull(current.note("Vent checked", newLogin))
        val row = checkNotNull(current.note("  Vent checked ", current))
        assertEquals("visit", row.str("resource_id"))
        assertEquals("Vent checked", row.obj("body").obj("payload").str("text"))
    }

    @Test
    fun countCodePointsBeforeSendingNotesAndAnswers() {
        val target = checkNotNull(visitTools(route, job, visit, "tech", emptyList(), 7))
        val limit = "🧰".repeat(4000)
        assertNotNull(target.note(limit, target))
        assertTrue(VisitText(limit).enabled)
        for (text in listOf(" \n", "A\u0000B", limit + "a")) {
            assertFalse(VisitText(text).enabled)
            assertNull(target.note(text, target))
        }
        assertTrue(VisitText(limit + "a").problem.isNotEmpty())
    }
}
