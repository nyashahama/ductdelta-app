package com.ductdelta.mobile

import java.time.ZoneId
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class SavedStepsTests {
    private val a = uuid7()
    private val b = uuid7()
    private val unit = uuid7()

    private fun step(n: Int, seq: Int): Record {
        val ref = obj("source" to "page", "id" to "p", "claim" to "Test", "verified" to true)
        val card =
            obj(
                "kind" to "test",
                "title" to "Voltage",
                "instruction" to "Check the reading",
                "citations" to JSONArray().put(ref),
                "expected" to obj("unit" to "VAC", "value" to 24),
            )
        val validation =
            obj("evidence_reviewed" to true, "unverified_claims" to false, "escalation" to false)
        val p =
            obj(
                "step_number" to n,
                "for_seq" to seq - 1,
                "card" to card,
                "validation" to validation,
            )
        return obj("kind" to "step_card", "seq" to seq, "payload" to p)
    }

    private fun visit(): Record {
        val events =
            JSONArray()
                .put(step(1, 2))
                .put(
                    obj(
                        "kind" to "reading",
                        "seq" to 3,
                        "id" to "meter",
                        "payload" to
                            obj(
                                "for_card_seq" to 2,
                                "quantity" to obj("unit" to "VAC", "value" to 24),
                            ),
                    )
                )
                .put(step(5, 10))
        return obj("id" to a, "job_id" to b, "status" to "active", "events" to events)
    }

    @Test
    fun orderByCheckAndWithholdIncompatibleReadingLinks() {
        val work = ServiceStub().restore()
        val job =
            obj(
                "id" to b,
                "assigned_to" to "tech",
                "status" to "in_progress",
                "version" to 2,
                "asset_id" to unit,
                "asset" to obj("id" to unit, "site_name" to "Grove Bakery"),
                "session" to obj("id" to a, "job_id" to b, "status" to "active"),
            )
        work.store("/jobs/$b", job)
        work.store("/sessions/$a", visit())
        val one = Route(Page.READING, a, b, 2)
        val five = Route(Page.READING, a, b, 10)
        for (key in listOf(five.draft, one.draft)) work.saveDraft(
            key,
            obj("reading" to "12.", "unit" to "VAC"),
        )
        val zone = ZoneId.of("UTC")
        assertEquals(listOf(one.draft, five.draft), orderedDraftKeys(work.drafts))
        val choices = work.draftChoices(zone)
        assertEquals("Grove Bakery\nStep 1", choices[one.draft]?.detail)
        assertEquals("Grove Bakery\nStep 5", choices[five.draft]?.detail)
        work.saveDraft(one.draft, obj("reading" to "12.", "unit" to "psig"))
        assertNull(work.draftChoices(zone)[one.draft]?.route)
        assertEquals(five, work.draftChoices(zone)[five.draft]?.route)
    }

    @Test
    fun reviewShowsOnlyThisCheckAndRejectsChangedAnswersAndDrafts() {
        val work = ServiceStub().restore()
        val job =
            obj(
                "id" to b,
                "assigned_to" to "tech",
                "status" to "in_progress",
                "version" to 2,
                "asset_id" to unit,
                "asset" to obj("id" to unit),
                "session" to obj("id" to a, "job_id" to b, "status" to "active"),
            )
        val one = Route(Page.READING, a, b, 2)
        val five = Route(Page.READING, a, b, 10)
        for (key in listOf(one.draft, five.draft)) work.saveDraft(
            key,
            obj("reading" to "23.", "unit" to "VAC"),
        )
        val previous = requireNotNull(work.earlierReading(one, job, visit()))
        assertEquals(1, previous.step)
        assertEquals("23.", previous.value)
        assertEquals("24", previous.recorded)
        assertNull(work.earlierReading(five, job, visit()))
        assertNull(work.earlierReading(one, job.adding(obj("assigned_to" to "other")), visit()))
        assertNull(
            work.earlierReading(one, job, visit().put("equipment_at_start", obj("id" to "other")))
        )
        val answer = obj("for_card_seq" to 2, "quantity" to obj("unit" to "VAC", "value" to 24.5))
        val corrected =
            obj(
                "kind" to "correction",
                "id" to "updated",
                "seq" to 11,
                "payload" to
                    obj(
                        "corrects_seq" to 3,
                        "expected_result_id" to "meter",
                        "replacement" to answer,
                    ),
            )
        fun extended(event: Record) = visit().apply { getJSONArray("events").put(event) }
        val changed = extended(corrected)
        val updated = requireNotNull(work.earlierReading(one, job, changed))
        assertEquals("24.5", updated.recorded)
        work.store("/jobs/" + b, job)
        work.store(one.path, changed)
        // The confirmation is still showing 24 when a background refresh saves 24.5.
        assertThrows(ServiceError::class.java) {
            work.discardEarlierReading(previous, one, job, visit())
        }
        assertEquals("23.", work.drafts.obj(one.draft).str("reading"))
        assertThrows(ServiceError::class.java) {
            work.discardEarlierReading(previous, one, job, changed)
        }
        val skip =
            obj(
                "kind" to "skip",
                "id" to "later",
                "seq" to 12,
                "payload" to obj("for_card_seq" to 10, "reason" to "no_tool"),
            )
        assertEquals("Skipped", work.earlierReading(five, job, extended(skip))?.recorded)
        assertNull(work.earlierReading(five, job, extended(skip.put("pending", true))))
        work.saveDraft(one.draft, obj("reading" to "23.4", "unit" to "VAC"))
        assertThrows(ServiceError::class.java) {
            work.discardEarlierReading(updated, one, job, changed)
        }
        work.discardEarlierReading(
            requireNotNull(work.earlierReading(one, job, changed)),
            one,
            job,
            changed,
        )
        assertFalse(work.drafts.has(one.draft))
        assertEquals("23.", work.drafts.obj(five.draft).str("reading"))
        assertTrue(work.queue.isEmpty())
    }
}
