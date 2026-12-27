package com.ductdelta.mobile

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONArray

private fun matchChanged(): Nothing =
    throw ServiceError(
        0,
        "The job or equipment changed. Check the work order and review the unit again.",
    )

private class UnitKey(fields: Map<String, String>, val tenant: String) {
    val manufacturer = fields["manufacturer"].orEmpty().trim()
    val serial = fields["serial"].orEmpty().trim()

    fun matches(row: Record, blocked: Set<String>): Boolean =
        identifier.matches(row.id) &&
            identifier.matches(row.str("site_id")) &&
            row.int("version") > 0 &&
            row.int("site_version") > 0 &&
            row.str("site_name").isNotBlank() &&
            row.str("model_text").isNotBlank() &&
            !row.flag("refused") &&
            !row.flag("pending") &&
            (!row.has("tenant_id") || row.str("tenant_id") == tenant) &&
            "/assets/" + row.id !in blocked &&
            "/sites/" + row.str("site_id") !in blocked &&
            row.str("manufacturer_text").lowercase() == manufacturer.lowercase() &&
            row.str("serial") == serial
}

// Only comparable equipment and location fields belong in a queued preview.
private val previewKeys =
    arrayOf(
        "id",
        "version",
        "site_id",
        "site_version",
        "site_name",
        "site_address",
        "manufacturer_text",
        "model_text",
        "serial",
        "refrigerant",
        "voltage",
        "equipment_model_id",
    )

internal fun unitPreview(unit: Record) = Record(unit, previewKeys)

internal fun samePreview(first: Record, second: Record) =
    previewKeys.all { key ->
        if (key == "version" || key == "site_version") first.int(key) == second.int(key)
        else first.str(key) == second.str(key)
    }

// An idempotency conflict alone does not identify a duplicate unit.
fun unitConflict(
    row: Record,
    supplied: Record? = null,
    blocked: Set<String> = emptySet(),
): Record? {
    val current = supplied ?: row.obj("existing_unit")
    val body = row.obj("body")
    val key =
        UnitKey(
            mapOf("manufacturer" to body.str("manufacturer_text"), "serial" to body.str("serial")),
            "",
        )
    if (
        row.int("status") != 409 ||
            row.str("path") != "/v1/assets" ||
            row.str("method") != "POST" ||
            !identifier.matches(row.str("resource_id")) ||
            !identifier.matches(body.id) ||
            !identifier.matches(body.str("site_id")) ||
            body.str("model_text").isBlank() ||
            key.manufacturer.isBlank() ||
            key.serial.isBlank() ||
            current.has("tenant_id") ||
            body.id.equals(current.id, ignoreCase = true) ||
            !key.matches(current, blocked) ||
            listOf("site_address", "voltage", "refrigerant", "equipment_model_id").any {
                !current.isNull(it) && current.opt(it) !is String
            } ||
            (current.str("equipment_model_id").isNotEmpty() &&
                !identifier.matches(current.str("equipment_model_id")))
    )
        return null
    return unitPreview(current)
}

// Consult the complete job before the cache hides inaccessible repairs or diagnoses.
private fun Workspace.matchAccess(route: Route, generation: Long, replacing: String): Set<String> {
    expireIfNeeded()
    val id = route.id
    val user = profile.obj("user").id
    if (
        !signedIn ||
            updateRequired ||
            epoch != generation ||
            route.page != Page.IDENTIFY ||
            !identifier.matches(id) ||
            route.version <= 0
    )
        matchChanged()
    val (source, blocked) = reportContext(id) ?: matchChanged()
    val local = source.length() == 0
    val job = jobView(if (local) obj("id" to id) else source, queue)
    val allowed =
        if (local)
            job.flag("can_identify") &&
                job.str("assigned_to") in listOf("", user) &&
                queue.any {
                    it.str("resource_id") == id &&
                        it.str("method") == "POST" &&
                        it.str("path") == "/v1/jobs" &&
                        it.obj("body").id == id
                }
        else !job.flag("pending") && assignedWork(job, user)
    val visit = job.obj("session")
    if (
        route.path in blocked ||
            !allowed ||
            job.id != id ||
            job.int("version") != route.version ||
            job.flag("refused") ||
            job.has("tenant_id") && job.str("tenant_id") != profile.obj("tenant").id ||
            job.str("asset_id") != replacing ||
            job.obj("asset").id != replacing ||
            replacing.isNotEmpty() && "/assets/$replacing" in blocked ||
            visit.length() > 0 && visit.str("status") != "abandoned" ||
            job.str("fix_record_id").isNotEmpty() ||
            job.strings("fix_record_ids").isNotEmpty()
    )
        matchChanged()
    return blocked
}

