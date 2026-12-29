package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class OfflineCancelTests {
    private val id = uuid7()
    private val site = Route(Page.IDENTIFY, id, "", 1).draft

    @Test
    fun cancellationFollowsCreationThroughRestartAndPartialReply() = runBlocking {
        val api = ServiceStub()
        val original = api.restore()
        original.queueNewJob(mapOf("site" to "Depot", "fault" to "Rattle"), id)
        val work = api.restore()
        val job = jobView(obj("id" to id), work.queue)
        assertTrue(work.canCancelNewJob(job))
        assertFalse(api.restore("other").canCancelNewJob(job))
        assertThrows(ServiceError::class.java) { work.queueNewJobCancellation(job, work.epoch + 1) }
        work.queueNewJobCancellation(job, work.epoch)
        assertThrows(ServiceError::class.java) { work.queueNewJobCancellation(job, work.epoch) }

        val reopened = api.restore()
        val pending = listJobs(emptyList(), reopened.queue, Page.DAY, "", false).single()
        assertTrue(pending.flag("cancelling"))
        assertFalse(pending.flag("can_identify"))
        assertFalse(reopened.canCancelNewJob(pending))
        assertTrue(listJobs(emptyList(), reopened.queue, Page.HISTORY, "", false).isEmpty())
        val create = original.queue.single()
        val cancel = reopened.queue.last()
        assertNotEquals(create.id, cancel.id)
        val open = obj("id" to id, "assigned_to" to "tech", "version" to 1, "status" to "open")
        api.request = { path, body ->
            assertEquals("/sync", path)
            val sent = body!!.rows("mutations")
            assertEquals(listOf(create.id, cancel.id), sent.map { it.id })
            assertEquals(listOf("/v1/jobs", "/v1/jobs/$id/cancel"), sent.map { it.str("path") })
            val row = sent.last()
            assertEquals("POST", row.str("method"))
            assertEquals(id, row.str("resource_id"))
            assertEquals(cancel.id, row.str("idempotency_key"))
            assertEquals("\"1\"", row.str("if_match"))
            assertEquals(0, row.getJSONObject("body").length())
            obj(
                "results" to
                    JSONArray().put(obj("id" to create.id, "status" to 201, "body" to open))
            )
        }
        reopened.sync()
        val retry = api.restore()
        assertEquals(listOf(cancel.id), retry.queue.map { it.id })
        assertTrue(jobView(open, retry.queue).flag("cancelling"))
        assertEquals("Depot", retry.drafts.obj(site).str("site"))
        api.request = { _, body ->
            assertEquals(cancel.id, body?.rows("mutations")?.single()?.str("idempotency_key"))
            val closed =
                open.adding(
                    obj(
                        "status" to "cancelled",
                        "version" to 2,
                        "closed_at" to "2026-04-01T10:00:00Z",
                    )
                )
            obj(
                "results" to
                    JSONArray().put(obj("id" to cancel.id, "status" to 200, "body" to closed))
            )
        }
        retry.sync()
        val confirmed = api.restore()
        assertTrue(confirmed.queue.isEmpty())
        assertFalse(confirmed.drafts.has(site))
        val history = confirmed.cached(historyPath).rows("items")
        assertEquals(listOf(id), history.map { it.id })
        assertEquals("cancelled", history.single().str("status"))
    }

    @Test
    fun creationRefusalStopsCancellationQueuedDuringSync() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.queueNewJob(emptyMap(), id)
        val job = jobView(obj("id" to id), work.queue)
        val create = work.queue.single()
        api.request = { _, body ->
            assertEquals(create.id, body?.rows("mutations")?.single()?.id)
            work.queueNewJobCancellation(job, work.epoch)
            obj("results" to JSONArray().put(obj("id" to create.id, "status" to 409)))
        }
        work.sync()
        val reopened = api.restore()
        assertEquals(2, reopened.queue.size)
        assertTrue(sendable(reopened.queue).isEmpty())
        assertFalse(reopened.canCancelNewJob(job))
        assertFalse(jobView(obj("id" to id), reopened.queue).flag("cancelling"))
    }

    @Test
    fun confirmationRechecksDraftsChangesAndCreationIdentity() {
        val work = ServiceStub().restore()
        work.queueNewJob(emptyMap(), id)
        val job = jobView(obj("id" to id), work.queue)
        work.saveDraft(Route(Page.IDENTIFY, uuid7(), "", 1).draft, obj("serial" to "A"))
        assertTrue(work.canCancelNewJob(job))
        for (key in
            listOf(
                site,
                Route(Page.REPAIR, id, "asset", 1).draft,
                Route(Page.VISIT, "session", id).draft,
            )) {
            work.saveDraft(key, obj("serial" to "A"))
            assertFalse(work.canCancelNewJob(job))
            assertThrows(ServiceError::class.java) { work.queueNewJobCancellation(job, work.epoch) }
            work.saveDraft(key, null)
        }
        work.enqueue(listOf(change(id, "/jobs/$id", obj("asset_id" to "a"), "PATCH", 1)))
        assertFalse(work.canCancelNewJob(job))
        work.discard(id)
        work.queueNewJob(emptyMap(), id)
        assertFalse(work.canCancelNewJob(job))
        val current = jobView(obj("id" to id), work.queue)
        work.store(
            "/jobs/$id",
            obj("id" to id, "status" to "open", "assigned_to" to "other", "version" to 1),
        )
        assertFalse(work.canCancelNewJob(current))
    }

    @Test
    fun refusalOrWorkUnderAnotherResourceBlocksCancellation() {
        val create = change(id, "/jobs", obj("id" to id))
        for (rows in
            listOf(
                listOf(create.adding(obj("error" to "Refused", "status" to 409))),
                listOf(create.adding(obj("method" to "PATCH"))),
                listOf(create.adding(obj("body" to obj("id" to id, "assigned_to" to "other")))),
                listOf(create, change("visit", "/sessions", obj("job_id" to id))),
                listOf(
                    create,
                    change(id, "/jobs/$id/cancel", obj(), version = 1)
                        .adding(obj("error" to "Changed", "status" to 412)),
                ),
            )) {
            val work = ServiceStub().restore()
            work.enqueue(rows)
            val job = jobView(obj("id" to id), work.queue)
            assertFalse(work.canCancelNewJob(job))
            assertFalse(job.flag("cancelling"))
            assertThrows(ServiceError::class.java) { work.queueNewJobCancellation(job, work.epoch) }
        }
    }
}
