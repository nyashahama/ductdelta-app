package com.ductdelta.mobile

import org.json.JSONArray
import org.json.JSONObject

private fun confirmsUpload(key: String, received: String) =
    key.isNotBlank() && !key.startsWith("local://") && key == received

private fun matchesEditSource(row: Record, source: Record): Boolean {
    val version = source.int("version")
    return listOf(source.id, source.str("job_id"), source.str("asset_id")).all(::validEditID) &&
        source.has("session_id") &&
        (source.isNull("session_id") || validEditID(source.str("session_id"))) &&
        row.str("method") == "PATCH" &&
        row.str("path") == "/v1/fix-records/" + source.id &&
        row.str("resource_id") == source.id &&
        version > 0 &&
        row.str("if_match") == "\"$version\""
}

// Keep the original report identity in the local journal only. A legacy
// edit can be bound once, from the exact revision its author reviewed.
fun bindEditSource(row: Record, report: Record): Record {
    val source =
        obj(
            "id" to report.id,
            "job_id" to report.str("job_id"),
            "asset_id" to report.str("asset_id"),
            "session_id" to (report.opt("session_id") ?: JSONObject.NULL),
            "version" to report.int("version"),
        )
    if (row.has("edit_source") || !matchesEditSource(row, source))
        throw ServiceError(0, ReportStrings.originalUnavailable)
    return row.adding(obj("edit_source" to source))
}

fun editChange(report: Record, patch: Record): Record {
    val row = change(report.id, "/fix-records/" + report.id, patch, "PATCH", report.int("version"))
    return bindEditSource(row, report)
}

// Bind older journal entries only when the source revision can be proved.
// A transport failure leaves the request intact for the next sync attempt.
suspend fun Workspace.preparedEdit(row: Record): Record? {
    val id = row.str("resource_id")
    val path = "/fix-records/" + id
    if (!validEditID(id) || row.str("path") != "/v1" + path) return null
    if (row.has("edit_source")) return row.takeIf { matchesEditSource(it, it.obj("edit_source")) }
    var report = cached(path)
    if (report.length() == 0) {
        report =
            try {
                get(path, save = false)
            } catch (failure: ServiceError) {
                if (failure.status in listOf(403, 404, 410)) return null
                throw failure
            }
    }
    if (report.has("tenant_id") && report.str("tenant_id") != profile.obj("tenant").id) return null
    return try {
        bindEditSource(row, report)
    } catch (_: ServiceError) {
        null
    }
}

private fun matchesEditReceipt(row: Record, body: Record): Boolean {
    val source = row.obj("edit_source")
    val version = body.int("version")
    // PATCH updates one versioned row. A retry returns that original result.
    if (
        !matchesEditSource(row, source) ||
            version <= 1 ||
            version - 1 != source.int("version") ||
            body.id != source.id ||
            body.str("job_id") != source.str("job_id") ||
            body.str("asset_id") != source.str("asset_id") ||
            !matchesReportFields(row.obj("body"), body)
    )
        return false
    if (source.isNull("session_id")) return body.isNull("session_id")
    return body.str("session_id") == source.str("session_id")
}

private fun matchesJobReceipt(row: Record, body: Record): Boolean {
    val sent = row.obj("body")
    val status = body.str("status")
    val path = row.str("path")
    val method = row.str("method")
    val version = body.int("version")
    // Create replays return the current job. Versioned edits replay the
    // original result of a single UPDATE against the submitted If-Match.
    if (path == "/v1/jobs") {
        return method == "POST" &&
            status in setOf("open", "in_progress", "closed", "cancelled") &&
            (!sent.has("asset_id") || sent.str("asset_id") == body.str("asset_id"))
    }
    if (version <= 1 || row.str("if_match") != "\"${version - 1}\"") return false
    val target = "/v1/jobs/" + body.id
    if (method == "POST") {
        return (path == "$target/cancel" && status == "cancelled") ||
            (path == "$target/reopen" && status == "in_progress")
    }
    if (method != "PATCH" || path != target || status !in listOf("open", "in_progress"))
        return false
    val edits = listOf("asset_id", "assigned_to", "reported_fault").filterNot { sent.isNull(it) }
    return edits.isNotEmpty() &&
        edits.all { sent.opt(it) is String && sent.str(it) == body.opt(it) }
}

