package com.ductdelta.mobile

class VisitText(value: String) {
    val text = value.trim()
    val problem =
        when {
            '\u0000' in text -> "Remove the unsupported character."
            text.codePointCount(0, text.length) > 4000 -> "Use up to 4,000 characters."
            else -> ""
        }
    val enabled
        get() = text.isNotEmpty() && problem.isEmpty()
}

// A note belongs to a visit, even if its current question changes.
data class VisitTools(val id: String, val job: String, val unit: String, val epoch: Long) {
    fun note(value: String, current: VisitTools?): Record? {
        val entry = VisitText(value)
        if (current != this || !entry.enabled) return null
        return event(id, "note", obj("text" to entry.text))
    }
}

fun visitTools(
    route: Route,
    job: Record,
    session: Record,
    user: String,
    changes: List<Record>,
    epoch: Long,
): VisitTools? {
    if (
        route.page != Page.VISIT ||
            route.context.isEmpty() ||
            route.context != job.id ||
            route.id != session.id ||
            job.obj("asset").id != job.str("asset_id") ||
            !visitWritable(job, session, user, changes)
    )
        return null
    return VisitTools(route.id, job.id, job.str("asset_id"), epoch)
}

val FieldModel.visitTarget: VisitTools?
    get() {
        if (
            route.page != Page.VISIT ||
                !workspace.signedIn ||
                locked ||
                workspace.updateRequired ||
                editingResult != null ||
                photo.pending
        )
            return null
        return visitTools(
            route,
            currentWork,
            workspace.displayVisit(record),
            user.id,
            workspace.queue,
            workspace.epoch,
        )
    }

fun FieldModel.saveNote(target: VisitTools) {
    perform {
        workspace.expireIfNeeded()
        val row =
            target.note(field("note"), visitTarget)
                ?: throw ServiceError(0, "Review the visit and note before saving.")
        save(listOf(row), route)
    }
}

fun FieldModel.visitDestination(page: Page, target: VisitTools) {
    if (visitTarget != target || page !in listOf(Page.REPAIR, Page.PLAN)) return
    perform {
        val job = workspace.get("/jobs/" + target.job)
        if (
            target !=
                visitTools(
                    route,
                    job,
                    workspace.displayVisit(record),
                    user.id,
                    workspace.queue,
                    workspace.epoch,
                )
        )
            throw ServiceError(0, "The job changed. Refresh this visit.")
        open(Route(page, job.id, target.unit, job.int("version")))
    }
}
