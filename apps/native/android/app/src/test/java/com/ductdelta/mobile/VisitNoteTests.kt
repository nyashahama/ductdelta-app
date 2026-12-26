package com.ductdelta.mobile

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
