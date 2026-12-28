package com.ductdelta.mobile

enum class ChangeStatus(val label: String) {
    WAITING(SyncStrings.queued),
    AWAITING(SyncStrings.awaiting),
    ATTENTION(SyncStrings.attention),
}

fun changeStatus(row: Record) =
    when {
        row.has("error") -> ChangeStatus.ATTENTION
        row.flag("awaiting_confirmation") -> ChangeStatus.AWAITING
        else -> ChangeStatus.WAITING
    }

// A stop takes effect on the phone immediately. A local hold does not
// prove the server received the report, even after the queue is empty.
class VisitDelivery(visit: Record, queue: List<Record>) {
    private val changes = mutableMapOf<String, ChangeStatus>()
    val safety: String

    init {
        var stop: ChangeStatus? = null
        val path = "/v1/sessions/" + visit.id
        for (row in queue) {
            if (
                visit.id.isEmpty() ||
                    row.str("resource_id") != visit.id ||
                    row.str("method") != "POST"
            )
                continue
            val body = row.obj("body")
            val event = row.str("path") == path + "/events"
            if (!event && row.str("path") != path + "/conclusion") continue
            val id = if (event) body.id else body.str("event_id")
            if (id.isEmpty()) continue
            val status = changeStatus(row)
            changes[id] = status
            if (event && safetyStop(body) && (stop == null || status > stop)) stop = status
        }
        safety =
            when (stop) {
                ChangeStatus.ATTENTION -> VisitStrings.safetyAttention
                ChangeStatus.AWAITING -> VisitStrings.safetyAwaiting
                ChangeStatus.WAITING -> VisitStrings.safetyWaiting
                null -> {
                    val recorded =
                        visit.rows("events").any {
                            !it.flag("pending") &&
                                it.str("kind") in listOf("skip", "feedback", "step_card") &&
                                safetyStop(it)
                        }
                    if (recorded) VisitStrings.safetyRecorded else VisitStrings.safetyHeld
                }
            }
    }

    fun status(row: Record): String? =
        if (row.flag("pending")) changes[row.id]?.label ?: VisitStrings.pending else null
}
