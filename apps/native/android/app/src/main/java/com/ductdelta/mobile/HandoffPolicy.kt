package com.ductdelta.mobile

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.json.JSONArray

// Keep the zone on every receipt. A reply can arrive in the repeated hour
// after daylight saving ends, or on the next day in the company's time zone.
fun leadTime(value: String, zone: ZoneId, sent: String? = null): String {
    fun local(text: String) = runCatching { Instant.parse(text).atZone(zone) }.getOrNull()
    val time = local(value) ?: return value
    val sameDay = sent?.let { local(it)?.toLocalDate() } == time.toLocalDate()
    val date = if (sameDay) "" else "d MMM yyyy · "
    return DateTimeFormatter.ofPattern(date + "HH:mm z", Locale.ENGLISH).format(time)
}

fun helpVisit(path: String): String? {
    val parts = path.trim('/').split('/')
    return if (parts.size == 3 && parts.first() == "sessions" && parts.last() == "help") parts[1]
    else null
}

fun cacheAllowed(path: String): Boolean {
    val route = path.substringBefore('?')
    return !route.startsWith("/library/") &&
        route != "/help" &&
        !route.startsWith("/help/") &&
        route != "/auth/sessions" &&
        !route.endsWith("/follow-up")
}

fun helpCopy(data: Record, visit: String, user: String): Record {
    val answers =
        data.rows("requests").filter {
            it.id.isNotEmpty() &&
                it.str("session_id") == visit &&
                it.str("requested_by") == user &&
                it.str("status") == "answered" &&
                it.str("reply").isNotBlank()
        }
    return obj("saved" to true, "requests" to JSONArray(answers))
}

fun sentQuestion(
    row: Record,
    id: String,
    session: String,
    user: String,
    recipient: String,
    text: String,
): Boolean =
    id.isNotEmpty() &&
        row.id == id &&
        row.str("session_id") == session &&
        row.str("requested_by") == user &&
        row.str("recipient_id") == recipient &&
        row.str("question") == text &&
        text.isNotEmpty()

fun sentReply(row: Record, id: String, recipient: String, text: String): Boolean =
    id.isNotEmpty() &&
        row.id == id &&
        row.str("recipient_id") == recipient &&
        row.str("status") == "answered" &&
        text.isNotEmpty() &&
        row.str("reply") == text

val FieldModel.waitingForReply
    get() =
        route.page == Page.HELP &&
            !busy &&
            !workspace.offline &&
            record.rows("requests").any { it.str("status") in listOf("sent", "acknowledged") }

// A successful read can recover a lost POST. A competing edit remains a draft.
fun FieldModel.reconcileMessages(data: Record) {
    if (data.flag("saved")) return
    val matches =
        if (route.page == Page.HELP)
            data.rows("requests").any {
                sentQuestion(
                    it,
                    field("_key"),
                    route.id,
                    user.id,
                    field("recipient"),
                    field("question"),
                )
            }
        else sentReply(data, route.id, user.id, field("reply"))
    if (matches) {
        workspace.saveDraft(route.draft, null)
        clearForm()
        notice = LeadStrings.delivered
    }
}

enum class CopyTarget {
    OFFICE,
    CUSTOMER,
    FOLLOW_UP,
}

data class CopyFeedback(val target: CopyTarget, val copied: Boolean) {
    fun allowsSelection(section: CopyTarget) = target == section && !copied

    fun messageFor(section: CopyTarget): String? {
        if (target != section) return null
        return when (target) {
            CopyTarget.OFFICE -> if (copied) ReportStrings.copied else ReportStrings.selectOffice
            CopyTarget.CUSTOMER ->
                if (copied) OfficeStrings.customerCopied else OfficeStrings.selectCustomer
            CopyTarget.FOLLOW_UP -> if (copied) OfficeStrings.customerCopied else PlanStrings.selectUpdate
        }
    }
}

// Reopening a job can retire a report without changing its version. Compare
// the status and both displayed messages before copying either one.
data class ReportHandoff(
    val id: String,
    val job: String,
    val asset: String,
    val session: String,
    val confirmer: String,
    val version: Int,
    val current: Boolean?,
    val office: String,
    private val customerText: String,
) {
    constructor(
        report: Record,
        evidence: RepairEvidence? = null,
    ) : this(
        report.id,
        report.str("job_id"),
        report.str("asset_id"),
        report.str("session_id"),
        report.str("confirmed_by"),
        report.int("version"),
        report.opt("current_for_job") as? Boolean,
        // This is the service's stored FSM summary format, independent of the app's labels.
        if (confirmedResult(report, evidence) == "restored") report.str("fsm_summary")
        else
            report
                .str("fsm_summary")
                .split('\n')
                .filterNot { it.startsWith("Service at visit: Repaired and checked") }
                .joinToString("\n"),
        if (report.str("action").isBlank() || listOf("saved", "pending", "refused").any(report::flag))
            ""
        else customerReport(report, evidence),
    )

    fun text(customer: Boolean, offline: Boolean): String? {
        if (id.isBlank() || job.isBlank() || asset.isBlank() || version <= 0) return null
        if (customer && (offline || current != true)) return null
        return (if (customer) customerText else office).takeIf { it.isNotBlank() }
    }

    fun verifies(previous: ReportHandoff): Boolean =
        id == previous.id &&
            job == previous.job &&
            asset == previous.asset &&
            session == previous.session &&
            confirmer == previous.confirmer &&
            version >= previous.version
}

// A reopened job can retire its latest report without changing the report version.
fun Workspace.handoffSource(row: Record, route: Route, previous: ReportHandoff): Record? {
    if (
        route.page != Page.REPORT ||
            !validSession(origin, profile) ||
            !readableReport(row, route.id) ||
            row.flag("pending") ||
            row.flag("saved") ||
            !ReportHandoff(row).verifies(previous)
    )
        return null
    val source = reportOptions(previous.job, row, offline = false)?.source
    if (route.context.isNotEmpty() && (route.context != previous.job || source == null)) return null
    return if (source == null) row else source.verified(row, profile)
}

fun reportRefused(status: Int) = status in listOf(403, 404, 410)
