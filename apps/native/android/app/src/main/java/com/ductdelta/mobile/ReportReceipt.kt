package com.ductdelta.mobile

import org.json.JSONObject

private fun sameSupply(sent: Record, saved: Record, part: Boolean): Boolean {
    val name = if (part) "part_number" else "refrigerant"
    if (sent.opt(name) !is String || sent.opt(name) != saved.opt(name)) return false
    if (part) {
        // An omitted description comes back as JSON null.
        if (sent.isNull("description")) {
            if (!saved.isNull("description")) return false
        } else if (
            sent.opt("description") !is String ||
                sent.opt("description") != saved.opt("description")
        )
            return false
    }
    val amounts = if (part) listOf("quantity") else listOf("charged_lb", "recovered_lb")
    return amounts.all { key ->
        val value = (sent.opt(key) as? Number)?.toDouble() ?: return false
        value.isFinite() && value == (saved.opt(key) as? Number)?.toDouble()
    }
}

// A patch may contain only one field. Never turn a missing or unreadable
// list into an empty list when confirming a technician's explicit removal.
fun matchesReportFields(sent: Record, saved: Record): Boolean {
    for (key in listOf("root_cause", "action", "service_result", "notes")) {
        if (!sent.has(key)) continue
        if (key == "notes" && sent.isNull(key)) {
            if (saved.opt(key) !== JSONObject.NULL) return false
            continue
        }
        val text = sent.opt(key) as? String ?: return false
        val expected = if (key == "root_cause" || key == "action") text.trim() else text
        if (saved.opt(key) != expected) return false
    }
    for (key in listOf("fault_codes", "parts_used", "refrigerant")) {
        if (!sent.has(key)) continue
        val rows = sent.optJSONArray(key) ?: return false
        val reply = saved.optJSONArray(key) ?: return false
        if (rows.length() != reply.length()) return false
        for (i in 0 until rows.length()) {
            if (key == "fault_codes") {
                if (rows.opt(i) !is String || rows.opt(i) != reply.opt(i)) return false
            } else {
                val original = rows.optJSONObject(i) ?: return false
                val confirmed = reply.optJSONObject(i) ?: return false
                if (!sameSupply(original, confirmed, key == "parts_used")) return false
            }
        }
    }
    return true
}

fun matchesCloseReceipt(fix: Record, saved: Record, user: String?, status: Int): Boolean {
    if (status != 200 && !(status == 201 && saved.int("version") == 1)) return false
    if (fix.id != saved.id || (user != null && saved.opt("confirmed_by") != user)) return false
    if (fix.has("symptom")) {
        val symptom = (fix.opt("symptom") as? String)?.trim() ?: return false
        if (symptom.isNotEmpty() && saved.opt("symptom") != symptom) return false
    }
    val accepted = "accepted_brain_conclusion"
    if (fix.has(accepted) && (fix.opt(accepted) !is Boolean || fix.opt(accepted) != saved.opt(accepted)))
        return false
    // Replaying a close by report ID can return a later office edit.
    return saved.int("version") > 1 || matchesReportFields(fix, saved)
}
