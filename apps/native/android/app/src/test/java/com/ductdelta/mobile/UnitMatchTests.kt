package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class UnitMatchTests {
    private val route = Route(Page.IDENTIFY, uuid7(), "", 1)
    private val job =
        obj("id" to route.id, "version" to 1, "status" to "open", "assigned_to" to "tech")
    private val fields =
        mapOf(
            "manufacturer" to "  North Air  ",
            "model" to "RT-2",
            "serial" to " aB+1 ",
            "mode" to "new",
        )
    private val unit =
        obj(
            "id" to uuid7(),
            "version" to 3,
            "site_id" to uuid7(),
            "site_name" to "Hall",
            "site_version" to 2,
            "site_address" to "123 Main",
            "manufacturer_text" to "NORTH AIR",
            "model_text" to "RT-1",
            "serial" to "aB+1",
            "refrigerant" to "R-410A",
            "voltage" to "208 V",
            "nameplate_photo_key" to "private",
        )

    @Test
    fun reviewBeforeOneVersionedSelectionWithoutCreatingAUnitOrSite() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store(route.path, job)
        work.saveDraft(route.draft, Record(fields))
        api.request = { path, _ ->
            assertEquals("/assets?manufacturer=North%20Air&serial=aB%2B1&limit=1", path)
            obj("items" to JSONArray().put(unit))
        }
        val review = requireNotNull(work.unitMatch(route, fields))
        val asset = review.rows("items").single()
        assertTrue(review.flag("unit_match"))
        assertTrue(review.flag("model_changed"))
        assertFalse(review.flag("saved"))
        assertEquals("123 Main", asset.str("site_address"))
        assertEquals("208 V", asset.str("voltage"))
        assertEquals("R-410A", asset.str("refrigerant"))
        assertFalse(asset.has("nameplate_photo_key"))
        assertTrue(work.queue.isEmpty())
        assertEquals(" aB+1 ", work.drafts.obj(route.draft).str("serial"))
        val link = work.unitMatchSelection(route, fields, review, asset)
        assertEquals("/v1" + route.path, link.str("path"))
        assertEquals("PATCH", link.str("method"))
        assertEquals("\"1\"", link.str("if_match"))
        assertEquals(1, link.obj("body").length())
        assertEquals(unit.id, link.obj("body").str("asset_id"))
        assertEquals(unit.id, link.obj("unit_preview").id)
        work.enqueue(listOf(link), route.draft)
        assertThrows(ServiceError::class.java) {
            work.unitMatchSelection(route, fields, review, asset)
        }
        assertEquals(1, work.queue.size)
    }

    @Test
    fun exactIdentityAndAccountBeforeCachingAndNoLookupForMissingSerial() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store(route.path, job)
        for (mismatch in
            listOf(
                obj("manufacturer_text" to "North Air Plus"),
                obj("serial" to "AB+1"),
                obj("serial" to "aB+1 "),
                obj("tenant_id" to "elsewhere"),
                obj("site_version" to 0),
                obj("version" to 0),
            )) {
            api.request = { _, _ -> obj("items" to JSONArray().put(unit.adding(mismatch))) }
            assertNull(work.unitMatch(route, fields))
            assertEquals(0, work.cached("/assets/" + unit.id).length())
        }
        api.request = { _, _ -> error("Missing serial") }
        assertNull(work.unitMatch(route, mapOf("manufacturer" to "North Air", "serial" to "  ")))
    }

    @Test
    fun offlineDirectoryAcrossPagesAndRefusedSites() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.queueNewJob(emptyMap(), route.id)
        val others = List(55) { unit.adding(obj("id" to uuid7(), "manufacturer_text" to "A$it")) }
        work.store("/assets", obj("items" to JSONArray(others + unit)))
        val review = requireNotNull(work.unitMatch(route, fields))
        val asset = review.rows("items").single()
        assertTrue(review.flag("saved"))
        assertEquals(
            unit.id,
            work.unitMatchSelection(route, fields, review, asset).obj("body").str("asset_id"),
        )
        api.request = { _, _ -> throw ServiceError(403, "Denied") }
        runCatching { work.get("/sites/" + unit.str("site_id")) }
        assertThrows(ServiceError::class.java) {
            work.unitMatchSelection(route, fields, review, asset)
        }
        api.request = { _, _ -> throw IOException() }
        assertNull(work.unitMatch(route, fields))
        assertEquals(1, work.queue.size)
    }

    @Test
    fun lateResponseAndStaleConfirmationCannotWrite() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store(route.path, job)
        var current = true
        api.request = { _, _ ->
            current = false
            obj("items" to JSONArray().put(unit))
        }
        assertTrue(
            runCatching { work.unitMatch(route, fields) { current } }.exceptionOrNull()
                is CancellationException
        )
        assertEquals(0, work.cached("/assets/" + unit.id).length())
        val review = requireNotNull(work.unitMatch(route, fields))
        val asset = review.rows("items").single()
        assertThrows(ServiceError::class.java) {
            work.unitMatchSelection(route, fields + ("serial" to "Ab+1"), review, asset)
        }
        assertThrows(ServiceError::class.java) {
            work.unitMatchSelection(route, fields, review, asset.adding(obj("id" to uuid7())))
        }
        work.store(
            "/sites/" + unit.str("site_id"),
            obj("id" to unit.str("site_id"), "version" to 3, "name" to "Annex"),
        )
        assertThrows(ServiceError::class.java) {
            work.unitMatchSelection(route, fields, review, asset)
        }
        work.store(route.path, job.adding(obj("assigned_to" to "other", "version" to 2)))
        assertTrue(runCatching { work.unitMatch(route, fields) }.exceptionOrNull() is ServiceError)
        assertTrue(work.queue.isEmpty())
    }

    @Test
    fun lookupOutageAllowsNewEntryButAccountRetirementDoesNot() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store(route.path, job)
        api.request = { _, _ -> throw ServiceError(503, "Unavailable") }
        assertNull(work.unitMatch(route, fields))
        api.request = { _, _ -> throw ServiceError(426, "Update") }
        assertTrue(runCatching { work.unitMatch(route, fields) }.isFailure)
        assertTrue(work.updateRequired)
        assertTrue(work.queue.isEmpty())
    }
}
