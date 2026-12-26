package com.ductdelta.mobile

import java.net.URLDecoder
import java.time.Instant
import java.time.format.DateTimeParseException
import org.json.JSONArray

/**
 * Only lists without terms are persisted. Offline search is derived from the current assigned jobs
 * and directory within this account.
 */
class ReadFilter(request: String) {
    val path = request.substringBefore('?')
    private val params =
        request.substringAfter('?', "").split('&').associate { pair ->
            pair.substringBefore('=') to URLDecoder.decode(pair.substringAfter('=', ""), "UTF-8")
        }
    val term = params["q"].orEmpty().trim()
    val team = params["assigned"] == "anyone"
    val view = params["view"].orEmpty()
    val cursor = params["cursor"].orEmpty()
    val count = params["limit"]?.toIntOrNull()?.coerceIn(1, 50) ?: 50
    val directory = path in listOf("/assets", "/sites", "/jobs")
    val key = if (directory) path + "/" + (if (team) "team" else "mine") + "/" + view else path
    val savedCursor = cursor.startsWith("saved-")
    val pageKey = key + "|" + cursor
    val offset =
        if (savedCursor) cursor.removePrefix("saved-").toIntOrNull()?.coerceAtLeast(0) ?: 0 else 0

    fun allows(job: Record, user: String): Boolean =
        (team || job.str("assigned_to").isEmpty() || job.str("assigned_to") == user) &&
            (view != "history" || job.str("status") in listOf("closed", "cancelled"))
}

fun matchesFieldRecord(row: Record, term: String): Boolean {
    if (term.isEmpty()) return true
    val unit = row.optJSONObject("asset") ?: row
    val model = listOf(unit.str("manufacturer_text"), unit.str("model_text")).joinToString(" ")
    val fields =
        listOf("external_ref", "reported_fault", "name", "address").map(row::str) +
            listOf("site_name", "site_address", "serial").map(unit::str) +
            listOf(model, row.obj("assignee").str("name"))
    return fields.any { it.contains(term, true) }
}

// Different revisions can coexist. The same revision must not relabel
// another job in the same response.
class PageLocations {
    private val labels = mutableMapOf<String, List<String>>()

    fun check(unit: Record) {
        if (unit.id.isEmpty()) return
        compare(
            "unit/" + unit.id + "/" + unit.int("version"),
            listOf("site_id", "manufacturer_text", "model_text", "serial").map(unit::str),
        )
        if (unit.str("site_id").isNotEmpty() && unit.str("site_name").isNotEmpty()) {
            compare(
                "site/" + unit.str("site_id") + "/" + unit.int("site_version"),
                listOf("site_name", "site_address").map(unit::str),
            )
        }
    }

    private fun compare(key: String, value: List<String>) {
        val previous = labels.put(key, value)
        if (previous != null && previous != value)
            throw ServiceError(
                0,
                "Site or equipment details conflict. Refresh before choosing a job.",
            )
    }
}

fun checkedJob(value: Record): Record {
    val details = value.obj("details")
    val job = value.adding(details)
    job.remove("details")
    val unit = job.obj("asset")
    val assigned = job.obj("assignee")
    val session = job.obj("session")
    val history = job.rows("ended_diagnoses")
    if (
        job.id.isEmpty() ||
            job.id != value.id ||
            job.int("version") <= 0 ||
            assigned.length() > 0 && assigned.id != job.str("assigned_to") ||
            (unit.length() > 0 || details.length() > 0) && unit.id != job.str("asset_id") ||
            session.length() > 0 && session.str("job_id") != job.id ||
            history.map { it.id }.toSet().size != history.size ||
            history.any {
                it.id.isEmpty() ||
                    it.str("job_id") != job.id ||
                    it.id == session.id && session.str("status") != "abandoned"
            }
    )
        throw ServiceError(0, "Work order details do not match. Refresh to check access.")
    return job
}

/**
 * A refresh can omit a local safety hold. Carry facts only to a matching visit still linked by this
 * job. An omitted visit leaves just the warning.
 */
