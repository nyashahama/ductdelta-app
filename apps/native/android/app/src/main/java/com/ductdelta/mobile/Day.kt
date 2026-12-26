package com.ductdelta.mobile

fun listJobs(
    rows: List<Record>,
    changes: List<Record>,
    page: Page,
    term: String,
    submitted: Boolean,
): List<Record> {
    val stored = rows.map { it.id }.toSet()
    val queued =
        changes
            .filter {
                it.str("path") == "/v1/jobs" && !it.has("error") && it.obj("body").id !in stored
            }
            .map { it.obj("body") }
    return (queued + rows)
        .distinctBy { it.id }
        .map { jobView(it.adding(it.obj("details")), changes) }
        .filter { job ->
            when (page) {
                Page.HISTORY -> job.str("status") in listOf("closed", "cancelled")
                Page.FIND -> submitted && job.id in stored || matchesFieldRecord(job, term)
                else -> true
            }
        }
}

data class DayShortcut(val title: String, val route: Route)

// Revalidate the job and card on open even when the direct action was available.
fun dayShortcut(
    job: Record,
    visit: Record,
    user: String,
    drafts: Record,
    changes: List<Record>,
): DayShortcut? {
    if (!visitWritable(job, visit, user, emptyList())) return null
    if (
        !visitWritable(job, visit, user, changes) ||
            changes.any { it.str("resource_id") == visit.id && it.has("error") }
    )
        return DayShortcut("Review sync", Route(Page.SYNC))
    val next = Route(Page.VISIT, visit.id, job.id)
    if (visit.rows("events").any(::safetyStop)) return DayShortcut("Review safety stop", next)
    val repair = Route(Page.REPAIR, job.id, job.str("asset_id"), job.int("version"))
    if (drafts.has(repair.draft)) return DayShortcut("Continue repair", repair)
    if (missingStep(visit)) return DayShortcut("Update visit", next)
    val card = currentCard(visit)
    if (card != null) {
        val reading = Route(Page.READING, visit.id, job.id, card.int("seq"))
        if (card.str("kind") == "test" && drafts.obj(reading.draft).str("reading").isNotEmpty())
            return DayShortcut("Resume reading", reading)
        if (card.str("kind") == "conclude") return DayShortcut("Review conclusion", next)
    }
    return DayShortcut("Continue visit", next)
}

fun FieldModel.dayDetails(action: DayShortcut, visit: Record): String {
    if (action.route.page != Page.READING) return ""
    val card = currentCard(visit) ?: return ""
    val draft = workspace.drafts.obj(action.route.draft)
    val expected = card.obj("expected")
    val unit =
        draft.str("unit").ifEmpty {
            preferredUnit(expected.str("unit"), company.str("unit_system"))
        }
    val raw = draft.str("reading")
    val spec = specs[unit] ?: return ""
    val scale = meterScale(expected, unit, spec.parse(raw))
    return joined("Draft", raw + " " + spec.label, scale?.comparison(spec.label).orEmpty())
}
