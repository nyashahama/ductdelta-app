package com.ductdelta.mobile

// Keep the draft's comma-separated codes and the unfinished input separate.
// Add and Save use the same list, including the last code still being typed.
class ReportCodes(fields: Map<String, String>) {
    private fun parse(text: String?) =
        text.orEmpty().split(',').map { it.trim().uppercase() }.filter { it.isNotEmpty() }

    val codes = parse(fields["codes"])
    val entryLabel
        get() = if (codes.isEmpty()) "Code on display" else "Next code"

    private val pending = parse(fields["pendingCode"])

    // Preserve repeats in an earlier report. Only suppress new duplicates.
    val values = codes + pending.filter(codes.toMutableSet()::add)
    val warning =
        when {
            values.size > 20 ->
                "Remove a code before adding another. You can save up to 20 fault codes."
            values.any { it.codePointCount(0, it.length) > 40 } ->
                "Use up to 40 characters per uppercase code."
            values.any { '\u0000' in it } -> "Re-enter the fault code."
            else -> null
        }
    val canAdd = pending.isNotEmpty() && warning == null

    fun add(): Map<String, String> {
        if (!canAdd) return emptyMap()
        return mapOf("codes" to values.joinToString(", "), "pendingCode" to "")
    }

    fun remove(index: Int): Map<String, String> {
        if (index !in codes.indices) return emptyMap()
        val remaining = codes.toMutableList()
        remaining.removeAt(index)
        return mapOf("codes" to remaining.joinToString(", "))
    }
}
