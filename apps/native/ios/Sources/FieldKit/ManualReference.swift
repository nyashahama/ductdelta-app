// Keep page types consistent across the filter, index, results and reader.
let manualPageTypes = [
    ("", "All page types"), ("fault_table", "Fault codes"), ("wiring", "Wiring"), ("parts", "Parts"),
    ("procedure", "Service procedure"), ("spec", "Specifications"), ("other", "Other"),
]

func manualPageType(_ kind: String) -> String {
    guard !kind.isEmpty else { return "" }
    return manualPageTypes.first { $0.0 == kind }?.1 ?? ""
}

struct ManualReference {
    let title, locator, source: String

    init(_ row: Record, inBook: Bool, status: String) {
        let number = max(row.int("number"), row.int("page_number"))
        let page = number > 0 ? "Page \(number)" : ""
        let code = [row.str("code"), row.str("part_number")].joinedNonEmpty()
        let kind = row.str("kind") == "other" ? "" : manualPageType(row.str("kind"))
        title = code.fallback(kind).fallback(page).fallback("Manual page")
        locator = [title == page ? "" : page, code.isEmpty ? "" : kind, status].joinedNonEmpty()
        // The cover names the document once. A result could come from any book.
        source = inBook ? "" : row.str("document_title")
    }
}
