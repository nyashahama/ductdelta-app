package com.ductdelta.mobile

data class RepairLinks(val title: String, val earlier: List<Route>)

fun Workspace.repairLinks(job: Record): RepairLinks {
    val empty = RepairLinks(JobStrings.recordRepair, emptyList())
    if (
        !assignedWork(job, profile.obj("user").id) ||
            job.flag("pending") ||
            job.flag("refused") ||
            job.id.isEmpty()
    )
        return empty
    val current = Route(Page.REPAIR, job.id, job.str("asset_id"), job.int("version"))
    val form = drafts.obj(current.draft)
    val title =
        if (form.length() == 0) empty.title
        else if (earlierReport(form, job)) JobStrings.earlierRepair else JobStrings.resumeRepair
    val earlier =
        drafts
            .keys()
            .asSequence()
            .mapNotNull { key ->
                val next = Route.fromDraft(key) ?: return@mapNotNull null
                next.takeIf {
                    it.page == Page.REPAIR &&
                        it.id == current.id &&
                        it != current &&
                        it.draft == key &&
                        earlierRepair(it) != null
                }
            }
            .sortedWith(compareByDescending<Route> { it.version }.thenByDescending { it.context })
            .toList()
    return RepairLinks(title, earlier)
}

data class ReportSymptom(
    val reference: String,
    val label: String,
    val hint: String,
    val editable: Boolean,
)

fun reportSymptom(job: Record, visit: Record, fields: Map<String, String>): ReportSymptom {
    val summary = job.obj("session")
    val active = summary.str("status") in listOf("active", "concluded")
    val current =
        active &&
            visit.id.isNotEmpty() &&
            visit.id == summary.id &&
            visit.str("job_id") == job.id &&
            !visit.flag("refused")
    val symptom =
        if (current)
            visit
                .rows("events")
                .firstOrNull { it.str("kind") == "symptom" }
                ?.obj("payload")
                ?.str("text")
                ?.trim()
                .orEmpty()
        else ""
    val issue = job.str("reported_fault").trim()
    val source = symptom.ifEmpty { issue }
    val label = if (symptom.isEmpty()) JobStrings.issue else ReportStrings.diagnosisSymptom
    return ReportSymptom(
        if (source == fields["symptom"]?.trim()) "" else source,
        label,
        if (active) ReportStrings.useDiagnosis
        else if (issue.isEmpty()) ReportStrings.observed else IssueStrings.useReported,
        !active || "symptom" in fields,
    )
}
