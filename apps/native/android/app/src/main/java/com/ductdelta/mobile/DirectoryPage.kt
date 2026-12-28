package com.ductdelta.mobile

import org.json.JSONArray

suspend fun Workspace.directoryPage(
    base: String,
    previous: Record,
    preferSaved: Boolean = false,
): Record {
    val filter = ReadFilter(base)
    if (filter.path !in listOf("/sites", "/assets") || filter.cursor.isNotEmpty())
        throw ServiceError(0, CommonStrings.checkDirectory)
    val limit = if (filter.path == "/sites") 200 else 201
    if (filter.term.codePointCount(0, filter.term.length) > limit)
        throw ServiceError(0, CommonStrings.limit(limit))
    val cursor = previous.str("next_cursor")
    val request = if (cursor.isEmpty()) base else base + "&" + query("", "cursor" to cursor).drop(1)
    val response =
        if (preferSaved && offline && cursor.isEmpty()) savedDirectoryPage(base) else get(request)
    if (!response.has("items")) throw ServiceError(403, refusal(403, obj()))
    if (cursor.isEmpty()) return response
    if (response.flag("saved") != previous.flag("saved"))
        throw ServiceError(0, CommonStrings.offlineSearch)
    val combined =
        response.adding(obj("items" to JSONArray(previous.rows("items") + response.rows("items"))))
    return restored(base, combined)
}
