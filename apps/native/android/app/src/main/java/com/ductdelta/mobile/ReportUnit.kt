package com.ductdelta.mobile

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

private fun Workspace.reportRowAllowed(row: Record) =
    (!row.has("refused") || row.opt("refused") == false) &&
        (!row.has("version") || row.int("version") > 0) &&
        (!row.has("tenant_id") || row.str("tenant_id") == profile.obj("tenant").id)

// A report can outlive a change to the job. Check the account's own copy
// of the report and never infer its unit from today's assignment.
private fun Workspace.reportAssetID(report: Record): String? {
    val job = report.str("job_id")
    val asset = report.str("asset_id")
    if (
        updateRequired ||
            !validSession(origin, profile) ||
            !reportRowAllowed(report) ||
            !listOf(report.id, job, asset).all(::validReportSession)
    )
        return null
    val saved = runCatching { cached("/fix-records/" + report.id) }.getOrNull() ?: return null
    if (
        !reportRowAllowed(saved) ||
            saved.id != report.id ||
            saved.str("job_id") != job ||
            saved.str("asset_id") != asset
    )
        return null
    return asset
}

private fun Workspace.matchesReportUnit(unit: Record, id: String): Boolean {
    if (
        unit.id != id ||
            !reportRowAllowed(unit) ||
            unit.equipment.isBlank() ||
            unit.has("site_id") && !validReportSession(unit.str("site_id"))
    )
        return false
    return listOf("manufacturer_text", "model_text", "serial").all { key ->
        if (!unit.has(key) || key == "serial" && unit.isNull(key)) return@all true
        val text = unit.opt(key) as? String ?: return@all false
        (key == "serial" || text.isNotBlank()) &&
            text.codePointCount(0, text.length) <= 100 &&
            '\u0000' !in text
    }
}

fun Workspace.cachedReportUnit(report: Record): Record {
    val id = reportAssetID(report) ?: return obj()
    val unit = runCatching { cached("/assets/" + id) }.getOrNull() ?: return obj()
    return if (matchesReportUnit(unit, id)) unit else obj()
}

suspend fun Workspace.reportUnit(report: Record): Record {
    val context = currentCoroutineContext()
    context.ensureActive()
    expireIfNeeded()
    val id = reportAssetID(report) ?: return obj()
    val path = "/assets/" + id
    val saved = runCatching { cached(path) }.getOrNull() ?: return obj()
    if (saved.length() > 0 && (saved.id != id || !reportRowAllowed(saved))) return obj()
    if (matchesReportUnit(saved, id)) return saved
    if (
        offline ||
            report.flag("saved") ||
            reportContext(report.str("job_id"))?.second?.contains(path) != false
    )
        return obj()
    val generation = epoch
    return try {
        get(path) { unit ->
            context.ensureActive()
            reportAssetID(report) == id && matchesReportUnit(unit, id)
        }
        context.ensureActive()
        if (generation != epoch) throw CancellationException()
        cachedReportUnit(report)
    } catch (error: Exception) {
        if (error is CancellationException || generation != epoch) throw error
        context.ensureActive()
        obj()
    }
}
