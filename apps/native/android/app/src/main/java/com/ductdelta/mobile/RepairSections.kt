package com.ductdelta.mobile

enum class RepairSection(val title: String) {
    CODES(CommonStrings.faults),
    PARTS(ReportStrings.partsTitle),
    GAS(UnitStrings.refrigerant);

    val anchor
        get() = "section-" + name.lowercase()

    companion object {
        private val part = Regex("(part|qty|desc)[0-9]+")
        private val gas = Regex("(type|charged|recovered)[0-9]+")

        fun field(name: String): RepairSection? =
            when {
                name == "pendingCode" -> CODES
                name == "parts" || part.matches(name) -> PARTS
                name == "gas" || gas.matches(name) -> GAS
                else -> null
            }
    }

    fun summary(
        fields: Map<String, String>,
        issues: List<ReportWarning>,
        suggested: Boolean = false,
    ): String {
        val errors = issues.count { field(it.field) == this }
        if (errors > 0) return ReportStrings.checkFields(errors)
        fun short(description: String, fallback: String): String {
            val compact = singleLine(description)
            return if (compact.codePointCount(0, compact.length) in 1..24) compact else fallback
        }
        return when (this) {
            CODES -> {
                val entry = ReportCodes(fields)
                if (entry.warning != null) return ReportStrings.checkCodes
                val code = entry.values.firstOrNull() ?: return ReportStrings.none
                if (entry.values.size == 1) short(code, ReportStrings.oneCode)
                else ReportStrings.codes(entry.values.size)
            }
            PARTS -> {
                val parts = SupplyRows(fields).parts
                val index =
                    parts.firstOrNull()
                        ?: return if (suggested) ReportStrings.suggestions else ReportStrings.none
                if (parts.size != 1) return ReportStrings.parts(parts.size)
                val number = fields["part$index"].orEmpty().trim()
                if (number.isEmpty()) return ReportStrings.missingNumber
                short(
                    listOf(fields["qty$index"].orEmpty().trim(), number)
                        .filter { it.isNotEmpty() }
                        .joinToString(" × "),
                    ReportStrings.onePart,
                )
            }
            GAS -> {
                val gas = SupplyRows(fields).gas
                val index = gas.firstOrNull() ?: return ReportStrings.none
                if (gas.size != 1) return ReportStrings.entries(gas.size)
                val type = fields["type$index"].orEmpty().trim()
                if (type.isEmpty()) ReportStrings.missingType
                else short(type, ReportStrings.oneEntry)
            }
        }
    }
}

// UI state is local to one open form. Keep explicit choices through typing,
// and only reopen a closed section when the technician tries to save again.
class RepairSections(private val choices: Map<RepairSection, Boolean> = emptyMap()) {
    fun open(section: RepairSection, fields: Map<String, String>): Boolean =
        choices[section]
            ?: (section == RepairSection.CODES && !fields["pendingCode"].isNullOrBlank())

    fun toggle(section: RepairSection, fields: Map<String, String>) =
        RepairSections(choices + (section to !open(section, fields)))

    fun showing(section: RepairSection) = RepairSections(choices + (section to true))

    fun revealing(issues: List<ReportWarning>) =
        RepairSections(
            choices + issues.mapNotNull { RepairSection.field(it.field) }.associateWith { true }
        )
}
