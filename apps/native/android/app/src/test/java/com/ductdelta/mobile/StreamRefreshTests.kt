package com.ductdelta.mobile

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class StreamRefreshTests {
    private val route = Route(Page.VISIT, "visit", "job")
    private val issue =
        obj("id" to "issue", "seq" to 1, "kind" to "symptom", "payload" to obj("text" to "Rattle"))
    private val waiting =
        obj(
            "id" to "visit",
            "job_id" to "job",
            "status" to "active",
            "events" to JSONArray().put(issue),
        )
    private val step =
        json(
            """{"id":"card","seq":2,"kind":"step_card","payload":{"step_number":1,"for_seq":1,
        "card":{"kind":"inspect","title":"Check","instruction":"Read the display","safety":[],
          "citations":[{"source":"page","id":"page","claim":"Example","verified":true}]},
        "validation":{"evidence_reviewed":true,"unverified_claims":false,"escalation":false}}}"""
        )
    private val next =
        waiting.adding(obj("events" to JSONArray(listOf(issue, step)), "step_count" to 1))

    @Test
    fun cardArrivesWhileVisitIsStillLoadingHelp() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        var streamed = false
        api.request = { path, _ ->
            when (path) {
                route.path -> if (streamed) next else waiting
                route.path + "/help" -> {
                    started.complete(Unit)
                    release.await()
                    obj("requests" to JSONArray())
                }
                else -> error("Unexpected request $path")
            }
        }
        api.stream = { id, cursor, _ ->
            assertEquals("visit", id)
            assertEquals(1, cursor)
            streamed = true
        }
        val record = work.get(route.path)
        val help = async { work.get(route.path + "/help") }
        started.await()
        val stream = StreamRefresh(route, work.epoch)
        var deferred: StreamRefresh? = null
        work.observeVisit(route.id, route.context, record, {}) { data ->
            if (help.isActive && stream.advances(data, record)) deferred = stream
        }
        val refresh = requireNotNull(deferred)
        assertNull(refresh.latest(work, route, record, busy = help.isActive))
        assertTrue(awaitingCheck(record))
        release.complete(Unit)
        help.await()
        val visible = requireNotNull(refresh.latest(work, route, record, busy = help.isActive))
        assertEquals(2, currentCard(visible)?.int("seq"))
        assertFalse(awaitingCheck(visible))
    }

    @Test
    fun deferredReadUsesLatestReceiptAndRespectsRefusal() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val refresh = StreamRefresh(route, work.epoch)
        work.store(route.path, next)
        val note =
            obj(
                "id" to "note",
                "seq" to 3,
                "kind" to "note",
                "payload" to obj("text" to "Display off"),
            )
        work.store(route.path, waiting.adding(obj("events" to JSONArray().put(note))))
        val visible = requireNotNull(refresh.latest(work, route, waiting, busy = false))
        assertEquals(listOf("issue", "card", "note"), visible.rows("events").map { it.id })
        api.request = { _, _ -> throw ServiceError(403, "No access") }
        try {
            work.get(route.path)
            fail()
        } catch (e: ServiceError) {
            assertEquals(403, e.status)
        }
        assertNull(refresh.latest(work, route, waiting, busy = false))
    }

    @Test
    fun deferredReadCannotRevertAnAnswerOrCrossVisits() {
        val work = ServiceStub().restore()
        work.store(route.path, next)
        val refresh = StreamRefresh(route, work.epoch)
        val answer =
            obj(
                "id" to "reply",
                "seq" to 3,
                "kind" to "answer",
                "payload" to obj("text" to "Off", "for_card_seq" to 2),
            )
        val advanced = next.adding(obj("events" to JSONArray(next.rows("events") + answer)))
        assertNull(refresh.latest(work, route, advanced, busy = false))
        assertNull(refresh.latest(work, Route(Page.VISIT, "visit", "other"), waiting, busy = false))
        assertNull(refresh.latest(work, route, waiting.adding(obj("id" to "other")), busy = false))
        assertNull(StreamRefresh(route, work.epoch - 1).latest(work, route, waiting, busy = false))
        work.enqueue(listOf(event("visit", "answer", answer.obj("payload"))))
        assertNull(refresh.latest(work, route, waiting, busy = false))
    }
}
