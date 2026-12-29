package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class EndedLogTests {
    private val visit =
        obj(
            "id" to "visit",
            "job_id" to "job",
            "status" to "active",
            "created_at" to "2026-09-08T08:00:00Z",
            "step_count" to 2,
        )
    private val row =
        change(
            "visit",
            "/sessions/visit/abandon",
            obj("event_id" to "end", "reason" to "escalated", "note" to "Called lead"),
        )
    private val time = "2026-09-08T09:00:00Z"
    private val job =
        obj(
            "id" to "job",
            "assigned_to" to "tech",
            "asset_id" to "replacement",
            "version" to 3,
            "status" to "in_progress",
            "session" to visit,
        )
    private val header = visit.adding(obj("status" to "abandoned", "events" to JSONObject.NULL))
    private val end =
        obj(
            "id" to "end",
            "seq" to 4,
            "actor" to "tech",
            "actor_user_id" to "tech",
            "kind" to "abandoned",
            "created_at" to time,
            "payload" to obj("v" to 1, "reason" to "escalated", "note" to "Called lead"),
        )
    private val receipt =
        header.adding(
            obj(
                "event" to end,
                "equipment_at_start" to obj("id" to "original", "serial" to "OLD-7"),
            )
        )

    @Test
    fun syncRetainsSafetyAndOriginalLogInOfflineWorkday() = runBlocking {
        for (source in listOf("hold", "event", "index")) {
            val api = ServiceStub()
            val work = api.restore()
            val current = job.adding(obj())
            val events = mutableListOf(obj("id" to "first", "seq" to 1, "kind" to "symptom"))
            if (source == "hold") {
                work.enqueue(
                    listOf(
                        event(
                            "visit",
                            "feedback",
                            obj("reason" to "unsafe_suggestion", "for_card_seq" to 2),
                        )
                    )
                )
                work.discard("visit")
            } else if (source == "event") {
                events.add(
                    obj(
                        "id" to "stop",
                        "seq" to 3,
                        "kind" to "skip",
                        "payload" to obj("reason" to "unsafe"),
                    )
                )
            } else {
                current.put("session", visit.adding(obj("status" to "abandoned")))
                current.put(
                    "ended_diagnoses",
                    JSONArray()
                        .put(obj("id" to "visit", "job_id" to "job", "safety_reported" to true)),
                )
            }
            work.store(dayPath, obj("items" to JSONArray().put(current)))
            work.store("/sessions/visit", visit.adding(obj("events" to JSONArray(events))))
            work.enqueue(listOf(row))
            api.request = { _, _ ->
                obj(
                    "results" to
                        JSONArray().put(obj("id" to row.id, "status" to 200, "body" to receipt))
                )
            }
            work.sync()
            val restarted = api.restore()
            assertTrue(restarted.queue.isEmpty())
            assertEquals("visit", safetyLog(restarted.cached("/jobs/job"))?.id)
            assertTrue(restarted.rememberReceipt(row, receipt))
            assertTrue(restarted.rememberReceipt(row, header))
            val saved = api.restore()
            val day = saved.cached(dayPath).rows("items").single()
            assertEquals(1, day.rows("ended_diagnoses").size)
            val log = checkNotNull(safetyLog(day))
            assertEquals(time, log.str("ended_at"))
            assertEquals("escalated", log.str("reason"))
            assertFalse(log.has("note"))
            assertFalse(day.obj("session").has("event"))
            assertEquals("abandoned", day.obj("session").str("status"))
            assertEquals("replacement", day.str("asset_id"))
            val stored = saved.cached("/sessions/visit")
            assertEquals("OLD-7", stored.obj("equipment_at_start").str("serial"))
            assertEquals(events.map { it.id } + "end", stored.rows("events").map { it.id })
        }
    }

    @Test
    fun lateRepliesKeepNewerSessionAndDoNotReviveAnIndexedEnd() {
        val api = ServiceStub()
        val work = api.restore()
        val live = visit.adding(obj("id" to "live", "created_at" to "2026-09-08T10:00:00Z"))
        val prior =
            obj(
                "id" to "prior",
                "job_id" to "job",
                "reason" to "other",
                "ended_at" to "2026-09-08T07:00:00Z",
            )
        work.store(
            "/jobs/job",
            job.adding(obj("session" to live, "ended_diagnoses" to JSONArray().put(prior))),
        )
        work.store("/sessions/visit", visit)
        assertTrue(work.rememberReceipt(row, receipt))
        for (id in listOf("visit", "prior", "unrelated")) {
            val start =
                change(
                    id,
                    "/sessions",
                    obj("id" to id, "job_id" to "job", "expected_asset_id" to "replacement"),
                )
            assertTrue(
                work.rememberReceipt(
                    start,
                    obj("session" to visit.adding(obj("id" to id, "step_count" to 0))),
                )
            )
            assertEquals("live", work.cached("/jobs/job").obj("session").id)
        }
        val saved = api.restore()
        assertEquals(
            listOf("visit", "prior"),
            saved.cached("/jobs/job").rows("ended_diagnoses").map { it.id },
        )
        assertEquals("abandoned", saved.cached("/sessions/prior").str("status"))
        assertEquals(2, saved.cached("/sessions/visit").int("step_count"))
        assertEquals("original", saved.cached("/sessions/visit").obj("equipment_at_start").id)
    }

    @Test
    fun verifyEndBeforeAcknowledgingAndRespectDeniedVisit() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/jobs/job", job)
        work.store("/sessions/visit", visit)
        assertTrue(validReceipt(row, header, "tech"))
        assertFalse(validReceipt(row, visit, "tech"))
        assertFalse(validReceipt(row, header.adding(obj("event" to JSONObject.NULL)), "tech"))
        for (change in
            listOf(
                obj("id" to "wrong"),
                obj("seq" to 1),
                obj("actor_user_id" to "other"),
                obj("kind" to "note"),
                obj("payload" to obj("v" to 1, "reason" to "escalated", "note" to "Other")),
            )) {
            assertFalse(
                validReceipt(row, header.adding(obj("event" to end.adding(change))), "tech")
            )
        }
        assertFalse(work.rememberReceipt(row, receipt.adding(obj("job_id" to "other"))))
        api.request = { _, _ -> throw ServiceError(403, "Denied") }
        try {
            work.get("/sessions/visit")
            fail()
        } catch (_: ServiceError) {}
        work.rememberReceipt(row, receipt)
        val saved = api.restore()
        assertEquals(0, saved.cached("/sessions/visit").length())
        assertTrue(saved.cached("/jobs/job").rows("ended_diagnoses").isEmpty())
        assertEquals(0, saved.cached("/jobs/job").obj("session").length())
    }
}
