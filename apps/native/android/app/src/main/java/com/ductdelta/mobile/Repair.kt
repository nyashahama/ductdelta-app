package com.ductdelta.mobile

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.runtime.*
import java.time.Instant
import org.json.JSONArray

val serviceResults = listOf("restored" to "Repaired and checked","unverified" to "Unable to verify")
fun verificationAllowed(result: String, text: String): Boolean {
    val clean = text.lowercase().trim().replace(Regex("\\s+")," ")
    if (clean.isEmpty() || clean.matches(Regex("""[. ]*(n[/.]a|[-–—])[. ]*"""))) return false
    if (result == "unverified") return true
    return result == "restored" && !Regex("""\b(no test|not (tested|verified|checked|restored|working|heating|cooling)|(test|verification) (failed|did not pass|unsuccessful)|(unable to|not able to|cannot|can not|could not|did not|didn['’]t|couldn['’]t|can['’]t) (test|verify|check))\b""").containsMatchIn(clean)
}

private fun FieldModel.reportBody(edit: Boolean): Record {
    val result = field("result")
    val check = field(result).replace(Regex("\\s+")," ")
    if (!verificationAllowed(result,check)) throw ServiceError(0,"Choose a service result and enter the check or reason.")
    val notes = listOf("Verification: $check",field("notes")).filter { it.isNotBlank() }.joinToString("\n")
    if (check.length > 500 || notes.length > 4000) throw ServiceError(0,"Shorten the verification or notes.")
    val parts = JSONArray()
    val gas = JSONArray()
    val codes = field("codes").split(",").map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    fun number(name: String) = field(name).replace(',','.').toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0 }
        ?: throw ServiceError(0,"Enter a valid quantity.")
    for (i in 0 until (field("parts").toIntOrNull() ?: 0)) {
        if (field("removePart$i") == "yes") continue
        val quantity = number("qty$i")
        if (quantity == 0.0) throw ServiceError(0,"Part quantity must be positive.")
        parts.put(obj("part_number" to required("part$i","a part number"),"description" to field("desc$i").ifEmpty { null },"quantity" to quantity))
    }
    for (i in 0 until (field("gas").toIntOrNull() ?: 0)) {
        if (field("removeGas$i") == "yes") continue
        gas.put(obj("refrigerant" to required("type$i","the refrigerant").uppercase(),
            "charged_lb" to number("charged$i"),"recovered_lb" to number("recovered$i")))
    }
    val body = obj("root_cause" to required("root_cause","the confirmed cause"), "action" to required("action","the completed work"),
        "notes" to notes,"service_result" to result,"parts_used" to parts,"refrigerant" to gas,"fault_codes" to JSONArray(codes))
    if (!edit) {
        body.put("id",uuid7()).put("accepted_brain_conclusion",field("accepted") == "yes" && field("root_cause") == field("proposal"))
        if (field("symptom").isNotBlank()) body.put("symptom",field("symptom"))
        else if (record.str("reported_fault").isBlank() && record.obj("session").id.isEmpty()) throw ServiceError(0,"Enter the symptom.")
    }
    return body
}

private fun FieldModel.prefill(report: Record) {
    val notes = report.str("notes")
    val result = report.str("service_result")
    val verification = notes.lineSequence().firstOrNull { it.startsWith("Verification: ") }
    fields = buildMap {
        put("result",result)
        if (verification != null && result.isNotEmpty()) put(result,verification.removePrefix("Verification: "))
        put("notes",notes.lineSequence().filter { it != verification }.joinToString("\n"))
        put("codes",report.strings("fault_codes").joinToString(", "))
        put("root_cause",report.str("root_cause"))
        put("action",report.str("action"))
        put("parts",report.rows("parts_used").size.toString())
        report.rows("parts_used").forEachIndexed { i,p ->
            put("part$i",p.str("part_number")); put("desc$i",p.str("description")); put("qty$i",p.optDouble("quantity").toString())
        }
        put("gas",report.rows("refrigerant").size.toString())
        report.rows("refrigerant").forEachIndexed { i,g ->
            put("type$i",g.str("refrigerant")); put("charged$i",g.optDouble("charged_lb").toString())
            put("recovered$i",g.optDouble("recovered_lb").toString())
        }
    }
}

