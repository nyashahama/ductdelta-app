package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ConflictRecoveryTests {
    @Test
    fun moveOnlyTheDisplayedChangeAndJournalItsDraft() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val id = uuid7()
        val row =
            change(id, "/jobs", obj("id" to id, "reported_fault" to "Trip"))
                .adding(obj("status" to 422, "error" to "Check the form"))
        work.enqueue(listOf(row))
        work.saveDraft("other", obj("root_cause" to "Retain"))
        assertTrue(runCatching { work.recoverChange(row, work.epoch + 1) }.isFailure)
        val again = api.restore()
        assertEquals(row.id, again.queue.first().id)
        assertFalse(again.drafts.has(Route(Page.NEW).draft))
        assertEquals(Route(Page.NEW), again.recoverChange(row, again.epoch))
        val check = api.restore()
        assertEquals("Trip", check.savedNewWork["fault"])
        assertEquals("Retain", check.drafts.obj("other").str("root_cause"))
        assertTrue(check.queue.isEmpty())
        assertTrue(api.restore("other").savedNewWork.isEmpty())
        assertTrue(runCatching { check.recoverChange(row, check.epoch) }.isFailure)
    }

    @Test
    fun refusalCannotReplaceANewerDraftOrTrustAnOldOwner() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val id = uuid7()
        val row =
            change(id, "/jobs", obj("id" to id, "reported_fault" to "Old"))
                .adding(obj("status" to 422, "error" to "Check the form"))
        work.enqueue(listOf(row))
        work.saveDraft(Route(Page.NEW).draft, obj("fault" to "New"))
        assertTrue(runCatching { work.recoverChange(row, work.epoch) }.isFailure)
        assertEquals(row.id, work.queue.first().id)
        assertEquals("New", work.savedNewWork["fault"])
        val repair =
            change(
                    "job",
                    "/jobs/job/close",
                    obj(
                        "expected_asset_id" to "unit",
                        "expected_fix_count" to 0,
                        "fix_record" to
                            obj(
                                "id" to "record",
                                "accepted_brain_conclusion" to false,
                                "root_cause" to "Fuse",
                                "action" to "Replaced",
                                "notes" to "Verification: Tested",
                                "parts_used" to JSONArray(),
                                "refrigerant" to JSONArray(),
                                "fault_codes" to JSONArray(),
                            ),
                    ),
                )
                .adding(obj("status" to 422, "error" to "Review"))
        work.enqueue(listOf(repair))
        val job =
            obj(
                "id" to "job",
                "assigned_to" to "tech",
                "status" to "open",
                "version" to 3,
                "asset" to obj("id" to "unit"),
                "asset_id" to "unit",
            )
        work.store("/jobs/job", job)
        api.request = { path, _ ->
            assertEquals("/jobs/job", path)
            job.adding(obj("assigned_to" to "other"))
        }
        assertTrue(runCatching { work.recoverChange(repair, work.epoch) }.isFailure)
        assertEquals(2, work.queue.size)
        api.request = { _, _ -> job }
        val route = work.recoverChange(repair, work.epoch)
        assertEquals(Route(Page.REPAIR, "job", "unit", 3), route)
        assertEquals("Replaced", work.drafts.obj(route.draft).str("action"))
        assertFalse(work.drafts.obj(route.draft).has("restored"))
        assertEquals("Tested", work.drafts.obj(route.draft).str("_previousVerification"))
        assertEquals(1, work.queue.size)
    }
}