fun preserveDiagnosisHistory(job: Record, previous: Record) {
    if (previous.id != job.id || previous.str("tenant_id") != job.str("tenant_id")) return
    val known =
        previous
            .rows("ended_diagnoses")
            .filter { it.id.isNotEmpty() && it.str("job_id") == job.id }
            .associateBy { it.id }
    if (previous.flag("_safety_reported") || known.values.any { it.flag("safety_reported") })
        job.put("_safety_reported", true)
    val logs = job.rows("ended_diagnoses").toMutableList()
    for (log in logs) {
        val prior = known[log.id] ?: continue
        if (prior.flag("safety_reported")) log.put("safety_reported", true)
        for (key in listOf("reason", "ended_at")) if (
            log.str(key).isEmpty() && prior.str(key).isNotEmpty()
        )
            log.put(key, prior.str(key))
    }
    val old = previous.obj("session")
    val session = keepingSteps(job.obj("session"), old)
    if (session.id.isNotEmpty()) {
        if (old.id == session.id && old.str("job_id") == job.id) {
            if (old.str("status") in listOf("closed", "abandoned"))
                session.put("status", old.str("status"))
            if (old.str("created_at").isNotEmpty()) session.put("created_at", old.str("created_at"))
        }
        known[session.id]?.let { ended ->
            session.put("status", "abandoned")
            if (logs.none { it.id == session.id }) logs.add(0, ended)
        }
        job.put("session", session)
    }
    if (logs.isNotEmpty()) job.put("ended_diagnoses", JSONArray(logs))
}

/** An older response may fill a gap, but cannot remove an acknowledged event. */
fun mergeVisit(old: Record, response: Record): Record {
    if (old.length() == 0) return response
    if (
        old.id.isEmpty() ||
            old.id != response.id ||
            old.str("job_id").isEmpty() ||
            old.str("job_id") != response.str("job_id")
    )
        throw ServiceError(0, "Check the visit and try again.")
    val cached = old.rows("events")
    val incoming = response.rows("events")
    val events = sortedMapOf<Int, Record>()
    for (event in cached + incoming) {
        val seq = event.int("seq")
        if (seq <= 0 || events.containsKey(seq) && events[seq]?.id != event.id)
            throw ServiceError(0, "Visit events changed. Refresh before continuing.")
        events[seq] = event
    }
    val next = keepingSteps(response, old).adding(obj("events" to JSONArray(events.values)))
    val original = old.obj("equipment_at_start")
    val detail = response.obj("equipment_at_start")
    if (original.id.isNotEmpty())
        next.put(
            "equipment_at_start",
            if (original.id == detail.id) detail.adding(original) else original,
        )
    if (old.str("created_at").isNotEmpty()) next.put("created_at", old.str("created_at"))
    // A receipt may know a step before the log arrives. Within the same
    // step a rejection, correction or alternative advances only the sequence.
    val prior = old.str("status")
    val ended = listOf("closed", "abandoned")
    val cachedSteps = old.int("step_count")
    val incomingSteps = response.int("step_count")
    val compareSteps =
        old.has("step_count") && response.has("step_count") && cachedSteps != incomingSteps
    val cachedSeq = cached.maxOfOrNull { it.int("seq") } ?: 0
    val incomingSeq = incoming.maxOfOrNull { it.int("seq") } ?: 0
    val ahead = if (compareSteps) cachedSteps > incomingSteps else cachedSeq > incomingSeq
    if (prior in ended || response.str("status") !in ended && ahead) next.put("status", prior)
    return next
}

private fun Record.asMap() = keys().asSequence().associateWith { getJSONObject(it) }.toMutableMap()

class FieldDirectory(data: Record = obj()) {
    val items = data.obj("items").asMap()
    val lists = data.obj("lists").asMap()
    val parents =
        data.obj("parents").let { saved ->
            saved.keys().asSequence().associateWith { saved.str(it) }.toMutableMap()
        }
    val blocked = data.strings("blocked").toMutableSet()
    val recent = data.strings("recent").toMutableList()
    val snapshot
        get() =
            obj(
                "items" to Record(items),
                "lists" to Record(lists),
                "parents" to Record(parents),
                "blocked" to JSONArray(blocked),
                "recent" to JSONArray(recent),
            )

    fun remember(path: String, row: Record) {
        if ((items[path]?.int("version") ?: 0) > row.int("version")) return
        items[path] = row
        if (!path.startsWith("/jobs/")) {
            recent.remove(path)
            recent.add(0, path)
        }
    }

    fun rememberUnit(unit: Record) {
        if (unit.id.isEmpty()) return
        val key = "/assets/" + unit.id
        if (key in blocked) return
        val site = unit.str("site_id")
        if (site.isNotEmpty() && unit.str("site_name").isNotEmpty()) {
            remember(
                "/sites/$site",
                obj(
                    "id" to site,
                    "version" to unit.int("site_version"),
                    "name" to unit.str("site_name"),
                    "address" to unit.str("site_address"),
                ),
            )
        }
        val old = items[key]?.optJSONArray("history")
        val next =
            if (!unit.has("history") && old != null) unit.adding(obj("history" to old)) else unit
        remember(key, next)
    }

