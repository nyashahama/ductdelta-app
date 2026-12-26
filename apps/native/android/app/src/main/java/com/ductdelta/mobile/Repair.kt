package com.ductdelta.mobile

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.*
import androidx.compose.runtime.*
import java.time.Instant
import org.json.JSONArray

val serviceResults = listOf("restored" to "Repaired and checked","unverified" to "Unable to verify")

private fun FieldModel.reportBody(edit: Boolean): Record {
    val result = field("result")
    val check = singleLine(field(result))
    val lines = mutableListOf<String>()
    if (field("after").isNotEmpty()) {
        val source = evidence
        val after = source?.spec?.parse(field("after"))
        if (source == null || stopped || after == null) throw ServiceError(0,"Review the follow-up reading and original unit.")
        if (after !in source.spec.normal && field("confirmAfter") != field("after"))
            throw ServiceError(0,"Confirm the unusual follow-up reading.")
        lines.add(source.line(after,if (edit) record.str("notes") else ""))
    }
    if (!verificationAllowed(result,check,lines.isNotEmpty())) throw ServiceError(0,if (result == "unverified")
        "Explain why service could not be checked." else "Choose a service result and enter a successful check or a follow-up reading.")
    val original = record.str("service_result")
    if (edit && original.isNotEmpty() && original != result) {
        val old = record.str("notes")
        val previous = singleLine(serviceCheck(old,evidence).verification)
        val freshReading = result == "restored" && lines.isNotEmpty() && lines.first() != old.substringBefore('\n')
        if (!freshReading && (check.isEmpty() || previous.equals(check,ignoreCase = true)))
            throw ServiceError(0,"Record new evidence for the changed service result.")
    }
    if (check.isNotEmpty()) lines.add("Verification: $check")
    val notes = (lines + field("notes")).filter { it.isNotEmpty() }.joinToString("\n")
    fun size(text:String) = text.codePointCount(0,text.length)
    if (size(check) > 500 || size(notes) > 4000 || size(field("symptom")) > 4000 ||
        size(field("root_cause")) > 2000 || size(field("action")) > 4000) throw ServiceError(0,"Shorten the verification, notes or repair details.")
    val parts = JSONArray()
    val gas = JSONArray()
    val codes = field("codes").split(",").map { it.trim().uppercase() }.filter { it.isNotEmpty() }
    if (codes.size > 20 || codes.any { size(it) > 40 }) throw ServiceError(0,"Use up to 20 fault codes of 40 characters each.")
    fun number(name: String) = amount(field(name))?.takeIf { it <= (if (name.startsWith("qty")) 99_999_999.99 else 999_999.99) }
        ?: throw ServiceError(0,"Enter a valid quantity with up to two decimal places.")
    val partCount = field("parts").ifBlank { "0" }.toIntOrNull()
    val gasCount = field("gas").ifBlank { "0" }.toIntOrNull()
    if (partCount == null || gasCount == null || partCount !in 0..maxOf(30,fields.size) || gasCount !in 0..maxOf(5,fields.size))
        throw ServiceError(0,"Check the number of supplies in this report.")
    for (i in 0 until partCount) {
        if (field("removePart$i") == "yes") continue
        val quantity = number("qty$i")
        if (quantity == 0.0) throw ServiceError(0,"Part quantity must be positive.")
        if (size(field("part$i")) > 60 || size(field("desc$i")) > 200) throw ServiceError(0,"Use up to 60 characters for a part number and 200 for its description.")
        parts.put(obj("part_number" to required("part$i","a part number"),"description" to field("desc$i").ifEmpty { null },"quantity" to quantity))
    }
    for (i in 0 until gasCount) {
        if (field("removeGas$i") == "yes") continue
        val type = required("type$i","the refrigerant").uppercase()
        val charged = number("charged$i")
        val recovered = number("recovered$i")
        if (!type.matches(Regex("^R-?[0-9A-Z]+$")) || type.length > 20 || charged + recovered <= 0)
            throw ServiceError(0,"Enter the refrigerant type and a charged or recovered amount.")
        gas.put(obj("refrigerant" to type,"charged_lb" to charged,"recovered_lb" to recovered))
    }
    if (parts.length() > 30 || gas.length() > 5) throw ServiceError(0,"Use up to 30 parts and 5 refrigerant entries.")
    val body = obj("root_cause" to required("root_cause","the confirmed cause"), "action" to required("action","the completed work"),
        "notes" to notes,"service_result" to result,"parts_used" to parts,"refrigerant" to gas,"fault_codes" to JSONArray(codes))
    if (!edit) {
        body.put("id",uuid7()).put("accepted_brain_conclusion",field("accepted") == "yes" && field("root_cause") == acceptedCause(results) && field("proposal") == field("root_cause"))
        if (field("symptom").isNotBlank()) body.put("symptom",field("symptom"))
        else if (record.str("reported_fault").isBlank() && record.obj("session").str("status") !in listOf("active","concluded")) throw ServiceError(0,"Enter the symptom.")
    }
    return body
}

