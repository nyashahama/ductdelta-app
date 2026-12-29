package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class DuplicateReceiptTests {
    private fun accepted(note: Record): Record {
        val visit = obj("id" to note.str("resource_id"), "job_id" to "job", "status" to "active")
        val answer =
            note.obj("body").adding(obj("seq" to 2, "actor" to "tech", "actor_user_id" to "tech"))
        return obj(
            "id" to note.id,
            "status" to 201,
            "body" to obj("session" to visit, "event" to answer),
        )
    }

    @Test
    fun duplicateReceiptsLeaveTheOriginalNotePendingAndCacheUnchanged() = runBlocking {
        val note = event("visit", "note", obj("text" to "Check fan"))
        val success = accepted(note)
        val invalid = success.adding(obj("body" to obj()))
        val refusal = obj("id" to note.id, "status" to 409)
        val pairs =
            listOf(
                listOf(success, refusal),
                listOf(refusal, success),
                listOf(invalid, refusal),
                listOf(refusal, invalid),
                listOf(success, invalid),
                listOf(invalid, success),
                listOf(invalid, invalid),
                listOf(success, success),
                listOf(refusal, refusal),
            )
        for (results in pairs) {
            val api = ServiceStub()
            val work = api.restore()
            val path = "/sessions/visit"
            work.store(path, success.obj("body").obj("session"))
            val before = work.cached(path).toString()
            work.enqueue(listOf(note))
            var attempts = 0
            api.request = { url, body ->
                assertEquals("/sync", url)
                assertEquals(listOf(note.id), body?.rows("mutations")?.map { it.id })
                assertEquals(1, ++attempts)
                obj("results" to JSONArray(results))
            }
            work.sync(interrupt = false)
            work.sync(interrupt = false)
            assertEquals(1, attempts)
            val restored = api.restore()
            for (state in listOf(work, restored)) {
                val pending = state.queue.single()
                assertEquals(note.id, pending.id)
                assertTrue(pending.flag("awaiting_confirmation"))
                assertEquals(note.obj("body").id, pending.obj("body").id)
                assertEquals(note.str("idempotency_key"), pending.str("idempotency_key"))
                assertFalse(pending.has("error") || pending.has("status"))
                assertEquals(listOf(note.id), sendable(state.queue).map { it.id })
                assertEquals(before, state.cached(path).toString())
            }
            api.request = { _, _ -> obj("results" to JSONArray().put(success)) }
            restored.sync(interrupt = false)
            assertTrue(restored.queue.isEmpty())
            assertEquals(
                listOf(note.obj("body").id),
                restored.cached(path).rows("events").map { it.id },
            )
        }
    }

    @Test
    fun rejectedBatchWithHeldDependantsDoesNotDelayAnotherVisit() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val blocked = List(25) { event("visit", "note", obj("text" to "Reading $it")) }
        val other = event("other", "note", obj("text" to "Check pump"))
        work.enqueue(blocked + other)
        val batches = mutableListOf<List<String>>()
        api.request = { path, body ->
            assertEquals("/sync", path)
            batches.add(body?.rows("mutations").orEmpty().map { it.id })
            val results =
                if (batches.size == 1) {
                    blocked.mapIndexed { index, row ->
                        obj("id" to row.id, "status" to (if (index == 0) 409 else 424))
                    }
                } else {
                    assertEquals(2, batches.size)
                    listOf(accepted(other))
                }
            obj("results" to JSONArray(results))
        }
        work.sync(interrupt = false)
        assertEquals(listOf(blocked.map { it.id }, listOf(other.id)), batches)
        val restored = api.restore()
        assertEquals(blocked.map { it.id }, restored.queue.map { it.id })
        assertEquals(409, restored.queue.first().int("status"))
        assertTrue(restored.queue.drop(1).none { it.has("error") || it.has("status") })
        assertTrue(sendable(restored.queue).isEmpty())
        assertEquals(
            listOf(other.obj("body").id),
            restored.cached("/sessions/other").rows("events").map { it.id },
        )
    }
}
