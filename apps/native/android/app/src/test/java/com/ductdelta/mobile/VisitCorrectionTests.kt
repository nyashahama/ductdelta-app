package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class VisitCorrectionTests {
    private val first = obj("kind" to "answer","id" to "a","seq" to 3,"payload" to obj("for_card_seq" to 2,"text" to "Running"))
    private val second = obj("kind" to "answer","id" to "b","seq" to 5,"payload" to obj("for_card_seq" to 4,"text" to "Stopped"))
    private val route = Route(Page.VISIT,"visit","job")

    @Test fun draftStaysWithItsResultAndOnlyASavedEditIsRemoved() {
        val a = latestResult(listOf(first))!!
        val b = latestResult(listOf(first,second))!!
        val fields = mapOf(a.field to "Slow","correct" to "Unbound legacy edit","answer-4" to "Stopped","note" to "Observe")
        val kept = remainingVisitFields(fields,event("visit","answer",second.obj("payload"))).toMutableMap()
        assertNull(b.payload(kept,emptyMap()))
        assertEquals("Slow",a.payload(kept,emptyMap())?.obj("replacement")?.str("text"))
        kept[b.field] = "Off"
        val payload = b.payload(kept,emptyMap())!!
        assertEquals("b",payload.str("expected_result_id"))
        assertEquals(5,payload.int("corrects_seq"))
        assertEquals(4,payload.obj("replacement").int("for_card_seq"))
        assertEquals(mapOf(a.field to "Slow","correct" to "Unbound legacy edit","note" to "Observe"),
            remainingVisitFields(kept,event("visit","correction",payload)))
    }

    @Test fun repeatedOfflineEditTargetsOriginalAndExpectsMostRecentResult() {
        val original = first.adding(obj("pending" to true))
        val a = latestResult(listOf(original))!!
        val payload = a.payload(mapOf(a.field to "Slow"),emptyMap())!!
        assertEquals("a",payload.str("corrects_event_id"))
        assertFalse(payload.has("corrects_seq"))
        val edit = obj("id" to "edit","kind" to "correction","pending" to true,"seq" to 4,"payload" to payload)
        val b = latestResult(listOf(original,edit))!!
        assertNull(b.payload(mapOf(b.field to "  Slow  "),emptyMap()))
        val next = b.payload(mapOf(b.field to "Fast"),emptyMap())!!
        assertEquals("edit",next.str("expected_result_id"))
        assertEquals("a",next.str("corrects_event_id"))
        val synced = latestResult(listOf(first,edit))!!
        assertTrue(synced.matches(b))
        assertEquals(3,synced.payload(mapOf(synced.field to "Fast"),emptyMap())?.int("corrects_seq"))
        assertNull(latestResult(listOf(first,second,edit)))
        assertNull(latestResult(listOf(first,obj("kind" to "skip"))))
    }

    @Test fun sameNumberIsNotACorrection() {
        val payload = obj("for_card_seq" to 2,"quantity" to obj("value" to 42,"unit" to "Pa"))
        val reading = latestResult(listOf(first.adding(obj("kind" to "reading","payload" to payload))))!!
        val specs = mapOf("Pa" to UnitSpec(obj("label" to "Pa","dimension" to "pressure",
            "normal" to JSONArray(listOf(0,50)),"hard" to JSONArray(listOf(0,100)))))
        assertNull(reading.payload(mapOf(reading.field to "42.00"),specs))
        assertNull(reading.payload(mapOf(reading.field to "101"),specs))
        assertTrue(reading.payload(mapOf(reading.field to "58"),specs)!!.obj("replacement").flag("confirmed_out_of_range"))
    }

    @Test fun saveRechecksAssignmentAndLatestResultBeforeEnqueue() {
        val work = ServiceStub().restore()
        val visit = obj("id" to "visit","job_id" to "job","status" to "active","events" to JSONArray(listOf(first)))
        val job = obj("id" to "job","assigned_to" to "tech","version" to 1,"status" to "in_progress","asset_id" to "unit",
            "asset" to obj("id" to "unit"),"session" to visit)
        val edit = latestResult(listOf(first))!!
        val fields = mapOf(edit.field to "Slow","note" to "Keep")
        work.store(route.path,visit)
        work.store("/jobs/job",job.adding(obj("assigned_to" to "other")))
        assertTrue(runCatching { work.queueCorrection(route,job,edit,fields,emptyMap()) }.isFailure)
        work.store("/jobs/job",job)
        work.store(route.path,visit.adding(obj("events" to JSONArray(listOf(first,second)))))
        assertNull(work.queueCorrection(route,job,edit,fields,emptyMap()))
        assertTrue(work.queue.isEmpty())
        val current = latestResult(listOf(first,second))!!
        val row = work.queueCorrection(route,job,current,mapOf(current.field to "Off","note" to "Keep"),emptyMap())!!
        assertEquals("b",row.obj("body").obj("payload").str("expected_result_id"))
        assertEquals("Keep",work.drafts.obj(route.draft).str("note"))
        assertFalse(work.drafts.obj(route.draft).has(current.field))
        assertNull(work.queueCorrection(route,job,current,mapOf(current.field to "Off"),emptyMap()))
        assertEquals(1,work.queue.size)
    }
}
