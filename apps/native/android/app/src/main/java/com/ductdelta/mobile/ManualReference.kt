package com.ductdelta.mobile

// Keep page types consistent across the filter, index, results and reader.
internal val manualPageTypes =
    listOf(
        "" to ManualStrings.allTypes,
        "fault_table" to CommonStrings.faults,
        "wiring" to ManualStrings.wiring,
        "parts" to ManualStrings.parts,
        "procedure" to ManualStrings.serviceProcedure,
        "spec" to ManualStrings.specs,
        "other" to EndVisitStrings.other,
    )

internal fun manualPageType(kind: String) =
    manualPageTypes.firstOrNull { kind.isNotEmpty() && it.first == kind }?.second.orEmpty()

internal class ManualReference(row: Record, inBook: Boolean, status: String) {
    val title: String
    val locator: String
    val source: String

    init {
        val number = maxOf(row.int("number"), row.int("page_number"))
        val page = if (number > 0) ManualStrings.page(number) else ""
        val code = joined(row.str("code"), row.str("part_number"))
        val kind = if (row.str("kind") == "other") "" else manualPageType(row.str("kind"))
        title = code.ifEmpty { kind }.ifEmpty { page }.ifEmpty { Page.DOCUMENT.title }
        locator = joined(if (title == page) "" else page, if (code.isEmpty()) "" else kind, status)
        // The cover names the document once. A result could come from any book.
        source = if (inBook) "" else row.str("document_title")
    }
}

// A part and a fault code can open the same page. Use the identity of the tapped
// result, never an old list offset. This value lives only in the Library stack.
internal fun manualResultKey(row: Record): String {
    val page = row.str("page_id").ifEmpty { row.id }
    if (page.isEmpty()) return ""
    return listOf(page, row.id, row.str("code"), row.str("part_number")).joinToString("") {
        "${it.toByteArray().size}:$it"
    }
}

internal fun manualResultIndex(rows: List<Record>, selection: String): Int? {
    if (selection.isEmpty()) return null
    return rows.indexOfFirst { manualResultKey(it) == selection }.takeIf { it >= 0 }
}

// Coordinates are pixels in the measured list, excluding the status and bottom bars.
internal data class ManualRowPosition(val top: Int, val height: Int) {
    fun scrollOffset(viewport: Int, limit: Int): Int? {
        if (viewport <= 0 || height <= 0 || limit == Int.MAX_VALUE) return null
        // A long explanation can scroll. Start with the heading and saved page.
        val margin = (viewport - height).coerceAtLeast(0) / 2
        return (top - margin).coerceIn(0, limit)
    }
}