// Go preserves the v1 fields. Compare JSON types as well as values, so a
// numeric 1 cannot replace a true confirmation. Only quantities are nested.
private fun sameObservation(sent: Record, received: Record): Boolean {
    if (sent.int("v") != 1 || sent.length() != received.length()) return false
    return sent.keys().asSequence().all { name ->
        if (name == "quantity") {
            val original = sent.obj(name)
            val quantity = received.obj(name)
            val value = (original.opt("value") as? Number)?.toDouble() ?: return false
            return@all original.length() == 2 &&
                quantity.length() == 2 &&
                original.str("unit").isNotEmpty() &&
                original.str("unit") == quantity.str("unit") &&
                value.isFinite() &&
                value == (quantity.opt("value") as? Number)?.toDouble()
        }
        when (val value = sent.opt(name)) {
            is String, is Boolean -> value == received.opt(name)
            is Number ->
                value.toDouble() >= 0 &&
                    value.toDouble() == sent.int(name).toDouble() &&
                    value.toDouble() == (received.opt(name) as? Number)?.toDouble()
            else -> false
        }
    }
}

// Under the visit lock Go resolves provisional IDs to durable sequences.
// The replacement itself, including its original card, is stored verbatim.
private fun matchesCorrection(sent: Record, received: Record, seq: Int): Boolean {
    val target = received.int("corrects_seq")
    val expected = received.int("expected_result_seq")
    val replacement = sent.obj("replacement")
    if (
        sent.int("v") != 1 ||
            received.int("v") != 1 ||
            replacement.int("for_card_seq") !in 2 until target ||
            target >= seq ||
            sent.has("corrects_seq") == sent.has("corrects_event_id") ||
            (sent.has("corrects_seq") && sent.int("corrects_seq") != target) ||
            !sameObservation(replacement, received.obj("replacement"))
    )
        return false
    if (!sent.has("expected_result_id")) return !received.has("expected_result_seq")
    return expected in target until seq
}

private fun matchesEventPayload(kind: String, sent: Record, received: Record, seq: Int): Boolean {
    when (kind) {
        "note" -> if (sent.str("text").isBlank()) return false
        "photo",
        "audio" -> {
            if (!confirmsUpload(sent.str("key"), received.str("key"))) return false
            if (kind == "audio" && sent.int("duration_ms") !in 1..120000) return false
        }
        "answer", "reading", "skip", "feedback" -> {
            if (sent.int("for_card_seq") !in 2 until seq) return false
            if (kind == "reading" && !sent.has("quantity")) return false
        }
        "correction" -> return matchesCorrection(sent, received, seq)
        "resumed" -> Unit
        else -> return false
    }
    return sameObservation(sent, received)
}

/** A 2xx response is only a receipt for the same resource and operation. */
fun validReceipt(row: Record, body: Record, user: String? = null, status: Int = 200): Boolean {
    val path = row.str("path").split("/")
    if (path.size !in 3..5 || path[1] != "v1") return false
    val resource = path[2]
    val sent = row.obj("body")
    val target = path.getOrNull(3) ?: sent.id
    val action = path.getOrNull(4).orEmpty()
    if (target.isEmpty()) return false
    if (
        row.has("end_job") &&
            (row.str("end_job") != (if (action == "cancel") body.id else body.str("job_id")) ||
                row.has("end_asset") && row.str("end_asset") != body.str("asset_id"))
    )
        return false
    if (action == "close" || resource == "fix-records") {
        val linked =
            when (resource) {
                "sessions" -> body.str("session_id")
                "jobs" -> if (body.isNull("session_id")) body.str("job_id") else return false
                "fix-records" -> {
                    if (
                        !(action == "review" && row.str("method") == "POST") &&
                            !matchesEditReceipt(row, body)
                    )
                        return false
                    body.id
                }
                else -> return false
            }
        return linked == target &&
            body.id.isNotEmpty() &&
            body.str("job_id").isNotEmpty() &&
            body.str("asset_id").isNotEmpty() &&
            body.int("version") > 0 &&
            body.str("root_cause").isNotBlank() &&
            (action != "close" || matchesCloseReceipt(sent.obj("fix_record"), body, user, status)) &&
            (!sent.has("expected_asset_id") ||
                sent.str("expected_asset_id") == body.str("asset_id"))
    }
    if (resource == "sessions") {
        val session = if (action == "abandon") body else body.obj("session")
        if (
            session.id != target ||
                session.str("job_id").isEmpty() ||
                session.str("status") !in listOf("active", "concluded", "closed", "abandoned")
        )
            return false
        val received = body.obj("event")
        val payload = received.obj("payload")
        if (action.isEmpty()) return session.str("job_id") == sent.str("job_id")
        if (action == "abandon") {
            if (
                row.str("method") != "POST" ||
                    row.str("resource_id") != target ||
                    session.str("status") != "abandoned" ||
                    sent.str("event_id").isBlank() ||
                    sent.str("reason") !in
                        listOf("fixed_without_app", "wrong_asset", "escalated", "other")
            )
                return false
            // Legacy replies omit the event. A present but unreadable event is not a receipt.
            if (!body.has("event")) return true
        }
        if (
            received.int("seq") < 2 ||
                received.id.isEmpty() ||
                received.str("actor") != "tech" ||
                received.int("seq") == body.obj("card").int("seq")
        )
            return false
        if (
            user != null &&
                !received.isNull("actor_user_id") &&
                received.str("actor_user_id") != user
        )
            return false
        return when (action) {
            "events" ->
                received.id == sent.id &&
                    received.str("kind") == sent.str("kind") &&
                    matchesEventPayload(sent.str("kind"), sent.obj("payload"), payload, received.int("seq")) &&
                    (!safetyStop(sent) || safetyStop(received))
            "conclusion" -> {
                // Go resolves an omitted legacy target under the session lock.
                // On retry the event keeps its original target, even after a new card.
                if (user != null && received.str("actor_user_id") != user) return false
                val card = payload.int("card_seq")
                val decision = sent.str("decision")
                received.id == sent.str("event_id") &&
                    payload.int("v") == 1 &&
                    card in 2 until received.int("seq") &&
                    (!sent.has("card_seq") || sent.int("card_seq") == card) &&
                    payload.str("reason") == sent.str("reason") &&
                    decision in listOf("accept", "reject") &&
                    received.str("kind") ==
                        (if (decision == "accept") "conclusion_accepted" else "conclusion_rejected")
            }
            "abandon" ->
                received.id == sent.str("event_id") &&
                    received.str("kind") == "abandoned" &&
                    reportTime(received.str("created_at")) != null &&
                    payload.int("v") == 1 &&
                    payload.str("reason") == sent.str("reason") &&
                    (!payload.has("note") || payload.opt("note") is String) &&
                    payload.str("note") == sent.str("note")
            else -> false
        }
    }
    if (body.id != target || body.int("version") <= 0) return false
    return when (resource) {
        "jobs" -> matchesJobReceipt(row, body)
        "assets" ->
            body.str("site_id").isNotBlank() &&
                body.str("model_text").isNotBlank() &&
                (sent.isNull("nameplate_photo_key") ||
                    confirmsUpload(
                        sent.str("nameplate_photo_key"),
                        body.str("nameplate_photo_key"),
                    ))
        "sites" -> body.str("name").isNotBlank()
        else -> false
    }
}

