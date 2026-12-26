package com.ductdelta.mobile

import java.io.IOException
import org.json.JSONArray

fun diagnosisRequest(job:String, unit:String, issue:String, photos:List<String>, previous:Record,audio:String = ""):Record {
    if (previous.id.isNotEmpty() && previous.str("job_id") == job && previous.str("expected_asset_id") == unit &&
        previous.str("symptom") == issue && previous.strings("photo_keys") == photos && previous.str("audio_key") == audio) return previous
    return obj("id" to uuid7(),"job_id" to job,"expected_asset_id" to unit,"symptom" to issue,
        "source" to if (audio.isBlank()) "typed" else "voice","audio_key" to audio.ifBlank { null },"photo_keys" to JSONArray(photos))
}

fun Workspace.checkJob(job:Record, id:String, unit:String) {
    val owner = job.str("assigned_to")
    if (job.id != id || unit.isEmpty() || job.str("asset_id") != unit ||
        job.str("status") !in listOf("open","in_progress") ||
        (owner.isNotEmpty() && owner != profile.obj("user").id))
        throw ServiceError(409,"The job, assignment or unit changed. Review the work order.")
}

// Reuse the body after an uncertain response. Only the same unit and job
// can supply a recovered visit, including one opened on a second phone.
suspend fun Workspace.beginDiagnosis(body:Record):String {
    val job = body.str("job_id")
    val unit = body.str("expected_asset_id")
    val path = "/jobs/$job"
    checkJob(cached(path),job,unit)
    val result = try {
        request("/sessions","POST",body)
    } catch (e:IOException) {
        if (e is ServiceError && e.status < 500 && e.status !in listOf(408,409)) throw e
        val fresh = request(path)
        checkJob(fresh,job,unit)
        if (fresh.obj("session").id.isBlank()) throw e
        store(path,fresh)
        obj("session" to fresh.obj("session"))
    }
    checkJob(cached(path),job,unit)
    val session = result.obj("session")
    if (session.id.isBlank() || session.str("job_id") != job || session.str("status") !in listOf("active","concluded"))
        throw ServiceError(409,"Review the current visit on the work order.")
    if (session.id != body.id) return session.id
    val receipt = change(session.id,"/sessions",body)
    if (!validReceipt(receipt,result) || !rememberReceipt(receipt,result))
        throw ServiceError(409,"Check the current diagnosis before continuing.")
    return session.id
}

fun FieldModel.startPhotos() = (0 until 10).map { field("issuePhoto$it") }.filter { it.isNotBlank() }

fun FieldModel.startDiagnosis() = perform {
    val issue = field("symptom").ifBlank { record.str("reported_fault") }
    if (issue.isBlank() || issue.length > 4000) throw ServiceError(0,"Enter a symptom of up to 4,000 characters.")
    val previous = field("_attempt").takeIf { it.isNotEmpty() }?.let(::json) ?: obj()
    val body = diagnosisRequest(route.id,route.context,issue,startPhotos(),previous,field("issueAudio"))
    set("_attempt",body.toString())
    if (!flush()) return@perform
    val id = workspace.beginDiagnosis(body)
    if (id != body.id) {
        record = workspace.get(route.path)
        loadComparison(id)
    } else finishStart(id)
}

suspend fun FieldModel.loadComparison(id:String) {
    workspace.checkJob(record,route.id,route.context)
    if (record.obj("session").id != id) throw ServiceError(409,"Review the current visit on the work order.")
    val visit = workspace.get("/sessions/$id")
    if (visit.id != id || visit.str("job_id") != route.id || visit.str("status") !in listOf("active","concluded"))
        throw ServiceError(409,"This diagnosis is no longer active. Review the work order.")
    results = visit
}

fun FieldModel.addToCurrent() = perform {
    val id = results.id
    val job = workspace.request(route.path)
    workspace.checkJob(job,route.id,route.context)
    if (job.obj("session").id != id || job.obj("session").str("status") != "active")
        throw ServiceError(409,"The diagnosis changed. Review the work order.")
    val saved = results.rows("events")
    val symptom = saved.firstOrNull { it.str("kind") == "symptom" }?.obj("payload") ?: obj()
    val issue = field("symptom").ifBlank { record.str("reported_fault") }
    val rows = mutableListOf<Record>()
    if (issue.isNotBlank() && issue != symptom.str("text")) rows.add(event(id,"note",obj("text" to issue)))
    val existing = symptom.strings("photo_keys") + saved.map { it.obj("payload").str("key") }
    for (photo in startPhotos().filterNot { it in existing }) rows.add(event(id,"photo",obj("key" to photo)))
    if (rows.isEmpty()) finishStart(id)
    else save(rows,Route(Page.VISIT,id,route.id))
}

suspend fun FieldModel.finishStart(id:String) {
    workspace.saveDraft(route.draft,null)
    clearForm()
    open(Route(Page.VISIT,id,route.id),true)
}
