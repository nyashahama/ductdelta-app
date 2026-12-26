package com.ductdelta.mobile

import java.util.UUID
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject

class StagedEdit(
    val route: Route,
    val source: Record,
    val fields: Map<String, String>,
    val row: Record,
    val generation: Long,
) {
    val key
        get() = row.id
}

class EditOutcome(val accepted: Boolean, val reason: String, val current: Record)

private fun journalText(value: Any?): String =
    when (value) {
        is JSONObject ->
            value.keys().asSequence().sorted().joinToString(",", "{", "}") {
                JSONObject.quote(it) + ":" + journalText(value.get(it))
            }
        is JSONArray ->
            (0 until value.length()).joinToString(",", "[", "]") { journalText(value.get(it)) }
        is Number -> JSONObject.numberToString(value)
        is String -> JSONObject.quote(value)
        else -> value.toString()
    }

private const val changedReport =
    "Another edit was saved. Copy your edits before opening the latest report."
private const val refusedEdit =
    "This report can no longer be edited. Copy your edits before opening the latest report."
private const val unconfirmedEdit =
    "Couldn’t confirm the change. Your edits are saved on this phone."

fun Workspace.readableReport(report: Record, id: String): Boolean {
    val tenant = profile.obj("tenant").id
    return signedIn &&
        !updateRequired &&
        tenant.isNotEmpty() &&
        report.id == id &&
        validEditID(id) &&
        validEditID(report.str("job_id")) &&
        validEditID(report.str("asset_id")) &&
        (!report.has("tenant_id") || report.str("tenant_id") == tenant) &&
        (!report.has("refused") || report.opt("refused") == false)
}

fun Workspace.newerReport(candidate: Record, source: Record): Boolean {
    if (
        !readableReport(candidate, source.id) ||
            candidate.int("version") <= source.int("version") ||
            candidate.str("root_cause").isBlank() ||
            listOf("job_id", "asset_id", "confirmed_by").any { candidate.str(it) != source.str(it) }
    )
        return false
    return if (source.str("session_id").isEmpty()) candidate.isNull("session_id")
    else candidate.str("session_id") == source.str("session_id")
}

// Persist the retry key with the complete form before requesting a write.
// Only an explicit save can retry an edit. Background sync does not submit it.
fun Workspace.stageEdit(
    route: Route,
    report: Record,
    fields: Map<String, String>,
    body: Record,
): StagedEdit {
    expireIfNeeded()
    if (route.page != Page.EDIT) throw ServiceError(0, refusedEdit)
    editLinkIssue(report, route)?.let { throw ServiceError(0, it) }
    val row = editChange(report, body)
    val patch = journalText(body)
    val source = journalText(row.obj("edit_source"))
    val previous = drafts.obj(route.draft)
    val key = previous.str("_editRequest")
    if (
        runCatching { UUID.fromString(key).toString() == key.lowercase() }.getOrDefault(false) &&
            previous.str("_editBody") == patch &&
            previous.str("_editSource") == source
    ) {
        row.put("id", key).put("idempotency_key", key)
    }
    val saved =
        fields + mapOf("_editRequest" to row.id, "_editBody" to patch, "_editSource" to source)
    saveDraft(route.draft, Record(saved))
    return StagedEdit(route, json(report.toString()), saved, row, epoch)
}

suspend fun Workspace.sendEdit(edit: StagedEdit): EditOutcome {
    val route = edit.route
    val report = edit.source
    fun checkCurrent() {
        expireIfNeeded()
        val saved = drafts.obj(route.draft)
        if (
            edit.generation != epoch ||
                !signedIn ||
                updateRequired ||
                saved.length() != edit.fields.size ||
                edit.fields.any { (key, value) -> saved.opt(key) != value }
        )
            throw CancellationException()
    }
    checkCurrent()
    editLinkIssue(report, route)?.let { throw ServiceError(0, it) }
    val reply =
        try {
            request(
                route.path,
                "PATCH",
                edit.row.obj("body"),
                key = edit.key,
                version = route.version,
            )
        } catch (failure: ServiceError) {
            if (failure.status !in listOf(403, 404, 410, 412)) throw failure
            checkCurrent()
            var latest = if (failure.status == 412) failure.current else obj()
            if (!newerReport(latest, report)) {
                latest =
                    try {
                        get(route.path, save = false)
                    } catch (cancel: CancellationException) {
                        throw cancel
                    } catch (_: Exception) {
                        obj()
                    }
                checkCurrent()
            }
            if (!newerReport(latest, report)) latest = obj()
            return EditOutcome(
                false,
                if (failure.status == 412) changedReport else refusedEdit,
                latest,
            )
        }
    checkCurrent()
    if (
        !newerReport(reply, report) ||
            !validReceipt(edit.row, reply, profile.obj("user").id) ||
            !rememberReceipt(edit.row, reply)
    )
        throw ServiceError(0, unconfirmedEdit)
    saveDraft(route.draft, null)
    return EditOutcome(true, "", reply)
}
