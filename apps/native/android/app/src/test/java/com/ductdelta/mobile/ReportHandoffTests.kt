package com.ductdelta.mobile

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class ReportHandoffTests {
    private val report =
        obj(
            "id" to "fix",
            "job_id" to "job",
            "asset_id" to "unit",
            "version" to 2,
            "current_for_job" to true,
            "action" to "Replaced filter",
            "fsm_summary" to "Office notes",
        )

    @Test
    fun clipboardFeedbackBelongsToOneSection() {
        for (target in CopyTarget.entries) {
            for (copied in listOf(false, true)) {
                val result = CopyFeedback(target, copied)
                if (copied) {
                    val expected =
                        if (target == CopyTarget.OFFICE) ReportStrings.copied else OfficeStrings.customerCopied
                    assertEquals(expected, result.messageFor(target))
                }
                for (section in CopyTarget.entries) {
                    assertEquals(target == section, result.messageFor(section) != null)
                    assertEquals(target == section && !copied, result.allowsSelection(section))
                }
            }
        }
    }

    @Test
    fun customerTextNeverUsesTheOfficeSummaryOrPrivateChecks() {
        val updated =
            report.adding(
                obj(
                    "service_result" to "restored",
                    "notes" to "Verification: Test passed\nPrivate observation",
                    "fsm_summary" to "Service at visit: Repaired and checked\nNotes: Office only",
                )
            )
        val handoff = ReportHandoff(updated)
        assertEquals(
            "Work performed: Replaced filter\nService was working when we checked it during this visit.",
            handoff.text(customer = true, offline = false),
        )
        assertEquals(updated.str("fsm_summary"), handoff.text(customer = false, offline = false))
    }

    @Test
    fun customerRequiresOnlineAndExplicitlyCurrentReport() {
        assertNotNull(ReportHandoff(report).text(customer = true, offline = false))
        assertNull(ReportHandoff(report).text(customer = true, offline = true))
        for (value in listOf(false, "true", 1, null)) {
            val earlier = ReportHandoff(json(report.toString()).put("current_for_job", value))
            assertNull(earlier.text(customer = true, offline = false))
            assertEquals("Office notes", earlier.text(customer = false, offline = true))
        }
    }

    @Test
    fun unverifiedLegacySummaryDropsOnlyTheRestorationLine() {
        val summary =
            "Action taken: Inspected fan\nService at visit: Repaired and checked\nNotes: Power off"
        val legacy = report.adding(obj("fsm_summary" to summary, "service_result" to "restored"))
        assertEquals("Action taken: Inspected fan\nNotes: Power off", ReportHandoff(legacy).office)
        assertEquals(
            summary,
            ReportHandoff(legacy.adding(obj("notes" to "Verification: Fan started"))).office,
        )
    }

    @Test
    fun reopenOrEitherMessageChangingRequiresAnotherTap() {
        val shown = ReportHandoff(report)
        for (change in
            listOf(
                obj("version" to 3),
                obj("current_for_job" to false),
                obj("action" to "Cleaned filter"),
                obj("fsm_summary" to "New office notes"),
                obj("session_id" to "another"),
            )) {
            assertNotEquals(shown, ReportHandoff(report.adding(change)))
        }
        val earlier = ReportHandoff(report.adding(obj("current_for_job" to false)))
        assertNotEquals(earlier, ReportHandoff(report.adding(obj("current_for_job" to "false"))))
        assertEquals("Office notes", earlier.text(customer = false, offline = false))
        assertEquals(shown, ReportHandoff(report.adding(obj("team_note" to "Private"))))
    }

    @Test
    fun rejectsWrongVisitOrOlderResponse() {
        val shown = ReportHandoff(report)
        for (change in
            listOf(
                obj("asset_id" to "other"),
                obj("job_id" to "other"),
                obj("id" to "other"),
                obj("version" to 1),
            )) {
            assertFalse(ReportHandoff(report.adding(change)).verifies(shown))
        }
        val newer = ReportHandoff(report.adding(obj("version" to 3)))
        assertTrue(newer.verifies(shown))
        assertFalse(shown.verifies(newer))
    }

    @Test
    fun goneClearsTheSavedReportOnCopy() = runBlocking {
        val service = ServiceStub()
        val work = service.restore()
        val path = "/fix-records/fix"
        work.store(path, report)
        service.request = { _, _ -> throw ServiceError(410, "Gone") }
        val issue = runCatching { work.get(path, false) }.exceptionOrNull() as ServiceError
        assertTrue(reportRefused(issue.status))
        assertEquals(0, work.cached(path).length())
    }

    @Test
    fun savedFallbackCannotPresentAConfirmedCustomerUpdate() {
        for (state in listOf("saved", "pending", "refused")) {
            val handoff = ReportHandoff(report.adding(obj(state to true)))
            assertNull(state, handoff.text(customer = true, offline = false))
        }
    }

    @Test
    fun copyCannotMoveToADifferentVisitOrConfirmer() {
        for (field in listOf("session_id", "confirmed_by")) {
            val other = ReportHandoff(report.adding(obj(field to "other")))
            assertFalse(field, other.verifies(ReportHandoff(report)))
        }
    }

    @Test
    fun copyingRechecksAccessAndTheJobThatOpenedTheReport() {
        val work = ServiceStub().restore()
        val shown = ReportHandoff(report)
        val direct = Route(Page.REPORT, "fix")
        assertNotNull(work.handoffSource(report, direct, shown))
        for (change in listOf(
            obj("tenant_id" to "other"), obj("refused" to true), obj("pending" to true),
            obj("saved" to true), obj("session_id" to "other"), obj("confirmed_by" to "other"),
        )) {
            assertNull(work.handoffSource(report.adding(change), direct, shown))
        }
        val history = Route(Page.REPORT, "fix", "job")
        assertNull(work.handoffSource(report, history, shown))
        work.store(
            "/jobs/job",
            obj(
                "id" to "job",
                "assigned_to" to "tech",
                "asset_id" to "unit",
                "version" to 3,
                "status" to "open",
                "fix_record_id" to "fix",
            ),
        )
        val earlier = requireNotNull(work.handoffSource(report, history, shown))
        assertEquals(false, earlier.opt("current_for_job"))
        assertNull(ReportHandoff(earlier).text(customer = true, offline = false))
        assertEquals("Office notes", ReportHandoff(earlier).text(customer = false, offline = true))
    }
}
