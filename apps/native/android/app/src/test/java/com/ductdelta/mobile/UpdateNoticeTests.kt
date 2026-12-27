package com.ductdelta.mobile

import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class UpdateNoticeTests {
    @Test
    fun missingOrDamagedRowsCannotProduceAnEmptyNotice() {
        assertNull(verifiedUpdateWork(obj("drafts" to obj()), emptyList(), obj()))
        assertNull(
            verifiedUpdateWork(
                obj("queue" to org.json.JSONArray().put(false), "drafts" to obj()),
                emptyList(),
                obj(),
            )
        )
        val edits = obj("v" to false)
        assertNull(
            verifiedUpdateWork(
                obj("queue" to org.json.JSONArray(), "drafts" to edits),
                emptyList(),
                edits,
            )
        )
        val queue = listOf(obj("id" to "one"))
        assertNull(verifiedUpdateWork(obj(), queue, obj()))
        assertNull(
            verifiedUpdateWork(
                obj("queue" to org.json.JSONArray().put(obj("id" to "two")), "drafts" to obj()),
                queue,
                obj(),
            )
        )
        assertEquals(
            "No waiting changes or drafts.",
            verifiedUpdateWork(obj(), emptyList(), obj())?.description,
        )
    }

    @Test
    fun latestSaveIncludesReadingsAndUsesTheCompanyDate() {
        val edits = obj("v" to obj("_saved_at" to "2026-03-16T22:11:45.456Z"))
        val queue = listOf(obj("id" to "one", "queued_at" to "2026-03-15T14:15:11Z"))
        val notice =
            requireNotNull(
                verifiedUpdateWork(
                    obj("queue" to org.json.JSONArray(queue), "drafts" to edits),
                    queue,
                    edits,
                )
            )
        assertEquals("1 change waiting to sync · 1 saved draft", notice.description)
        assertTrue(
            notice.savedAt(java.time.ZoneId.of("Asia/Tokyo")).startsWith("17 Mar 2026 · 07:11:45 ")
        )
    }

    @Test
    fun retirementReadsOnlyCountsAndLatestSaveAndThawsOnCheck() = runBlocking {
        val api = ServiceStub()
        val w = api.restore()
        val before = w.profile
        val queue =
            listOf("2026-03-16T22:11:45Z", "2026-03-15T22:11:45Z").map {
                event("visit", "note", obj("text" to "Private")).put("queued_at", it)
            }
        w.enqueue(queue)
        w.saveDraft(Route(Page.NEW).draft, obj("fault" to "Private fault"))
        assertNull(w.updateWork)
        api.request = { _, _ -> throw ServiceError(426, "Update") }
        assertTrue(runCatching { w.refreshAccount() }.isFailure)
        assertTrue(w.updateRequired)
        val notice = requireNotNull(w.updateWork)
        assertEquals(2, notice.pending)
        assertEquals(1, notice.drafts)
        assertEquals(Instant.parse("2026-03-16T22:11:45Z"), notice.latest)
        assertFalse(notice.description.contains("Private"))
        w.restore()
        assertEquals(notice, w.updateWork)
        assertEquals(queue.map { it.id }, w.queue.map { it.id })
        api.request = { _, _ -> before }
        w.refreshAccount()
        assertNull(w.updateWork)
        assertEquals(2, w.queue.size)
    }

    @Test
    fun badReadNeverClaimsTheEarlierCountIsCurrent() = runBlocking {
        val api = ServiceStub()
        val w = api.restore()
        w.enqueue(listOf(event("v", "note", obj("text" to "Original"))))
        val key = api.storage.records.keys.first { it.endsWith("\nwork") }
        val journal = api.storage.read(key)
        api.storage.write(key, "broken".toByteArray())
        api.request = { _, _ -> throw ServiceError(426, "Update") }
        assertTrue(runCatching { w.refreshAccount() }.isFailure)
        assertTrue(w.updateRequired)
        assertNull(w.updateWork)
        api.storage.write(key, journal)
        w.restore()
        assertEquals(1, w.updateWork?.pending)
        assertNotNull(w.updateWork?.latest)
    }
}
