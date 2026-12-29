package com.ductdelta.mobile

private fun compatibleDraft(name: String, value: Record): Pair<Route, Record>? {
    val site = value.obj("site")
    if (name == "new-job" && (value.str("fault").isNotEmpty() || site.length() > 0)) {
        val draft = obj("fault" to value.str("fault"))
        if (identifier.matches(value.id)) draft.put("_newID", value.id)
        if (site.str("name").isNotEmpty()) {
            draft.put("site", site.str("name")).put("address", site.str("address"))
            if (site.str("kind") == "existing" && identifier.matches(site.id)) {
                draft.put("siteId", site.id).put("selectedSite", site.str("name"))
                if (site.int("version") > 0)
                    draft.put("siteVersion", site.int("version").toString())
            }
        }
        return Route(Page.NEW) to draft
    }
    val parts = name.split(":")
    if (parts.size != 2 || !identifier.matches(parts[1])) return null
    val id = parts[1]
    return when (parts[0]) {
        "lead-question" -> {
            if (!identifier.matches(value.id)) return null
            val person = value.str("recipient")
            val text = value.str("text")
            Route(Page.HELP, id) to
                obj(
                    "question" to text,
                    "recipient" to person,
                    "_key" to value.id,
                    "_fingerprint" to person + text.trim(),
                )
        }
        "lead-reply" ->
            if (id == value.id) Route(Page.REPLY, id) to obj("reply" to value.str("text")) else null
        "follow-up" -> {
            val unlinked = value.has("asset") && value.isNull("asset")
            if (value.int("version") < 1 || !unlinked && !identifier.matches(value.str("asset")))
                return null
            val input = value.obj("input")
            val fields = obj()
            for (key in listOf("result", "owner_id", "summary", "next_action", "update_by")) {
                if (input.opt(key) !is String) return null
                fields.put(key, input.str(key))
            }
            if (identifier.matches(value.str("key"))) {
                val fingerprint = fields.toString()
                fields.put("_key", value.str("key")).put("_fingerprint", fingerprint)
            }
            Route(Page.PLAN, id, value.str("asset"), value.int("version")) to fields
        }
        else -> null
    }
}

fun EarlierWork.mergeDrafts(existing: Record): Record {
    val result = json(existing.toString())
    for (note in notes) {
        val key = note.str("key")
        val original = note.str("value")
        val draft = runCatching { compatibleDraft(key, json(original)) }.getOrNull()
        if (draft != null && !result.has(draft.first.draft))
            result.put(draft.first.draft, draft.second)
        else result.put("earlier:" + uuid7(), obj("name" to key, "original" to original))
    }
    return result
}

// Older readings and service verdicts are for review until the visit matches.
class EarlierNote(item: Record) {
    val title =
        when (item.str("name").substringBefore(':')) {
            "new-job" -> Page.NEW.title
            "repair" -> DraftStrings.repairNotes
            "site" -> CommonStrings.site
            "lead-question" -> LeadStrings.question
            "lead-reply" -> LeadStrings.reply
            "follow-up" -> Page.PLAN.title
            "reading" -> CommonStrings.reading
            else -> DraftStrings.earlier
        }

    private fun values(node: Any?, label: String = ""): List<String> =
        when (node) {
            is Record ->
                node
                    .keys()
                    .asSequence()
                    .toList()
                    .sorted()
                    .filter { it !in listOf("key", "evidence") }
                    .flatMap { key -> values(node.opt(key), joined(label, key.words())) }
            is org.json.JSONArray ->
                (0 until node.length()).flatMap { values(node.opt(it), label + " " + (it + 1)) }
            null,
            org.json.JSONObject.NULL -> emptyList()
            else ->
                node.toString().trim().let {
                    if (it.isEmpty()) emptyList() else listOf("$label · $it")
                }
        }

    private val raw = item.str("original")
    private val data = runCatching { json(raw) }.getOrNull()
    val canCopy =
        !item.str("name").startsWith("repair:session:") ||
            (data?.has("proposal") == true &&
                data.isNull("proposal") &&
                !data.flag("technicianStopped"))
    val text =
        if (canCopy) values(data).joinToString("\n").ifEmpty { raw }
        else {
            val note = data?.obj("form")?.str("notes").orEmpty().trim()
            DraftStrings.reviewVisit +
                if (note.isEmpty()) "" else "\n\n" + ReportStrings.privateNotes + "\n" + note
        }
}

fun draftPreview(target: Route, draft: Record): String {
    if (target.page == Page.EDIT) return DraftStrings.checkReport
    if (target.page in listOf(Page.HELP, Page.REPLY))
        return DraftStrings.unsentReference(target.id.takeLast(8))
    if (target.page == Page.REPAIR && guidedRepair { draft.str(it) })
        return DraftStrings.originalVisit
    if (target.page == Page.NEW)
        return singleLine(draft.str("site")).ifEmpty { DraftStrings.noSite }
    return DraftStrings.checkJob
}
