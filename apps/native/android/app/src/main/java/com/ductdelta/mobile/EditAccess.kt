package com.ductdelta.mobile

import java.time.Instant
import java.time.OffsetDateTime

data class EditAccess(val reason: String? = null, val deadline: Instant? = null) {
    val allowed
        get() = reason == null
}

// Instant.parse normalizes midnight at 24:00 and leap seconds. Require the
// server's complete timestamp, including seconds and a UTC offset.
private val editFormat =
    Regex(
        """[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?(?:Z|[+-][0-9]{2}:[0-9]{2})"""
    )

fun reportTime(value: String): Instant? {
    if (!editFormat.matches(value)) return null
    return runCatching { OffsetDateTime.parse(value).toInstant() }.getOrNull()
}

fun validEditID(id: String) = validReportSession(id) && id != "00000000-0000-0000-0000-000000000000"

fun reportEditAccess(
    report: Record,
    route: Route,
    origin: String,
    profile: Record,
    offline: Boolean = false,
    updateRequired: Boolean = false,
    now: Instant = Instant.now(),
): EditAccess {
    if (updateRequired) return EditAccess(AccountStrings.update)
    val user = profile.obj("user")
    val tenant = profile.obj("tenant").id
    if (
        origin.isBlank() ||
            profile.str("origin") != origin ||
            runCatching { profileScope(origin, profile) }.isFailure ||
            !validEditID(user.id) ||
            !validEditID(tenant) ||
            profile.str("token").isBlank() ||
            reportTime(profile.str("expires_at"))?.isAfter(now) != true
    ) {
        return EditAccess(ReportStrings.signIn)
    }
    if (
        listOf(profile, user, report).any {
            it.has("tenant_id") && it.str("tenant_id") != tenant
        } || report.has("refused") && report.opt("refused") != false
    ) {
        return EditAccess(ReportStrings.access)
    }
    val job = report.str("job_id")
    val unit = report.str("asset_id")
    val version = report.int("version")
    val reading = route.page == Page.REPORT && (route.context.isEmpty() || route.context == job)
    val editing = route.page == Page.EDIT && route.context == unit && route.version == version
    if (
        (!reading && !editing) ||
            route.id != report.id ||
            version <= 0 ||
            !listOf(report.id, job, unit, report.str("confirmed_by")).all(::validEditID) ||
            !report.isNull("session_id") && !validEditID(report.str("session_id"))
    ) {
        return EditAccess(ReportStrings.latest)
    }
    if (offline || listOf("saved", "pending").any { report.has(it) && report.opt(it) != false }) {
        return EditAccess(ReportStrings.reconnect)
    }

    // PATCH follows the original confirmer even after reopening or reassignment.
    // A job link or customer copy has separate access rules.
    if (user.str("role") in listOf("lead", "admin")) return EditAccess()
    if (report.str("confirmed_by") != user.id) {
        return EditAccess(ReportStrings.notYours)
    }
    if (!report.isNull("reviewed_at") || !report.isNull("reviewed_by")) {
        return EditAccess(ReportStrings.leadReviewed)
    }
    val end = reportTime(report.str("editable_until")) ?: return EditAccess(ReportStrings.deadline)
    if (now >= end) return EditAccess(ReportStrings.expired)
    return EditAccess(deadline = end)
}

fun Workspace.editAccess(report: Record, route: Route, now: Instant = Instant.now()) =
    reportEditAccess(report, route, origin, profile, offline, updateRequired, now)
