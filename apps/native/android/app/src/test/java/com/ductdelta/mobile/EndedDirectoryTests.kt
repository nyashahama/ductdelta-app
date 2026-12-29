package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class EndedDirectoryTests {
    private val storage = MemoryStore()

    private fun open() = ReadCache(storage, "cache", "tech")

    private val job =
        obj("id" to "work", "version" to 2, "status" to "in_progress", "assigned_to" to "tech")
    private val visit =
        obj(
            "id" to "prior",
            "job_id" to "work",
            "status" to "abandoned",
            "step_count" to 4,
            "created_at" to "2026-03-04T08:00:00Z",
        )
    private val log =
        obj(
            "id" to "prior",
            "job_id" to "work",
            "reason" to "escalated",
            "ended_at" to "2026-03-04T09:00:00Z",
            "safety_reported" to true,
        )
    private val ended =
        job.adding(obj("session" to visit, "ended_diagnoses" to JSONArray().put(log)))

    @Test
    fun staleJobHeaderCannotReopenAnIndexedEnd() {
        val cache = open()
        cache.write("/jobs/work", ended)
        val stale =
            obj("id" to "prior", "job_id" to "work", "status" to "active", "step_count" to 1)
        val reply = job.adding(obj("session" to stale, "version" to 3))
        val saved = cache.write("/jobs/work", reply, cache.begin())
        assertEquals("abandoned", saved.obj("session").str("status"))
        assertEquals(visit.str("created_at"), saved.obj("session").str("created_at"))
        assertEquals(4, saved.obj("session").int("step_count"))
        assertEquals("prior", safetyLog(saved)?.id)
        assertEquals(1, open().read("/jobs/work").rows("ended_diagnoses").size)
    }

    @Test
    fun dayRefreshKeepsOnlyMatchingEndMetadataAcrossUnitChange() {
        val cache = open()
        cache.write("/jobs/work", ended)
        val live = obj("id" to "live", "job_id" to "work", "status" to "active", "step_count" to 1)
        val sparse = obj("id" to "prior", "job_id" to "work", "safety_reported" to false)
        val other = obj("id" to "other", "job_id" to "work")
        val details =
            obj(
                "asset" to obj("id" to "replacement"),
                "session" to live,
                "ended_diagnoses" to JSONArray(listOf(sparse, other)),
            )
        val current =
            job.adding(obj("version" to 3, "asset_id" to "replacement", "details" to details))
        cache.write(dayPath, obj("items" to JSONArray().put(current)), cache.begin())
        val saved = open().read(dayPath).rows("items").single()
        assertEquals("live", saved.obj("session").id)
        assertEquals(1, saved.obj("session").int("step_count"))
        assertFalse(saved.rows("ended_diagnoses").last().flag("safety_reported"))
        val prior = requireNotNull(safetyLog(saved))
        assertEquals("prior", prior.id)
        assertEquals(log.str("reason"), prior.str("reason"))
        assertEquals(log.str("ended_at"), prior.str("ended_at"))
    }

    @Test
    fun deniedOrOmittedVisitLeavesOnlyTheWarning() {
        for (denied in listOf(true, false)) {
            val cache = ReadCache(MemoryStore(), "cache", "tech")
            val page = obj("items" to JSONArray().put(ended))
            cache.write(dayPath, page)
            if (denied) cache.invalidate("/sessions/prior", cache.begin())
            val refreshed = cache.write("/jobs/work", if (denied) ended else job, cache.begin())
            val restored = cache.restored(dayPath, page).rows("items").single()
            for (value in listOf(refreshed, restored, cache.read("/jobs/work"))) {
                assertEquals(0, value.obj("session").length())
                assertTrue(value.rows("ended_diagnoses").isEmpty())
                assertNull(safetyLog(value))
                assertTrue(value.flag("_safety_reported"))
            }
            cache.invalidate("/jobs/work", cache.begin())
            assertEquals(0, cache.read("/jobs/work").length())
            val fresh = cache.write("/jobs/work", job, cache.begin())
            assertFalse(fresh.flag("_safety_reported"))
        }
    }

    @Test
    fun sparseLogKeepsOriginalEquipmentAndStartOnlyForMatchingVisit() {
        val old = visit.adding(obj("equipment_at_start" to obj("id" to "old", "serial" to "A-7")))
        val stale = obj("id" to "prior", "job_id" to "work", "status" to "active")
        val saved = mergeVisit(old, stale)
        assertEquals("A-7", saved.obj("equipment_at_start").str("serial"))
        assertEquals(visit.str("created_at"), saved.str("created_at"))
        val detail =
            stale.adding(obj("equipment_at_start" to obj("id" to "old", "model_text" to "C14")))
        assertEquals("C14 · A-7", mergeVisit(saved, detail).obj("equipment_at_start").equipment)
        val wrong =
            stale.adding(obj("equipment_at_start" to obj("id" to "replacement", "serial" to "B-2")))
        assertEquals("A-7", mergeVisit(saved, wrong).obj("equipment_at_start").str("serial"))
        assertThrows(ServiceError::class.java) {
            mergeVisit(old, stale.adding(obj("id" to "other")))
        }
    }
}