fun FieldModel.prefill(report: Record) {
    val check = serviceCheck(report.str("notes"),evidence)
    val result = report.str("service_result")
    fields = buildMap {
        put("result",result)
        if (result in listOf("restored","unverified")) put(result,check.verification)
        else if (check.verification.isNotEmpty()) put("_previousVerification",check.verification)
        if (check.after != null) {
            put("after",plainNumber(check.after))
            put("confirmAfter",plainNumber(check.after))
        }
        put("notes",check.notes)
        put("codes",report.strings("fault_codes").joinToString(", "))
        put("root_cause",report.str("root_cause"))
        put("action",report.str("action"))
        put("parts",report.rows("parts_used").size.toString())
        report.rows("parts_used").forEachIndexed { i,p ->
            put("part$i",p.str("part_number")); put("desc$i",p.str("description")); put("qty$i",plainNumber(p.optDouble("quantity")))
        }
        put("gas",report.rows("refrigerant").size.toString())
        report.rows("refrigerant").forEachIndexed { i,g ->
            put("type$i",g.str("refrigerant")); put("charged$i",plainNumber(g.optDouble("charged_lb")))
            put("recovered$i",plainNumber(g.optDouble("recovered_lb")))
        }
    }
}

@Composable fun FieldModel.Repair() {
    val id = route.id
    val edit = route.page == Page.EDIT
    val result = confirmedResult(record,evidence)
    val session = record.obj("session")
    val active = session.str("status") in listOf("active","concluded")
    if (route.page == Page.REPORT) {
        Kicker(joined("Confirmed",format(record.str("confirmed_at"))))
        Heading(record.str("root_cause"),27)
        Copy(record.str("symptom"))
        val check = serviceCheck(record.str("notes"),evidence)
        evidence?.let { RepairChart(it,check.after) }
        Panel {
            Kicker("Work performed")
            Copy(record.str("action"),Ink,18,true)
            Copy(serviceResults.toMap()[result].orEmpty(),Blue,16,true)
            if (check.verification.isNotEmpty()) Copy("Verification: " + check.verification, Ink)
            Copy(check.notes)
            Copy(record.str("team_note"))
            Copy(record.strings("fault_codes").joinToString(", "))
            record.rows("parts_used").forEach { Copy(joined(it.str("part_number"),it.str("description"),"× ${it.optDouble("quantity")}")) }
            record.rows("refrigerant").forEach { Copy("${it.str("refrigerant")} · recovered ${it.optDouble("recovered_lb")} lb · charged ${it.optDouble("charged_lb")} lb") }
        }
        ReportActions()
        val canEdit = lead || (record.str("confirmed_by") == user.id && record.str("reviewed_at").isEmpty() &&
            runCatching { Instant.parse(record.str("editable_until")).isAfter(Instant.now()) }.getOrDefault(false))
        if (canEdit) Link("Edit report",Icons.Default.Edit) { go(Page.EDIT,id,record.str("asset_id"),record.int("version")) }
        if (record.str("session_id").isNotEmpty()) Link("Visit log", Icons.AutoMirrored.Filled.List) { go(Page.LOG,record.str("session_id"),record.str("job_id")) }
        return
    }
    if (record.int("version") != route.version || route.context != record.str("asset_id") || route.context.isBlank()) {
        Alert("The record changed. Review the new version before saving.")
        Copy(joined(field("root_cause"),field("action"),field("notes")))
        return
    }
    if (!edit) {
        EarlierSafety()
        Heading(record.obj("asset").equipment)
        Copy(record.str("reported_fault"))
        if (!active || fields.containsKey("symptom")) Input("symptom","Symptom",record.str("reported_fault"))
        if (stopped) Alert("Safety concern reported. Do not perform the disputed check. Record only your own findings.",true)
        if (field("_original").isNotEmpty()) Alert("The evidence changed. Review your own work and choose the service result again.")
        if (results.flag("missing")) Alert("Visit evidence is unavailable. Only your own findings can be used.")
        Link("Plan a follow-up",Icons.Default.DateRange) { go(Page.PLAN,route.id,route.context,route.version) }
        val accepted = acceptedCause(results)
        if (accepted != null && !stopped) Action("Check accepted cause",false) { perform {
            val draft = workspace.request("/sessions/${session.id}/fix-draft")
            if (draft.str("root_cause").isEmpty() || draft.str("root_cause") != accepted) throw ServiceError(0,"No reviewed cause has been accepted.")
            set("root_cause",draft.str("root_cause")); set("proposal",draft.str("root_cause")); set("accepted","yes")
        } }
    }
    Input("root_cause","Confirmed cause","What did you find?",2)
    Input("action","Work performed","What did you do?",3)
    Copy("This can appear in the customer update. Put technical details in private service notes.",size = 15)
    evidence?.let { ReadingCheck(it) }
    Heading("Service at visit",21)
    if (field("_previousVerification").isNotBlank()) {
        Copy("Previous check for reference",Ink,16,true)
        Copy(field("_previousVerification"))
        Copy("Confirm the service result again before saving.")
    }
    Options(serviceResults,field("result")) { set("result",it) }
    if (field("result") == "restored") Input("restored","How did you verify service?","Test performed and result",2)
    if (field("result") == "unverified") Input("unverified","Why couldn’t you verify service?",lines = 2)
    Input("codes","Fault codes","Separate codes with commas")
    val parts = (field("parts").toIntOrNull() ?: 0).coerceIn(0,maxOf(30,fields.size))
    for (i in 0 until parts) if (field("removePart$i") != "yes") Panel {
        Input("part$i","Part number")
        Input("desc$i","Description")
        Input("qty$i","Quantity")
        Link("Remove part",danger = true) { set("removePart$i","yes") }
    }
    if (parts < 30) Action("Add part",false,Icons.Default.Add) { set("parts",(parts+1).toString()); set("qty$parts","1") }
    val gas = (field("gas").toIntOrNull() ?: 0).coerceIn(0,maxOf(5,fields.size))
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
    Copy("Visible to your team. Excluded from the customer update.",size = 15)
    if (edit && !editChanged) { Action("Done") { leaveEditor() }; return }
    Confirm(if (edit) "Save edits" else "Confirm and close", "Check the equipment, work and service result before submitting.") {
        perform {
            if (edit && !editChanged) { open(Route(Page.REPORT,id),replace = true); return@perform }
            if (record.id != route.id || record.str("asset_id") != route.context || record.int("version") != route.version)
                throw ServiceError(0,"Review the updated work order before saving.")
            if (!edit) workspace.checkJob(record,route.id,route.context)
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
