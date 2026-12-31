package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class UnitTransferTests {
    @Test
    fun saveRequiresFreshReviewAndKeepsFirstRepairAsDraftEvenWhenTheLinkFails() = runBlocking {
        val api = ServiceStub()
        val s = UnitConflictTestsData()
        val work = api.restore()
        work.store("/jobs/" + s.job, s.order)
        val plate =
            s.refused.adding(
                obj("body" to s.entered.adding(obj("nameplate_photo_key" to "upload")))
            )
        val group = listOf(plate, s.selection, s.report)
        val file = byteArrayOf(1, 2, 3)
        work.enqueueWithCapture(group, plate.id, file, "photo")
        val check = requireNotNull(work.unitReplacement(s.job))
        assertEquals("Link unit and remove photo", check.actionLabel)
        assertTrue(check.confirmation.contains(UnitStrings.removeLocalPhoto))
        assertTrue(check.confirmation.contains(UnitStrings.keepReport))
        assertNull(work.capture(plate))
        assertArrayEquals(file, work.reviewPlate(check.approval))
        api.request = { path, _ ->
            if (path == "/jobs/" + s.job) s.order
            else s.existing.adding(obj("site_address" to "Changed"))
        }
        assertTrue(runCatching { work.replaceUnit(check.approval) }.isFailure)
        assertEquals(group.map { it.id }, work.queue.map { it.id })
        assertArrayEquals(file, work.reviewPlate(check.approval))
        api.request = { path, _ -> if (path == "/jobs/" + s.job) s.order else s.existing }
        val saved = work.replaceUnit(check.approval)
        val copy = api.restore()
        assertNull(copy.reviewPlate(check.approval))
        assertFalse(api.storage.records.keys.any { it.endsWith("\nfiles\n" + plate.id) })
        assertEquals(1, copy.queue.size)
        val selection = copy.queue.single()
        assertFalse(selection.id in group.map { it.id })
        assertEquals(saved.id, selection.id)
        assertEquals(selection.id, selection.str("idempotency_key"))
        assertEquals("\"2\"", selection.str("if_match"))
        assertEquals("PATCH", selection.str("method"))
        assertEquals(1, selection.obj("body").length())
        assertEquals(s.existing.id, selection.obj("body").str("asset_id"))
        assertEquals("E9", copy.drafts.obj(s.target.draft).str("codes"))
        assertEquals(s.target, copy.firstUnitRepairRoute(jobView(s.order, copy.queue)))
        api.request = { _, _ ->
            obj("results" to JSONArray().put(obj("id" to selection.id, "status" to 412)))
        }
        copy.sync()
        val final = api.restore()
        assertEquals(412, final.queue.single().int("status"))
        assertEquals("Tightened", final.drafts.obj(s.target.draft).str("action"))
    }

    @Test
    fun recheckStopsOnDraftWriteDuringNetworkRequest() = runBlocking {
        val api = ServiceStub()
        val s = UnitConflictTestsData()
        val work = api.restore()
        work.store("/jobs/" + s.job, s.order)
        work.enqueue(listOf(s.refused, s.selection))
        work.saveDraft(s.source.draft, Record(s.fields))
        val review = requireNotNull(work.unitReplacement(s.job))
        val edited = s.fields + ("pendingCode" to "  fault  ")
        api.request = { path, _ ->
            work.saveDraft(s.source.draft, Record(edited))
            if (path == "/jobs/" + s.job) s.order else s.existing
        }
        assertTrue(runCatching { work.replaceUnit(review.approval) }.isFailure)
        assertEquals(2, work.queue.size)
        val updated = requireNotNull(work.unitReplacement(s.job))
        assertEquals(edited, updated.fields)
        api.request = { path, _ -> if (path == "/jobs/" + s.job) s.order else s.existing }
        work.replaceUnit(updated.approval)
        val copy = api.restore()
        assertFalse(copy.drafts.has(s.source.draft))
        val saved = copy.drafts.obj(s.target.draft)
        assertEquals(edited, saved.keys().asSequence().associateWith { saved.str(it) })
    }
}
