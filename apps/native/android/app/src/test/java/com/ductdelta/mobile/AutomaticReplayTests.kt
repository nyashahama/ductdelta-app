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
