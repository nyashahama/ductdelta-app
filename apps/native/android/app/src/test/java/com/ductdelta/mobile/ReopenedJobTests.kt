package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ReopenedJobTests {
    private val report =
        obj(
            "id" to "fix",
            "job_id" to "job",
            "asset_id" to "unit",
            "session_id" to "old",
            "version" to 1,
            "confirmed_by" to "tech",
            "root_cause" to "Worn contact",
            "action" to "Replaced contact",
            "confirmed_at" to "2026-06-01T12:00:00Z",
        )

    @Test
    fun replayedCloseKeepsReopenedJobAndNewVisit() = runBlocking {
        for (includeList in listOf(true, false)) {
            val api = ServiceStub()
            val work = api.restore()
            val active = obj("id" to "new", "job_id" to "job", "status" to "active")
            val job =
                obj(
                    "id" to "job",
                    "asset_id" to "unit",
                    "assigned_to" to "tech",
                    "version" to 4,
                    "status" to "in_progress",
                    "session" to active,
                    "fix_record_id" to "fix",
                )
            if (includeList) job.put("fix_record_ids", JSONArray(listOf("fix", "earlier")))
            work.store("/jobs/job", job)
            work.store(
                "/fix-records/fix",
                report.adding(obj("version" to 2, "action" to "Updated")),
            )
            val close =
                change("old", "/sessions/old/close", obj("fix_record" to obj("id" to "fix")))
            work.enqueue(listOf(close))
            api.request = { _, _ ->
                obj(
                    "results" to
                        JSONArray().put(obj("id" to close.id, "status" to 201, "body" to report))
                )
            }
            work.sync()
            val restored = api.restore()
            assertTrue(restored.queue.isEmpty())
            val saved = restored.cached("/jobs/job")
            assertEquals("in_progress", saved.str("status"))
            assertEquals("new", saved.obj("session").id)
            assertEquals("active", saved.obj("session").str("status"))
            assertEquals(job.strings("fix_record_ids"), saved.strings("fix_record_ids"))
            assertTrue(restored.cached(historyPath).rows("items").isEmpty())
            assertEquals("Updated", restored.cached("/fix-records/fix").str("action"))
        }
    }

    @Test
    fun mismatchedVisitDoesNotPublishReportBeforeRetry() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/sessions/old", obj("id" to "old", "job_id" to "job", "status" to "active"))
        val close = change("old", "/sessions/old/close", obj("fix_record" to obj("id" to "fix")))
        work.enqueue(listOf(close))
        var reply = report.adding(obj("job_id" to "different"))
        api.request = { _, _ ->
            obj(
                "results" to
                    JSONArray().put(obj("id" to close.id, "status" to 201, "body" to reply))
            )
        }
        work.sync()
        assertEquals(close.id, work.queue.single().id)
        assertEquals(0, work.cached("/fix-records/fix").length())
        assertEquals("active", work.cached("/sessions/old").str("status"))
        reply = report
        work.sync()
        assertTrue(work.queue.isEmpty())
        assertEquals("job", work.cached("/fix-records/fix").str("job_id"))
        assertEquals("closed", work.cached("/sessions/old").str("status"))
    }

    @Test
    fun manualCloseCannotAcknowledgeGuidedRepair() {
        val close =
            change(
                "job",
                "/jobs/job/close",
                obj("expected_asset_id" to "unit", "fix_record" to obj("id" to "fix")),
            )
        assertFalse(validReceipt(close, report))
        assertTrue(validReceipt(close, report.adding(obj("session_id" to JSONObject.NULL))))
    }
}
