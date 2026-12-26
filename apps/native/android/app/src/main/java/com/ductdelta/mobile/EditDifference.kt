package com.ductdelta.mobile

// Use UnitSpec's input syntax. The saved reading is already in bounds for
// its unit, so a numerically equal reading is in bounds too.
private val editDecimal = Regex("""-?([0-9]+\.?[0-9]*|\.[0-9]+)""")

private fun editReading(text: String): Double? {
    val input = text.replace(',', '.')
    if (input.count { it.isDigit() } > 15 || !editDecimal.matches(input)) return null
    return input.toDoubleOrNull()
}

// Compare the values reportBody sends, leaving draft and retry metadata out.
fun changedReportEdits(original: Map<String, String>, fields: Map<String, String>): Boolean {
    if (original == fields) return false
    fun saved(key: String) = original[key].orEmpty().trim()
    fun edited(key: String) = fields[key].orEmpty().trim()
    val result = saved("result")
    if (
        listOf("root_cause", "action", "notes", "result").any { saved(it) != edited(it) } ||
            singleLine(saved(result)) != singleLine(edited(result)) ||
            ReportCodes(original).values != ReportCodes(fields).values
    )
        return true
    if (saved("after") != edited("after")) {
        val reading = editReading(saved("after")) ?: return true
        val current = editReading(edited("after")) ?: return true
        if (reading != current) return true
    }

    val before = SupplyRows(original)
    val after = SupplyRows(fields)
    if (before.parts.size != after.parts.size || before.gas.size != after.gas.size) return true
    // A malformed counter can hide a row. Incomplete quantities must also
    // stay available for correction even when their numeric fallback matches.
    if (after.warnings().isNotEmpty() || before.warnings().isNotEmpty()) {
        return original.filterKeys { !it.startsWith('_') } !=
            fields.filterKeys { !it.startsWith('_') }
    }
    for ((i, j) in before.parts.zip(after.parts)) {
        if (
            saved("part$i") != edited("part$j") ||
                saved("desc$i") != edited("desc$j") ||
                amount(saved("qty$i")) != amount(edited("qty$j"))
        )
            return true
    }
    for ((i, j) in before.gas.zip(after.gas)) {
        if (
            saved("type$i").uppercase() != edited("type$j").uppercase() ||
                amount(saved("charged$i")) != amount(edited("charged$j")) ||
                amount(saved("recovered$i")) != amount(edited("recovered$j"))
        )
            return true
    }
    return false
}
