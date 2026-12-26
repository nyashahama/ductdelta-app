package com.ductdelta.mobile

import java.time.Instant
import org.json.JSONArray

private val manualWhitespace = Regex("""[\s\p{Z}]+""")

private fun manualSnippet(text: String, query: String): String {
    val flat = text.trim().replace(manualWhitespace, " ")
    val term = query.replace(manualWhitespace, " ")
    val at = flat.indexOf(term, ignoreCase = true)
    if (at < 0) return flat.take(140)
    // Prefer a nearby sentence or word boundary to keep a part number intact.
    val prefix = flat.substring(0, at)
    val stop = maxOf(prefix.lastIndexOf(". "), prefix.lastIndexOf("? "), prefix.lastIndexOf("! "))
    val sentence = if (stop < 0) 0 else stop + 2
    val word = prefix.lastIndexOf(' ') + 1
    val start =
        when {
            at - sentence <= 18 -> sentence
            at - word <= 18 -> word
            else -> at
        }
    var end = minOf(flat.length, at + term.length + 70)
    if (end < flat.length && flat[end].isLowSurrogate()) end--
    return (if (start > sentence) "…" else "") +
        flat.substring(start, end) +
        (if (end < flat.length) "…" else "")
}

/**
 * One copy of each shared page. Replacing a model replaces its parts, codes and page membership
 * together. Expiring storage URLs stay in memory only.
 */
class ManualIndex(saved: Record = obj()) {
    val models = saved.rows("models")
    val byID =
        saved.obj("pages").let { data -> data.keys().asSequence().associateWith { data.obj(it) } }
    val snapshot
        get() = obj("models" to JSONArray(models), "pages" to Record(byID))

    fun page(id: String) = byID[id] ?: obj()

    fun model(id: String) = models.firstOrNull { it.id == id } ?: obj()

    fun pages(modelID: String = "", document: String = ""): List<Record> {
        val all =
            if (modelID.isEmpty()) byID.values
            else model(modelID).strings("ids").mapNotNull { byID[it] }
        return all.filter { document.isEmpty() || it.str("document_id") == document }
            .sortedWith(
                compareBy(
                    { it.str("document_title") },
                    { it.str("document_id") },
                    { it.int("number") },
                )
            )
    }

    fun exact(modelID: String, document: String, number: Int): Record? =
        if (number <= 0 || document.isEmpty()) null
        else pages(modelID, document).singleOrNull { it.int("number") == number }

    fun neighbour(id: String, delta: Int, modelID: String = ""): Record? {
        val current = byID[id] ?: return null
        if (delta != -1 && delta != 1) return null
        return exact(modelID, current.str("document_id"), current.int("number") + delta)
    }

    fun matches(modelID: String, text: String, kind: String, document: String = ""): List<Record> {
        val selection = models.filter { modelID.isEmpty() || it.id == modelID }
        val scope = pages(modelID, document).filter { kind.isEmpty() || it.str("kind") == kind }
        val ids = scope.mapTo(mutableSetOf()) { it.id }
        val query = text.trim()
        fun exact(row: Record) =
            query.isNotEmpty() &&
                (row.str("code").equals(query, true) || row.str("part_number").equals(query, true))
        fun references(key: String, identifier: String, detail: String): List<Record> {
            val seen = mutableSetOf<String>()
            val rows = mutableListOf<Record>()
            for (model in selection) for (row in model.rows(key)) {
                // Another model may have refreshed this page since this reference was saved.
                val page = byID[row.str("page_id")] ?: continue
                if (
                    page.id !in ids ||
                        page.str("document_id") != row.str("document_id") ||
                        page.int("number") != row.int("page_number") ||
                        !seen.add(row.id)
                )
                    continue
                if (
                    query.isNotEmpty() &&
                        !row.str(identifier).contains(query, true) &&
                        !row.str(detail).contains(query, true) &&
                        row.strings("probable_causes").none { it.contains(query, true) }
                )
                    continue
                val current =
                    row.str("kind") == page.str("kind") &&
                        row.str("document_title") == page.str("document_title")
                rows.add(
                    if (current) row
                    else
                        row.adding(
                            obj(
                                "kind" to page.str("kind"),
                                "document_title" to page.str("document_title"),
                            )
                        )
                )
            }
            return rows.sortedWith(
                compareBy(
                    { !exact(it) },
                    { it.str(identifier).lowercase() },
                    { it.str("document_title") },
                    { it.int("page_number") },
                    { it.id },
                )
            )
        }
        val codes = references("fault_codes", "code", "meaning")
        val parts = references("parts", "part_number", "description")
        val hits =
            scope.mapNotNull { page ->
                if (query.isEmpty()) return@mapNotNull page
                val body = page.str("text")
                if (
                    !body.contains(query, true) && !page.str("document_title").contains(query, true)
                )
                    return@mapNotNull null
                Record(page, arrayOf("id", "number", "kind", "document_id", "document_title"))
                    .put("snippet", manualSnippet(body, query))
            }
        // Keep pages visible even when a long code or parts list spans several batches.
        val limit = 20
        fun batch(rows: List<Record>, offset: Int) =
            rows.subList(minOf(offset, rows.size), minOf(offset + limit, rows.size))
        return buildList {
            for (offset in 0 until maxOf(codes.size, parts.size, hits.size) step limit) {
                val (identifiers, mentions) =
                    (batch(codes, offset) + batch(parts, offset)).partition(::exact)
                addAll(identifiers)
                addAll(mentions)
                addAll(batch(hits, offset))
            }
        }
    }

