package com.ductdelta.mobile

import java.io.IOException

enum class ManualPresence {
    UNKNOWN,
    EMPTY,
    PROCESSING,
    PRESENT,
}

// Only the unfiltered server catalog can establish that the company has
// no documents. An offline search miss says nothing about the catalog.
fun manualPresence(reply: Record): ManualPresence {
    val rows = reply.optJSONArray("items") ?: return ManualPresence.UNKNOWN
    if (rows.length() == 0)
        return if (reply.str("next_cursor").isEmpty()) ManualPresence.EMPTY
        else ManualPresence.UNKNOWN
    val first = rows.optJSONObject(0) ?: return ManualPresence.UNKNOWN
    if (!validEditID(first.id)) return ManualPresence.UNKNOWN
    return if (first.str("status") == "processing") ManualPresence.PROCESSING
    else ManualPresence.PRESENT
}

fun validManualQuery(text: String): Boolean {
    val term = text.trim()
    return term.isNotEmpty() && term.codePointCount(0, term.length) <= 300 && '\u0000' !in term
}

fun ManualState.summary(asset: Record): String? {
    if (asset.id.isEmpty()) return null
    val route = unitManualRoute(asset.id, asset) ?: return ManualStrings.noMatchForUnit
    if (revision == 0) return null
    if (route.id in changed) return ManualStrings.checkMatch
    val ids = index.model(route.context).strings("ids")
    if (ids.isEmpty()) return ManualStrings.none
    var scans = 0
    var saved = 0
    var text = 0
    for (id in ids) {
        val page = index.page(id)
        if (page.flag("scan")) {
            scans++
            if (id in available) saved++
        }
        if (page.str("text").isNotBlank()) text++
    }
    if (scans == 0)
        return if (text == ids.size) ManualStrings.textSaved
        else if (text > 0) ManualStrings.partialText else ManualStrings.none
    if (saved == scans)
        return if (text == ids.size) ManualStrings.textAndScans else ManualStrings.scansSaved
    if (saved > 0) return ManualStrings.scanCount(saved, scans)
    val need = if (scans == 1) ManualStrings.scanOnline else ManualStrings.scansOffline
    return if (text == ids.size) ManualStrings.textAnd(need) else need
}

suspend fun Workspace.checkManualPresence(): ManualPresence {
    if (!signedIn || offline || updateRequired) return ManualPresence.UNKNOWN
    return try {
        manualPresence(get("/documents?limit=1", false))
    } catch (error: IOException) {
        if (!signedIn || updateRequired) throw error
        ManualPresence.UNKNOWN
    }
}

val Workspace.manualUpload: String?
    get() {
        if (
            !signedIn ||
                updateRequired ||
                !validSession(origin, profile) ||
                !allowedOrigin(origin, true) ||
                profile.obj("user").str("role") !in listOf("admin", "lead")
        )
            return null
        return "$origin/admin/documents/new"
    }

suspend fun Workspace.manualAdvice(): String {
    val fallback = ManualStrings.askLead
    if (!signedIn || offline || updateRequired) return fallback
    return try {
        val person = get("/library/contact", false)
        val name = singleLine(person.str("name"))
        if (person.str("role") in listOf("lead", "admin") && name.isNotEmpty())
            ManualStrings.ask(name)
        else fallback
    } catch (error: IOException) {
        if (!signedIn || updateRequired) throw error
        fallback
    }
}
