package com.ductdelta.mobile

import java.time.Instant
import java.time.format.DateTimeFormatterBuilder

private val draftTime = DateTimeFormatterBuilder().appendInstant(3).toFormatter()

// Only the local draft carries a save time. A repeated keypress can leave
// the displayed digits unchanged, including the precision of a partial entry.
fun draftForSave(name:String,fields:Record?,drafts:Record,now:Instant = Instant.now()):Record? {
    if (fields == null) return null
    val route = Route.fromDraft(name) ?: return fields
    if (route.page != Page.READING || route.draft != name || route.id.isBlank() ||
        route.context.isBlank() || route.version <= 0) return fields
    val reading = fields.str("reading").trim()
    if (reading.isEmpty()) return null
    val previous = drafts.obj(name)
    val stamp = if (reading == previous.str("reading").trim() && fields.str("unit").trim() == previous.str("unit").trim()) {
        previous.opt("_saved_at")
    } else draftTime.format(now)
    return json(fields.toString()).put("_saved_at",stamp)
}