private fun Workspace.rememberJob(job: Record) {
    val previous = cached("/jobs/" + job.id)
    if (previous.int("version") > job.int("version")) return
    val next = previous.adding(job)
    next.remove("details")
    val unit = next.str("asset_id")
    if (next.obj("asset").id != unit)
        next.put("asset", if (unit.isEmpty()) null else cached("/assets/$unit"))
    store("/jobs/" + job.id, next)
    for (path in listOf(dayPath, historyPath)) {
        val page = cached(path)
        val items = page.rows("items")
        val existing = items.indexOfFirst { it.id == next.id }
        val mine = next.str("assigned_to") == profile.obj("user").id
        val show = mine && (path == dayPath || next.str("status") in listOf("closed", "cancelled"))
        val rows = items.filterNot { it.id == next.id }.toMutableList()
        if (show) rows.add(existing.coerceAtLeast(0), next)
        if (show || existing >= 0) store(path, page.adding(obj("items" to JSONArray(rows))))
    }
}

private fun Workspace.rememberSession(row: Record, body: Record, action: String): Boolean {
    val summary = if (action == "abandon") body else body.obj("session")
    val target = "/sessions/" + summary.id
    val jobPath = "/jobs/" + summary.str("job_id")
    val old = cached(target)
    if (old.length() > 0 && old.str("job_id") != summary.str("job_id")) return false
    val (current, blocked) = reportContext(summary.str("job_id")) ?: return false
    // A delayed success does not restore access or create a shortcut to a refused log.
    if (target in blocked || jobPath in blocked) return true
    val job = cached(jobPath)
    val link = current.obj("session")
    val logs = job.rows("ended_diagnoses")
    val known = logs.firstOrNull { it.id == summary.id && it.str("job_id") == job.id }
    val event = body.obj("event")
    val events = old.rows("events").toMutableList()
    if (event.str("kind") == "correction") {
        val sent = row.obj("body").obj("payload")
        val saved = event.obj("payload")
        val references =
            listOf("corrects_event_id" to "corrects_seq", "expected_result_id" to "expected_result_seq")
        for ((key, sequence) in references) {
            val id = sent.opt(key) as? String ?: continue
            // The cache can be partial, but neither side of a known pair may change.
            if (events.any { (it.id == id) != (it.int("seq") == saved.int(sequence)) }) return false
        }
    }
    if (event.id.isNotEmpty()) {
        if (events.any { (it.id == event.id) != (it.int("seq") == event.int("seq")) }) return false
        if (events.none { it.id == event.id }) events.add(event)
    }
    val terminal = listOf("closed", "abandoned")
    val next = keepingSteps(keepingSteps(old.adding(summary), old), link)
    next.remove("event")
    next.put("events", JSONArray(events.sortedBy { it.int("seq") }))
    if (old.obj("equipment_at_start").id.isNotEmpty())
        next.put("equipment_at_start", old.obj("equipment_at_start"))
    val ended =
        listOf(old, link).firstOrNull { it.id == summary.id && it.str("status") in terminal }
    if (ended != null) {
        if (action == "abandon" && ended.str("status") != "abandoned") return false
        next.put("status", ended.str("status"))
    } else if (known != null) next.put("status", "abandoned")
    if (action != "abandon") rememberSafetyHold(summary.id, body.obj("card"))
    store(target, next)
    if (job.length() == 0) return true

    // History belongs to this visit even if a later diagnosis is already current.
    // Keep notes and original equipment in the private visit file only.
    val ending = events.firstOrNull { it.str("kind") == "abandoned" }
    val index =
        next.str("status") == "abandoned" &&
            (action == "abandon" || ending != null || known != null)
    if (index) {
        val reason =
            ending?.obj("payload")?.str("reason")
                ?: known?.str("reason")
                ?: row.obj("body").str("reason")
        val log =
            obj(
                "id" to summary.id,
                "job_id" to job.id,
                "reason" to reason,
                "ended_at" to (ending?.opt("created_at") ?: known?.opt("ended_at")),
            )
        if (
            known?.flag("safety_reported") == true ||
                displayVisit(next, readOnly = true).rows("events").any(::safetyStop)
        )
            log.put("safety_reported", true)
        val ordered =
            (logs.filterNot { it.id == summary.id } + log).sortedWith(
                compareByDescending<Record> { reportTime(it.str("ended_at")) }
                    .thenByDescending { it.id }
            )
        job.put("ended_diagnoses", JSONArray(ordered))
    }
    val later =
        reportTime(link.str("created_at"))?.let {
            reportTime(next.str("created_at"))?.isAfter(it) == true
        } ?: true
    val restart =
        action.isEmpty() &&
            next.str("status") !in terminal &&
            job.str("asset_id") == row.obj("body").str("expected_asset_id") &&
            (link.id.isEmpty() || link.id == summary.id || link.str("status") in terminal && later)
    val update =
        job.str("status") in listOf("open", "in_progress") && (link.id == summary.id || restart)
    if (update) {
        val header = obj()
        for (key in listOf("id", "job_id", "status", "created_at", "step_count")) header.put(
            key,
            next.opt(key),
        )
        job.put("session", header)
        if (restart) job.put("status", "in_progress")
    }
    if (index || update) rememberJob(job)
    return true
}

