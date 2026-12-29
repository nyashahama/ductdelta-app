package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class JobActionsTests {
    private val id = uuid7()
    private val job =
        obj(
            "id" to id,
            "assigned_to" to "tech",
            "status" to "open",
            "version" to 3,
            "external_ref" to "WO-14",
            "reported_fault" to "No heat",
            "opened_at" to "2026-12-11T06:04:37.218Z",
        )

    @Test
    fun cancellationUsesReviewedJobAndSurvivesRestart() {
        val api = ServiceStub()
        val work = api.restore()
        val unit = uuid7()
        val order =
            job.adding(
                obj("asset_id" to unit, "asset" to obj("id" to unit, "site_name" to "Depot"))
            )
        work.store("/jobs/$id", order)
        val actions = work.jobActions(order)
        assertTrue(actions.canCancel)
        assertFalse(actions.local)
        assertTrue("WO-14" in actions.context)
        assertTrue("Depot" in actions.context)
        assertTrue("Opened 11 Dec 2026, 06:04:37" in actions.context)
        work.queueJobCancellation(actions, order)
        assertThrows(ServiceError::class.java) { work.queueJobCancellation(actions, order) }
        val again = api.restore()
        val cancel = again.queue.single()
        assertEquals("\"3\"", cancel.str("if_match"))
        assertEquals("/v1/jobs/$id/cancel", cancel.str("path"))
        val visible = jobView(order, again.queue)
        assertFalse(again.jobActions(visible).canCancel)
        assertEquals("Cancelling", again.jobActions(visible).status)
        assertEquals("Cancelling · Waiting to send", jobStatus(visible, true))
    }

    @Test
    fun confirmationRechecksAccountVersionAssignmentAndHistory() {
        val work = ServiceStub().restore()
        work.store("/jobs/$id", job)
        val actions = work.jobActions(job)
        assertTrue("No heat" in actions.context)
        assertTrue(actions.canCancel)
        for (extra in
            listOf(
                obj("status" to "in_progress"),
                obj("assigned_to" to "other"),
                obj("tenant_id" to "another"),
                obj("session" to obj("job_id" to id, "status" to "abandoned")),
                obj("ended_diagnoses" to JSONArray().put(obj("id" to "v", "job_id" to id))),
                obj("fix_record_ids" to JSONArray().put("r")),
                obj("fix_record_id" to "r"),
                obj("pending" to true),
                obj("refused" to true),
                obj("session" to "unreadable"),
                obj("fix_record_ids" to JSONArray().put(42)),
                obj("ended_diagnoses" to JSONArray().put("v")),
            )) {
            assertFalse(work.jobActions(job.adding(extra)).canCancel)
        }
        work.store("/jobs/$id", job.adding(obj("version" to 4)))
        assertThrows(ServiceError::class.java) { work.queueJobCancellation(actions, job) }
        assertThrows(ServiceError::class.java) {
            work.queueJobCancellation(actions, job.adding(obj("version" to 4)))
        }
        val other = ServiceStub().restore("other")
        val reassigned = job.adding(obj("assigned_to" to "other"))
        other.store("/jobs/$id", reassigned)
        assertTrue(other.jobActions(reassigned).canCancel)
        assertThrows(ServiceError::class.java) { other.queueJobCancellation(actions, reassigned) }
        val fresh = other.jobActions(reassigned)
        other.restore()
        assertThrows(ServiceError::class.java) { other.queueJobCancellation(fresh, reassigned) }
        assertTrue(other.queue.isEmpty())
        assertTrue(work.queue.isEmpty())
    }

    @Test
    fun onlyMatchingRefusedCancellationLeavesConfirmedWorkAvailable() {
        val work = ServiceStub().restore()
        work.store("/jobs/$id", job)
        val before = work.jobActions(job)
        val refusal =
            change(id, "/jobs/$id/cancel", obj(), version = 3)
                .adding(obj("error" to "Conflict", "status" to 412))
        val other = uuid7()
        work.enqueue(
            listOf(
                change(other, "/jobs/$other/cancel", obj())
                    .adding(obj("error" to "Conflict", "status" to 409)),
                refusal,
            )
        )
        val visible = jobView(job, work.queue)
        val actions = work.jobActions(visible)
        assertEquals(refusal.id, actions.refusalID)
        assertTrue("changed" in actions.reviewLabel)
        assertFalse(visible.flag("pending"))
        assertFalse(actions.canCancel)
        assertThrows(ServiceError::class.java) { work.queueJobCancellation(before, job) }
        val visit = obj("id" to "v", "job_id" to id, "status" to "active")
        val active =
            job.adding(obj("asset_id" to "a", "status" to "in_progress", "session" to visit))
        assertTrue(visitWritable(active, visit, "tech", work.queue))
        val patch = change(id, "/jobs/$id", obj(), "PATCH").adding(obj("error" to "Conflict"))
        assertTrue(jobView(job, listOf(refusal, patch)).flag("pending"))
        assertFalse(visitWritable(active, visit, "tech", listOf(refusal, patch)))
        assertTrue(jobView(job, listOf(refusal.adding(obj("status" to 403)))).flag("pending"))
        assertTrue(
            jobView(obj("id" to id), listOf(change(id, "/jobs", obj("id" to id)), refusal))
                .flag("pending")
        )
        work.discard(id)
        assertTrue(work.jobActions(job).canCancel)
    }

    @Test
    fun newJobUsesOriginalCreationAndSite() {
        val work = ServiceStub().restore()
        work.queueNewJob(mapOf("site" to "Warehouse"), id)
        val order = jobView(obj("id" to id), work.queue)
        val actions = work.jobActions(order)
        assertTrue(actions.local && actions.canCancel)
        assertTrue("Warehouse" in actions.context)
        assertTrue("Opened " in actions.context)
        work.saveDraft(Route(Page.REPAIR, id, "asset", 1).draft, obj("cause" to "Loose"))
        assertThrows(ServiceError::class.java) { work.queueJobCancellation(actions, order) }
        work.saveDraft(Route(Page.REPAIR, id, "asset", 1).draft, null)
        work.queueJobCancellation(actions, order)
        assertEquals(2, work.queue.size)
        assertEquals("\"1\"", work.queue.last().str("if_match"))
    }

    @Test
    fun storageFailureKeepsJobOpenForRetry() {
        val api = ServiceStub()
        api.restore().store("/jobs/$id", job)
        val storage =
            object : Storage {
                var full = true

                override fun read(key: String) = api.storage.read(key)

                override fun clear(scope: String) = api.storage.clear(scope)

                override fun write(key: String, bytes: ByteArray?) {
                    if (full && key.endsWith("\nwork")) throw java.io.IOException("Storage full")
                    api.storage.write(key, bytes)
                }
            }
        val work = Workspace(api.origin, api, storage)
        work.restore()
        val review = work.jobActions(job)
        assertThrows(java.io.IOException::class.java) { work.queueJobCancellation(review, job) }
        assertTrue(work.queue.isEmpty())
        assertEquals("open", work.cached("/jobs/$id").str("status"))
        storage.full = false
        work.queueJobCancellation(review, job)
        assertEquals(1, work.queue.size)
    }
}