// Directory search is a substring match and may span several saved pages.
// A cached first page for the exact server query alone cannot prove identity.
private fun Workspace.savedUnit(key: UnitKey, blocked: Set<String>): Record? {
    var cursor = ""
    var found: Record? = null
    do {
        val data = cached(query("/assets", "q" to key.serial, "cursor" to cursor))
        for (unit in data.rows("items")) if (key.matches(unit, blocked)) {
            if (found != null) return null
            found = unit
        }
        cursor = data.str("next_cursor")
    } while (cursor.startsWith("saved-"))
    return found
}

suspend fun Workspace.unitMatch(
    route: Route,
    fields: Map<String, String>,
    replacing: String = "",
    current: () -> Boolean = { true },
): Record? {
    val generation = epoch
    val task = currentCoroutineContext()
    fun check(): Set<String> {
        task.ensureActive()
        if (!current()) throw CancellationException()
        return matchAccess(route, generation, replacing)
    }
    check()
    val key = UnitKey(fields, profile.obj("tenant").id)
    if (key.manufacturer.isEmpty() || key.serial.isEmpty()) return null
    val result =
        if (offline) null
        else
            try {
                val path =
                    query(
                        "/assets",
                        "manufacturer" to key.manufacturer,
                        "serial" to key.serial,
                        "limit" to "1",
                    )
                get(path) { page ->
                    val blocked = check()
                    val rows = page.rows("items")
                    page.optJSONArray("items")?.length() == rows.size &&
                        rows.size <= 1 &&
                        page.str("next_cursor").isEmpty() &&
                        rows.all { key.matches(it, blocked) }
                }
            } catch (_: IOException) {
                // A failed lookup cannot prevent offline entry. Still recheck the
                // account, form and job before allowing the creation to proceed.
                check()
                return null
            }
    val blocked = check()
    val saved = result == null || result.flag("saved")
    val unit =
        (if (saved) savedUnit(key, blocked) else result?.rows("items")?.singleOrNull())
            ?: return null
    if (!key.matches(unit, blocked)) return null
    val model = fields["model"].orEmpty().trim()
    return obj(
        "unit_match" to true,
        "items" to JSONArray().put(unitPreview(unit)),
        "saved" to saved,
        "model_changed" to
            (model.isNotEmpty() && model.lowercase() != unit.str("model_text").trim().lowercase()),
        "match_epoch" to generation,
        "match_route" to route.draft,
        "match_asset" to replacing,
        "match_scope" to profileScope(origin, profile),
        "match_fields" to Record(fields),
    )
}

fun Workspace.unitMatchSelection(
    route: Route,
    fields: Map<String, String>,
    review: Record,
    unit: Record,
): Record {
    val blocked = matchAccess(route, review.optLong("match_epoch", -1L), review.str("match_asset"))
    val key = UnitKey(fields, profile.obj("tenant").id)
    val offered = review.rows("items").singleOrNull() ?: matchChanged()
    val original = review.obj("match_fields")
    if (
        !review.flag("unit_match") ||
            review.str("match_route") != route.draft ||
            review.str("match_scope") != profileScope(origin, profile) ||
            original.length() != fields.size ||
            fields.any { (name, value) -> original.opt(name) != value } ||
            key.manufacturer.isEmpty() ||
            key.serial.isEmpty() ||
            !key.matches(unit, blocked)
    )
        matchChanged()
    val path = query("/assets", "q" to key.serial)
    val latest = restored(path, review).rows("items").singleOrNull() ?: matchChanged()
    if (
        !key.matches(latest, blocked) ||
            !samePreview(offered, unit) ||
            !samePreview(offered, latest)
    )
        matchChanged()
    return change(route.id, route.path, obj("asset_id" to unit.id), "PATCH", route.version)
        .put("unit_preview", unitPreview(latest))
}

suspend fun FieldModel.reviewUnitMatch(): Boolean {
    val target = route
    val original = fields
    val active = activity
    val review =
        workspace.unitMatch(target, original, record.str("asset_id")) {
            route == target &&
                activity == active &&
                fields == original &&
                !photo.pending &&
                record.id == target.id &&
                record.int("version") == target.version
        }
    results = review ?: obj()
    return review != null
}

fun FieldModel.confirmUnitMatch(unit: Record) {
    perform {
        val row =
            try {
                workspace.unitMatchSelection(route, fields, results, unit)
            } catch (issue: ServiceError) {
                results = obj()
                throw issue
            }
        save(listOf(row), Route(Page.JOB, route.id))
    }
}
