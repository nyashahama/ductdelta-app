package com.ductdelta.mobile

import org.json.JSONArray

// The journal order stays stable even when a selection is shown first.
data class QueueReview(
    val resource: String,
    val retryID: String,
    val heldReport: String,
    val releases: Set<String>,
    val hasSite: Boolean,
    val unconfirmed: Boolean,
    val count: Int,
    private val owner: String,
    private val snapshot: String,
    private val epoch: Long,
    private val site: DraftRemoval?,
) {
    val title
        get() = if (count == 1) "Discard this change" else "Discard all $count changes"

    fun removalContext(label: QueueLabel) =
        if (count == 1) label.summary else label.assignment.ifEmpty { "Related changes" }

    val consequences: String
        get() {
            val warning =
                if (unconfirmed)
                    "Removing the local copy cannot undo work the server may already have received."
                else "This cannot be undone."
            return listOf(
                    if (count == 1) "" else "Remove all $count listed changes for this record?",
                    if (hasSite) "The new job’s saved site choice will also be removed." else "",
                    warning,
                )
                .filter { it.isNotEmpty() }
                .joinToString("\n")
        }

    override fun toString() = "QueueReview"
}

// A unit must never take a waiting repair report with it. Require a
// separate review of that report, even if access to the job has changed.
fun heldUnitReport(group: List<Record>): String {
    val plate = group.firstOrNull { it.str("path") == "/v1/assets" && it.has("error") } ?: return ""
    return group
        .firstOrNull {
            it.str("path") == "/v1/jobs/" + plate.str("resource_id") + "/close" &&
                it.str("method") == "POST" &&
                !it.has("blob") &&
                (!it.has("error") || it.int("status") == 424) &&
                it.obj("body").obj("fix_record").length() > 0
        }
        ?.id
        .orEmpty()
}

fun Workspace.queueReview(resource: String): QueueReview? {
    if (resource.isEmpty() || !signedIn || updateRequired || !validSession(origin, profile))
        return null
    val group = queue.filter { it.str("resource_id") == resource }
    if (group.isEmpty()) return null
    val creates = group.any { it.str("path") == "/v1/jobs" && it.obj("body").id == resource }
    val site = if (creates) draftRemoval(Route(Page.IDENTIFY, resource, "", 1).draft) else null
    val sitePreview = creates && group.any { it.obj("site_preview").str("name").isNotEmpty() }
    var retry = ""
    val releases = mutableSetOf<String>()
    for (row in group) {
        if (!row.has("error")) continue
        if (releases.isEmpty()) {
            if (
                captureRecovery(row)?.canRetry != true &&
                    row.int("status") in listOf(401, 403, 404, 409, 410, 412, 424, 426) ||
                    refusedCancellation(row, resource) ||
                    refusedCheck(row)
            )
                break
            retry = row.id
        } else if (row.int("status") != 424) break
        releases.add(row.id)
    }
    return QueueReview(
        resource,
        retry,
        heldUnitReport(group),
        releases,
        site != null || sitePreview,
        group.any { it.flag("awaiting_confirmation") },
        group.size,
        profileScope(origin, profile),
        localStamp(JSONArray(group).toString().toByteArray()),
        epoch,
        site,
    )
}

fun Workspace.discard(review: QueueReview) {
    expireIfNeeded()
    if (queueReview(review.resource) != review)
        throw ServiceError(0, "The saved changes have moved. Review Sync again.")
    discard(review.resource)
}
