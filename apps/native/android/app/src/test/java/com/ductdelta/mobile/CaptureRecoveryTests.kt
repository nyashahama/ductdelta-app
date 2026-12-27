package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class CaptureRecoveryTests {
    @Test
    fun onlyOneDefinitiveMatchingUploadReceiptReleasesItsKey() {
        val row = event("visit", "photo", obj("key" to "remote")).put("blob", "photo")
        val gone =
            obj("id" to row.id, "status" to 404, "problem" to obj("code" to "upload_not_found"))
        val wrong =
            listOf(
                gone.adding(obj("id" to "other")),
                gone.adding(obj("status" to 503)),
                gone.adding(obj("problem" to obj("code" to "not_found"))),
                gone.adding(obj("problem" to obj("code" to "upload_not_found", "status" to 409))),
            )
        for (replies in listOf(emptyList(), listOf(gone, gone)) + wrong.map { listOf(it) }) {
            assertEquals("remote", captureKey(reconcile(listOf(row), replies).single()))
        }
        for (bad in
            listOf(
                row.adding(obj("blob" to "audio")),
                row.adding(obj("method" to "PATCH")),
                row.adding(obj("resource_id" to "other")),
                row.adding(obj("body" to row.obj("body").adding(obj("id" to "")))),
                row.adding(obj("body" to row.obj("body").adding(obj("kind" to "reading")))),
            )) {
            assertEquals("remote", captureKey(reconcile(listOf(bad), listOf(gone)).single()))
        }
        val held = reconcile(listOf(row), listOf(gone)).single()
        assertTrue(captureKey(held).isEmpty())
        assertEquals(404, held.int("status"))
        assertTrue(held.str("error").isNotEmpty())
        assertTrue(sendable(listOf(held, event("visit", "note", obj()))).isEmpty())
    }

    @Test
    fun onlyOriginalAssignedOpenVisitCanRetryItsRefusedPhoto() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val visit = obj("id" to "visit", "job_id" to "job", "status" to "active")
        val job =
            obj(
                "id" to "job",
                "status" to "in_progress",
                "assigned_to" to "tech",
                "version" to 3,
                "asset_id" to "unit",
                "asset" to obj("id" to "unit"),
                "session" to visit,
            )
        val row = event("visit", "photo", obj("key" to "remote"))
        work.enqueueWithCapture(listOf(row), row.id, byteArrayOf(2), "photo")
        service.request = { _, _ ->
            obj(
                "results" to
                    JSONArray()
                        .put(
                            obj(
                                "id" to row.id,
                                "status" to 409,
                                "problem" to obj("code" to "invalid_transition"),
                            )
                        )
            )
        }
        work.sync()
        assertEquals("remote", captureKey(work.queue.single()))
        assertEquals("", work.queueReview("visit")?.retryID)
        work.store("/jobs/job", job)
        work.store("/sessions/visit", visit)
        val review = requireNotNull(work.queueReview("visit"))
        assertEquals(row.id, review.retryID)
        work.store("/jobs/job", job.adding(obj("assigned_to" to "other", "version" to 4)))
        assertThrows(ServiceError::class.java) { work.retry(row.id, review) }
        assertEquals(409, work.queue.single().int("status"))
        work.store("/jobs/job", job.adding(obj("version" to 5)))
        work.retry(row.id)
        assertEquals(listOf(row.id), sendable(work.queue).map { it.id })
        assertEquals("remote", captureKey(work.queue.single()))
    }
}
