package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ObservationReceiptTests {
    private fun receipt(row: Record, payload: Record): Record {
        val saved =
            row.obj("body").adding(
                obj("seq" to 6, "actor" to "tech", "actor_user_id" to "tech", "payload" to payload)
            )
        val session = obj("id" to "visit", "job_id" to "job", "status" to "active")
        return obj("session" to session, "event" to saved)
    }

    @Test
    fun theSameIDAndCardDoNotConfirmADifferentObservation() {
        val pairs =
            listOf(
                Triple("answer", obj("choice" to "Yes"), obj("choice" to "No")),
                Triple("answer", obj("text" to "Slow"), obj("text" to "Stopped")),
                Triple("skip", obj("reason" to "no_tool"), obj("reason" to "no_access")),
                Triple("feedback", obj("reason" to "unsafe_suggestion", "note" to "Hot"), obj("note" to "Cold")),
                Triple(
                    "feedback",
                    obj("reason" to "other", "request_alternative" to true),
                    obj("request_alternative" to 1),
                ),
                Triple(
                    "reading",
                    obj("quantity" to obj("value" to 20, "unit" to "degC")),
                    obj("quantity" to obj("value" to 21, "unit" to "degC")),
                ),
            )
        for ((kind, fields, change) in pairs) {
            val row = event("visit", kind, fields.adding(obj("for_card_seq" to 2)))
            val sent = row.obj("body").obj("payload")
            assertTrue(kind, validReceipt(row, receipt(row, sent)))
            assertFalse(kind, validReceipt(row, receipt(row, sent.adding(change))))
            assertFalse(kind, validReceipt(row, receipt(row, sent.adding(obj("v" to 2)))))
        }
    }

    @Test
    fun wrongAnswerStaysInTheJournalUntilAMatchingRetry() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val row = event("visit", "answer", obj("for_card_seq" to 2, "text" to "Slow"))
        work.enqueue(listOf(row))
        val sent = row.obj("body").obj("payload")
        fun response(value: Record): Record {
            val result = obj("id" to row.id, "status" to 201, "body" to receipt(row, value))
            return obj("results" to JSONArray().put(result))
        }
        api.request = { _, _ -> response(sent.adding(obj("text" to "Stopped"))) }
        work.sync()
        val again = api.restore()
        assertEquals(listOf(row.id), again.queue.map { it.id })
        assertTrue(again.queue.single().flag("awaiting_confirmation"))
        assertEquals(0, again.cached("/sessions/visit").length())
        api.request = { _, body ->
            assertEquals(row.obj("body").id, body?.rows("mutations")?.first()?.obj("body")?.id)
            response(sent)
        }
        again.sync()
        val saved = api.restore()
        assertTrue(saved.queue.isEmpty())
        assertEquals("Slow", saved.cached("/sessions/visit").rows("events").single().obj("payload").str("text"))
    }

    @Test
    fun correctionConfirmsTheResolvedTargetAndReplacement() {
        val replacement = obj("v" to 1, "for_card_seq" to 2, "text" to "Stopped")
        val row = event(
            "visit", "correction",
            obj("corrects_seq" to 3, "expected_result_id" to "last", "replacement" to replacement),
        )
        val resolved =
            obj("v" to 1, "corrects_seq" to 3, "expected_result_seq" to 4, "replacement" to replacement)
        assertTrue(validReceipt(row, receipt(row, resolved)))
        assertFalse(validReceipt(row, receipt(row, resolved.adding(obj("corrects_seq" to 5)))))
        assertFalse(validReceipt(row, receipt(row, resolved.adding(obj("expected_result_seq" to 6)))))
        val wrong = resolved.adding(obj("replacement" to replacement.adding(obj("text" to "Running"))))
        assertFalse(validReceipt(row, receipt(row, wrong)))
    }

    @Test
    fun resolvedIDsMustAgreeWithTheSavedLog() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val value = obj("v" to 1, "for_card_seq" to 2, "text" to "Slow")
        val original = obj("id" to "original", "seq" to 3, "kind" to "answer", "payload" to value)
        val row = event(
            "visit", "correction",
            obj("corrects_event_id" to "original", "expected_result_id" to "original", "replacement" to value),
        )
        val session = receipt(row, obj()).obj("session").put("events", JSONArray().put(original))
        work.store("/sessions/visit", session)
        work.enqueue(listOf(row))
        for ((target, expected) in listOf(4 to 4, 3 to 4, 3 to 3)) {
            val payload = obj(
                "v" to 1, "corrects_seq" to target, "expected_result_seq" to expected,
                "replacement" to value,
            )
            val body = receipt(row, payload)
            val reply = obj("id" to row.id, "status" to 201, "body" to body)
            api.request = { _, _ -> obj("results" to JSONArray().put(reply)) }
            val again = api.restore()
            again.sync()
            val confirmed = target == 3 && expected == 3
            assertEquals(confirmed, again.queue.isEmpty())
            assertEquals(if (confirmed) 2 else 1, again.cached("/sessions/visit").rows("events").size)
        }
    }
}
