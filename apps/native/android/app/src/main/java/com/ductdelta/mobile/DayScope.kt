package com.ductdelta.mobile

import java.io.IOException
import org.json.JSONArray

const val teamDayPath = "/jobs?assigned=anyone&view=day&include=details&limit=50"

// Only a restored, checked account can show its personal first page.
// A missing or empty directory still needs the normal loading state.
internal suspend fun Workspace.savedPersonalDay(): Record? {
    if (!signedIn || updateRequired) return null
    val page = savedDirectoryPage(dayPath)
    return if (page.rows("items").isEmpty()) null else page.adding(obj("saved" to true))
}

internal suspend fun Workspace.recheckPersonalDay(
    previous: Record,
    showing: () -> Boolean,
    publish: (Record) -> Unit,
) {
    val owner = epoch
    readDay("me", previous, false, "") { _, list ->
        if (epoch == owner && signedIn && !updateRequired && showing()) publish(list)
    }
}

// The selected scope owns the list, its cursor and the visit shortcut.
// A refresh has no request of its own and must keep that scope.
internal suspend fun Workspace.readDay(
    current: String,
    previous: Record,
    append: Boolean,
    request: String,
    publish: (String, Record) -> Unit,
) {
    val requested =
        if (append || request.isEmpty()) current == "anyone" else ReadFilter(request).team
    val team = requested && profile.obj("user").str("role") in listOf("lead", "admin")
    val assigned = if (team) "anyone" else "me"
    val base = if (team) teamDayPath else dayPath
    val changed = assigned != current.ifEmpty { "me" }
    if (changed) publish(assigned, obj())
    val cursor = if (append && !changed) previous.str("next_cursor") else ""
    if (append && !changed && cursor.isEmpty()) return
    val path = if (cursor.isEmpty()) base else base + "&" + query("", "cursor" to cursor).drop(1)
    val account = epoch
    try {
        var page = get(path)
        if (cursor.isNotEmpty()) {
            // A directory fallback without this server page starts at
            // the beginning. Keep the original cursor for a later retry.
            if (page.flag("saved") && !ReadFilter(path).savedCursor && !page.has("ids"))
                throw ServiceError(0, "Reconnect to load more jobs.")
            page.put("items", JSONArray(previous.rows("items") + page.rows("items")))
            page = restored(base, page)
            if (previous.flag("saved")) page.put("saved", true)
        }
        publish(assigned, page)
    } catch (error: IOException) {
        if (account != epoch) throw error
        if (error is ServiceError && error.status in listOf(403, 404, 410)) {
            publish(assigned, obj())
        } else if (offline && queue.any { it.str("path") == "/v1/jobs" } && cursor.isEmpty()) {
            publish(assigned, obj("items" to JSONArray(), "saved" to true))
            return
        } else if (!changed && previous.has("items")) {
            val saved =
                runCatching { restored(base, previous).put("saved", true) }.getOrDefault(obj())
            publish(assigned, saved)
        }
        throw error
    }
}

internal suspend fun FieldModel.loadDay(
    append: Boolean,
    prepare: (Record) -> Unit,
    request: String = "",
) {
    results = obj()
    workspace.readDay(field("assigned"), record, append, request) { scope, list ->
        set("assigned", scope)
        record = list
        selectDay(list)
    }
    if (field("assigned") == "me") prepare(record)
}