@Composable fun FieldModel.Repair() {
    val id = route.id
    val edit = route.page == Page.EDIT
    val result = record.str("service_result")
    val session = record.obj("session")
    val active = session.str("status") in listOf("active","concluded")
    if (route.page == Page.REPORT) {
        Kicker(joined("Confirmed",format(record.str("confirmed_at"))))
        Heading(record.str("root_cause"),27)
        Copy(record.str("symptom"))
        Panel {
            Kicker("Work performed")
            Copy(record.str("action"),Ink,18,true)
            Copy(serviceResults.toMap()[result].orEmpty(),Blue,16,true)
            Copy(record.str("notes"))
            Copy(record.str("team_note"))
            Copy(record.strings("fault_codes").joinToString(", "))
            record.rows("parts_used").forEach { Copy(joined(it.str("part_number"),it.str("description"),"× ${it.optDouble("quantity")}")) }
            record.rows("refrigerant").forEach { Copy("${it.str("refrigerant")} · recovered ${it.optDouble("recovered_lb")} lb · charged ${it.optDouble("charged_lb")} lb") }
        }
        val summary = record.str("fsm_summary")
        Heading("Office notes")
        SelectionContainer { Copy(summary) }
        ClipboardAction("Copy office notes",summary)
        val verified = record.str("notes").lineSequence().firstOrNull { it.startsWith("Verification: ") }?.removePrefix("Verification: ").orEmpty()
        val customer = "Work performed: " + record.str("action") + when {
            result == "restored" && verificationAllowed(result,verified) -> "\nService was working when we checked it during this visit."
            result == "unverified" -> "\nWe were unable to verify service during this visit."
            else -> ""
        }
        Heading("Customer update")
        Copy(customer)
        ClipboardAction("Copy customer update",customer)
        val canEdit = lead || (record.str("confirmed_by") == user.id && record.str("reviewed_at").isEmpty() &&
            runCatching { Instant.parse(record.str("editable_until")).isAfter(Instant.now()) }.getOrDefault(false))
        if (canEdit) Link("Edit report",Icons.Default.Edit) { go(Page.EDIT,id,record.str("asset_id"),record.int("version")) }
        if (record.str("session_id").isNotEmpty()) Link("Visit log", Icons.Default.List) { go(Page.VISIT,record.str("session_id"),record.str("job_id")) }
        return
    }
    if (record.int("version") != route.version || route.context != record.str("asset_id") || route.context.isBlank()) {
        Alert("The record changed. Review the new version before saving.")
        Copy(joined(field("root_cause"),field("action"),field("notes")))
        return
    }
    if (edit) LaunchedEffect(id) { if (fields.isEmpty()) prefill(record) }
    else {
        Heading(record.obj("asset").equipment)
        Copy(record.str("reported_fault"))
        if (!active) Input("symptom","Symptom",record.str("reported_fault"))
        if (session.str("status") == "concluded") Action("Check accepted cause",false) { perform {
            val draft = workspace.request("/sessions/${session.id}/fix-draft")
            if (draft.str("root_cause").isEmpty()) throw ServiceError(0,"No reviewed cause has been accepted.")
            set("root_cause",draft.str("root_cause")); set("proposal",draft.str("root_cause")); set("accepted","yes")
        } }
    }
    Input("root_cause","Confirmed cause","What did you find?",2)
    Input("action","Work performed","What did you do?",3)
    Heading("Service at visit",21)
    Options(serviceResults,field("result")) { set("result",it) }
    if (field("result") == "restored") Input("restored","How did you verify service?","Test performed and result",2)
    if (field("result") == "unverified") Input("unverified","Why couldn’t you verify service?",lines = 2)
    Input("codes","Fault codes","Separate codes with commas")
    val parts = field("parts").toIntOrNull() ?: 0
    for (i in 0 until parts) if (field("removePart$i") != "yes") Panel {
        Input("part$i","Part number")
        Input("desc$i","Description")
        Input("qty$i","Quantity")
        Link("Remove part",danger = true) { set("removePart$i","yes") }
    }
    if (parts < 30) Action("Add part",false,Icons.Default.Add) { set("parts",(parts+1).toString()); set("qty$parts","1") }
    val gas = field("gas").toIntOrNull() ?: 0
    for (i in 0 until gas) if (field("removeGas$i") != "yes") Panel {
        Input("type$i","Refrigerant","R-410A")
        Input("charged$i","Charged (lb)")
        Input("recovered$i","Recovered (lb)")
        Link("Remove refrigerant",danger = true) { set("removeGas$i","yes") }
    }
    if (gas < 5) Action("Add refrigerant",false,Icons.Default.Add) {
        set("gas",(gas+1).toString()); set("charged$gas","0"); set("recovered$gas","0")
    }
    Input("notes","Private service notes",lines = 3)
    Confirm(if (edit) "Save edits" else "Confirm and close", "Check the equipment, work and service result before submitting.") {
        perform {
            val fix = reportBody(edit)
            val row = when {
                edit -> change(id,"/fix-records/$id",fix,"PATCH",route.version)
                active -> change(session.id,"/sessions/${session.id}/close",obj("fix_record" to fix))
                else -> change(id,"/jobs/$id/close",obj("fix_record" to fix,"expected_asset_id" to route.context,
                    "expected_fix_count" to record.strings("fix_record_ids").size))
            }
            val target = Route(Page.REPORT,if (edit) id else fix.id)
            save(listOf(row),if (workspace.offline) Route(Page.SYNC) else target)
        }
    }
}
