package com.ductdelta.mobile

import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class DayReportTests {
    private val now = Instant.parse("2026-11-01T10:00:00Z")
    private val job =
        obj(
            "id" to "job",
            "version" to 3,
            "assigned_to" to "tech",
            "status" to "closed",
            "asset_id" to "unit",
            "asset" to obj("id" to "unit", "site_name" to "Grove"),
            "external_ref" to "WO-5",
            "closed_at" to "2026-11-01T01:10:00-08:00",
            "fix_record_id" to "last",
            "fix_record_ids" to JSONArray(listOf("last", "first")),
        )

    private fun day(vararg jobs: Record) = obj("items" to JSONArray(jobs.toList()))

    @Test
    fun latestClosureUsesCompanyMidnightAndTheActiveVisitWins() {
        val api = ServiceStub()
        val work = api.restore()
        api.storage.save(
            "credentials",
            work.profile.adding(
                obj("tenant" to obj("id" to "team", "time_zone" to "America/Los_Angeles"))
            ),
        )
        work.restore()
        val earlier =
            job.adding(
                obj(
                    "id" to "earlier",
                    "closed_at" to "2026-11-01T01:50:00-07:00",
                    "fix_record_id" to "old",
                    "fix_record_ids" to JSONArray().put("old"),
                )
            )
        val list = day(earlier, job)
        work.store(dayPath, list)
        val result = requireNotNull(work.dayReport(list, Instant.parse("2026-11-02T07:59:59Z")))
        assertEquals("WO-5 · Grove", result.title)
        assertEquals(work.reportOptions("job")?.current, result.link)
        assertEquals(2, result.link.number)
        assertNull(work.dayReport(list, Instant.parse("2026-11-02T08:00:00Z")))
        val active =
            job.adding(
                obj(
                    "id" to "open",
                    "status" to "in_progress",
                    "session" to obj("id" to "visit", "job_id" to "open", "status" to "active"),
                )
            )
        assertNull(work.dayReport(day(active, job), now))
    }

    @Test
    fun conflictingPagesQueueAndNewAssignmentCannotReviveTheReport() {
        val work = ServiceStub().restore()
        val list = day(job)
        work.store(dayPath, list)
        for (change in
            listOf(
                obj("assigned_to" to "other"),
                obj("tenant_id" to "other"),
                obj("pending" to true),
                obj("refused" to true),
                obj("fix_record_ids" to JSONArray(listOf("first", "last"))),
                obj("status" to "in_progress", "version" to 4),
            )) {
            assertNull(work.dayReport(day(job, job.adding(change)), now))
        }
        work.enqueue(listOf(change("unrelated", "/jobs/unrelated/reopen", obj())))
        assertEquals("last", work.dayReport(list, now)?.link?.id)
        for (row in
            listOf(
                change("job", "/jobs/job/reopen", obj()),
                change("last", "/fix-records/last", obj(), method = "PATCH"),
            )) {
            work.enqueue(listOf(row))
            assertNull(work.dayReport(list, now))
            work.discard(row.str("resource_id"))
        }
        work.store("/jobs/job", job.adding(obj("version" to 4, "assigned_to" to "other")))
        assertNull(work.dayReport(list, now))
    }

    @Test
    fun onlyMatchingSavedCurrentReportIsAvailableOfflineAndRefusalWins() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        val list = day(job)
        work.store(dayPath, list)
        assertNull(work.dayReport(list.adding(obj("saved" to true)), now))
        work.get(dayPath)
        val report =
            obj("id" to "last", "job_id" to "job", "asset_id" to "unit", "current_for_job" to true)
        for (change in
            listOf(
                obj("asset_id" to "other"),
                obj("tenant_id" to "other"),
                obj("current_for_job" to false),
            )) {
            work.store("/fix-records/last", report.adding(change))
            assertNull(work.dayReport(list, now))
        }
        work.store("/fix-records/last", report)
        assertEquals("last", work.dayReport(list, now)?.link?.id)
        api.request = { _, _ -> throw ServiceError(403, "Denied") }
        assertTrue(runCatching { work.get(dayPath) }.isFailure)
        assertNotNull(work.reportOptions("job")?.current)
        assertNull(work.dayReport(list, now))
    }
}
