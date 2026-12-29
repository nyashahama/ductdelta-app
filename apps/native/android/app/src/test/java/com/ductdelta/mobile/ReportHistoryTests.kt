package com.ductdelta.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ReportHistoryTests {
    private val profile =
        obj(
            "origin" to "https://field.example.test",
            "tenant" to obj("id" to "team"),
            "user" to obj("id" to "tech", "role" to "tech", "active" to true),
        )
    private val job =
        obj(
            "id" to "job",
            "assigned_to" to "tech",
            "asset_id" to "unit",
            "asset" to obj("id" to "unit"),
            "status" to "closed",
            "version" to 8,
            "fix_record_id" to "last",
            "fix_record_ids" to JSONArray(listOf("last", "middle", "first")),
        )
    private val report =
        obj(
            "id" to "middle",
            "job_id" to "job",
            "asset_id" to "unit",
            "version" to 2,
            "current_for_job" to true,
            "action" to "Changed filter",
        )

    @Test
    fun slowVisitsNeverPreviewAnotherUnitOrCompany() =
        kotlinx.coroutines.runBlocking {
            val work = ServiceStub().restore()
            val link = obj("id" to "visit", "job_id" to "job", "status" to "active")
            val unit = obj("id" to "unit", "site_name" to "New office")
            val current =
                job.adding(obj("asset" to unit, "status" to "in_progress", "session" to link))
            val event = obj("kind" to "symptom", "payload" to obj("text" to "Rattle"))
            val visit =
                link.adding(obj("equipment_at_start" to unit, "events" to JSONArray().put(event)))
            work.store("/jobs/job", current)
            work.store("/sessions/visit", visit)
            val route = Route(Page.VISIT, "visit", "job")
            val active = work.detailPreview(route)
            assertEquals("New office", active?.title)
            assertEquals("Rattle", active?.text)
            val old = obj("id" to "prior", "site_name" to "Original site")
            val log = visit.adding(obj("equipment_at_start" to old))
            assertNull(work.previewFacts(route, log))
            assertNull(work.previewFacts(route, visit.adding(obj("pending" to true))))
            assertNull(work.previewFacts(route, visit.adding(obj("tenant_id" to "other"))))
            assertNull(work.previewFacts(Route(Page.LOG, "visit", "other"), log))
            val history = Route(Page.LOG, "visit", "job")
            assertEquals("Original site", work.previewFacts(history, log)?.title)
            assertNull(
                work.previewFacts(
                    history,
                    log.adding(obj("equipment_at_start" to old.adding(obj("tenant_id" to "other")))),
                )
            )
            work.store("/jobs/job", current.adding(obj("version" to 9, "tenant_id" to "other")))
            assertNull(work.previewFacts(route, visit))
            assertNull(work.previewFacts(history, log))
        }

    @Test
    fun slowDetailsShowOnlyMatchingReadOnlyFacts() =
        kotlinx.coroutines.runBlocking {
            val api = ServiceStub()
            val work = api.restore()
            val unit = obj("id" to "unit", "site_name" to "Civic Center", "model_text" to "AR-48")
            val current = job.adding(obj("asset" to unit, "reported_fault" to "Too warm"))
            work.store("/jobs/job", current)
            work.store(
                "/fix-records/middle",
                report.adding(obj("root_cause" to "Filter", "notes" to "Private")),
            )
            val summary = work.detailPreview(Route(Page.JOB, "job"))
            assertEquals("Civic Center", summary?.title)
            assertEquals("Too warm", summary?.text)
            assertTrue(summary?.stamp?.startsWith("Saved job · ") == true)
            val repair = work.detailPreview(Route(Page.REPORT, "middle", "job"))
            assertEquals("Filter", repair?.title)
            assertEquals("Changed filter", repair?.text)
            for (route in
                listOf(
                    Route(Page.REPORT, "middle", "another"),
                    Route(Page.EDIT, "middle"),
                    Route(Page.REPAIR, "job"),
                )) assertNull(work.detailPreview(route))
            work.store("/jobs/job", current.adding(obj("version" to 9, "assigned_to" to "someone")))
            assertNull(work.detailPreview(Route(Page.JOB, "job")))
            assertNull(work.detailPreview(Route(Page.REPORT, "middle", "job")))
            api.request = { _, _ -> throw ServiceError(403, "Access changed") }
            runCatching { work.get("/jobs/job") }
            assertNull(work.detailPreview(Route(Page.JOB, "job")))
        }

    @Test
    fun savedLinksRecheckSourceOwnerUnitAndRefusals() =
        kotlinx.coroutines.runBlocking {
            val api = ServiceStub()
            val work = api.restore()
            val current =
                job.adding(
                    obj(
                        "ended_diagnoses" to
                            JSONArray(
                                listOf(
                                    obj(
                                        "id" to "older",
                                        "job_id" to "job",
                                        "ended_at" to "2026-03-25T12:00:00Z",
                                    ),
                                    obj(
                                        "id" to "after",
                                        "job_id" to "job",
                                        "ended_at" to "2026-04-20T12:00:00Z",
                                    ),
                                )
                            )
                    )
                )
            work.store("/jobs/job", current)
            val newer = report.adding(obj("id" to "last", "confirmed_at" to "2026-04-02T14:00:00Z"))
            work.store("/fix-records/last", newer)
            work.store("/fix-records/middle", report)
            val detail = requireNotNull(work.reportOptions("job", newer, offline = true))
            assertEquals(listOf("middle"), detail.earlier.map { it.id })
            assertTrue(detail.logs.isEmpty())
            assertTrue(detail.needsConnection)
            val online = requireNotNull(work.reportOptions("job", newer, offline = false))
            assertEquals(listOf("older"), online.logs.map { it.id })
            assertEquals(listOf("middle", "first"), online.earlier.map { it.id })
            api.request = { _, _ -> throw ServiceError(410, "Gone") }
            assertTrue(runCatching { work.get("/fix-records/first") }.isFailure)
            assertNull(work.reportOptions("job", newer, offline = false))
        }

    @Test
    fun reopeningRetiresEvenTheNewestSavedReport() {
        val reopened = job.adding(obj("status" to "in_progress"))
        val history = requireNotNull(reportHistory(reopened, profile))
        assertNull(history.current)
        assertEquals(listOf("last", "middle", "first"), history.earlier.map { it.id })
        assertEquals(listOf(3, 2, 1), history.earlier.map { it.number })
        val saved = report.adding(obj("id" to "last"))
        val read = requireNotNull(history.earlier.first().verified(saved, profile))
        assertEquals(false, read.opt("current_for_job"))
        assertNull(ReportHandoff(read).text(customer = true, offline = false))
        assertTrue(saved.flag("current_for_job"))
    }

    @Test
    fun reclosedJobAndReportUseOriginalVisitNumbers() {
        val history = requireNotNull(reportHistory(job, profile))
        val current = requireNotNull(history.current)
        assertEquals("last", current.id)
        assertTrue(current.current)
        assertEquals(listOf("Report 2 of 3", "Report 1 of 3"), history.earlier.map { it.label })
        val middle = requireNotNull(reportHistory(job, profile, report))
        assertEquals(history.earlier.first(), middle.source)
        assertEquals(listOf("Report 1 of 3"), middle.earlier.map { it.label })
        assertFalse(requireNotNull(middle.source).current)
        assertTrue(
            requireNotNull(reportHistory(job, profile, report.adding(obj("id" to "first"))))
                .earlier
                .isEmpty()
        )
        val saved = report.adding(obj("id" to "last", "current_for_job" to false))
        assertEquals(false, current.verified(saved, profile)?.opt("current_for_job"))
    }

    @Test
    fun explicitSingleReportAndInconsistentHistory() {
        val single = job.adding(obj("status" to "open")).apply { remove("fix_record_ids") }
        assertEquals(listOf("last"), reportHistory(single, profile)?.earlier?.map { it.id })
        for (change in
            listOf(
                obj("fix_record_id" to JSONObject.NULL),
                obj("fix_record_id" to "first"),
                obj("fix_record_ids" to JSONObject.NULL),
                obj("fix_record_ids" to JSONArray()),
                obj("status" to "unknown"),
            ) +
                listOf("last", 7, "", "../jobs").map {
                    obj("fix_record_ids" to JSONArray().put("last").put(it))
                }) {
            assertNull(reportHistory(job.adding(change), profile))
        }
        val id = "aaaaaaaa-1111-7777-8888-111111111111"
        assertNull(
            reportHistory(
                job.adding(
                    obj(
                        "fix_record_id" to id,
                        "fix_record_ids" to JSONArray(listOf(id, id.uppercase())),
                    )
                ),
                profile,
            )
        )
    }

    @Test
    fun refusalAssignmentAndOriginalRecordAreRechecked() {
        for (path in
            listOf("/jobs/job", "/assets/unit", "/fix-records/middle", "/fix-records/first")) {
            assertNull(reportHistory(job, profile, report, setOf(path)))
        }
        val details = obj("asset" to obj("id" to "unit"), "assigned_to" to "tech")
        for (change in
            listOf(
                obj("assigned_to" to "other"),
                obj("assignee" to obj("id" to "other")),
                obj("assigned_to" to "other", "details" to details),
                obj("asset" to obj("id" to "other")),
                obj("tenant_id" to "other"),
                obj("refused" to true),
            )) {
            assertNull(reportHistory(job.adding(change), profile, report))
        }
        val link = requireNotNull(reportHistory(job, profile, report)?.source)
        for (key in listOf("id", "job_id", "asset_id", "tenant_id")) {
            val wrong = report.adding(obj(key to "other"))
            assertNull(reportHistory(job, profile, wrong))
            assertNull(link.verified(wrong, profile))
        }
        assertNull(link.verified(report.adding(obj("id" to "first")), profile))
        assertNull(link.verified(report, profile.adding(obj("tenant" to obj("id" to "other")))))
        assertNull(
            link.verified(
                report,
                profile.adding(obj("user" to profile.obj("user").adding(obj("id" to "other")))),
            )
        )
        assertNull(
            link.verified(
                report,
                profile.adding(obj("user" to profile.obj("user").adding(obj("active" to false)))),
            )
        )
        assertNull(
            link.verified(report, profile.adding(obj("origin" to "https://other.example.test")))
        )
    }
}
