package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class RefusedEventTests {
    @Test
    fun discardStaleAnswerKeepsPhotoAndNoteThroughRelaunchAndReplay() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val draft = Route(Page.VISIT, "v", "job").draft
        val answer = event("v", "answer", obj("for_card_seq" to 2, "text" to "No"))
        val photo = event("v", "photo", obj("caption" to "Panel"))
        val note = event("v", "note", obj("text" to "Private"))
        val bytes = "panel".toByteArray()
        work.enqueueWithCapture(listOf(answer, photo, note), photo.id, bytes, "photo")
        work.saveDraft(draft, obj("note" to "Unfinished"))
        api.put = { data, _ -> assertArrayEquals(bytes, data) }
        api.request = { path, body ->
            if (path == "/uploads") obj("key" to "panel")
            else {
                val sent = requireNotNull(body).rows("mutations")
                assertEquals(listOf(answer.id, photo.id, note.id), sent.map { it.id })
                obj(
                    "results" to
                        JSONArray(
                            sent.map {
                                obj("id" to it.id, "status" to if (it.id == answer.id) 409 else 424)
                            }
                        )
                )
            }
        }
        work.sync()
        assertTrue(sendable(work.queue).isEmpty())
        val review = requireNotNull(work.refusedEvent(work.queue.first()))
        work.discardRefusedEvent(review)
        assertThrows(ServiceError::class.java) { work.discardRefusedEvent(review) }
        val again = api.restore()
        assertEquals(listOf(photo.id, note.id), again.queue.map { it.id })
        assertArrayEquals(bytes, again.capture(photo))
        assertEquals("Unfinished", again.drafts.obj(draft).str("note"))
        api.request = { path, body ->
            assertEquals("/sync", path)
            val sent = requireNotNull(body).rows("mutations")
            assertEquals(listOf(photo.id, note.id), sent.map { it.id })
            assertEquals("panel", captureKey(sent[0]))
            assertEquals("Private", sent[1].obj("body").obj("payload").str("text"))
            val results =
                sent.mapIndexed { i, row ->
                    val saved = row.obj("body").adding(obj("seq" to 4 + i, "actor" to "tech"))
                    val receipt =
                        obj(
                            "session" to obj("id" to "v", "job_id" to "job", "status" to "active"),
                            "event" to saved,
                        )
                    obj("id" to row.id, "status" to 201, "body" to receipt)
                }
            obj("results" to JSONArray(results))
        }
        again.sync()
        assertTrue(again.queue.isEmpty())
        assertEquals("Unfinished", again.drafts.obj(draft).str("note"))
    }

    @Test
    fun onlyReviewedFileIsRemovedAndOnlyItsHeldObservationsResume() {
        val api = ServiceStub()
        val work = api.restore()
        val rejected = obj("status" to 409, "error" to "Changed")
        val held = obj("status" to 424, "error" to "Held")
        val photo = event("v", "photo", obj("key" to "old")).adding(rejected)
        val audio = event("v", "audio", obj("duration_ms" to 1300)).adding(held)
        val other = event("w", "note", obj("text" to "Other")).adding(held)
        val next = event("v", "note", obj("text" to "Check")).adding(rejected)
        val last = event("v", "note", obj("text" to "Later")).adding(held)
        work.enqueueWithCapture(listOf(photo, other), photo.id, byteArrayOf(1), "photo")
        work.enqueueWithCapture(listOf(audio, next, last), audio.id, byteArrayOf(2), "audio")
        work.discardRefusedEvent(requireNotNull(work.refusedEvent(work.queue.first())))
        val again = api.restore()
        val files = profileScope(work.origin, work.profile) + "\nfiles\n"
        assertNull(api.storage.read(files + photo.id))
        assertArrayEquals(byteArrayOf(2), again.capture(audio))
        assertEquals(listOf(other.id, audio.id, next.id, last.id), again.queue.map { it.id })
        assertEquals(listOf(424, 0, 409, 424), again.queue.map { it.int("status") })
        assertEquals(listOf(audio.id), sendable(again.queue).map { it.id })
    }

    @Test
    fun confirmationRechecksOwnerLoginRefusalAndDependencies() {
        val api = ServiceStub()
        val work = api.restore()
        val answer = event("v", "answer", obj("for_card_seq" to 2, "text" to "No"))
        val refused = answer.adding(obj("status" to 422, "error" to "Check"))
        work.enqueue(listOf(refused))
        val review = requireNotNull(work.refusedEvent(refused))
        val other = api.restore("other")
        other.enqueue(listOf(refused))
        assertThrows(ServiceError::class.java) { other.discardRefusedEvent(review) }
        val again = api.restore()
        again.restore()
        assertThrows(ServiceError::class.java) { again.discardRefusedEvent(review) }
        val current = requireNotNull(again.refusedEvent(refused))
        again.retry(answer.id)
        assertThrows(ServiceError::class.java) { again.discardRefusedEvent(current) }
        assertEquals(listOf(answer.id), again.queue.map { it.id })
        assertNull(again.refusedEvent(again.queue.first()))
        for (dependent in
            listOf(
                event("v", "correction", obj("corrects_event_id" to answer.obj("body").id)),
                event("v", "correction", obj("expected_result_id" to answer.obj("body").id)),
                change("v", "/sessions/v/close", obj()),
                event("v", "photo", obj("for_card_seq" to 2)),
            )) {
            val queued = ServiceStub().restore()
            queued.enqueue(listOf(refused))
            val pending = requireNotNull(queued.refusedEvent(refused))
            queued.enqueue(listOf(dependent))
            assertThrows(ServiceError::class.java) { queued.discardRefusedEvent(pending) }
            assertNull(queued.refusedEvent(refused))
            assertEquals(listOf(refused.id, dependent.id), queued.queue.map { it.id })
        }
    }

    @Test
    fun recheckRejectsOtherOperationsAndActiveSync() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val note = event("v", "note", obj("text" to "Keep"))
        val refused = note.adding(obj("status" to 409, "error" to "Changed"))
        for (row in
            listOf(
                note,
                refused.adding(obj("status" to 424)),
                refused.adding(obj("method" to "PATCH")),
                refused.adding(obj("path" to "/v1/assets")),
                refused.adding(obj("resource_id" to "other")),
            )) {
            val invalid = ServiceStub().restore()
            invalid.enqueue(listOf(row))
            assertNull(invalid.refusedEvent(row))
        }
        work.enqueue(listOf(refused, event("other", "note", obj("text" to "Unrelated"))))
        val review = requireNotNull(work.refusedEvent(refused))
        api.request = { _, _ ->
            assertThrows(ServiceError::class.java) { work.discardRefusedEvent(review) }
            obj("results" to JSONArray())
        }
        work.sync()
        assertEquals(refused.id, work.queue.first().id)
    }

    @Test
    fun safetyHoldAndExactReadingDraftSurviveSingleDiscard() {
        val api = ServiceStub()
        val work = api.restore()
        val key = Route(Page.READING, "v", "job", 2).draft
        val unsafe =
            event("v", "skip", obj("for_card_seq" to 2, "reason" to "unsafe"))
                .adding(obj("status" to 409, "error" to "Changed"))
        val note = event("v", "note", obj("text" to "Keep"))
        work.saveDraft(key, obj("reading" to "20.00", "unit" to "degC"))
        work.enqueue(listOf(unsafe), Route(Page.VISIT, "v", "job").draft)
        work.enqueue(listOf(note))
        work.discardRefusedEvent(requireNotNull(work.refusedEvent(work.queue.first())))
        val again = api.restore()
        assertEquals("20.00", again.drafts.obj(key).str("reading"))
        assertTrue(again.displayVisit(obj("id" to "v")).rows("events").any(::safetyStop))
        assertEquals(listOf(note.id), again.queue.map { it.id })
    }
}
