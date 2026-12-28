package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class QueueLabelTests {
    @Test
    fun syncPreservesVisitReasonsAndNotesBeforeAndAfterARefusal() {
        for ((kind, reason, words) in
            listOf(
                Triple("skip", "no_access", "Can’t reach it"),
                Triple("feedback", "wrong_unit_type", "Wrong for this type of unit"),
            )) {
            val note = "RTU_2 is LOCKED.\nAsk Jo."
            val row = event("v", kind, obj("for_card_seq" to 2, "reason" to reason, "note" to note))
            assertEquals(words + "\n" + note, queuedDetails(row, emptyMap()))
            assertFalse(changeTitle(row).contains(note))
            val failed = conflictReview(row.adding(obj("status" to 409, "error" to "Changed")))!!
            assertTrue(failed.text.contains(words))
            assertTrue(failed.text.contains(note))
            assertFalse(failed.text.contains(reason))
        }
        val unknown = event("v", "skip", obj("reason" to "unknown_value", "note" to "Keep MY_NOTE"))
        assertEquals("Keep MY_NOTE", queuedDetails(unknown, emptyMap()))
    }

    @Test
    fun queuedDetailsShowTheReplacementAndHideAttachmentKeys() {
        val replacement = obj("quantity" to obj("value" to 55.0, "unit" to "degF"))
        val row = event("v", "correction", obj("corrects_seq" to 3, "replacement" to replacement))
        assertEquals("55 degF", queuedDetails(row, emptyMap()))
        val photo =
            event("v", "photo", obj("key" to "private", "caption" to "PANEL_A", "text" to "secret"))
        assertEquals("PANEL_A", queuedDetails(photo, emptyMap()))
        assertEquals("", queuedDetails(event("v", "audio", obj("key" to "private")), emptyMap()))
    }

    @Test
    fun pendingDecisionKeepsTypedReasonAndStaysWithItsProposal() {
        val reason = "no_access"
        val body =
            obj("decision" to "reject", "event_id" to "e", "card_seq" to 2, "reason" to reason)
        val request = change("v", "/sessions/v/conclusion", body)
        assertEquals("Request another check", changeTitle(request))
        assertEquals(reason, queuedDetails(request, emptyMap()))
        val review = conflictReview(request.adding(obj("error" to "Changed")))!!
        assertTrue(review.text.contains(reason))
        val step = obj("kind" to "step_card", "seq" to 2)
        val visit =
            obj("id" to "v", "status" to "active", "events" to org.json.JSONArray(listOf(step)))
        val view = sessionView(visit, listOf(request))
        val events = view.rows("events")
        val queued = events.last()
        assertTrue(queued.flag("pending"))
        assertEquals(reason, VisitLogEntry(queued, emptyMap()).text)
        assertEquals(listOf(1, 0), VisitLog(events, 1).indices)
        assertFalse(awaitingCheck(view))
        assertNull(acceptedCause(view))
        assertEquals(2, sessionView(view, listOf(request)).rows("events").size)
        val unrelated = queued.adding(obj("payload" to obj("card_seq" to 1)))
        assertEquals(listOf(1), VisitLog(listOf(step, unrelated), 1).indices)
    }

    @Test
    fun identifySimilarChangesWithoutExposingTheAddressOrPrivateText() =
        kotlinx.coroutines.runBlocking {
            val work = ServiceStub().restore()
            val zone = java.time.ZoneId.of("America/Chicago")
            val job =
                obj(
                    "id" to "job",
                    "status" to "in_progress",
                    "assigned_to" to "tech",
                    "version" to 2,
                    "asset_id" to "unit",
                    "asset" to
                        obj(
                            "id" to "unit",
                            "site_name" to "Grove Bakery",
                            "serial" to "A14",
                            "site_address" to "Hidden",
                        ),
                    "session" to obj("id" to "v", "job_id" to "job", "status" to "active"),
                )
            work.store("/jobs/job", job)
            fun note(stamp: String): Record {
                val row = event("v", "note", obj("text" to "Private"))
                return row.adding(
                    obj("body" to row.obj("body").adding(obj("client_created_at" to stamp)))
                )
            }
            val first = note("2026-07-01T12:01:02Z")
            val second = note("2026-07-01T12:01:02Z")
            val later = note("2026-07-01T12:01:04Z")
            work.enqueue(listOf(first, second, later))
            val labels = work.queueLabels(zone)
            assertEquals("Grove Bakery · S/N A14", labels[first.id]?.assignment)
            assertEquals("Saved 1 Jul 2026 · 07:01:02 CDT · 1 of 2", labels[first.id]?.saved)
            assertEquals("Saved 1 Jul 2026 · 07:01:02 CDT · 2 of 2", labels[second.id]?.saved)
            assertEquals("Saved 1 Jul 2026 · 07:01:04 CDT", labels[later.id]?.saved)
            work.store("/jobs/job", job.adding(obj("assigned_to" to "other", "version" to 3)))
            assertEquals("", work.queueLabels(zone)[first.id]?.assignment)
            val duplicate =
                job.adding(
                    obj(
                        "id" to "different",
                        "session" to obj("id" to "v", "job_id" to "different", "status" to "active"),
                    )
                )
            work.store("/jobs/job", job.adding(obj("version" to 4)))
            work.store("/jobs/different", duplicate)
            assertEquals("", work.queueLabels(zone)[second.id]?.assignment)
        }

    @Test
    fun voiceLabelsRoundAtASecondAndSuppressImpossibleLengths() {
        assertEquals("Voice note · Under 1 s", voiceTitle(obj("duration_ms" to 670)))
        assertEquals(
            "Voice answer · 1:00",
            voiceTitle(obj("duration_ms" to 59500, "for_card_seq" to 2)),
        )
        assertEquals("Voice note · 2:00", voiceTitle(obj("duration_ms" to 120000)))
        for (invalid in
            listOf(
                obj(),
                obj("duration_ms" to 0),
                obj("duration_ms" to -1),
                obj("duration_ms" to 120001),
                obj("duration_ms" to "23000"),
            )) {
            assertEquals("Voice note", voiceTitle(invalid))
        }
    }
}
