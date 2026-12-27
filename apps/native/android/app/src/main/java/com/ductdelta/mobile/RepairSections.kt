package com.ductdelta.mobile

enum class RepairSection(val title: String) {
    CODES("Fault codes"),
    PARTS("Parts"),
    GAS("Refrigerant");

    val anchor
        get() = "section-$title"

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
        if (errors > 0) return if (errors == 1) "Check 1 field" else "Check $errors fields"
        fun short(description: String, fallback: String): String {
            val compact = singleLine(description)
            return if (compact.codePointCount(0, compact.length) in 1..24) compact else fallback
        }
        return when (this) {
            CODES -> {
                val entry = ReportCodes(fields)
                if (entry.warning != null) return "Check fault codes"
                val code = entry.values.firstOrNull() ?: return "None added"
                if (entry.values.size == 1) short(code, "1 code")
                else entry.values.size.toString() + " codes"
            }
            PARTS -> {
                val parts = SupplyRows(fields).parts
                val index =
                    parts.firstOrNull()
                        ?: return if (suggested) "Suggestions available" else "None added"
                if (parts.size != 1) return parts.size.toString() + " parts"
                val number = fields["part$index"].orEmpty().trim()
                if (number.isEmpty()) return "Part number needed"
                short(
                    listOf(fields["qty$index"].orEmpty().trim(), number)
                        .filter { it.isNotEmpty() }
                        .joinToString(" × "),
                    "1 part",
                )
            }
            GAS -> {
                val gas = SupplyRows(fields).gas
                val index = gas.firstOrNull() ?: return "None added"
                if (gas.size != 1) return gas.size.toString() + " entries"
                val type = fields["type$index"].orEmpty().trim()
                if (type.isEmpty()) "Type needed" else short(type, "1 entry")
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
