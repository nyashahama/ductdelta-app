package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class EndVisitTests {
    val route = Route(Page.VISIT, "visit", "job")
    val reading = Route(Page.READING, "visit", "job", 2).draft
    val visit = obj("id" to "visit", "job_id" to "job", "status" to "active")
    val fields = mapOf("end" to "escalated", "endNote" to "  Call Pat at the desk.  ")

    @Test
    fun endMatchesTheReviewedDraftsAndResumesWithoutWaiting() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val job =
            obj(
                "id" to "job",
                "asset_id" to "unit",
                "asset" to obj("id" to "unit"),
                "assigned_to" to "tech",
                "status" to "in_progress",
                "version" to 2,
                "session" to visit,
            )
        val target = requireNotNull(visitTools(route, job, visit, "tech", emptyList(), work.epoch))
        work.store("/jobs/job", job)
        work.store(route.path, visit)
        work.saveDraft(route.draft, Record(fields))
        val first = visitEnding(target, fields, work.drafts)
        assertEquals("End diagnosis", first.label)
        work.saveDraft(reading, obj("reading" to "3."))
        val review = visitEnding(target, fields, work.drafts)
        assertTrue(review.detail.contains("reading"))
        assertEquals("End and discard drafts", review.label)
        assertTrue(runCatching { work.queueEnd(first) }.isFailure)
        work.store("/jobs/job", job.adding(obj("assigned_to" to "elsewhere")))
        assertTrue(runCatching { work.queueEnd(review) }.isFailure)
        work.store("/jobs/job", job)
        work.saveDraft(reading, obj("reading" to "3.5"))
        assertTrue(runCatching { work.queueEnd(review) }.isFailure)
        assertTrue(work.queue.isEmpty())
        work.queueEnd(visitEnding(target, fields, work.drafts))
        assertTrue(work.replayDue)
        assertTrue(runCatching { work.queueEnd(review) }.isFailure)
        val copy = api.restore()
        assertTrue(copy.drafts.has(reading))
        val row = copy.queue.single()
        assertEquals("/v1/sessions/visit/abandon", row.str("path"))
        assertEquals("Call Pat at the desk.", row.obj("body").str("note"))
        assertEquals("escalated", row.obj("body").str("reason"))
        assertEquals(
            "Ending diagnosis · Waiting to send",
            jobStatus(jobView(job, copy.queue), true),
        )
        val sent = row.adding(obj("status" to 409, "error" to "Another end"))
        assertTrue(conflictReview(sent)?.text?.contains("Call Pat at the desk.") == true)
    }

    @Test
    fun onlyDiscardTheReviewedEndRequestAndKeepUnsentWork() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val note = "Checked 2 labels.\nNeed the roof unit."
        val row =
            change(
                    "visit",
                    route.path + "/abandon",
                    obj("event_id" to uuid7(), "reason" to "wrong_asset", "note" to note),
                )
                .adding(obj("status" to 409, "error" to "Another end"))
        val second =
            event("visit", "note", obj("text" to "Later observation"))
                .adding(obj("status" to 409, "error" to "Ended"))
        work.enqueue(listOf(row, second))
        work.saveDraft(reading, obj("reading" to "4.1"))
        val first = work.queue.first()
        assertEquals("Reason\nWrong unit\nNote\n" + note, conflictReview(first)?.text)
        val removal = requireNotNull(work.refusedEvent(first))
        assertNull(work.refusedEvent(second))
        assertNull(
            work.refusedEvent(
                first.adding(obj("body" to first.obj("body").adding(obj("reason" to "other"))))
            )
        )
        work.discardRefusedEvent(removal)
        assertThrows(ServiceError::class.java) { work.discardRefusedEvent(removal) }
        val again = api.restore()
        assertEquals(listOf(second.id), again.queue.map { it.id })
        assertEquals("4.1", again.drafts.obj(reading).str("reading"))
        assertTrue(sendable(again.queue).isEmpty())
    }

    @Test
    fun endNoteAndOtherEvidence() {
        val target = VisitTools("visit", "job", "unit", 1)
        val limit = "🧰".repeat(2000)
        val repair = Route(Page.REPAIR, "job", "unit", 2)
        val draft = obj(repair.draft to obj("_evidence" to "visit\nclear\n", "action" to "Tested"))
        fun item(reason: String, note: String) =
            visitEnding(
                target,
                mapOf("end" to reason, "endNote" to note, "note" to "Different observation"),
                draft,
            )
        val end = item("wrong_asset", limit)
        assertTrue(end.problem.isEmpty())
        assertTrue(end.detail.contains("report"))
        assertTrue(end.detail.contains("observation"))
        assertTrue(end.detail.contains("Wrong unit"))
        assertFalse(item("other", limit + "a").problem.isEmpty())
        assertFalse(item("escalated", "\u0000").problem.isEmpty())
        assertFalse(item("invented", "").problem.isEmpty())
        assertTrue(item("fixed_without_app", "").problem.isEmpty())
    }
}
