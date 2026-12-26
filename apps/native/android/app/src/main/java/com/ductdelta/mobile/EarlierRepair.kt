package com.ductdelta.mobile

// A diagnosis can start without advancing the job version. The visit and
// previous repair count travel with the draft even when its key is unchanged.
fun repairCount(job: Record): Int? {
    val latest = job.str("fix_record_id")
    if (!job.isNull("fix_record_id") && !validReportSession(latest)) return null
    if (job.isNull("fix_record_ids")) return if (latest.isEmpty()) 0 else 1
    val ids = job.strings("fix_record_ids")
    if (
        job.optJSONArray("fix_record_ids")?.length() != ids.size ||
            ids.any { !validReportSession(it) } ||
            ids.distinctBy { it.lowercase() }.size != ids.size ||
            latest.isNotEmpty() && ids.firstOrNull() != latest
    )
        return null
    return ids.size
}

fun repairMatches(form: Record, job: Record): Boolean {
    val count = repairCount(job) ?: return false
    if (!form.has("_fixCount")) return count == 0
    return form.str("_fixCount") == count.toString()
}

private fun currentDiagnosis(job: Record): String {
    val summary = job.obj("session")
    return if (summary.str("status") in listOf("active", "concluded")) summary.id else ""
}

fun earlierReport(form: Record, job: Record): Boolean {
    if (form.length() == 0) return false
    if (!repairMatches(form, job)) return true
    val source = form.str("_evidence").substringBefore('\n')
    val visit = job.obj("session")
    // Let reviewRepair retire guidance from this abandoned visit, preserving
    // only the technician's own observations.
    if (
        guidedRepair { form.str(it) } &&
            source.isNotEmpty() &&
            visit.id == source &&
            visit.str("status") == "abandoned"
    )
        return false
    return source != currentDiagnosis(job)
}

data class EarlierRepair(
    val source: Route,
    val target: Route,
    val sameUnit: Boolean,
    val canMove: Boolean,
    val currentDraft: Boolean,
    val message: String,
    val text: String,
    private val removal: DraftRemoval,
    val diagnosis: String,
    private val status: String,
    private val visit: String,
    private val history: List<String>,
    private val identity: List<String>,
) {
    override fun toString() = "EarlierRepair"
}

fun Workspace.earlierRepair(source: Route): EarlierRepair? {
    val user = profile.obj("user").id
    val tenant = profile.obj("tenant").id
    val form = drafts.obj(source.draft)
    if (
        source.page != Page.REPAIR ||
            source.version <= 0 ||
            !validReportSession(source.id) ||
            !validReportSession(source.context) ||
            form.length() == 0 ||
            form.keys().asSequence().any { form.opt(it) !is String } ||
            !validSession(origin, profile)
    )
        return null
    val removal = draftRemoval(source.draft) ?: return null
    val (original, blocked) = reportContext(source.id) ?: return null
    val job = runCatching { checkedJob(original) }.getOrNull() ?: return null
    val unit = job.obj("asset")
    if (
        source.path in blocked ||
            "/assets/" + source.context in blocked ||
            job.id != source.id ||
            !assignedWork(job, user) ||
            job.obj("assignee").length() > 0 && !job.obj("assignee").flag("active") ||
            listOf(job, unit, job.obj("assignee"), job.obj("session")).any {
                it.flag("refused") || it.has("tenant_id") && it.str("tenant_id") != tenant
            }
    )
        return null
    val sameUnit = source.context == job.str("asset_id") && source.context == unit.id
    val target = Route(Page.REPAIR, source.id, job.str("asset_id"), job.int("version"))
    val previous = form.str("_evidence").substringBefore('\n')
    val diagnosis = currentDiagnosis(job)
    if (
        "/sessions/$diagnosis" in blocked ||
            "/sessions/$previous" in blocked ||
            sameUnit && target == source && !earlierReport(form, job)
    )
        return null
    val hasCurrent = target != source && drafts.has(target.draft)
    val guided = guidedRepair { form.str(it) }
    val notes =
        form
            .keys()
            .asSequence()
            .filter { !guided || it in listOf("symptom", "notes") }
            .associateWith { form.str(it) }
    val text = editSummary(notes, earlier = true)
    var canMove = false
    var stamp = ""
    val message =
        when {
            !sameUnit ->
                if (job.str("asset_id").isEmpty())
                    "Check the unit on the job. This draft stays separate."
                else "The unit changed. Keep this draft separate from the current equipment."
            !repairMatches(form, job) ->
                "This job may have been reopened after a repair. This draft stays with the earlier visit."
            previous.isNotEmpty() || guided || form.str("_original").isNotEmpty() ->
                "This report belongs to an earlier visit. Only your own notes can be used for reference."
            hasCurrent ->
                "A separate draft is already saved for this visit. Both drafts are on this phone."
            !validReportSession(diagnosis) || source.version > target.version ->
                "The work order changed. Review this earlier draft separately."
            queue.any {
                it.str("resource_id") in listOf(job.id, diagnosis, unit.id) ||
                    it.obj("body").str("job_id") == job.id
            } -> "Check Sync before moving this report. Your draft is still on this phone."
            else -> {
                val saved = runCatching { cached("/sessions/$diagnosis") }.getOrDefault(obj())
                if (
                    visitWritable(job, saved, user, queue) &&
                        (!saved.has("tenant_id") || saved.str("tenant_id") == tenant) &&
                        !saved.flag("refused") &&
                        !saved.flag("missing") &&
                        !missingStep(keepingSteps(saved, job.obj("session"))) &&
                        displayVisit(saved).rows("events").none(::safetyStop)
                ) {
                    stamp = saved.toString()
                    canMove = true
                    "You started this report before diagnosis. Review your work before moving it to this visit."
                } else
                    "Review the current diagnosis before using this report. Your draft is still on this phone."
            }
        }
    return EarlierRepair(
        source,
        target,
        sameUnit,
        canMove,
        hasCurrent && sameUnit,
        message,
        text,
        removal,
        diagnosis,
        job.obj("session").str("status"),
        stamp,
        job.strings("fix_record_ids"),
        listOf(
            unit.str("serial"),
            unit.str("site_id"),
            job.str("fix_record_id"),
            job.str("status"),
            job.str("reported_fault"),
        ),
    )
}

// No requests or suspension between the confirmation check and journal write.
fun Workspace.adoptEarlierRepair(review: EarlierRepair): Route {
    expireIfNeeded()
    val count = reportContext(review.source.id)?.first?.let(::repairCount)
    if (!review.canMove || earlierRepair(review.source) != review || count == null)
        throw ServiceError(0, "The visit or draft changed. Check both drafts again.")
    val form = drafts.obj(review.source.draft)
    val fields = form.keys().asSequence().associateWith { form.str(it) }
    val next =
        Record(
            reviewRepair(fields, review.diagnosis + "\nclear\n\n", false) - "_repairAtPlan" +
                ("_fixCount" to count.toString())
        )
    if (review.source == review.target) saveDraft(review.source.draft, next)
    else movePlanRepair(review.source.draft, review.target.draft, next)
    return review.target
}
