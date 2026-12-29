package com.ductdelta.mobile

import java.time.Instant
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class EditAccessTests {
    private val origin = "https://field.example.test"
    private val now = Instant.parse("2026-11-06T08:00:00Z")
    private val route = Route(Page.EDIT, "fix", "unit", 2)
    private val report =
        obj(
            "id" to "fix",
            "version" to 2,
            "asset_id" to "unit",
            "job_id" to "job",
            "confirmed_by" to "tech",
            "current_for_job" to true,
            "editable_until" to "2026-11-06T10:00:00.123456+02:00",
        )
    private val profile =
        obj(
            "origin" to origin,
            "token" to "test",
            "expires_at" to "2026-12-01T00:00:00Z",
            "tenant" to obj("id" to "team"),
            "user" to obj("id" to "tech", "role" to "tech", "active" to true),
        )

    @Test
    fun onlyConfirmerUntilReviewOrExclusiveDeadline() {
        val end = now.plusNanos(123456000)
        val allowed = reportEditAccess(report, route, origin, profile, now = end.minusNanos(1000))
        assertTrue(allowed.allowed)
        assertEquals(end, allowed.deadline)
        assertNull(allowed.reason)
        assertTrue(
            reportEditAccess(report, route, origin, profile, now = end)
                .reason
                ?.contains("24-hour") == true
        )
        for (change in
            listOf(
                obj("reviewed_at" to "2026-11-06T07:59:00Z"),
                obj("reviewed_at" to false),
                obj("reviewed_at" to ""),
                obj("reviewed_by" to "lead"),
                obj("confirmed_by" to "other", "assigned_to" to "tech"),
            )) {
            assertFalse(
                reportEditAccess(report.adding(change), route, origin, profile, now = now).allowed
            )
        }
        val earlier =
            report.adding(
                obj(
                    "current_for_job" to false,
                    "assigned_to" to "other",
                    "reviewed_at" to JSONObject.NULL,
                    "reviewed_by" to JSONObject.NULL,
                )
            )
        assertTrue(
            reportEditAccess(earlier, Route(Page.REPORT, "fix", "job"), origin, profile, now = now)
                .allowed
        )
    }

    @Test
    fun leadAndAdminCanEditReviewedAndOlderReportsWithinTenant() {
        val old =
            report.adding(
                obj(
                    "current_for_job" to false,
                    "reviewed_at" to "2026-10-01T00:00:00Z",
                    "editable_until" to "2026-10-02T00:00:00Z",
                    "confirmed_by" to "other",
                )
            )
        for (role in listOf("lead", "admin")) {
            val actor =
                profile.adding(obj("user" to profile.obj("user").adding(obj("role" to role))))
            assertTrue(reportEditAccess(old, route, origin, actor, now = now).allowed)
            for (change in
                listOf(
                    obj("tenant_id" to "another"),
                    obj("saved" to true),
                    obj("pending" to true),
                    obj("refused" to true),
                    obj("id" to "other"),
                    obj("job_id" to "../job"),
                    obj("session_id" to false),
                    obj("asset_id" to "new"),
                    obj("version" to 3),
                )) {
                assertFalse(
                    reportEditAccess(old.adding(change), route, origin, actor, now = now).allowed
                )
            }
        }
    }

    @Test
    fun requiresLiveAuthenticatedMatchingReport() {
        for (change in
            listOf(
                obj("role" to "owner"),
                obj("active" to false),
                obj("id" to ""),
                obj("tenant_id" to "other"),
            )) {
            val actor = profile.adding(obj("user" to profile.obj("user").adding(change)))
            assertFalse(reportEditAccess(report, route, origin, actor, now = now).allowed)
        }
        for (change in
            listOf(
                obj("token" to " "),
                obj("origin" to "elsewhere"),
                obj("tenant" to obj("id" to "")),
                obj("expires_at" to "2026-11-06T08:00:00Z"),
                obj("expires_at" to "2099-02-30T00:00:00Z"),
            )) {
            assertFalse(
                reportEditAccess(report, route, origin, profile.adding(change), now = now).allowed
            )
        }
        assertFalse(
            reportEditAccess(report, route, origin, profile, offline = true, now = now).allowed
        )
        assertFalse(
            reportEditAccess(report, route, origin, profile, updateRequired = true, now = now)
                .allowed
        )
        for (path in
            listOf(
                Route(Page.JOB, "fix"),
                Route(Page.REPORT, "fix", "different"),
                Route(Page.EDIT, "fix"),
            )) {
            assertFalse(reportEditAccess(report, path, origin, profile, now = now).allowed)
        }
    }

    @Test
    fun malformedDeadlineNeverExtendsWindow() {
        for (value in
            listOf(
                "",
                "2027-02-29T00:00:00Z",
                "2027-12-01T24:00:00Z",
                "2027-12-01T23:59:60Z",
                "2027-12-01T00:00:00",
                "2027-12-01T00:00:00+01:60",
                "2027-12-01T00:00:00Zextra",
            )) {
            assertFalse(
                value,
                reportEditAccess(
                        report.adding(obj("editable_until" to value)),
                        route,
                        origin,
                        profile,
                        now = now,
                    )
                    .allowed,
            )
        }
    }
}
