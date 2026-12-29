package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class HoldReceiptTests {
    private val path = "/sessions/visit"
    private val note = event("visit", "note", obj("text" to "Fan stalled"))
    private val summary =
        obj("id" to "visit", "job_id" to "job", "status" to "active", "step_count" to 1)
    private val stop =
        obj(
            "kind" to "ask",
            "seq" to 2,
            "step_number" to 1,
            "for_seq" to 1,
            "escalation" to true,
            "technician_stopped" to true,
        )

    private fun visit(proposal: Boolean = false): Record {
        val citation =
            obj("source" to "page", "id" to "page", "claim" to "Fan motor", "verified" to true)
        val card =
            obj(
                "kind" to "inspect",
                "title" to "Motor",
                "instruction" to "Check the motor",
                "citations" to JSONArray().put(citation),
            )
        if (proposal) {
            card.put("kind", "conclude")
            card.put(
                "conclusion",
                obj("cause" to "Fan motor", "action" to "Replace motor", "confidence" to 0.8),
            )
        }
        val payload =
            obj(
                "card" to card,
                "step_number" to 1,
                "for_seq" to 1,
                "validation" to
                    obj(
                        "evidence_reviewed" to true,
                        "unverified_claims" to false,
                        "escalation" to false,
                    ),
            )
        val events =
            JSONArray()
                .put(obj("id" to "issue", "seq" to 1, "kind" to "symptom"))
                .put(obj("id" to "step", "seq" to 2, "kind" to "step_card", "payload" to payload))
        return summary.adding(
            obj("status" to (if (proposal) "concluded" else "active"), "events" to events)
        )
    }

    private val receipt =
        obj(
            "id" to note.id,
            "status" to 201,
            "body" to
                obj(
                    "session" to summary,
                    "event" to
                        note
                            .obj("body")
                            .adding(obj("seq" to 4, "actor" to "tech", "actor_user_id" to "tech")),
                    "position" to "card",
                    "card" to stop,
                ),
        )

    @Test
    fun remoteStopOnNoteHidesCachedCheckAfterFailedRefreshAndRestart() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val cached = visit()
        work.store(path, cached)
        work.enqueue(listOf(note))
        assertNotNull(currentCard(work.displayVisit(cached)))
        api.request = { url, _ ->
            if (url != "/sync") throw IOException()
            obj("results" to JSONArray().put(receipt))
        }
        work.sync()
        for (state in listOf(work, api.restore())) {
            assertTrue(state.queue.isEmpty())
            val saved = state.get(path)
            assertTrue(saved.flag("saved"))
            assertEquals(
                listOf("issue", "step", note.obj("body").id),
                saved.rows("events").map { it.id },
            )
            assertNull(currentCard(state.displayVisit(saved)))
            assertNull(currentCard(state.displayVisit(cached, readOnly = true)))
            assertNotNull(currentCard(state.displayVisit(cached.adding(obj("id" to "other")))))
        }
        assertNotNull(currentCard(api.restore("other").displayVisit(cached)))
    }

    @Test
    fun replayedDecisionCannotRestoreAnUnsafeCause() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val cached = visit(proposal = true)
        val row =
            change(
                "visit",
                "/sessions/visit/conclusion",
                obj("event_id" to "accepted", "decision" to "accept", "card_seq" to 2),
            )
        work.store(path, cached)
        work.enqueue(listOf(row))
        assertEquals("Fan motor", acceptedCause(work.displayVisit(cached)))
        val decision =
            obj(
                "id" to "accepted",
                "seq" to 3,
                "actor" to "tech",
                "actor_user_id" to "tech",
                "kind" to "conclusion_accepted",
                "payload" to obj("v" to 1, "card_seq" to 2),
            )
        val body =
            obj(
                "session" to summary.adding(obj("status" to "concluded")),
                "event" to decision,
                "position" to "concluded",
                "card" to stop,
            )
        api.request = { _, _ ->
            obj("results" to JSONArray().put(obj("id" to row.id, "status" to 200, "body" to body)))
        }
        work.sync()
        val again = api.restore()
        assertTrue(again.queue.isEmpty())
        val held = again.displayVisit(again.cached(path))
        assertTrue(held.rows("events").any(::safetyStop))
        assertNull(acceptedCause(held))
    }

    @Test
    fun stopCommitsBeforeTheVisitCacheAndSurvivesRetry() = runBlocking {
        val api = ServiceStub()
        val initial = api.restore()
        initial.store(path, visit())
        initial.enqueue(listOf(note))
        val disk =
            object : Storage {
                var failedSuffix = "\nwork"

                override fun read(key: String) = api.storage.read(key)

                override fun clear(scope: String) = api.storage.clear(scope)

                override fun write(key: String, bytes: ByteArray?) {
                    if (key.endsWith(failedSuffix)) throw IOException("Storage full")
                    api.storage.write(key, bytes)
                }
            }
        val work = Workspace(api.origin, api, disk).apply { restore() }
        // No network handoff until the attempt is durable.
        api.request = { _, _ -> error("Unrecorded attempt") }
        assertTrue(runCatching { work.sync() }.exceptionOrNull() is IOException)
        assertFalse(work.queue.single().flag("awaiting_confirmation"))
        for (suffix in listOf("\nwork", path)) {
            disk.failedSuffix = "unused"
            api.request = { _, _ ->
                disk.failedSuffix = suffix
                obj("results" to JSONArray().put(receipt))
            }
            assertTrue(runCatching { work.sync() }.exceptionOrNull() is IOException)
            assertNull(currentCard(work.displayVisit(visit())))
            assertEquals(listOf("issue", "step"), work.cached(path).rows("events").map { it.id })
        }
        val again = api.restore()
        assertEquals(listOf(note.id), again.queue.map { it.id })
        assertNull(currentCard(again.displayVisit(again.cached(path))))
        again.sync()
        assertTrue(again.queue.isEmpty())
        assertNull(currentCard(again.displayVisit(again.cached(path))))
    }

    @Test
    fun receiptArrivingAfterLoginChangedCannotSetAHold() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.enqueue(listOf(note))
        api.request = { _, _ ->
            api.restore("other")
            work.restore()
            obj("results" to JSONArray().put(receipt))
        }
        assertTrue(runCatching { work.sync() }.exceptionOrNull() is CancellationException)
        assertNotNull(currentCard(work.displayVisit(visit())))
        val original = api.restore()
        assertEquals(listOf(note.id), original.queue.map { it.id })
        assertNotNull(currentCard(original.displayVisit(visit())))
    }

    @Test
    fun onlyUniqueMatchingReceiptsCanStopAVisit() = runBlocking {
        val body = receipt.obj("body")
        fun changed(fields: Record) = listOf(receipt.adding(obj("body" to body.adding(fields))))
        for (results in
            listOf(
                listOf(receipt, receipt),
                changed(obj("session" to summary.adding(obj("job_id" to "wrong")))),
                changed(obj("event" to body.obj("event").adding(obj("actor_user_id" to "other")))),
                changed(obj("event" to body.obj("event").adding(obj("id" to "wrong")))),
            )) {
            val api = ServiceStub()
            val work = api.restore()
            work.store(path, visit())
            work.enqueue(listOf(note))
            api.request = { _, _ -> obj("results" to JSONArray(results)) }
            work.sync()
            val again = api.restore()
            assertEquals(listOf(note.id), again.queue.map { it.id })
            assertNotNull(currentCard(again.displayVisit(again.cached(path))))
        }
    }
}
