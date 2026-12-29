package com.ductdelta.mobile

import java.net.URI
import java.net.URLEncoder
import java.time.Instant
import org.json.JSONArray

fun playStoreURL(enabled: Boolean, applicationId: String): String? =
    if (enabled && applicationId == "com.ductdelta.mobile")
        "https://play.google.com/store/apps/details?id=com.ductdelta.mobile"
    else null

fun query(path: String, vararg params: Pair<String, String>): String {
    val values =
        params
            .filter { it.second.isNotBlank() }
            .joinToString("&") {
                it.first + "=" + URLEncoder.encode(it.second, "UTF-8").replace("+", "%20")
            }
    return if (values.isEmpty()) path else "$path?$values"
}

val dayPath = "/jobs?assigned=me&view=day&include=details&limit=50"
val historyPath = "/jobs?assigned=me&view=history&include=details&limit=50"

fun profileScope(origin: String, profile: Record): String {
    val user = profile.obj("user")
    val tenant = profile.obj("tenant")
    require(user.id.isNotBlank() && tenant.id.isNotBlank() && user.flag("active"))
    require(user.str("role") in listOf("lead", "admin", "tech"))
    return listOf(origin, tenant.id, user.id).joinToString("|")
}

fun validSession(origin: String, profile: Record, now: Instant = Instant.now()): Boolean =
    runCatching {
            profileScope(origin, profile)
            profile.str("origin") == origin &&
                profile.str("token").isNotBlank() &&
                Instant.parse(profile.str("expires_at")).isAfter(now)
        }
        .getOrDefault(false)

fun change(
    resource: String,
    path: String,
    body: Record,
    method: String = "POST",
    version: Int = 0,
): Record {
    require(resource.isNotEmpty() && path.startsWith("/") && !path.contains(".."))
    val key = uuid7()
    return obj(
        "id" to key,
        "resource_id" to resource,
        "path" to "/v1$path",
        "method" to method,
        "body" to body,
        "idempotency_key" to key,
        "if_match" to if (version > 0) "\"$version\"" else null,
    )
}

fun event(session: String, kind: String, payload: Record) =
    change(
        session,
        "/sessions/$session/events",
        obj(
            "id" to uuid7(),
            "kind" to kind,
            "client_created_at" to Instant.now().toString(),
            "payload" to payload.adding(obj("v" to 1)),
        ),
    )

fun refusal(status: Int, problem: Record): String =
    when (status) {
        401 -> CommonStrings.sessionEnded
        403 -> CommonStrings.noAccess
        404 -> CommonStrings.gone
        409,
        412 -> CommonStrings.changed
        426 -> AccountStrings.update
        429 -> CommonStrings.slowDown
        in 500..599 -> CommonStrings.serviceUnavailable
        else ->
            problem
                .rows("errors")
                .joinToString("\n") { it.str("message") }
                .ifBlank { problem.str("detail").ifBlank { CommonStrings.checkEntries } }
    }

// Missing or duplicate receipts have an uncertain outcome. Keep the original IDs for replay.
fun reconcile(queue: List<Record>, results: List<Record>): List<Record> {
    val receipts = results.groupBy { it.id }
    return queue.mapNotNull { row ->
        val result = receipts[row.id]?.singleOrNull() ?: return@mapNotNull row
        when (val status = result.int("status")) {
            in 200..299 -> if (validReceipt(row, result.obj("body"), status = status)) null else row
            503 ->
                if (
                    row.obj("body").str("kind") == "audio" &&
                        row.str("method") == "POST" &&
                        row.str("path") == "/v1/sessions/" + row.str("resource_id") + "/events" &&
                        result.obj("problem").str("code") == "degraded" &&
                        "typed_input" in result.obj("problem").strings("degraded_features")
                )
                    row.adding(obj("speech_after" to Instant.now().epochSecond + 30))
                else row
            401,
            408,
            426,
            429 -> row
            424 -> json(row.toString()).apply { remove("awaiting_confirmation") }
            in 400..499 -> {
                val problem = result.obj("problem")
                val failed =
                    row.adding(obj("error" to refusal(status, problem), "status" to status))
                failed.remove("awaiting_confirmation")
                failed.remove("confirmed_repair")
                failed.remove("existing_unit")
                failed.remove("capture_issue")
                refusedCapture(failed, problem)?.let {
                    return@mapNotNull it
                }
                if (problem.str("code") == "conflict" && problem.int("status") == 409) {
                    val current = problem.obj("current")
                    repairConflict(failed, current)?.let {
                        failed.put("confirmed_repair", it.summary)
                    }
                    unitConflict(failed, current)?.let { failed.put("existing_unit", it) }
                }
                failed
            }
            else -> row
        }
    }
}

