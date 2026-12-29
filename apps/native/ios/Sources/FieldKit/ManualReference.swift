// Keep page types consistent across the filter, index, results and reader.
let manualPageTypes = [
    ("", ManualStrings.allTypes), ("fault_table", CommonStrings.faults), ("wiring", ManualStrings.wiring),
    ("parts", ManualStrings.parts),
    ("procedure", ManualStrings.serviceProcedure), ("spec", ManualStrings.specs), ("other", EndVisitStrings.other),
]

func manualPageType(_ kind: String) -> String {
    guard !kind.isEmpty else { return "" }
    return manualPageTypes.first { $0.0 == kind }?.1 ?? ""
}

struct ManualReference {
    let title, locator, source: String

    init(_ row: Record, inBook: Bool, status: String) {
        let number = max(row.int("number"), row.int("page_number"))
        let page = number > 0 ? ManualStrings.page(number) : ""
        let code = [row.str("code"), row.str("part_number")].joinedNonEmpty()
        let kind = row.str("kind") == "other" ? "" : manualPageType(row.str("kind"))
        title = code.fallback(kind).fallback(page).fallback(Page.document.title)
        locator = [title == page ? "" : page, code.isEmpty ? "" : kind, status].joinedNonEmpty()
        // The cover names the document once. A result could come from any book.
        source = inBook ? "" : row.str("document_title")
    }
}

// A part and a fault code can open the same page. Use the identity of the tapped
// result, never an old list offset. This value lives only in the Library stack.
func manualResultKey(_ row: Record) -> String {
    let page = row.str("page_id").fallback(row.id)
    guard !page.isEmpty else { return "" }
    return [page, row.id, row.str("code"), row.str("part_number")].map { "\($0.utf8.count):\($0)" }.joined()
}

func manualResultIndex(_ rows: [Record], _ selection: String) -> Int? {
    guard !selection.isEmpty else { return nil }
    return rows.firstIndex { manualResultKey($0) == selection }
}

extension FieldModel {
    // The selected row can arrive on a later layout pass, after navigation or another search.
    func revealManualResult(_ key: String, scroll: () -> Void) {
        guard route.page == .library, !key.isEmpty, field("manualResult") == key else { return }
        scroll()
        if !awaitingDayVisit { stopManualReturn() }
    }

    func stopManualReturn() {
        guard route.page == .library, !field("manualResult").isEmpty else { return }
        set("manualResult", "")
    }
}
