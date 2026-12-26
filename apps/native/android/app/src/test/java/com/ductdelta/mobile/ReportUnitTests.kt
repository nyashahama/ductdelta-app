package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ReportUnitTests {
    private val report =
        obj("id" to "fix", "job_id" to "job", "asset_id" to "first", "version" to 1)
    private val unit =
        obj(
            "id" to "first",
            "version" to 1,
            "manufacturer_text" to "North",
            "model_text" to "Roof",
            "serial" to "000-123456789-ABC",
        )

    @Test
    fun originalUnitSurvivesJobChangeButNotRefusal() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/fix-records/fix", report)
        val job = obj("id" to "job", "asset_id" to "first", "asset" to unit, "version" to 1)
        work.store("/jobs/job", job)
        work.store(
            "/jobs/job",
            job.adding(
                obj(
                    "asset_id" to "new",
                    "asset" to obj("id" to "new", "serial" to "Other"),
                    "version" to 2,
                )
            ),
        )
        api.request = { _, _ ->
            fail("Already have the original unit")
            obj()
        }
        assertEquals(unit.str("serial"), work.reportUnit(report).str("serial"))
        api.request = { _, _ -> throw ServiceError(403, "Denied") }
        assertTrue(runCatching { work.get("/assets/first") }.isFailure)
        work.store("/jobs/job", job.adding(obj("version" to 3)))
        assertEquals(0, work.cachedReportUnit(report).length())
        val again = api.restore()
        assertEquals(0, again.cachedReportUnit(report).length())
        assertEquals("fix", again.cached("/fix-records/fix").id)
    }

    @Test
    fun directReportReadsOnlyItsMissingUnitOnce() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/fix-records/fix", report)
        val paths = mutableListOf<String>()
        api.request = { path, _ ->
            paths.add(path)
            unit.adding(obj("serial" to JSONObject.NULL))
        }
        repeat(2) { assertEquals("North · Roof", work.reportUnit(report).equipment) }
        assertEquals(listOf("/assets/first"), paths)
        assertEquals("first", work.cachedReportUnit(report).id)
        api.request = { _, _ -> throw ServiceError(410, "Removed") }
        assertTrue(runCatching { work.get("/fix-records/fix") }.isFailure)
        assertEquals(0, work.cachedReportUnit(report).length())
        val other = api.restore("other")
        other.store("/assets/first", unit)
        assertEquals(0, other.cachedReportUnit(report).length())
    }

    @Test
    fun offlineAndInvalidReportsNeverSelectAnotherUnit() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/fix-records/fix", report)
        work.store("/assets/new", unit.adding(obj("id" to "new")))
        api.request = { _, _ ->
            fail("Unexpected unit lookup")
            obj()
        }
        for (change in
            listOf(
                obj("saved" to true),
                obj("refused" to true),
                obj("version" to 0),
                obj("tenant_id" to "other"),
                obj("job_id" to "other"),
                obj("asset_id" to "new"),
                obj("asset_id" to "../jobs/job"),
                obj("asset_id" to 42),
            )) {
            assertEquals(0, work.reportUnit(report.adding(change)).length())
        }
        api.request = { _, _ -> throw IOException() }
        work.get("/fix-records/fix")
        api.request = { _, _ ->
            fail("No unit lookup offline")
            obj()
        }
        assertEquals(0, work.reportUnit(report).length())
        work.store("/assets/first", unit)
        assertEquals("first", work.reportUnit(report).id)
    }

    @Test
    fun delayedReadKeepsNewerReceiptWithSameUnitVersion() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/fix-records/fix", report)
        api.request = { _, _ ->
            work.store("/assets/first", unit.adding(obj("serial" to "Later receipt")))
            unit
        }
        assertEquals("Later receipt", work.reportUnit(report).str("serial"))
    }

    @Test
    fun invalidAndLateUnitRepliesAreNotSaved() = runBlocking {
        val api = ServiceStub()
        val work = api.restore()
        work.store("/fix-records/fix", report)
        for (change in
            listOf(
                obj("id" to "other"),
                obj("tenant_id" to "other"),
                obj("refused" to true),
                obj("serial" to 42),
                obj("site_id" to "../jobs"),
                obj("version" to 0),
            )) {
            api.request = { _, _ -> unit.adding(change) }
            assertEquals(0, work.reportUnit(report).length())
            assertEquals(0, work.cached("/assets/first").length())
        }
        api.request = { _, _ -> throw CancellationException() }
        assertTrue(
            runCatching { work.reportUnit(report) }.exceptionOrNull() is CancellationException
        )
        api.request = { _, _ ->
            work.restore()
            unit
        }
        assertTrue(
            runCatching { work.reportUnit(report) }.exceptionOrNull() is CancellationException
        )
        assertEquals(0, work.cached("/assets/first").length())
        api.request = { _, _ -> throw ServiceError(404, "Removed") }
        assertEquals(0, work.reportUnit(report).length())
        api.request = { _, _ ->
            fail("Do not retry a refused unit through its report")
            obj()
        }
        assertEquals(0, work.reportUnit(report).length())
        api.request = { _, _ -> unit }
        work.get("/assets/first")
        assertEquals("first", work.cachedReportUnit(report).id)
    }
}
