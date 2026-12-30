package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class DayResumeTests {
    private val visit = obj("id" to "v", "job_id" to "j", "status" to "active")
    private val job =
        obj(
            "id" to "j",
            "assigned_to" to "tech",
            "version" to 2,
            "status" to "in_progress",
            "asset_id" to "u",
            "external_ref" to "WO-5",
            "asset" to obj("id" to "u", "site_name" to "Grove"),
            "session" to visit,
        )

    @Test
    fun aLateVisitCanStillTakeSpaceFromTheManualList() {
        assertTrue(awaitingDayVisit(job, obj(), false))
        assertTrue(awaitingDayVisit(job, visit.adding(obj("id" to "old")), false))
        assertTrue(awaitingDayVisit(job, visit.adding(obj("job_id" to "other")), false))
        assertFalse(awaitingDayVisit(job, visit, false))
        assertFalse(awaitingDayVisit(job, obj(), true))
        assertFalse(awaitingDayVisit(obj(), obj(), false))
        assertFalse(awaitingDayVisit(job.adding(obj("session" to obj())), obj(), false))
        assertFalse(awaitingDayVisit(job.adding(obj("id" to "bad/id")), obj(), false))
    }

    @Test
    fun dockUsesTheWholeOrderReferenceAndNeverSubstitutesTheSite() {
        val work = ServiceStub().restore()
        fun reference(text: String): String? {
            val order = job.adding(obj("external_ref" to text))
            return requireNotNull(work.dayResume(order, visit, "")).orderReference
        }
        assertEquals("WO · West", reference("WO · West"))
        assertNull(reference("   "))
        assertNull(reference("WO-5\nWO-6"))
    }

    @Test
    fun overviewRequiresTheSameAccountJobUnitAndReadableVisit() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val next = requireNotNull(work.dayResume(job, visit, ""))
        assertEquals("WO-5 · Grove", next.title)
        assertEquals("WO-5", next.orderReference)
        assertEquals("Grove", next.siteTitle)
        assertEquals(Route(Page.VISIT, "v", "j"), next.action.route)
        assertNull(work.dayResume(job, obj(), ""))
        assertNull(work.dayResume(job, visit.adding(obj("status" to "closed")), ""))
        assertNull(
            work.dayResume(job, visit.adding(obj("equipment_at_start" to obj("id" to "other"))), "")
        )
        assertNull(work.dayResume(job, visit.adding(obj("job_id" to "other")), ""))
        assertNull(service.restore("other").dayResume(job, visit, ""))
        work.enqueue(listOf(change("v", "/sessions/v/close", obj())))
        assertNull(work.dayResume(job, visit, ""))
    }

    @Test
    fun gapAndSafetyStopHideAllEarlierInstructionsEvenWithARepairDraft() = runBlocking {
        val work = ServiceStub().restore()
        val latest = job.adding(obj("session" to visit.adding(obj("step_count" to 3))))
        val step = requireNotNull(work.dayResume(latest, visit, ""))
        assertEquals("Update visit", step.action.title)
        assertTrue(step.warnings.isEmpty())
        assertEquals("Update visit · New check available", step.preview)
        val repair = Route(Page.REPAIR, "j", "u", 2)
        work.saveDraft(repair.draft, obj("action" to "Tightened"))
        assertEquals(repair, work.dayResume(latest, visit, "")?.action?.route)
        val stop = obj("seq" to 1, "kind" to "skip", "payload" to obj("reason" to "unsafe"))
        val held =
            requireNotNull(
                work.dayResume(latest, visit.adding(obj("events" to JSONArray().put(stop))), "")
            )
        assertEquals("Review safety stop", held.action.title)
        assertTrue(held.stopped)
        assertTrue(held.warnings.isEmpty())
    }
}
