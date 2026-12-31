package com.ductdelta.mobile

// One snapshot drives the inline corrections and the exact evidence text
// sent to the service. Report errors in form order, even on a long report.
class RepairValidation(
    fields: Map<String, String>,
    record: Record,
    evidence: RepairEvidence?,
    edit: Boolean,
) {
    val warnings: List<ReportWarning>
    val notes: String
    val rows = SupplyRows(fields)
    private val submitted = ReportCodes(fields)
    val codes = submitted.values

    init {
        fun field(key: String) = fields[key].orEmpty().trim()
        val issues = mutableListOf<ReportWarning>()
        fun warn(key: String, message: String) {
            issues.add(ReportWarning(key, message))
        }
        fun text(key: String, limit: Int, missing: String = "") {
            val value = field(key)
            when {
                value.isEmpty() && missing.isNotEmpty() -> warn(key, missing)
                '\u0000' in value -> warn(key, CommonStrings.unsupported)
                value.codePointCount(0, value.length) > limit ->
                    warn(key, ReportStrings.limit(limit))
            }
        }
        if (!edit) {
            val required =
                record.str("reported_fault").isBlank() &&
                    record.obj("session").str("status") !in listOf("active", "concluded")
            text("symptom", 4000, if (required) ReportStrings.symptomRequired else "")
        }
        text("root_cause", 2000, ReportStrings.enterCause)
        text("action", 4000, ReportStrings.enterWork)

        val old = if (edit) record.str("notes") else ""
        var reading = ""
        val value = field("after")
        if (value.isNotEmpty()) {
            val after = evidence?.spec?.parse(value)
            when {
                evidence == null -> warn("after", ReportStrings.checkUnit)
                after == null -> warn("after", evidence.spec.invalidEntry(value).explanation)
                after !in evidence.spec.normal && field("confirmAfter") != value ->
                    warn("after", ReportStrings.confirmUnusual)
                else -> reading = evidence.line(after, old)
            }
        }
        val result = field("result")
        val selected = result in listOf("restored", "unverified")
        val check = if (selected) singleLine(field(result)) else ""
        val original = record.str("service_result")
        when {
            !selected -> warn("result", ReportStrings.chooseResult)
            '\u0000' in check -> warn(result, CommonStrings.unsupported)
            check.codePointCount(0, check.length) > 500 -> warn(result, ReportStrings.checkLimit)
            !verificationAllowed(result, check, reading.isNotEmpty()) ->
                warn(
                    result,
                    if (result == "unverified") ReportStrings.explainMissing
                    else ReportStrings.enterCheck,
                )
            edit && original.isNotEmpty() && original != result -> {
                val prior = singleLine(serviceCheck(old, evidence).verification)
                val fresh =
                    result == "restored" &&
                        reading.isNotEmpty() &&
                        reading != old.substringBefore('\n')
                if (!fresh && (check.isEmpty() || prior.equals(check, ignoreCase = true))) {
                    warn(result, ReportStrings.newEvidence)
                }
            }
        }
        submitted.warning?.let { warn("pendingCode", it) }
        issues.addAll(rows.warnings())
        notes =
            listOf(reading, if (check.isEmpty()) "" else "Verification: $check", field("notes"))
                .filter { it.isNotEmpty() }
                .joinToString("\n")
        if ('\u0000' in field("notes")) warn("notes", CommonStrings.unsupported)
        else if (notes.codePointCount(0, notes.length) > 4000)
            warn("notes", ReportStrings.notesLimit)
        warnings = issues
    }

    fun updating(previous: List<ReportWarning>): List<ReportWarning> {
        val submitted = previous.map { it.field }.toSet()
        return warnings.filter { it.field in submitted }
    }
}

fun FieldModel.validatedReport(edit: Boolean): RepairValidation {
    val check = RepairValidation(fields, record, if (stopped) null else evidence, edit)
    repairSections = repairSections.revealing(check.warnings)
    reportWarnings = check.warnings
    check.warnings.firstOrNull()?.let { focusRequest = it.field }
    return check
}
