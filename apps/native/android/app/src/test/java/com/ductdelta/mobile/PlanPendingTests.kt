package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class PlanPendingTests {
    private val job =
        obj(
            "id" to "work",
            "asset_id" to "unit",
            "version" to 2,
            "assigned_to" to "tech",
            "status" to "in_progress",
        )
    private val visit = obj("id" to "visit", "job_id" to "work", "status" to "active")
    private val plan =
        obj(
            "job_id" to "work",
            "owner_id" to "tech",
            "owner_active" to true,
            "overdue" to false,
            "owner_name" to "Alex",
            "result" to "awaiting_part",
            "summary" to "Part ordered",
            "next_action" to "Check delivery",
            "update_by" to "2099-01-01",
        )

    @Test
    fun draftChecksPendingChangesAgainstTheSavedVisit() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val route = Route(Page.PLAN, "work", "unit", 2)
        work.saveDraft(route.draft, obj("summary" to "Local edit"))
        work.store("/jobs/work", job.adding(obj("session" to visit)))
        service.request = { path, _ ->
            assertEquals(route.path, path)
            obj("job" to job, "pending" to plan)
        }
        for (row in
            listOf(
                change("work", "/jobs/work", obj("asset_id" to "other"), "PATCH", 2),
                change("visit", "/sessions/visit/close", obj()),
                change("visit", "/sessions/visit/abandon", obj()),
            )) {
            work.enqueue(listOf(row))
            val state = work.followUp("work", work.cached("/jobs/work"))
            assertEquals("Local edit", work.drafts.obj(route.draft).str("summary"))
            assertTrue(state.flag("blocked"))
            assertNull(customerUpdate(state, "work", "unit", "2030-01-01"))
            work.discard(row.str("resource_id"))
        }
        work.enqueue(
            listOf(
                event("visit", "note", obj("text" to "Note")),
                change("other", "/sessions/other/close", obj()),
            )
        )
        val state = work.followUp("work", work.cached("/jobs/work"))
        assertFalse(state.flag("blocked"))
        assertEquals("Part ordered", state.obj("pending").str("summary"))
        assertNotNull(customerUpdate(state, "work", "unit", "2030-01-01"))
    }

    @Test
    fun copyRechecksTheVisitAndAssignment() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        work.store(
            "/jobs/work",
            job.adding(obj("session" to visit.adding(obj("status" to "concluded")))),
        )
        work.enqueue(listOf(change("visit", "/sessions/visit/close", obj())))
        for (assignment in listOf("tech", "another")) {
            service.request = { _, _ ->
                obj("job" to job.adding(obj("assigned_to" to assignment)), "pending" to plan)
            }
            val state = work.followUp("work")
            assertTrue(state.flag("blocked"))
            assertNull(customerUpdate(state, "work", "unit", "2030-01-01"))
            work.discard("visit")
        }
    }
}
