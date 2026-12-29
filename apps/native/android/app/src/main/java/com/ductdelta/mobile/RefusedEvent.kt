package com.ductdelta.mobile

// Bind confirmation to the exact refusal, including the upload and reading
// recovery copy. Queue position can change when other visits finish sending.
data class RefusedEvent(
    val id: String,
    private val owner: String,
    private val epoch: Long,
    private val snapshot: String,
    private val held: Set<String>,
) {
    fun remaining(queue: List<Record>) =
        queue.mapNotNull { row ->
            when (row.id) {
                id -> null
                in held ->
                    json(row.toString()).apply {
                        remove("error")
                        remove("status")
                    }
                else -> row
            }
        }
}

private fun visitEvent(row: Record, visit: String): Boolean {
    val body = row.obj("body")
    val kind = body.str("kind")
    return validReportSession(row.id) &&
        validReportSession(body.id) &&
        row.str("method") == "POST" &&
        row.str("path") == "/v1/sessions/$visit/events" &&
        body.obj("payload").int("v") == 1 &&
        kind in
            listOf(
                "answer",
                "reading",
                "skip",
                "feedback",
                "correction",
                "photo",
                "audio",
                "note",
            ) &&
        (!row.has("blob") || (kind in listOf("photo", "audio") && row.str("blob") == kind))
}

fun Workspace.refusedEvent(row: Record): RefusedEvent? {
    val visit = row.str("resource_id")
    val status = row.int("status")
    val refused = status in 400..499 && status !in listOf(401, 408, 424, 426, 429)
    if (
        row.str("error").isBlank() ||
            !validReportSession(visit) ||
            (!visitEvent(row, visit) && endRequest(row) == null) ||
            !refused && (row.has("status") || !row.has("blob")) ||
            !signedIn ||
            updateRequired ||
            !validSession(origin, profile) ||
            queue.distinctBy { it.id }.size != queue.size
    )
        return null
    val group = queue.filter { it.str("resource_id") == visit }
    val index = group.indexOfFirst { it.has("error") }
    val snapshot = row.toString()
    if (index < 0 || group[index].id != row.id || group[index].toString() != snapshot) return null

    // Only standalone observations can resume. A correction, step answer,
    // decision or close may rely on the refused evidence. Earlier imported
    // queues store the 424 explicitly. Native replay leaves it pending.
    val held = mutableSetOf<String>()
    for (next in group.drop(index + 1)) {
        if (next.has("error") && next.int("status") != 424) break
        val body = next.obj("body")
        if (
            !visitEvent(next, visit) ||
                body.str("kind") !in listOf("note", "photo", "audio") ||
                body.obj("payload").has("for_card_seq")
        )
            return null
        if (next.int("status") == 424) held.add(next.id)
    }
    return RefusedEvent(row.id, profileScope(origin, profile), epoch, snapshot, held)
}