    fun removing(id: String): ManualIndex {
        val kept =
            models.map { model ->
                if (id !in model.strings("ids")) model
                else
                    model.adding(
                        obj(
                            "ids" to JSONArray(model.strings("ids") - id),
                            "checked" to 0,
                            "parts" to
                                JSONArray(model.rows("parts").filter { it.str("page_id") != id }),
                            "fault_codes" to
                                JSONArray(
                                    model.rows("fault_codes").filter { it.str("page_id") != id }
                                ),
                        )
                    )
            }
        return ManualIndex(obj("models" to JSONArray(kept), "pages" to Record(byID - id)))
    }

    fun accept(bundle: Record, model: String, title: String): ManualIndex {
        val invalid =
            ServiceError(
                0,
                "These references don't match the unit or source pages. Refresh the unit and try again.",
            )
        if (
            model.isEmpty() ||
                bundle.str("equipment_model_id") != model ||
                listOf("pages", "fault_codes", "parts").any {
                    bundle.optJSONArray(it)?.length() != bundle.rows(it).size
                }
        )
            throw invalid
        val items = bundle.rows("pages")
        val fresh = mutableMapOf<String, Record>()
        val positions = mutableSetOf<Pair<String, Int>>()
        for (item in items) {
            val number = item.int("number")
            val document = item.str("document_id")
            val old = byID[item.id]
            if (
                item.id.isEmpty() ||
                    document.isEmpty() ||
                    number <= 0 ||
                    number == Int.MAX_VALUE ||
                    item.optJSONArray("warnings")?.length() != item.strings("warnings").size ||
                    item.opt("text") !is String ||
                    item.str("document_title").isEmpty() ||
                    fresh.containsKey(item.id) ||
                    !positions.add(document to number) ||
                    old != null &&
                        (old.str("document_id") != document || old.int("number") != number)
            )
                throw invalid
            val copy = Record(item, item.keys().asSequence().toList().toTypedArray())
            copy.put("scan", item.str("image_url").isNotEmpty())
            copy.remove("image_url")
            fresh[item.id] = copy
        }
        val entry =
            obj(
                "id" to model,
                "title" to title,
                "checked" to Instant.now().epochSecond,
                "ids" to JSONArray(items.map { it.id }),
            )
        for (key in listOf("parts", "fault_codes")) {
            entry.put(
                key,
                JSONArray(
                    bundle.rows(key).map { row ->
                        val source = fresh[row.str("page_id")] ?: throw invalid
                        if (
                            row.id.isEmpty() ||
                                source.str("document_id") != row.str("document_id") ||
                                source.int("number") != row.int("page_number")
                        )
                            throw invalid
                        row.adding(
                            obj(
                                "kind" to source.str("kind"),
                                "document_title" to source.str("document_title"),
                            )
                        )
                    }
                ),
            )
        }
        val remaining = models.filter { it.id != model }
        val shared = remaining.flatMap { it.strings("ids") }.toSet()
        val pages = byID.filterKeys { it in shared } + fresh
        return ManualIndex(
            obj("models" to JSONArray(listOf(entry) + remaining), "pages" to Record(pages))
        )
    }
}

data class Scan(val id: String, val bytes: Int, val used: Long) {
    val saved
        get() = obj("id" to id, "bytes" to bytes, "used" to used)
}

fun scanEvictions(
    scans: Collection<Scan>,
    bytes: Int,
    protected: Set<String>,
    limit: Int = 250_000_000,
): List<String>? {
    if (bytes <= 0 || bytes > limit) return null
    var over = scans.sumOf { it.bytes.toLong() } + bytes - limit
    if (over <= 0) return emptyList()
    val removed = mutableListOf<String>()
    for (scan in scans.sortedWith(compareBy({ it.used }, { it.id }))) {
        if (scan.id in protected) continue
        removed.add(scan.id)
        over -= scan.bytes
        if (over <= 0) return removed
    }
    return null
}
