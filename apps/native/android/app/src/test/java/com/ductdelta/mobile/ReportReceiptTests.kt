package com.ductdelta.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ReportReceiptTests {
    private val source =
        obj(
            "id" to "fix",
            "asset_id" to "unit",
            "job_id" to "job",
            "version" to 1,
            "confirmed_by" to "tech",
        )
    private val part = obj("part_number" to "CT", "quantity" to 1)
    private val gas = obj("refrigerant" to "R-410A", "recovered_lb" to 0, "charged_lb" to 1.25)
    private val patch =
        obj(
            "root_cause" to "Worn contact",
            "action" to "Replaced contact",
            "service_result" to "restored",
            "notes" to "Display on",
            "fault_codes" to JSONArray().put("E3"),
            "parts_used" to JSONArray().put(part),
            "refrigerant" to JSONArray().put(gas),
        )

    @Test
    fun bothWritesCheckEverySubmittedFieldAndAllowServerDefaults() {
        val fix = patch.adding(obj("id" to "fix", "accepted_brain_conclusion" to false))
        val close = change("job", "/jobs/job/close", obj("fix_record" to fix))
        val edit = editChange(source, patch)
        val confirmed = part.adding(obj("quantity" to 1.0, "description" to JSONObject.NULL))
        val response =
            source.adding(fix).put("symptom", "Display blank").put("parts_used", JSONArray().put(confirmed))
        for ((row, version) in listOf(close to 1, edit to 2)) {
            val reply = response.adding(obj("version" to version))
            assertTrue(validReceipt(row, reply))
            for (key in patch.keys()) {
                assertFalse(key, validReceipt(row, reply.adding(obj(key to JSONObject.NULL))))
            }
            for ((key, value) in
                listOf(
                    "action" to "Inspected",
                    "notes" to "Unverified",
                    "service_result" to "unverified",
                    "fault_codes" to JSONArray().put("E8"),
                    "parts_used" to JSONArray().put(part.adding(obj("quantity" to true))),
                    "parts_used" to JSONArray().put(part.adding(obj("description" to "Other"))),
                    "parts_used" to JSONArray().put(part).put(part),
                    "refrigerant" to JSONArray().put(gas.adding(obj("charged_lb" to 1.24))),
                )) {
                assertFalse(key, validReceipt(row, reply.adding(obj(key to value))))
            }
        }
    }

    @Test
    fun closeCanReplayALaterEditButKeepsOriginalTechnicianAndSymptom() {
        val fix =
            patch.adding(
                obj("id" to "fix", "symptom" to "Display blank", "accepted_brain_conclusion" to false)
            )
        val close = change("job", "/jobs/job/close", obj("fix_record" to fix))
        val later = source.adding(fix).put("version", 3).put("notes", "Reviewed")
        assertTrue(validReceipt(close, later, "tech"))
        val created = obj("id" to close.id, "status" to 201, "body" to later)
        assertEquals(close.id, reconcile(listOf(close), listOf(created)).firstOrNull()?.id)
        val replay = created.adding(obj("status" to 200))
        assertTrue(reconcile(listOf(close), listOf(replay)).isEmpty())
        assertFalse(validReceipt(close, later.adding(obj("confirmed_by" to JSONObject.NULL)), "tech"))
        assertFalse(validReceipt(close, later, "another"))
        assertFalse(validReceipt(close, later.adding(obj("symptom" to "Rattle"))))
        assertFalse(validReceipt(close, later.adding(obj("accepted_brain_conclusion" to 0))))
    }

    @Test
    fun clearingNotesRequiresConfirmationOfAnEmptyValue() {
        val edit = editChange(source, obj("notes" to JSONObject.NULL, "parts_used" to JSONArray()))
        val reply = source.adding(patch).put("version", 2)
        assertFalse(validReceipt(edit, reply))
        val cleared = reply.adding(obj("notes" to JSONObject.NULL, "parts_used" to JSONArray()))
        assertTrue(validReceipt(edit, cleared))
        val malformed = cleared.adding(obj("parts_used" to JSONArray().put(JSONObject.NULL)))
        assertFalse(validReceipt(edit, malformed))
        assertFalse(validReceipt(edit, cleared.adding(obj("notes" to "Still there"))))
    }
}
