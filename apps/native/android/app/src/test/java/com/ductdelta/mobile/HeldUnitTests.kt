package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class HeldUnitTests {
    private val order =
        obj("id" to "job", "status" to "open", "assigned_to" to "tech", "version" to 2)

    private fun rows(held: Boolean = true): List<Record> {
        val body =
            obj(
                "id" to "unit",
                "site_id" to "site",
                "manufacturer_text" to "Green",
                "model_text" to "Q2",
                "serial" to "440",
                "nameplate_photo_key" to "old",
            )
        val refused = change("job", "/assets", body).put("status", 404).put("blob", "photo")
        val plate = requireNotNull(refusedCapture(refused, obj("code" to "upload_not_found")))
        val link =
            change("job", "/jobs/job", obj("asset_id" to "unit"), "PATCH", 2)
                .put("unit_preview", body)
                .put("error", "Waiting")
                .put("status", 424)
        val report =
            change(
                    "job",
                    "/jobs/job/close",
                    obj(
                        "expected_asset_id" to "unit",
                        "expected_fix_count" to 0,
                        "fix_record" to obj("id" to "fix", "root_cause" to "Leak"),
                    ),
                )
                .put("error", "Waiting")
                .put("status", 424)
        return if (held) listOf(plate, link, report) else listOf(plate, link)
    }

    @Test
    fun removalProtectsAWaitingRepair() {
        val service = ServiceStub()
        val work = service.restore()
        work.store("/jobs/job", order)
        val items = rows()
        work.enqueue(items)
        val shown = requireNotNull(work.queueReview("job"))
        assertEquals(items[0].id, shown.retryID)
        assertThrows(ServiceError::class.java) { work.discard(shown) }
        assertEquals(items.map { it.id }, work.queue.map { it.id })
        assertEquals(items[2].id, shown.heldReport)
        assertEquals(items[0].id, work.syncSelection(items[1].id))
        assertEquals(items[2].id, work.syncSelection(items[2].id))
        work.discardHeldReport(shown)
        assertThrows(ServiceError::class.java) { work.discard(shown) }
        assertEquals(items.take(2).map { it.id }, work.queue.map { it.id })
        work.discard(requireNotNull(work.queueReview("job")))
        assertTrue(work.queue.isEmpty())
    }

    @Test
    fun omitOnlyAnAbsentPlateAndPreserveTheOriginalRequests() {
        val service = ServiceStub()
        val work = service.restore()
        work.store("/jobs/job", order)
        val items = rows()
        val id = items[0].id
        work.enqueue(items)
        val shown = requireNotNull(work.queueReview("job"))
        assertThrows(ServiceError::class.java) { work.retry(id, shown) }
        assertThrows(ServiceError::class.java) { work.retry(id, withoutPhoto = true) }
        val path = profileScope(work.origin, work.profile) + "\nfiles\n" + id
        service.storage.write(path, byteArrayOf(1, 2))
        assertThrows(ServiceError::class.java) { work.retry(id, shown, withoutPhoto = true) }
        service.storage.write(path, null)
        service.request = { path, _ ->
            assertEquals("/jobs/job", path)
            order
        }
        runBlocking { work.retryCapture(shown, withoutPhoto = true) }
        val restored = service.restore()
        val ready = sendable(restored.queue)
        assertEquals(items.map { it.id }, ready.map { it.id })
        assertEquals(3, ready.size)
        assertFalse(ready[0].has("blob"))
        assertFalse(ready[0].has("capture_issue"))
        assertFalse(ready[1].obj("unit_preview").has("nameplate_photo_key"))
        assertEquals("\"2\"", ready[1].str("if_match"))
        assertEquals("Leak", ready[2].obj("body").obj("fix_record").str("root_cause"))
        assertTrue(ready.none { it.has("error") })
    }

    @Test
    fun linkAndCurrentJobVersionMustStillMatch() {
        val work = ServiceStub().restore()
        work.store("/jobs/job", order)
        val items = rows(false)
        work.enqueue(items)
        val shown = requireNotNull(work.queueReview("job"))
        work.store("/jobs/job", order.adding(obj("version" to 3)))
        assertThrows(ServiceError::class.java) {
            work.retry(items[0].id, shown, withoutPhoto = true)
        }
        assertEquals("", work.queueReview("job")?.retryID)
        work.discard("job")
        items[1].put("if_match", "\"3\"").put("body", obj("asset_id" to "other"))
        work.enqueue(items)
        assertEquals("", work.queueReview("job")?.retryID)
    }
}
