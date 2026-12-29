package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class CacheOrderingTests {
    private val storage = MemoryStore()

    private fun open() = ReadCache(storage, "cache", "tech")

    private val visit = obj("id" to "visit", "job_id" to "work", "status" to "active")
    private val report = obj("id" to "report", "job_id" to "work", "version" to 1)
    private val job = obj("id" to "work", "version" to 1, "assigned_to" to "tech")

    @Test
    fun visitRefusalAfterEarlierReadCommitsAlsoRemovesRepliesAndSummary() {
        val cache = open()
        cache.write("/jobs/work", job.adding(obj("session" to visit)))
        cache.write(
            "/sessions/visit/help",
            obj("requests" to JSONArray().put(obj("id" to "answer"))),
        )
        cache.write("/fix-records/report", report)
        val read = cache.begin()
        val stream = cache.begin()
        cache.write("/sessions/visit", visit, read)
        cache.invalidate("/sessions/visit", stream)
        assertEquals(0, cache.read("/sessions/visit").length())
        val again = open()
        assertEquals(0, again.read("/sessions/visit").length())
        assertEquals(0, again.read("/sessions/visit/help").length())
        val parent = again.read("/jobs/work")
        assertEquals("work", parent.id)
        assertEquals(0, parent.obj("session").length())
        assertEquals("report", again.read("/fix-records/report").id)
    }

    @Test
    fun jobRefusalAfterEarlierDayReadRemovesItsSavedChildren() {
        val cache = open()
        cache.write("/sessions/visit", visit)
        cache.write("/fix-records/report", report)
        cache.write("/sessions/other", obj("id" to "other", "job_id" to "second"))
        val day = cache.begin()
        val denied = cache.begin()
        cache.write(
            dayPath,
            obj("items" to JSONArray(listOf(job, job.adding(obj("id" to "second"))))),
            day,
        )
        cache.invalidate("/jobs/work", denied)
        val again = open()
        for (path in listOf("/jobs/work", "/sessions/visit", "/fix-records/report")) assertEquals(
            path,
            0,
            again.read(path).length(),
        )
        assertEquals(listOf("second"), again.read(dayPath).rows("items").map { it.id })
        assertEquals("other", again.read("/sessions/other").id)
    }

    @Test
    fun localDayRewriteCannotRenewAccessToAnUnrelatedJob() {
        val cache = open()
        cache.write(dayPath, obj("items" to JSONArray().put(job)), cache.begin())
        val denied = cache.begin()
        val changed = job.adding(obj("id" to "second", "version" to 2))
        cache.write("/jobs/second", changed)
        cache.write(dayPath, obj("items" to JSONArray(listOf(job, changed))))
        cache.invalidate("/jobs/work", denied)
        assertEquals(listOf("second"), open().read(dayPath).rows("items").map { it.id })
    }

    @Test
    fun earlierDetailAndReportReadsCannotOverrideNewerRefusals() {
        val cache = open()
        for ((path, row) in listOf("/fix-records/report" to report, "/jobs/work" to job)) {
            val read = cache.begin()
            val denied = cache.begin()
            cache.write(path, row, read)
            cache.invalidate(path, denied)
            assertEquals(path, 0, open().read(path).length())
        }
    }

    @Test
    fun equalVersionReadRenewsAccessWithoutReplacingDetailsOrDelayingNextWrite() {
        val cache = open()
        for ((path, row) in listOf("/fix-records/report" to report, "/jobs/work" to job)) {
            val first = cache.begin()
            val denied = cache.begin()
            val confirmed = cache.begin()
            cache.write(path, row.adding(obj("notes" to "saved")), first)
            val next = cache.begin()
            assertEquals("saved", cache.write(path, row, confirmed).str("notes"))
            cache.invalidate(path, denied)
            assertEquals(path, "saved", open().read(path).str("notes"))
            cache.write(path, row.adding(obj("notes" to "updated")), next)
            assertEquals(path, "updated", open().read(path).str("notes"))
        }
    }

    @Test
    fun equalVersionDayRowConfirmsOnlyItsJobAfterWholePageSucceeds() {
        val cache = open()
        val first = cache.begin()
        val denied = cache.begin()
        val day = cache.begin()
        val other = job.adding(obj("id" to "other"))
        cache.write("/jobs/work", job.adding(obj("session" to visit)), first)
        cache.write("/jobs/other", other, first)
        assertThrows(ServiceError::class.java) {
            cache.write(dayPath, obj("items" to JSONArray(listOf(other, other))), day)
        }
        cache.write(dayPath, obj("items" to JSONArray().put(job)), day)
        cache.invalidate("/jobs/work", denied)
        cache.invalidate("/jobs/other", denied)
        val again = open()
        assertEquals("visit", again.read(dayPath).rows("items").firstOrNull()?.obj("session")?.id)
        assertEquals(0, again.read("/jobs/other").length())
    }

    @Test
    fun equalVersionConfirmationCannotHideLaterRefusal() {
        val cache = open()
        for ((path, row) in listOf("/fix-records/report" to report, "/jobs/work" to job)) {
            val first = cache.begin()
            val confirmed = cache.begin()
            val denied = cache.begin()
            cache.write(path, row, first)
            cache.write(path, row, confirmed)
            cache.invalidate(path, denied)
            assertEquals(path, 0, open().read(path).length())
        }
    }

    @Test
    fun staleOrConflictingReadsCannotRenewAccess() {
        val cache = open()
        val first = cache.begin()
        val denied = cache.begin()
        val later = cache.begin()
        val closed = job.adding(obj("version" to 2, "status" to "closed"))
        val saved = report.adding(obj("version" to 2, "asset_id" to "unit"))
        cache.write("/jobs/work", closed, first)
        cache.write("/fix-records/report", saved, first)
        cache.write("/jobs/work", job, later)
        cache.write("/jobs/work", closed.adding(obj("status" to "open")), later)
        cache.write(
            dayPath,
            obj("items" to JSONArray().put(closed.adding(obj("assigned_to" to "other")))),
            later,
        )
        cache.write(dayPath, obj("items" to JSONArray().put(closed), "saved" to true), later)
        cache.write("/fix-records/report", report, later)
        cache.write("/fix-records/report", saved.adding(obj("asset_id" to "other")), later)
        cache.write("/fix-records/report", saved.adding(obj("refused" to true)), later)
        assertThrows(ServiceError::class.java) {
            cache.write("/fix-records/report", saved.adding(obj("job_id" to "other")), later)
        }
        cache.invalidate("/fix-records/report", denied)
        assertEquals(0, open().read("/fix-records/report").length())
        cache.invalidate("/jobs/work", denied)
        assertEquals(0, open().read("/jobs/work").length())
    }

    @Test
    fun olderRefusalKeepsNewerReadAndReceiptEvenAfterLateMerge() {
        val cache = open()
        val old = cache.begin()
        val denied = cache.begin()
        cache.write("/sessions/visit", visit.adding(obj("step_count" to 2)), cache.begin())
        cache.write("/sessions/visit", visit, old)
        cache.write("/fix-records/report", report)
        cache.invalidate("/sessions/visit", denied)
        cache.invalidate("/fix-records/report", denied)
        val again = open()
        assertEquals(2, again.read("/sessions/visit").int("step_count"))
        assertEquals("report", again.read("/fix-records/report").id)
    }

    @Test
    fun newerDayAndReplyReadsSurviveOlderRefusals() {
        val cache = open()
        val denied = cache.begin()
        val replies = "/sessions/visit/help"
        cache.write(dayPath, obj("items" to JSONArray().put(job)), cache.begin())
        cache.write(
            replies,
            obj("requests" to JSONArray().put(obj("id" to "answer"))),
            cache.begin(),
        )
        cache.invalidate(dayPath, denied)
        cache.invalidate(replies, denied)
        val again = open()
        assertEquals(listOf("work"), again.read(dayPath).rows("items").map { it.id })
        assertEquals(listOf("answer"), again.read(replies).rows("requests").map { it.id })
    }
}