    fun trimDirectory() {
        val units =
            items.filterKeys { it.startsWith("/jobs/") }.values.map { it.str("asset_id") }.toSet()
        var sites = emptySet<String>()
        for (prefix in listOf("/assets/", "/sites/")) {
            var count = 0
            for (key in recent) {
                if (!key.startsWith(prefix)) continue
                val row = items[key] ?: continue
                if (
                    if (prefix == "/assets/") row.id in units || row.has("history")
                    else row.id in sites
                )
                    continue
                count++
                if (count > 200) items.remove(key)
            }
            if (prefix == "/assets/")
                sites =
                    items
                        .filterKeys { it.startsWith(prefix) }
                        .values
                        .map { it.str("site_id") }
                        .toSet()
        }
        recent.retainAll(items.keys)
    }

    fun current(key: String): Record {
        if (key in blocked) return obj()
        val item = items[key] ?: return obj()
        val row = Record(item, item.keys().asSequence().toList().toTypedArray())
        if (key.startsWith("/jobs/")) {
            val id = row.str("asset_id")
            val asset = current("/assets/$id")
            asset.remove("history")
            if (asset.length() > 0) row.put("asset", asset)
            if ("/assets/$id" in blocked) row.remove("asset")
            if ("/sessions/" + row.obj("session").id in blocked) row.remove("session")
            if (row.has("ended_diagnoses")) {
                val logs = row.rows("ended_diagnoses")
                if (logs.any { it.flag("safety_reported") }) row.put("_safety_reported", true)
                row.put(
                    "ended_diagnoses",
                    JSONArray(logs.filterNot { "/sessions/" + it.id in blocked }),
                )
            }
            if ("/fix-records/" + row.str("fix_record_id") in blocked) row.remove("fix_record_id")
            if (row.has("fix_record_ids"))
                row.put(
                    "fix_record_ids",
                    JSONArray(
                        row.strings("fix_record_ids").filter { "/fix-records/$it" !in blocked }
                    ),
                )
        } else if (key.startsWith("/assets/")) {
            val site = items["/sites/" + row.str("site_id")]
            if (site != null && site.int("version") >= row.int("site_version")) {
                row.put("site_name", site.str("name"))
                    .put("site_address", site.str("address"))
                    .put("site_version", site.int("version"))
            }
            if (row.has("history"))
                row.put(
                    "history",
                    JSONArray(
                        row.rows("history")
                            .filterNot { "/jobs/" + it.str("job_id") in blocked }
                            .map { history ->
                                val entry =
                                    Record(
                                        history,
                                        history.keys().asSequence().toList().toTypedArray(),
                                    )
                                if ("/fix-records/" + entry.str("fix_record_id") in blocked)
                                    entry.remove("fix_record_id")
                                if ("/sessions/" + entry.str("session_id") in blocked)
                                    entry.remove("session_id")
                                entry
                            }
                    ),
                )
        }
        return row
    }

    fun results(filter: ReadFilter, user: String): Record {
        if (filter.key in blocked) return obj()
        val jobs = filter.path == "/jobs"
        val prefix = filter.path + "/"
        val page = lists[filter.pageKey]
        if (jobs && filter.term.isEmpty() && filter.view == "day" && page != null) {
            val rows =
                page
                    .strings("ids")
                    .map { current(prefix + it) }
                    .filter { it.length() > 0 && filter.allows(it, user) }
            return page.adding(obj("items" to JSONArray(rows)))
        }
        val all =
            items.keys
                .filter { it.startsWith(prefix) }
                .map(::current)
                .filter {
                    it.length() > 0 &&
                        (!jobs || filter.allows(it, user)) &&
                        matchesFieldRecord(it, filter.term)
                }
        val ordered =
            if (jobs) {
                all.map { row ->
                        val stamp =
                            if (filter.view == "history")
                                row.str("closed_at").ifBlank { row.str("opened_at") }
                            else row.str("opened_at")
                        val time =
                            if (stamp.isBlank()) Instant.MIN
                            else
                                try {
                                    Instant.parse(stamp)
                                } catch (_: DateTimeParseException) {
                                    Instant.MIN
                                }
                        time to row
                    }
                    .sortedWith(
                        compareByDescending<Pair<Instant, Record>> { it.first }
                            .thenByDescending { it.second.id }
                    )
                    .map { it.second }
            } else all.sortedWith(compareBy({ it.str("name") }, { it.equipment }, { it.id }))
        val start = minOf(filter.offset, ordered.size)
        val end = minOf(start + filter.count, ordered.size)
        return obj(
            "items" to JSONArray(ordered.subList(start, end)),
            "next_cursor" to (if (end < ordered.size) "saved-$end" else ""),
            "saved" to true,
        )
    }
}
