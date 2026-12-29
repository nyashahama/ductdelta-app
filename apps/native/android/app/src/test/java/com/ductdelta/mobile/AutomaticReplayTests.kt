package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class AutomaticReplayTests {
    @Test
    fun automaticTriggerWaitsButExplicitRetryReusesTheMutation() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val row = event("visit", "note", obj("text" to "Check fan"))
        work.enqueue(listOf(row))
        var attempts = 0
        api.request = { path, body ->
            assertEquals("/sync", path)
            assertEquals(row.id, body?.rows("mutations")?.first()?.id)
            attempts++
            obj("results" to JSONArray())
        }
        work.sync(interrupt = false)
        assertEquals(1, attempts)
        assertFalse(work.replayDue)
        work.sync(interrupt = false)
        assertEquals(1, attempts)
        assertEquals(0, work.retryIn())
        work.sync()
        assertEquals(2, attempts)
        assertEquals(row.id, work.queue.first().id)
    }

    @Test
    fun unconfirmedSendSurvivesRestartWithoutChangingTheWireRequest() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val first = event("visit", "note", obj("text" to "Changed filter"))
        val later = event("visit", "note", obj("text" to "Checked fan"))
        val ids = listOf(first.id, later.id)
        work.enqueue(listOf(first, later))
        assertFalse(work.queue[0].flag("awaiting_confirmation"))
        api.request = { _, body ->
            val pending = api.restore()
            assertTrue(pending.queue.all { it.flag("awaiting_confirmation") })
            val mutations = requireNotNull(body).rows("mutations")
            assertEquals(ids, mutations.map { it.id })
            assertTrue(mutations.none { it.has("awaiting_confirmation") })
            throw java.io.IOException()
        }
        assertTrue(runCatching { work.sync() }.isFailure)
        val again = api.restore()
        assertTrue(again.queue.all { it.flag("awaiting_confirmation") })
        api.request = { _, body ->
            val mutations = requireNotNull(body).rows("mutations")
            assertEquals(ids, mutations.map { it.id })
            assertTrue(mutations.none { it.has("awaiting_confirmation") })
            obj(
                "results" to
                    JSONArray(
                        listOf(
                            obj("id" to first.id, "status" to 409),
                            obj("id" to later.id, "status" to 424),
                        )
                    )
            )
        }
        again.sync()
        val saved = api.restore()
        assertEquals(ids, saved.queue.map { it.id })
        assertEquals(409, saved.queue.first().int("status"))
        assertFalse(saved.queue.any { it.flag("awaiting_confirmation") })
    }

    @Test
    fun retryAfterDoesNotEndAtTheNextWholeSecond() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.enqueue(listOf(event("visit", "note", obj("text" to "Saved"))))
        api.request = { _, _ -> throw ServiceError(429, "Slow down", 7) }
        val before = System.currentTimeMillis()
        assertTrue(runCatching { work.sync() }.isFailure)
        val scope = profileScope(work.origin, work.profile)
        val saved = api.storage.record(scope + "\nwork")
        assertTrue(saved.optLong("retry_at_ms") >= before + 7000)
        val again = api.restore()
        api.request = { _, _ -> error("Server wait was bypassed") }
        again.sync()
        assertFalse(again.replayDue)
    }
}
