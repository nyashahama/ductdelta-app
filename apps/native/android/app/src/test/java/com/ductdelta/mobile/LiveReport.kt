package com.ductdelta.mobile

import org.junit.Assert.*
import org.json.JSONArray
import java.util.Base64

internal suspend fun manualReport(field:Workspace,asset:String) {
    val photo = Base64.getDecoder().decode(System.getenv("FIELD_PHOTO"))
    val plate = field.upload(photo,"photo")
    val identified = field.request("/assets/identify","POST",obj("photo_key" to plate))
    assertEquals("AR-48TC",identified.obj("fields").obj("model").str("value"))
    suspend fun create(job:String,issue:String) {
        field.enqueue(listOf(change(job,"/jobs",obj("id" to job,"asset_id" to asset,"reported_fault" to issue))))
        field.sync()
        assertTrue(field.queue.isEmpty())
    }
    val job = uuid7()
    val id = uuid7()
    create(job,"Controller blank")
    val fix = obj("id" to id,"root_cause" to "Worn contact","action" to "Replaced contact","accepted_brain_conclusion" to false,
        "service_result" to "unverified","notes" to "Verification: Office closed","fault_codes" to JSONArray().put("E3"),
        "refrigerant" to JSONArray().put(obj("refrigerant" to "R-410A","charged_lb" to 1.25,"recovered_lb" to 0)),
        "parts_used" to JSONArray().put(obj("part_number" to "CT","quantity" to 1)))
    field.enqueue(listOf(change(job,"/jobs/$job/close",obj("fix_record" to fix,"expected_asset_id" to asset,"expected_fix_count" to 0))))
    field.sync()
    assertTrue(field.queue.firstOrNull()?.str("error") ?: "Missing close response",field.queue.isEmpty())
    val path = "/fix-records/$id"
    val report = field.get(path)
    assertEquals(job,report.str("job_id"))
    assertTrue(report.str("fsm_summary").contains("Unable to verify"))
    val patch = obj("action" to "Replaced and checked contact","service_result" to "restored","notes" to "Verification: Display working")
    field.enqueue(listOf(change(id,path,patch,"PATCH",report.int("version"))))
    field.sync()
    assertTrue(field.queue.firstOrNull()?.str("error") ?: "Missing edit response",field.queue.isEmpty())
    val latest = field.get(path)
    assertTrue(latest.int("version") > report.int("version"))
    assertTrue(latest.str("fsm_summary").contains("Repaired and checked"))
    field.enqueue(listOf(change(id,path,obj("action" to "Conflicting edit"),"PATCH",report.int("version"))))
    field.sync()
    assertTrue(field.queue.first().str("error").isNotEmpty())
    assertEquals(patch.str("action"),field.cached(path).str("action"))
    field.discard(id)

    val second = uuid7()
    val symptom = "Outdoor fan will not start. No cooling."
    create(second,symptom)
    val visit = field.beginDiagnosis(diagnosisRequest(second,asset,symptom,emptyList(),obj()))
    field.attach(visit,photo,"photo",obj("caption" to "Synthetic display"))
    val eventID = field.queue.first().obj("body").id
    field.sync()
    assertTrue(field.queue.firstOrNull()?.str("error") ?: "Missing photo response",field.queue.isEmpty())
    val events = field.get("/sessions/$visit")
    assertEquals("Synthetic display",events.rows("events").first { it.id == eventID }.obj("payload").str("caption"))
    // The API strips metadata and re-encodes each referenced photo.
    val image = field.image(eventID,"/v1/sessions/$visit/events/$eventID/photos/1")
    assertEquals(listOf(-1,-40),image.take(2).map { it.toInt() })
    assertTrue(image.map { it.toInt() }.windowed(9).contains(listOf(-1,-64,0,17,8,0,64,0,80)))
    assertEquals(listOf(-1,-39),image.takeLast(2).map { it.toInt() })
    assertArrayEquals(image,field.image(eventID,"/v1/sessions/$visit/events/$eventID/photos/1"))
}
