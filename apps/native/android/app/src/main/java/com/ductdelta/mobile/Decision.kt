package com.ductdelta.mobile

import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*

data class RepairStart(val job: Record, val visit: Record) {
    val target
        get() = Route(Page.REPAIR, job.id, job.str("asset_id"), job.int("version"))
}

private fun changedConclusion(): Nothing =
    throw ServiceError(0, "The visit or assignment changed. Check the work order and try again.")

fun Workspace.currentDecision(route: Route, original: Record): RepairStart {
    expireIfNeeded()
    if (
        route.page != Page.VISIT ||
            !signedIn ||
            updateRequired ||
            original.id.isEmpty() ||
            original.id != route.context
    )
        changedConclusion()
    val job = cached("/jobs/" + original.id)
    val visit = displayVisit(keepingSteps(cached(route.path), job.obj("session")))
    if (
        job.id != original.id ||
            job.int("version") < original.int("version") ||
            job.int("version") <= 0 ||
            job.str("asset_id") != original.str("asset_id") ||
            job.obj("asset").id != job.str("asset_id") ||
            visit.id != route.id ||
            !visitWritable(job, visit, profile.obj("user").id, queue)
    )
        changedConclusion()
    return RepairStart(job, visit)
}

fun Workspace.queueDecision(
    route: Route,
    original: Record,
    shown: Record,
    seq: Int,
    accept: Boolean,
    fields: Map<String, String>,
): Record {
    val current = currentDecision(route, original)
    val card = currentCard(current.visit) ?: changedConclusion()
    val displayed = currentCard(displayVisit(shown)) ?: changedConclusion()
    if (
        shown.id != route.id ||
            shown.str("job_id") != original.id ||
            missingStep(current.visit) ||
            current.visit.str("status") != "concluded" ||
            card.str("kind") != "conclude" ||
            card.int("seq") != seq ||
            displayed.int("seq") != seq ||
            displayed.obj("conclusion").str("cause") != card.obj("conclusion").str("cause") ||
            queue.any { it.str("resource_id") == route.id && it.has("error") }
    )
        changedConclusion()
    val body =
        obj(
            "event_id" to uuid7(),
            "card_seq" to seq,
            "decision" to if (accept) "accept" else "reject",
        )
    if (!accept) {
        val reason = fields[StepDraft(seq).rejection].orEmpty().trim()
        if (reason.isEmpty()) throw ServiceError(0, "Enter a reason to continue.")
        body.put("reason", reason)
    }
    val row = change(route.id, route.path + "/conclusion", body)
    val keep = remainingVisitFields(fields, row)
    enqueue(listOf(row), route.draft, if (keep.isEmpty()) null else Record(keep))
    return row
}

// The caller's screen has a short wait budget. The view model owns a longer
// send so late confirmation cannot overwrite a working repair form.
suspend fun Workspace.sendDecision(
    scope: CoroutineScope,
    limitMs: Long = 1500,
    settled: () -> Unit,
) {
    val generation = epoch
    val delivery =
        scope.launch {
            try {
                if (generation == epoch) sync(interrupt = false)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                /* The original change remains in the journal. */
            } finally {
                settled()
            }
        }
    withTimeoutOrNull(limitMs) { delivery.join() }
    if (epoch != generation || !signedIn || updateRequired) throw CancellationException()
}

fun FieldModel.decide(seq: Int, accept: Boolean) {
    val screen = route
    val job = currentWork
    val shown = record
    val generation = workspace.epoch
    perform {
        if (generation != workspace.epoch || route != screen) return@perform
        val row = workspace.queueDecision(screen, job, shown, seq, accept, fields)
        fields = remainingVisitFields(fields, row)
        workspace.sendDecision(viewModelScope) {
            if (signedIn && !workspace.signedIn) streamFailed(CancellationException())
            else if (
                generation == workspace.epoch &&
                    !busy &&
                    route.page == Page.REPAIR &&
                    route.id == job.id &&
                    record.obj("session").id == screen.id
            ) {
                runCatching { reconcileRepair() }
                    .onFailure { error = it.message ?: "Review the visit in Sync." }
                revision++
            } else if (generation == workspace.epoch && route == screen && !busy) {
                val latest = runCatching { workspace.cached(screen.path) }.getOrNull()
                if (latest?.id == screen.id) {
                    record = latest
                    revision++
                }
            }
        }
        if (route != screen) return@perform
        val pending = workspace.queue.firstOrNull { it.id == row.id }
        if (pending?.has("error") == true) {
            open(Route(Page.SYNC))
            return@perform
        }
        val review = workspace.currentDecision(screen, job)
        record = workspace.cached(screen.path)
        if (pending != null) notice = "Decision saved on this phone. Waiting to sync."
        if (accept && acceptedProposal(review.visit)?.int("seq") == seq)
            open(review.target, review = review)
    }
}
