package com.ductdelta.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ReviewDecisionTests {
    @Test
    fun onlyTheDeliveredCurrentReportGetsSuccessFeedback() {
        val route = Route(Page.REPORT, "fix")
        val report = obj(
            "id" to "fix", "version" to 1, "current_for_job" to true,
            "confirmed_at" to "2026-11-08T12:00:00Z", "job_id" to "job", "session_id" to "visit",
        )
        val body = obj("fix_record" to obj("id" to "fix"))
        val job = change("job", "/jobs/job/close", body)
        val visit = change("visit", "/sessions/visit/close", body)
        assertTrue(deliveredReport(route, report, listOf(job), waiting = false))
        assertTrue(deliveredReport(route, report, listOf(visit), waiting = false))
        assertFalse(deliveredReport(route, report, listOf(job), waiting = true))
        assertFalse(deliveredReport(Route(Page.SYNC, "fix"), report, listOf(job), waiting = false))
        for (changes in listOf(
            emptyList(), listOf(job, visit),
            listOf(change("job", "/jobs/job/close", obj("fix_record" to obj("id" to "other")))),
            listOf(change("other", "/sessions/other/close", body)),
            listOf(change("other", "/jobs/other/close", body)),
            listOf(change("job", "/jobs/job", body, method = "PATCH")),
        )) {
            assertFalse(deliveredReport(route, report, changes, waiting = false))
        }
        for (change in listOf(
            obj("id" to "other"), obj("current_for_job" to false), obj("saved" to true),
            obj("version" to 0), obj("confirmed_at" to ""),
        )) {
            assertFalse(deliveredReport(route, report.adding(change), listOf(job), waiting = false))
        }
    }

    @Test
    fun onlyOutcomeSourceCanConfirmHeldOrCallback() {
        val saved =
            obj(
                "saved" to true,
                "reviewed_at" to "2026-11-08T12:00:00Z",
                "reviewed_by" to "lead",
                "service_result" to "restored",
                "outcome" to "held",
            )
        for (source in listOf(null, JSONObject.NULL, "labeller", "future", true)) {
            val report = saved.adding(obj("outcome_source" to source))
            assertEquals("No verified decision", ReviewDecision(report).label)
            assertEquals(
                "Possible callback",
                ReviewDecision(report.adding(obj("outcome" to "callback"))).label,
            )
        }
        assertEquals(
            "Lead confirmed the repair held",
            ReviewDecision(saved.adding(obj("outcome_source" to "lead"))).label,
        )
        val callback = ReviewDecision(obj("outcome" to "callback", "outcome_source" to "lead"))
        assertEquals("Confirmed callback", callback.label)
        assertNull(callback.reviewedAt)
    }

    @Test
    fun reviewDateAndTeamNoteAreIndependentOfOutcome() {
        val date = "2026-11-09T00:30:00.123456+02:00"
        val review =
            ReviewDecision(
                obj(
                    "outcome" to "pending",
                    "reviewed_at" to date,
                    "team_note" to "  Check filter.\nCall lead.  ",
                )
            )
        assertEquals("Awaiting a decision", review.label)
        assertEquals(date, review.reviewedAt)
        assertEquals("Check filter.\nCall lead.", review.teamNote)
        for (value in
            listOf(
                JSONObject.NULL,
                false,
                "",
                "2026-02-30T12:00:00Z",
                "2026-11-09T00:30:00Zextra",
            )) {
            val old =
                ReviewDecision(
                    obj(
                        "outcome" to "future",
                        "outcome_source" to "lead",
                        "reviewed_at" to value,
                        "team_note" to " \n",
                        "notes" to "Service notes",
                    )
                )
            assertEquals("No verified decision", old.label)
            assertNull(old.reviewedAt)
            assertNull(old.teamNote)
        }
        assertEquals("No verified decision", ReviewDecision(obj()).label)
    }
}