fun sendable(queue: List<Record>): List<Record> {
    val blocked = mutableSetOf<String>()
    val cancelRefusals = mutableSetOf<String>()
    val refusedReports = mutableMapOf<String, MutableList<RepairConflict>>()
    val now = Instant.now().epochSecond
    val ready =
        queue.filter {
            val key = it.str("resource_id")
            val old = repairConflict(it)
            if (old != null) {
                refusedReports.getOrPut(key) { mutableListOf() }.add(old)
                return@filter false
            }
            if (refusedReports[key]?.all { prior -> prior.permits(it) } == false) blocked.add(key)
            if (separateCancellation(it, key)) {
                cancelRefusals.add(key)
                return@filter false
            }
            if (it.has("error") || (key in cancelRefusals && it.str("path").endsWith("/cancel")))
                blocked.add(key)
            key !in blocked && it.int("speech_after") <= now
        }
    // Move the boundary back around setup and observation groups, in reverse start order.
    val limit = 25
    if (ready.size <= limit) return ready
    val spans = linkedMapOf<String, IntRange>()
    ready.forEachIndexed { index, row ->
        val resource = row.str("resource_id")
        val path = row.str("path")
        val card = row.obj("body").obj("payload").int("for_card_seq")
        val group =
            when {
                card > 0 &&
                    row.str("method") == "POST" &&
                    path == "/v1/sessions/$resource/events" -> "card:$resource:$card"
                listOf("/v1/sites", "/v1/assets", "/v1/jobs").any {
                    path == it || path.startsWith("$it/")
                } -> "job:$resource"
                else -> return@forEachIndexed
            }
        spans[group] = (spans[group]?.first ?: index)..index
    }
    var cut = limit
    for (span in spans.values.toList().asReversed()) {
        if (span.first < cut && span.last >= cut && span.last - span.first < limit) cut = span.first
    }
    return ready.take(if (cut > 0) cut else limit)
}

// The same canonical origin scopes both bearer credentials and pending work.
fun canonicalOrigin(raw: String, debug: Boolean): String? {
    val input = raw.lowercase()
    if (!input.matches(Regex("https?://[a-z0-9.-]+(:[0-9]{1,5})?/?"))) return null
    val url = runCatching { URI(input) }.getOrNull() ?: return null
    val host = url.host ?: return null
    val local = debug && host == "127.0.0.1"
    if (
        !local &&
            (url.scheme != "https" ||
                host == "localhost" ||
                host.endsWith(".localhost") ||
                host.startsWith("127.") ||
                host == "0.0.0.0" ||
                host.all(Char::isDigit))
    )
        return null
    if (
        host.length > 253 ||
            host.split('.').any { it.length !in 1..63 || it.startsWith('-') || it.endsWith('-') } ||
            url.port == 0 ||
            url.port > 65535
    )
        return null
    val normal = if (url.scheme == "https") 443 else 80
    return url.scheme +
        "://" +
        host +
        if (url.port == -1 || url.port == normal) "" else ":" + url.port
}

fun allowedOrigin(origin: String, debug: Boolean) = canonicalOrigin(origin, debug) == origin

// A display projection borrows the immutable rows. Never serialize a whole
// visit only to replace its events, or mutate a cached record in place.
internal fun Record.withVisitEvents(events: List<Record>): Record {
    val view = obj("events" to JSONArray(events))
    keys().forEach { key -> if (key != "events") view.put(key, get(key)) }
    return view
}

// Zero marks a broken sequence. Keep pending work and safety warnings readable.
internal fun localSequence(previous: Int) = if (previous == Int.MAX_VALUE) 0 else previous + 1

fun sessionView(session: Record, queue: List<Record>): Record {
    val changes = queue.filter { it.str("resource_id") == session.id }
    if (changes.isEmpty()) return session
    // Preserve a broken row as a gap. Dropping it can revive a stale check.
    val raw = session.optJSONArray("events")
    val events = MutableList(raw?.length() ?: 0) { raw?.optJSONObject(it) ?: obj() }
    var seq = events.maxOfOrNull { it.int("seq") } ?: 0
    fun nextSequence(): Int {
        seq = localSequence(seq)
        return seq
    }
    for (change in changes) {
        val body = change.obj("body")
        if (!change.str("path").endsWith("/events")) {
            if (
                change.str("path").endsWith("/conclusion") ||
                    change.str("path").endsWith("/abandon")
            ) {
                val decision = body.str("event_id")
                if (decision.isNotEmpty() && events.any { it.id == decision }) continue
                if (
                    change.str("path") == "/v1/sessions/" + session.id + "/conclusion" &&
                        change.str("method") == "POST" &&
                        !change.has("error") &&
                        decision.isNotEmpty() &&
                        body.int("card_seq") > 0 &&
                        body.str("decision") in listOf("accept", "reject")
                ) {
                    val rejected = body.str("decision") == "reject"
                    val payload = obj("card_seq" to body.int("card_seq"), "v" to 1)
                    if (rejected) payload.put("reason", body.str("reason"))
                    events.add(
                        obj(
                            "id" to decision,
                            "seq" to nextSequence(),
                            "kind" to
                                if (rejected) "conclusion_rejected" else "conclusion_accepted",
                            "pending" to true,
                            "payload" to payload,
                        )
                    )
                } else events.add(obj("seq" to nextSequence(), "kind" to "pending"))
            }
        } else if (events.none { it.id == body.id }) {
            events.add(body.adding(obj("seq" to nextSequence(), "pending" to true)))
        }
    }
    return session.withVisitEvents(events)
}
