package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ReadCacheTests {
    private val asset =
        obj(
            "id" to "unit",
            "site_id" to "north",
            "version" to 2,
            "site_version" to 4,
            "site_name" to "Shop",
            "site_address" to "1 Main",
            "manufacturer_text" to "Aero",
            "model_text" to "C14",
            "serial" to "alpha",
        )
    private val job =
        obj(
            "id" to "work",
            "assigned_to" to "tech",
            "version" to 2,
            "asset_id" to "unit",
            "status" to "in_progress",
            "reported_fault" to "Bad noise",
        )
    private val session = obj("id" to "visit", "job_id" to "work", "status" to "active")
    private val details =
        obj(
            "session" to session,
            "asset" to asset,
            "fix_record_ids" to JSONArray(listOf("report")),
            "fix_record_id" to "report",
        )
    private val day =
        obj(
            "items" to JSONArray(listOf(job.adding(obj("details" to details)))),
            "next_cursor" to "more",
        )

    @Test
    fun rememberHigherCheckCountOnlyForMatchingSession() {
        val w = ServiceStub().restore()
        w.store("/sessions/visit", session.adding(obj("step_count" to 1)))
        w.store("/jobs/work", job.adding(obj("session" to session.adding(obj("step_count" to 3)))))
        w.store("/jobs/work", job.adding(obj("session" to session.adding(obj("step_count" to 2)))))
        assertEquals(3, w.cached("/sessions/visit").int("step_count"))
        w.store("/sessions/visit", session.adding(obj("step_count" to 4)))
        w.store("/sessions/visit", session)
        assertEquals(4, w.cached("/sessions/visit").int("step_count"))
        w.store("/sessions/another", session.adding(obj("id" to "another", "step_count" to 1)))
        assertEquals(1, w.cached("/sessions/another").int("step_count"))
    }

    @Test
    fun contradictorySiteLabelsCannotOverwriteAnotherJob() {
        val w = ServiceStub().restore()
        w.store(dayPath, day)
        val changed = asset.adding(obj("id" to "other", "site_name" to "Another customer"))
        val conflicting =
            job.adding(
                obj("id" to "j2", "asset_id" to "other", "details" to obj("asset" to changed))
            )
        val entries = day.rows("items") + conflicting
        assertThrows(ServiceError::class.java) {
            w.store(dayPath, obj("items" to JSONArray(entries)))
        }
        assertEquals(1, w.cached(dayPath).rows("items").size)
        assertEquals("Shop", w.cached("/jobs/work").obj("asset").str("site_name"))
    }

    @Test
    fun refusedWorkErasesItsChildrenAcrossRestartButLeavesDraftAndOtherWork() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        service.request = { _, _ -> day }
        w.get(dayPath)
        w.store("/sessions/visit", session)
        w.store("/sessions/other", obj("id" to "other", "job_id" to "other"))
        w.store("/fix-records/report", obj("id" to "report", "job_id" to "work"))
        w.store("/fix-records/earlier", obj("id" to "earlier", "job_id" to "work"))
        w.saveDraft("mine", obj("issue" to "Saved"))
        service.request = { _, _ -> throw ServiceError(410, "Removed") }
        assertTrue(runCatching { w.get("/jobs/work") }.isFailure)
        val again = service.restore()
        for (path in
            listOf(
                "/jobs/work",
                "/sessions/visit",
                "/fix-records/report",
                "/fix-records/earlier",
            )) assertEquals(path, 0, again.cached(path).length())
        assertEquals("other", again.cached("/sessions/other").id)
        assertTrue(again.cached(dayPath).rows("items").isEmpty())
        assertEquals("Saved", again.drafts.obj("mine").str("issue"))
    }

    @Test
    fun listsCannotRollBackAssignmentsUnitsOrReports() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        service.request = { _, _ -> day }
        w.get(dayPath)
        w.store(
            "/jobs/work",
            job.adding(details).adding(obj("assigned_to" to "other", "version" to 4)),
        )
        assertTrue(w.get(dayPath).rows("items").isEmpty())
        assertTrue(w.cached(dayPath).rows("items").isEmpty())
        assertEquals("more", w.cached(dayPath).str("next_cursor"))
        w.store("/fix-records/report", obj("id" to "report", "job_id" to "work", "version" to 4))
        service.request = { _, _ -> obj("id" to "report", "job_id" to "work", "version" to 2) }
        assertEquals(4, w.get("/fix-records/report").int("version"))
        service.request = { _, _ -> obj("id" to "wrong", "job_id" to "work", "version" to 6) }
        assertTrue(runCatching { w.get("/fix-records/report") }.isFailure)
        assertEquals("report", w.cached("/fix-records/report").id)
    }

    @Test
    fun searchDoesNotPersistTermsAndUsesCurrentSavedDetailsWithoutService() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        service.request = { _, _ -> day }
        w.get(query("/jobs", "assigned" to "me", "q" to "private query", "include" to "details"))
        assertFalse(
            service.storage.records.any {
                "private" in it.key || "private query" in it.value.decodeToString()
            }
        )
        service.request = { _, _ -> throw IOException() }
        val again = service.restore()
        val result =
            again.get(query("/jobs", "assigned" to "me", "q" to "Aero C14", "include" to "details"))
        assertEquals(listOf("work"), result.rows("items").map { it.id })
        assertEquals(
            listOf("unit"),
            again.get(query("/assets", "q" to "Main")).rows("items").map { it.id },
        )
        assertEquals(
            listOf("north"),
            again.get(query("/sites", "q" to "Shop")).rows("items").map { it.id },
        )
        service.request = { _, _ -> throw ServiceError(404, "Removed") }
        assertTrue(runCatching { again.get("/assets/unit") }.isFailure)
        service.request = { _, _ -> throw IOException() }
        assertTrue(runCatching { again.get("/assets/unit") }.isFailure)
        assertTrue(again.get(query("/assets", "q" to "Shop")).rows("items").isEmpty())
    }

    @Test
    fun lateResponsesCannotReinstateDeniedJobOrLoseAReceipt() = runBlocking {
        val service = ServiceStub()
        val w = service.restore()
        service.request = { path, _ ->
            if (path == dayPath) {
                assertTrue(runCatching { w.get("/jobs/work") }.isFailure)
                day
            } else throw ServiceError(403, "Removed")
        }
        runCatching { w.get(dayPath) }
        assertEquals(0, w.cached("/jobs/work").length())
        service.request = { _, _ -> job.adding(details) }
        w.get("/jobs/work")
        val before = obj("id" to "sym", "seq" to 1, "kind" to "symptom")
        val note = obj("id" to "note", "seq" to 2, "kind" to "note")
        service.request = { _, _ ->
            w.store(
                "/sessions/visit",
                session.adding(obj("events" to JSONArray(listOf(before, note)))),
            )
            session.adding(obj("events" to JSONArray(listOf(before))))
        }
        assertEquals(listOf("sym", "note"), w.get("/sessions/visit").rows("events").map { it.id })
    }

    @Test
    fun readOnlyLogCannotOfferLiveTools() {
        val active = job.adding(details)
        val visitor = session.adding(obj("equipment_at_start" to asset))
        assertTrue(visitWritable(active, visitor, "tech", emptyList()))
        assertFalse(visitWritable(active, visitor, "lead", emptyList()))
        assertFalse(
            visitWritable(active, visitor.adding(obj("id" to "earlier")), "tech", emptyList())
        )
        assertFalse(
            visitWritable(
                active,
                visitor.adding(obj("equipment_at_start" to obj("id" to "replacement"))),
                "tech",
                emptyList(),
            )
        )
        assertFalse(
            visitWritable(active.adding(obj("status" to "closed")), visitor, "tech", emptyList())
        )
        assertFalse(
            visitWritable(
                active,
                visitor,
                "tech",
                listOf(change("visit", "/sessions/visit/abandon", obj())),
            )
        )
        assertFalse(
            visitWritable(
                active,
                visitor,
                "tech",
                listOf(change("visit", "/sessions/visit/close", obj())),
            )
        )
        assertFalse(
            visitWritable(
                active,
                visitor,
                "tech",
                listOf(change("work", "/jobs/work", obj(), "PATCH")),
            )
        )
        assertTrue(
            visitWritable(
                active,
                visitor,
                "tech",
                listOf(event("visit", "note", obj("text" to "Draft"))),
            )
        )
        val otherLog = obj("id" to "old", "job_id" to "work", "safety_reported" to true)
        assertEquals(
            "old",
            safetyLog(active.adding(obj("ended_diagnoses" to JSONArray().put(otherLog))))?.id,
        )
        assertNull(
            safetyLog(
                active.adding(
                    obj(
                        "ended_diagnoses" to
                            JSONArray().put(otherLog.adding(obj("job_id" to "other")))
                    )
                )
            )
        )
    }
}
