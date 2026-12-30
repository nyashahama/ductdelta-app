package com.ductdelta.mobile

import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ReadingRecoveryTests {
    private val key = Route(Page.READING, "v", "job", 2).draft
    private val visit = Route(Page.VISIT, "v", "job")
    private val digits = obj("reading" to "20.00", "unit" to "degC")
    private val reading =
        event(
            "v",
            "reading",
            obj(
                "for_card_seq" to 2,
                "quantity" to obj("value" to 20, "unit" to "degC"),
                "confirmed_out_of_range" to false,
            ),
        )
    private val skip = event("v", "skip", obj("for_card_seq" to 2, "reason" to "no_access"))

    private fun receipt(row: Record, job: String = "job", payload: Record = obj()): Record {
        val body = row.obj("body")
        val saved =
            body.adding(
                obj(
                    "seq" to 3,
                    "actor" to "tech",
                    "actor_user_id" to "tech",
                    "payload" to body.obj("payload").adding(payload),
                )
            )
        val summary = obj("id" to "v", "job_id" to job, "status" to "active")
        return obj(
            "id" to row.id,
            "status" to 201,
            "body" to obj("session" to summary, "event" to saved),
        )
    }

    // Compare nested fields and their types, independent of JSON key order.
    private fun Record.fields(): Map<String, Any> =
        keys().asSequence().associateWith { key ->
            val value = get(key)
            if (value is Record) value.fields() else value
        }

    @Test
    fun refusalCountsOnceAcrossRestartAndDiscardRestoresExactEntry() = runBlocking {
        for (row in listOf(reading, skip)) {
            // A timestamp may contain the exact digits of the local draft.
            row.obj("body").put("client_created_at", "2026-12-30T00:58:20.004Z")
            val api = ServiceStub()
            val work = api.restore()
            work.saveDraft(key, digits)
            val original = work.drafts.obj(key).fields()
            val expected = row.fields()
            work.enqueue(listOf(row), if (row.id == reading.id) key else visit.draft)
            val pending = api.restore()
            assertEquals(1, pending.counts.waiting)
            assertEquals(0, pending.counts.drafts)
            api.request = { _, body ->
                val sent = requireNotNull(body).rows("mutations").single()
                assertEquals(expected, sent.fields())
                obj("results" to JSONArray().put(obj("id" to row.id, "status" to 409)))
            }
            pending.sync()
            val refused = api.restore()
            assertEquals(1, refused.counts.attention)
            assertEquals(0, refused.counts.drafts)
            assertTrue(api.restore("other").queue.isEmpty())
            api.restore().discard("v")
            assertEquals(original, api.restore().drafts.obj(key).fields())
        }
    }

    @Test
    fun savingBeforeAutosaveRecoversTheFinalDigits() {
        val api = ServiceStub()
        val work = api.restore()
        work.enqueue(listOf(reading), key, digits)
        assertFalse(work.drafts.has(key))
        work.discard("v")
        assertEquals("20.00", work.drafts.obj(key).str("reading"))
        Instant.parse(work.drafts.obj(key).str("_saved_at"))
    }

    @Test
    fun receiptRetiresOnlyTheSubmittedCopyLeavingNotesAndNewerEdits() = runBlocking {
        val later = Route(Page.READING, "v", "job", 4).draft
        val other = Route(Page.READING, "other", "job", 2).draft
        val otherJob = Route(Page.READING, "v", "another", 2).draft
        for (row in listOf(reading, skip)) {
            for (edit in listOf(false, true)) {
                val api = ServiceStub()
                val work = api.restore()
                for (draft in listOf(key, later, other, otherJob)) work.saveDraft(draft, digits)
                work.saveDraft(visit.draft, obj("note" to "Keep"))
                val skipping = row.id == skip.id
                work.enqueue(
                    listOf(row),
                    if (skipping) visit.draft else key,
                    if (skipping) obj("note" to "Keep") else null,
                )
                if (edit) work.saveDraft(key, obj("reading" to "25", "unit" to "degC"))
                api.request = { _, _ -> obj("results" to JSONArray().put(receipt(row))) }
                work.sync()
                val again = api.restore()
                assertTrue(again.queue.isEmpty())
                assertEquals(if (edit) "25" else "", again.drafts.obj(key).str("reading"))
                assertEquals("Keep", again.drafts.obj(visit.draft).str("note"))
                for (draft in listOf(later, other, otherJob)) assertEquals(
                    "20.00",
                    again.drafts.obj(draft).str("reading"),
                )
            }
        }
    }

    @Test
    fun unmatchedReceiptsKeepTheOriginalRequestAndRecovery() = runBlocking {
        for (result in
            listOf(
                receipt(reading, job = "wrong"),
                receipt(reading, payload = obj("for_card_seq" to 4)),
                receipt(reading, payload = obj("v" to 2)),
                receipt(reading, payload = obj("quantity" to obj("unit" to "degC", "value" to 30))),
            )) {
            val api = ServiceStub()
            val work = api.restore()
            work.saveDraft(key, digits)
            work.enqueue(listOf(reading), key)
            api.request = { _, _ -> obj("results" to JSONArray().put(result)) }
            work.sync()
            assertEquals(listOf(reading.id), work.queue.map { it.id })
            work.discard("v")
            assertEquals("20.00", work.drafts.obj(key).str("reading"))
        }
    }

    @Test
    fun discardCannotRestoreAnOlderEntryOverLaterWorkOnTheSameCheck() = runBlocking {
        for (mode in listOf("edited", "cleared", "queued", "confirmed")) {
            val api = ServiceStub()
            val work = api.restore()
            work.saveDraft(key, digits)
            work.enqueue(listOf(reading), key)
            if (mode == "edited" || mode == "cleared") {
                work.saveDraft(key, obj("reading" to "21", "unit" to "degC"))
                if (mode == "cleared") work.saveDraft(key, null)
            } else work.enqueue(listOf(skip), visit.draft)
            if (mode == "confirmed") {
                api.request = { _, _ -> obj("results" to JSONArray().put(receipt(skip))) }
                work.sync()
                assertEquals(listOf(reading.id), work.queue.map { it.id })
                api.request = { _, _ -> throw ServiceError(403, "Access revoked") }
                runCatching { work.get(visit.path) }
                assertEquals(0, work.cached(visit.path).length())
            }
            val again = api.restore()
            again.discard("v")
            assertEquals(if (mode == "edited") "21" else "", again.drafts.obj(key).str("reading"))
        }
    }

    @Test
    fun staleMeterRouteCannotTakeAnotherCardsDraft() {
        val work = ServiceStub().restore()
        val later = Route(Page.READING, "v", "job", 4).draft
        work.saveDraft(later, digits)
        assertTrue(
            runCatching { work.enqueue(listOf(reading), later) }.exceptionOrNull() is ServiceError
        )
        assertTrue(work.queue.isEmpty())
        assertEquals("20.00", work.drafts.obj(later).str("reading"))
    }

    @Test
    fun onlyAnExactServerCopyRetiresTheDraftAfterDiscard() = runBlocking {
        for (row in listOf(reading, skip)) {
            for (mode in listOf("another phone", "lost reply", "wrong value", "wrong owner")) {
                val api = ServiceStub()
                val work = api.restore()
                work.saveDraft(key, digits)
                val original = work.drafts.obj(key)
                work.enqueue(listOf(row), visit.draft)
                val result = receipt(row).obj("body")
                val saved = result.obj("event")
                when (mode) {
                    "another phone" -> saved.put("id", uuid7())
                    "wrong owner" -> saved.put("actor_user_id", "other")
                    "wrong value" -> {
                        val change =
                            if (row.id == reading.id) obj("quantity" to obj("value" to 19, "unit" to "degC"))
                            else obj("reason" to "other")
                        saved.put("payload", saved.obj("payload").adding(change))
                    }
                }
                if (mode == "lost reply") {
                    api.request = { _, _ -> throw java.io.IOException("Offline") }
                    assertTrue(runCatching { work.sync() }.isFailure)
                } else {
                    val reply = obj("id" to row.id, "status" to 409)
                    api.request = { _, _ -> obj("results" to JSONArray().put(reply)) }
                    work.sync()
                }
                work.store(visit.path, result.obj("session").put("events", JSONArray().put(saved)))
                val again = api.restore()
                again.discard("v")
                val final = api.restore()
                assertTrue(final.queue.isEmpty())
                if (mode == "lost reply") assertFalse(final.drafts.has(key))
                else for (field in listOf("reading", "unit", "_saved_at")) {
                    assertEquals(mode, original.str(field), final.drafts.obj(key).str(field))
                }
                assertEquals(saved.id, final.cached(visit.path).rows("events").single().id)
            }
        }
    }

    @Test
    fun discardExplainsWhereToFindTheUnsentReading() {
        val work = ServiceStub().restore()
        work.saveDraft(key, digits)
        work.enqueue(listOf(reading), key)
        val shown = requireNotNull(work.queueReview("v"))
        assertTrue(shown.consequences.contains("Saved drafts"))
        work.saveDraft(key, null)
        val after = requireNotNull(work.queueReview("v"))
        assertFalse(after.consequences.contains("Saved drafts"))
        assertThrows(ServiceError::class.java) { work.discard(shown) }
    }
}
