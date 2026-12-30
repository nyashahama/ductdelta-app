package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class VisitCaptureTests {
    private val route = Route(Page.VISIT, "v", "job")
    private val bytes = byteArrayOf(1, 3, 5)
    private val fields = mapOf("note" to "Check again", "answer-2" to "Typed separately")
    private val active =
        obj("id" to "v", "job_id" to "job", "status" to "active", "step_count" to 1)
    private val job =
        obj(
            "id" to "job",
            "assigned_to" to "tech",
            "status" to "in_progress",
            "version" to 1,
            "asset_id" to "unit",
            "asset" to obj("id" to "unit"),
            "session" to active,
        )

    private fun visit(id: String = "step", inspection: Boolean = false): Record {
        val card =
            obj(
                "kind" to "ask",
                "title" to "Fan running?",
                "instruction" to "Check the display.",
                "choices" to JSONArray(listOf("Yes", "No")),
                "citations" to JSONArray(),
            )
        if (inspection) {
            val citation =
                obj("source" to "page", "id" to "manual", "claim" to "Fan control", "verified" to true)
            card.put("kind", "inspect")
            card.remove("choices")
            card.put("citations", JSONArray(listOf(citation)))
        }
        val checks =
            obj("evidence_reviewed" to true, "unverified_claims" to false, "escalation" to false)
        val payload =
            obj("for_seq" to 1, "step_number" to 1, "card" to card, "validation" to checks)
        val symptom =
            obj("id" to "fault", "seq" to 1, "kind" to "symptom", "payload" to obj("text" to "Noise"))
        val step = obj("id" to id, "seq" to 2, "kind" to "step_card", "payload" to payload)
        return Record(active.toString()).put("events", JSONArray(listOf(symptom, step)))
    }

    private fun ready(
        api: ServiceStub = ServiceStub(),
        id: String = "step",
        inspection: Boolean = false,
    ): Workspace =
        api.restore().apply {
            store(route.path, visit(id, inspection))
            store("/jobs/job", job)
            saveDraft(route.draft, Record(fields))
        }

    private fun take(epoch: Long, seq: Int? = 2) =
        requireNotNull(
            visitCapture(visitTools(route, job, visit(), "tech", emptyList(), epoch), visit(), seq)
        )

    @Test
    fun pendingStepCannotAuthorizeAReplyAfterRefresh() {
        val shown = visit()
        shown.rows("events")[1].put("pending", true)
        val target = visitTools(route, job, shown, "tech", emptyList(), 1)
        assertNull(visitCapture(target, shown, 2))
        val entry = StepEntry(route, 1, shown, 2)
        assertNull(entry.response(StepEntry.Choice("Yes"), visit(), fields, emptyMap()))
    }

    @Test
    fun reassignmentWhileRecordingKeepsAudioOutOfTheJournal() {
        val api = ServiceStub()
        val work = ready(api)
        val answer = take(work.epoch)
        val note = take(work.epoch, null)
        work.store("/jobs/job", job.adding(obj("assigned_to" to "other", "version" to 2)))
        assertThrows(ServiceError::class.java) { work.visitForEntry(note.visit, route, job) }
        for (clip in listOf(answer, note)) {
            assertThrows(ServiceError::class.java) {
                work.commitRecording(clip, route, job, fields, bytes, 900)
            }
        }
        assertTrue(work.queue.isEmpty())
        assertFalse(api.storage.records.keys.any { "\nfiles\n" in it })
        assertEquals("Typed separately", work.drafts.obj(route.draft).str("answer-2"))
    }

    @Test
    fun replacementAtSameSequenceKeepsOnlyTheVisitNote() {
        val work = ready(id = "replacement")
        val old = take(work.epoch - 1, null)
        val answer = take(work.epoch)
        val note = take(work.epoch, null)
        for (clip in listOf(old, answer)) {
            assertThrows(ServiceError::class.java) {
                work.commitRecording(clip, route, job, fields, bytes, 900)
            }
        }
        val row = work.commitRecording(note, route, job, fields, bytes, 900)
        assertEquals(listOf(row.id), work.queue.map { it.id })
        assertFalse(row.obj("body").obj("payload").has("for_card_seq"))
        assertArrayEquals(bytes, work.capture(row))
        assertEquals("Check again", work.drafts.obj(route.draft).str("note"))
    }

    @Test
    fun offlineAnswerBlocksASecondRecordingUntilTranscribed() {
        val work = ready()
        val answer = take(work.epoch)
        val row = work.commitRecording(answer, route, job, fields, bytes, 900)
        assertThrows(ServiceError::class.java) {
            work.commitRecording(answer, route, job, fields, bytes, 800)
        }
        assertEquals(listOf(row.id), work.queue.map { it.id })
        assertEquals(2, row.obj("body").obj("payload").int("for_card_seq"))
        assertArrayEquals(bytes, work.capture(row))
        assertEquals("Typed separately", work.drafts.obj(route.draft).str("answer-2"))
    }

    @Test
    fun localSafetyStopCancelsAnAnswer() {
        val work = ready()
        val answer = take(work.epoch)
        val stop = event(route.id, "skip", obj("for_card_seq" to 2, "reason" to "unsafe"))
        work.enqueue(listOf(stop))
        assertThrows(ServiceError::class.java) {
            work.commitRecording(answer, route, job, fields, bytes, 900)
        }
        assertEquals(listOf(stop.id), work.queue.map { it.id })
    }

    @Test
    fun inspectionRequiresTheSameDeliveredStepAndAValidCheck() {
        val tools = VisitTools(route.id, route.context, "unit", 1)
        val source = requireNotNull(visitCapture(tools, visit(inspection = true), 2))
        val scope = PhotoScope(1, route, PhotoPurpose.Visit(source))
        assertEquals(source, scope.currentDestination(job, visit(inspection = true), "tech", emptyList()))
        val changed = visit("different", inspection = true)
        assertNotEquals(source, scope.currentDestination(job, changed, "tech", emptyList()))
        assertNull(scope.currentDestination(job, visit(inspection = true), "other", emptyList()))
        val pending = visit(inspection = true)
        pending.rows("events")[1].put("pending", true)
        assertNull(scope.currentDestination(job, pending, "tech", emptyList()))
        assertNull(scope.currentDestination(job, visit(), "tech", emptyList()))
    }

    @Test
    fun photoCannotFollowTheVisitToADifferentUnit() {
        val api = ServiceStub()
        val work = ready(api)
        val source = take(work.epoch, null)
        val scope = PhotoScope(work.epoch, route, PhotoPurpose.Visit(source))
        val capture = PhotoReview().begin(scope)
        val review = capture.complete(requireNotNull(capture.token), scope, bytes)
        assertEquals(source, scope.currentDestination(job, visit("next"), "tech", emptyList()))
        val unit = obj("asset_id" to "other", "asset" to obj("id" to "other"), "version" to 2)
        work.store("/jobs/job", job.adding(unit))
        assertThrows(ServiceError::class.java) {
            work.commitPhoto(review, route, fields, fields["note"])
        }
        assertTrue(work.queue.isEmpty())
        assertFalse(api.storage.records.keys.any { "\nfiles\n" in it })
        assertEquals(fields["note"], work.drafts.obj(route.draft).str("note"))
        assertArrayEquals(bytes, review.preview)
    }

    @Test
    fun inspectionCannotAnswerAfterTheVisitConcludes() {
        val work = ready(inspection = true)
        val tools = VisitTools(route.id, route.context, "unit", work.epoch)
        val source = requireNotNull(visitCapture(tools, visit(inspection = true), 2))
        val scope = PhotoScope(work.epoch, route, PhotoPurpose.Visit(source))
        val capture = PhotoReview().begin(scope)
        val review = capture.complete(requireNotNull(capture.token), scope, bytes)
        assertEquals("inspect", currentCard(visit(inspection = true))?.str("kind"))
        work.store(route.path, visit(inspection = true).put("status", "concluded"))
        assertThrows(ServiceError::class.java) { work.commitPhoto(review, route, fields) }
        assertTrue(work.queue.isEmpty())
        assertEquals(fields["answer-2"], work.drafts.obj(route.draft).str("answer-2"))
        work.store(route.path, visit(inspection = true))
        val row = requireNotNull(work.commitPhoto(review, route, fields).row)
        assertEquals(2, row.obj("body").obj("payload").int("for_card_seq"))
        assertArrayEquals(bytes, work.capture(row))
    }
}
