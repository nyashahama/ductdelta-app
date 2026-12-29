package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class JobReceiptTests {
    @Test
    fun jobActionsRequireTheirOwnStatusAndVersion() {
        val cancel = change("job", "/jobs/job/cancel", obj(), version = 3)
        val reopen =
            change("job", "/jobs/job/reopen", obj("reason" to "Rattle persists"), version = 3)
        val edits = obj("asset_id" to "unit", "assigned_to" to "tech", "reported_fault" to "Rattle")
        val patch = change("job", "/jobs/job", edits, "PATCH", 3)
        val receipt = edits.adding(obj("id" to "job", "version" to 4))
        for ((row, allowed) in
            listOf(
                cancel to listOf("cancelled"),
                reopen to listOf("in_progress"),
                patch to listOf("open", "in_progress"),
            )) {
            for (status in listOf("open", "in_progress", "closed", "cancelled")) {
                val body = receipt.adding(obj("status" to status))
                assertEquals(status in allowed, validReceipt(row, body))
                for (version in listOf(2, 3, 5)) assertFalse(
                    validReceipt(row, body.adding(obj("version" to version)))
                )
                assertFalse(validReceipt(row.adding(obj("if_match" to "3")), body))
            }
        }
        val open = receipt.adding(obj("status" to "open"))
        for (name in edits.keys()) assertFalse(
            validReceipt(patch, open.adding(obj(name to "wrong")))
        )
        assertFalse(
            validReceipt(
                change("job", "/jobs/job/cancel", obj()),
                receipt.adding(obj("status" to "cancelled")),
            )
        )
        // A retried creation can return the current job, even after later actions.
        assertTrue(
            validReceipt(
                change("job", "/jobs", obj("id" to "job")),
                receipt.adding(obj("status" to "closed")),
            )
        )
    }

    @Test
    fun unconfirmedCancellationKeepsCacheAndRetryKeyAcrossRestart() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val open = obj("id" to "job", "version" to 3, "status" to "open", "assigned_to" to "tech")
        val row = change("job", "/jobs/job/cancel", obj(), version = 3)
        work.store("/jobs/job", open)
        work.enqueue(listOf(row))
        val reply = open.adding(obj("version" to 4))
        api.request = { _, body ->
            assertEquals(row.id, body?.rows("mutations")?.single()?.str("idempotency_key"))
            obj("results" to JSONArray().put(obj("id" to row.id, "status" to 200, "body" to reply)))
        }
        work.sync()
        val restored = api.restore()
        assertEquals(listOf(row.id), restored.queue.map { it.id })
        assertEquals(3, restored.cached("/jobs/job").int("version"))
        reply.put("status", "cancelled")
        restored.sync()
        assertTrue(restored.queue.isEmpty())
        assertEquals("cancelled", restored.cached("/jobs/job").str("status"))
    }

    @Test
    fun onlyAnOmittedConclusionTargetCanUseTheServerResolution() {
        val decision =
            obj("event_id" to "decision", "decision" to "reject", "reason" to "Already checked")
        val payload = obj("v" to 1, "card_seq" to 2, "reason" to "Already checked")
        fun matches(sent: Record, returned: Record): Boolean {
            val row = change("visit", "/sessions/visit/conclusion", sent)
            val event =
                obj(
                    "id" to "decision",
                    "kind" to "conclusion_rejected",
                    "actor" to "tech",
                    "seq" to 5,
                    "payload" to returned,
                )
            return validReceipt(
                row,
                obj(
                    "session" to obj("id" to "visit", "status" to "active", "job_id" to "job"),
                    "event" to event,
                ),
            )
        }
        assertTrue(matches(decision, payload))
        assertTrue(matches(decision.adding(obj("card_seq" to 2)), payload))
        assertFalse(matches(decision.adding(obj("card_seq" to 3)), payload))
        assertFalse(matches(decision.adding(obj("card_seq" to "2")), payload))
        assertFalse(matches(decision.adding(obj("decision" to "other")), payload))
        assertFalse(matches(decision, payload.adding(obj("reason" to "Other"))))
        assertFalse(matches(decision, payload.adding(obj("v" to 2))))
        assertFalse(matches(decision, obj("v" to 1, "reason" to "Already checked")))
        for (seq in listOf(0, 1, 5, 6)) assertFalse(
            matches(decision, payload.adding(obj("card_seq" to seq)))
        )
    }

    @Test
    fun legacyAcceptanceDoesNotSupplyACauseWithoutTheReviewedCard() {
        val work = ServiceStub().restore()
        val row =
            change(
                "visit",
                "/sessions/visit/conclusion",
                obj("event_id" to "decision", "decision" to "accept"),
            )
        val summary = obj("id" to "visit", "job_id" to "job", "status" to "concluded")
        val event =
            obj(
                "id" to "decision",
                "kind" to "conclusion_accepted",
                "seq" to 3,
                "actor" to "tech",
                "payload" to obj("v" to 1, "card_seq" to 2),
            )
        assertFalse(validReceipt(row, obj("session" to summary, "event" to event), "tech"))
        val result =
            obj("session" to summary, "event" to event.adding(obj("actor_user_id" to "tech")))
        assertFalse(validReceipt(row, result, "other"))
        assertTrue(validReceipt(row, result, "tech"))
        assertTrue(work.rememberReceipt(row, result))
        val visit = work.cached("/sessions/visit")
        assertEquals(2, visit.rows("events").single().obj("payload").int("card_seq"))
        assertNull(acceptedCause(visit))
    }
}
