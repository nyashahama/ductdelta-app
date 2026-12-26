package com.ductdelta.mobile

// UUID.fromString also accepts shortened groups on some Android versions.
private val linkUUID = Regex("[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}")

internal fun linkID(value: String): String? =
    value
        .takeIf { linkUUID.matches(it) && it != "00000000-0000-0000-0000-000000000000" }
        ?.lowercase()

/**
 * Resolve only a destination. The normal screen load still enforces access and refreshes the
 * record. Neither credentials nor form data come from a URL.
 */
suspend fun Workspace.resolveLink(address: String, scheme: String = "ductdelta"): Route? {
    expireIfNeeded()
    val prefix = "$scheme://"
    if (
        !signedIn ||
            updateRequired ||
            scheme.isEmpty() ||
            address.length > 100 ||
            !address.startsWith(prefix)
    )
        return null

    // Match the original spelling before any URL decoding or path normalization.
    // Both scheme://job/id and scheme:///job/id are used by mobile senders.
    val path = address.removePrefix(prefix).removePrefix("/")
    val user = profile.obj("user")
    val lead = user.str("role") in listOf("lead", "admin")
    when (path) {
        "" -> return Route(Page.DAY)
        "library" -> return Route(Page.LIBRARY)
        "me" -> return Route(Page.PROFILE)
        "profile/about" -> return Route(Page.ACCOUNT)
        "profile/devices" -> return Route(Page.DEVICES)
        "profile/drafts" -> return Route(Page.DRAFTS)
        "find-job" -> return Route(Page.FIND)
        "history" -> return Route(Page.HISTORY)
        "sync",
        "sync/attention" -> return Route(Page.SYNC)
        "help" -> return if (lead) Route(Page.INBOX) else null
    }

    val parts = path.split('/')
    if (parts.size == 2 && '?' in parts[1]) {
        val id = linkID(parts[1].substringBefore('?')) ?: return null
        return when (parts[0] to parts[1].substringAfter('?')) {
            "asset" to "view=history" -> Route(Page.UNIT, id, "history")
            "fix" to "view=transcript" -> Route(Page.REPORT, id, "transcript")
            "fix" to "view=edit" -> Route(Page.REPORT, id, "edit")
            else -> null
        }
    }
    val help = parts.size == 3 && parts[0] == "session" && parts[2] == "help"
    val plan = parts.size == 3 && parts[0] == "job" && parts[2] == "follow-up"
    if (parts.size != 2 && !help && !plan) return null
    val id = linkID(parts[1]) ?: return null
    return when (parts[0]) {
        "job" -> {
            if (!plan || queue.any { it.str("resource_id") == id }) return Route(Page.JOB, id)
            val job = get("/jobs/$id")
            if (job.id != id) return null
            val target = planRoute(job, id) ?: return Route(Page.JOB, id)
            if (target.context.isNotEmpty() && linkID(target.context) == null)
                return Route(Page.JOB, id)
            target
        }
        "asset" -> Route(Page.UNIT, id)
        "fix" -> Route(Page.REPORT, id)
        "page" -> Route(Page.DOCUMENT, id)
        "help" -> if (lead) Route(Page.REPLY, id) else null
        "manual" -> {
            val unit = get("/assets/$id")
            if (unit.id != id || !unit.flag("has_manuals")) return null
            val model = linkID(unit.str("equipment_model_id")) ?: return null
            Route(Page.LIBRARY, id, model)
        }
        "session" -> {
            val visit = get("/sessions/$id")
            if (visit.id != id) return null
            val parent = linkID(visit.str("job_id")) ?: return null
            val job = get("/jobs/$parent")
            if (job.id != parent) return null
            if (!visitWritable(job, visit, user.id, queue)) return Route(Page.JOB, parent)
            if (help) Route(Page.HELP, id) else Route(Page.VISIT, id, parent)
        }
        else -> null
    }
}

// The original confirmer may still edit after a reassignment. Use the
// authenticated report's job and session, never the current assignment.
fun Workspace.editLinkIssue(report: Record, route: Route, source: Record? = null): String? {
    editAccess(report, route).reason?.let {
        return it
    }
    val job = report.str("job_id")
    val session = report.str("session_id")
    if (source != null && (source.str("job_id") != job || source.str("session_id") != session))
        return "The visit changed. Review the latest report before editing."
    if (
        queue.any { row ->
            val target = row.str("resource_id")
            target == report.id ||
                target == job ||
                session.isNotEmpty() && target == session ||
                row.obj("body").obj("fix_record").id == report.id
        }
    )
        return "Sync the outstanding changes before editing this report."
    return null
}

// Only the authorized parent can supply a detail's identity.
fun Route.linkDetail(record: Record, visit: Record): Route? {
    if (record.id != id) return null
    if (page == Page.UNIT && context == "history") return this
    if (page != Page.REPORT || context != "transcript") return null
    val session = linkID(record.str("session_id")) ?: return null
    val job = linkID(record.str("job_id")) ?: return null
    if (visit.id != session || visit.str("job_id") != job) return null
    return Route(Page.LOG, session, job)
}

suspend fun FieldModel.openLink(next: Route) {
    val edit = next.page == Page.REPORT && next.context == "edit"
    if (
        !(edit ||
            next.page == Page.REPORT && next.context == "transcript" ||
            next.page == Page.UNIT && next.context == "history")
    ) {
        open(next)
        return
    }
    val parent = Route(next.page, next.id)
    val epoch = workspace.epoch
    open(parent)
    if (
        route != parent ||
            workspace.epoch != epoch ||
            !workspace.signedIn ||
            workspace.updateRequired
    )
        return
    if (edit) {
        workspace.editLinkIssue(record, parent)?.let {
            notice = it
            return
        }
        val source = record
        val editor = Route(Page.EDIT, parent.id, record.str("asset_id"), record.int("version"))
        try {
            open(editor, keepParent = true)
        } catch (failure: ServiceError) {
            if (
                route != editor ||
                    workspace.epoch != epoch ||
                    !workspace.signedIn ||
                    workspace.updateRequired
            )
                throw failure
            open(parent)
            throw failure
        }
        if (
            route != editor ||
                workspace.epoch != epoch ||
                !workspace.signedIn ||
                workspace.updateRequired
        )
            return
        workspace.editLinkIssue(record, editor, source)?.let {
            open(parent)
            notice = it
        }
        return
    }
    val detail = next.linkDetail(record, results)
    if (detail == null) {
        notice = "This visit log is unavailable. Refresh the report to check again."
        return
    }
    open(detail, keepParent = true)
}