// These writes are replay-safe and happen before dropping a durable queue item.
// A failed disk write leaves its idempotency key available on the next launch.
fun Workspace.rememberReceipt(row: Record, body: Record): Boolean {
    val path = row.str("path").split("/")
    val action = path.getOrNull(4).orEmpty()
    when {
        action == "close" || path[2] == "fix-records" -> {
            val target = "/fix-records/" + body.id
            val jobId = body.str("job_id")
            val sessionID = body.str("session_id")
            val visit =
                if (action == "close" && sessionID.isNotBlank()) cached("/sessions/$sessionID")
                else obj()
            if (visit.length() > 0 && visit.str("job_id") != jobId) return false
            if (cached(target).int("version") <= body.int("version")) store(target, body)
            if (visit.length() > 0)
                store("/sessions/$sessionID", visit.adding(obj("status" to "closed")))
            val job = cached("/jobs/$jobId")
            // Reopened jobs still name the latest historical repair.
            val latest = job.str("fix_record_id") == body.id
            val seen = latest || body.id in job.strings("fix_record_ids")
            if (
                action == "close" &&
                    job.id == jobId &&
                    job.str("asset_id") == body.str("asset_id") &&
                    (!seen || (latest && job.str("status") == "closed"))
            ) {
                val next =
                    job.adding(
                        obj(
                            "status" to "closed",
                            "closed_at" to body.str("confirmed_at"),
                            "fix_record_id" to body.id,
                            "fix_record_ids" to
                                JSONArray(
                                    (listOf(body.id) + job.strings("fix_record_ids")).distinct()
                                ),
                        )
                    )
                if (sessionID.isNotEmpty() && next.obj("session").id == sessionID)
                    next.obj("session").put("status", "closed")
                rememberJob(next)
            }
        }
        path[2] == "jobs" -> rememberJob(body)
        path[2] == "sessions" -> return rememberSession(row, body, action)
        path[2] in listOf("assets", "sites") -> {
            val target = "/" + path[2] + "/" + body.id
            val old = cached(target)
            if (old.int("version") <= body.int("version")) store(target, old.adding(body))
        }
        else -> return false
    }
    return true
}
