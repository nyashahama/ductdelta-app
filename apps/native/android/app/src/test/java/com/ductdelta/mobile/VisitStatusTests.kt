package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class VisitStatusTests {
    private val header =
        obj("id" to "visit", "job_id" to "work", "status" to "active", "step_count" to 2)
    private val events =
        listOf(
            obj(
                "id" to "issue",
                "seq" to 1,
                "kind" to "symptom",
                "payload" to obj("text" to "Rattle"),
            ),
            obj(
                "id" to "check",
                "seq" to 2,
                "kind" to "step_card",
                "payload" to obj("step_number" to 1, "card" to obj("kind" to "ask")),
            ),
            obj(
                "id" to "answer",
                "seq" to 3,
                "kind" to "answer",
                "payload" to obj("for_card_seq" to 2, "text" to "Yes"),
            ),
            obj(
                "id" to "proposal",
                "seq" to 4,
                "kind" to "step_card",
                "payload" to obj("step_number" to 2, "card" to obj("kind" to "conclude")),
            ),
        )
    private val concluded =
        header.adding(obj("status" to "concluded", "events" to JSONArray(events)))

    @Test
    fun rejectionReceiptSurvivesDelayedConclusionReadAndRestart() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val path = "/sessions/visit"
        work.store(path, concluded)
        val row =
            change(
                "visit",
                "$path/conclusion",
                obj(
                    "event_id" to "reject",
                    "decision" to "reject",
                    "card_seq" to 4,
                    "reason" to "Already checked",
                ),
            )
        val rejected =
            obj(
                "id" to "reject",
                "seq" to 5,
                "kind" to "conclusion_rejected",
                "actor" to "tech",
                "actor_user_id" to "tech",
                "payload" to obj("v" to 1, "card_seq" to 4, "reason" to "Already checked"),
            )
        service.request = { _, _ ->
            assertTrue(work.rememberReceipt(row, obj("session" to header, "event" to rejected)))
            assertTrue(awaitingCheck(work.cached(path)))
            concluded
        }
        val saved = work.get(path)
        assertEquals("active", saved.str("status"))
        assertEquals(events.map { it.id } + "reject", saved.rows("events").map { it.id })
        assertTrue(awaitingCheck(service.restore().cached(path)))
    }

    @Test
    fun alternativeAndCorrectionReopenUntilTheNextProposal() {
        val feedback =
            obj(
                "id" to "feedback",
                "seq" to 5,
                "kind" to "feedback",
                "payload" to obj("for_card_seq" to 4, "request_alternative" to true),
            )
        val correction =
            obj(
                "id" to "edit",
                "seq" to 5,
                "kind" to "correction",
                "payload" to
                    obj(
                        "corrects_seq" to 3,
                        "replacement" to obj("for_card_seq" to 2, "text" to "No"),
                    ),
            )
        val next =
            obj(
                "id" to "next",
                "seq" to 6,
                "kind" to "step_card",
                "payload" to obj("step_number" to 3, "card" to obj("kind" to "conclude")),
            )
        for (event in listOf(feedback, correction)) {
            val active = header.adding(obj("events" to JSONArray(events + event)))
            assertTrue(awaitingCheck(mergeVisit(concluded, active)))
            assertTrue(awaitingCheck(mergeVisit(active, concluded)))
            val proposal =
                concluded.adding(
                    obj("events" to JSONArray(events + event + next), "step_count" to 3)
                )
            assertEquals("concluded", mergeVisit(active, proposal).str("status"))
            assertEquals("concluded", mergeVisit(proposal, active).str("status"))
        }
    }

    @Test
    fun earlierActiveReadAndLateReceiptCannotUndoAnEnd() {
        val earlier = header.adding(obj("events" to JSONArray(events.take(3)), "step_count" to 1))
        assertEquals("concluded", mergeVisit(concluded, earlier).str("status"))
        // A replayed start can confirm the second step before the log arrives.
        val summary = header.adding(obj("status" to "concluded"))
        assertEquals("concluded", mergeVisit(summary, earlier).str("status"))
        for (status in listOf("closed", "abandoned")) {
            val ended = concluded.adding(obj("status" to status))
            assertEquals(status, mergeVisit(ended, earlier).str("status"))
            assertEquals(
                status,
                mergeVisit(concluded, summary.adding(obj("status" to status))).str("status"),
            )
        }
    }
}
