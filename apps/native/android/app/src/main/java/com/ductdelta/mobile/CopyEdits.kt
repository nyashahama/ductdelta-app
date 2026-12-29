package com.ductdelta.mobile

// The editor and the saved comparison read the same fields. Rendering a
// conflict must never replace the live draft or reuse its verification.
fun reportEditFields(report: Record, evidence: RepairEvidence? = null): Map<String, String> =
    buildMap {
        val check = serviceCheck(report.str("notes"), evidence)
        val result = report.str("service_result")
        val parts = report.rows("parts_used")
        val gas = report.rows("refrigerant")
        put("result", result)
        if (result in listOf("restored", "unverified")) put(result, check.verification)
        else if (check.verification.isNotEmpty()) put("_previousVerification", check.verification)
        if (check.after != null) {
            put("after", plainNumber(check.after))
            put("confirmAfter", plainNumber(check.after))
        }
        put("notes", check.notes)
        put("codes", report.strings("fault_codes").joinToString(", "))
        put("root_cause", report.str("root_cause"))
        put("action", report.str("action"))
        put("parts", parts.size.toString())
        parts.forEachIndexed { i, part ->
            put("part$i", part.str("part_number"))
            put("desc$i", part.str("description"))
            put("qty$i", plainNumber(part.optDouble("quantity")))
        }
        put("gas", gas.size.toString())
        gas.forEachIndexed { i, item ->
            put("type$i", item.str("refrigerant"))
            put("charged$i", plainNumber(item.optDouble("charged_lb")))
            put("recovered$i", plainNumber(item.optDouble("recovered_lb")))
        }
    }

fun editSummary(
    fields: Map<String, String>,
    evidence: RepairEvidence? = null,
    earlier: Boolean = false,
): String = repairSummary(fields, evidence, confirmed = null, earlier = earlier)

fun savedReportSummary(report: Record, evidence: RepairEvidence? = null): String =
    repairSummary(
        reportEditFields(report, evidence),
        evidence,
        confirmed = confirmedResult(report, evidence),
    )

// These are private comparison notes. Copy visible text before validation,
// including an unfinished code or decimal that Save would change or reject.
private fun repairSummary(
    fields: Map<String, String>,
    evidence: RepairEvidence?,
    confirmed: String?,
    earlier: Boolean = false,
): String {
    val sections =
        mutableListOf(if (confirmed == null) ReportStrings.unsaved else ReportStrings.saved)
    fun value(key: String) = fields[key].orEmpty()
    fun add(label: String, text: String) {
        if (text.isNotEmpty()) sections.add(label + "\n" + text)
    }
    if (earlier) {
        sections.clear()
        add(ReportStrings.symptom, value("symptom"))
    }
    add(ReportStrings.cause, value("root_cause"))
    add(ReportStrings.work, value("action"))
    val after = value("after")
    if (after.isNotEmpty() && evidence != null) {
        val unit = " " + evidence.spec.label
        add(ReportStrings.before, plainNumber(evidence.before) + unit)
        add(ReportStrings.after, after + unit)
    } else add(ReportStrings.after, after)
    val result = value("result")
    serviceResults
        .firstOrNull { it.first == (confirmed ?: result) }
        ?.let { add(ReportStrings.service, it.second) }
    when (result) {
        "restored" -> add(ReportStrings.verification, value("restored"))
        "unverified" -> add(CommonStrings.reason, value("unverified"))
        else ->
            if (confirmed != null) add(ReportStrings.previousCheck, value("_previousVerification"))
    }
    if (earlier) {
        if (result != "restored") add(ReportStrings.draftCheck, value("restored"))
        if (result != "unverified") add(ReportStrings.draftReason, value("unverified"))
        add(ReportStrings.previousCheck, value("_previousVerification"))
    }
    add(CommonStrings.faults, value("codes"))
    add(ReportStrings.pendingFaults, value("pendingCode"))
    val rows = SupplyRows(fields)
    rows.parts.forEachIndexed { offset, i ->
        val qty = value("qty$i")
        add(
            ReportStrings.part(offset + 1),
            joined(
                value("part$i"),
                value("desc$i"),
                if (qty.isEmpty()) "" else ReportStrings.quantity(qty),
            ),
        )
    }
    rows.gas.forEachIndexed { offset, i ->
        val charged = value("charged$i")
        val recovered = value("recovered$i")
        add(
            ReportStrings.refrigerant(offset + 1),
            joined(
                value("type$i"),
                if (charged.isEmpty()) "" else ReportStrings.charged(charged),
                if (recovered.isEmpty()) "" else ReportStrings.recovered(recovered),
            ),
        )
    }
    add(ReportStrings.privateNotes, value("notes"))
    return sections.joinToString("\n\n")
}
