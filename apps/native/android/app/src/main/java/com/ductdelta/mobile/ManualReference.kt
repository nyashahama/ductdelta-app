package com.ductdelta.mobile

// Keep page types consistent across the filter, index, results and reader.
internal val manualPageTypes =
    listOf(
        "" to "All page types",
        "fault_table" to "Fault codes",
        "wiring" to "Wiring",
        "parts" to "Parts",
        "procedure" to "Service procedure",
        "spec" to "Specifications",
        "other" to "Other",
    )

internal fun manualPageType(kind: String) =
    manualPageTypes.firstOrNull { kind.isNotEmpty() && it.first == kind }?.second.orEmpty()

internal class ManualReference(row: Record, inBook: Boolean, status: String) {
    val title: String
    val locator: String
    val source: String

    init {
        val number = maxOf(row.int("number"), row.int("page_number"))
        val page = if (number > 0) "Page $number" else ""
        val code = joined(row.str("code"), row.str("part_number"))
        val kind = if (row.str("kind") == "other") "" else manualPageType(row.str("kind"))
        title = code.ifEmpty { kind }.ifEmpty { page }.ifEmpty { "Manual page" }
        locator = joined(if (title == page) "" else page, if (code.isEmpty()) "" else kind, status)
        // The cover names the document once. A result could come from any book.
        source = if (inBook) "" else row.str("document_title")
    }
}
