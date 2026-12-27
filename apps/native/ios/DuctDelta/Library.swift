import SwiftUI

/// Notify the scroll view only once the chosen result is in the visible batch.
struct ManualRowTarget: PreferenceKey, Equatable {
    let index: Int
    let key: String
    let awaitingVisit: Bool
    static let defaultValue: ManualRowTarget? = nil
    static func reduce(value: inout ManualRowTarget?, nextValue: () -> ManualRowTarget?) {
        value = nextValue() ?? value
    }
}

// Let a technician scroll away even while the first visit request is pending.
// Programmatic scrolling must not count as a gesture.
struct ManualScrollObserver: ViewModifier {
    let model: FieldModel

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollPhaseChange { _, phase in
                if phase == .interacting { model.stopManualReturn() }
            }
        } else if model.route.page == .library {
            content.simultaneousGesture(
                DragGesture(minimumDistance: 12).onChanged { _ in model.stopManualReturn() })
        } else {
            content
        }
    }
}

extension ManualState {
    fileprivate func coverage(_ pages: [Record]) -> (summary: String, needsDownload: Bool) {
        let count = pages.count
        guard count > 0 else { return ("", true) }
        let text = pages.lazy.filter { $0.str("text").contains { !$0.isWhitespace } }.count
        let scans = pages.filter { $0.flag("scan") }
        let saved = scans.filter { available.contains($0.id) }.count
        let textStatus =
            text == 0 ? "No text saved" : text == count ? "Text saved" : "Text saved for \(text) of \(count)"
        let scanStatus: String
        switch scans.count {
        case 0: scanStatus = ""
        case 1: scanStatus = saved == 1 ? "Scan saved" : "Scan needs a connection"
        default: scanStatus = "\(saved) of \(scans.count) scans saved"
        }
        let summary = [count == 1 ? "1 page" : "\(count) pages", textStatus, scanStatus].joinedNonEmpty()
        return (summary, saved < scans.count)
    }
    fileprivate func pageStatus(_ id: String) -> String {
        guard let page = index.byID[id] else { return "" }
        if available.contains(id) { return "Scan saved" }
        if page.str("text").contains(where: { !$0.isWhitespace }) { return "Text saved" }
        return page.flag("scan") ? "Scan needs a connection" : ""
    }
}

extension FieldScreen {
    private var shelf: ManualShelf { workspace.manuals }
    private var catalog: ManualIndex { shelf.state.index }
    private var modelID: String { m.libraryModel }
    private var modelTitle: String {
        let assigned = shelf.assigned.first { $0.model == modelID }?.name
        return field("filterName").fallback(assigned ?? catalog.model(modelID).str("title"))
    }

    @ViewBuilder var manualHelp: some View {
        if workspace.offline {
            copy("Ask your lead to add the manual or check the model match.")
        } else if let upload = workspace.manualUpload, let url = URL(string: upload) {
            link("Upload a manual", "arrow.up.right.square", "Sign in separately in your browser") {
                guard workspace.manualUpload == upload, !workspace.offline else { return }
                openURL(url) { accepted in
                    if !accepted { m.error = "Couldn’t open the upload page." }
                }
            }
        } else {
            action("Find the manual contact", primary: false) {
                m.perform { m.notice = try await workspace.manualAdvice() }
            }
        }
    }

    @ViewBuilder var library: some View {
        if let source = m.unitLibrary, !m.manualAccess {
            if shelf.state.revision == 0 && m.busy {
                copy("Checking unit references…")
            } else {
                warning("The manual match has changed. Check this unit before using its references.")
                action("Refresh unit") { m.go(.unit, source.id) }
            }
        } else if route.page == .document {
            if !route.id.isEmpty && data.id == route.id { manualPage }
        } else {
            if route.id.isEmpty {
                heading("Library", 34)
                unsentReports
            }
            if route.context.isEmpty { modelPicker } else { heading(modelTitle.fallback("Unit references"), 24) }
            if !modelID.isEmpty { downloadStatus }
            let document = field("document")
            if !document.isEmpty {
                if let book = catalog.pages(modelID, document).first {
                    kicker("Searching this saved manual")
                    copy(book.str("document_title"), .ink, 17, true)
                } else {
                    warning("This manual is no longer saved.")
                }
                action("Search all manuals", primary: false) {
                    set("document", "")
                    set("jump", "")
                    searchLibrary()
                }
            }
            input("q", "Search manuals", "Fault code, part or keyword", done: searchLibrary)
            libraryMenu("Page type", manualPageTypes, field("kind")) { set("kind", $0) }
            let term = field("q")
            if validManualQuery(term) && document.isEmpty {
                action("Search", symbol: "magnifyingglass", searchLibrary)
            }
            if !term.isEmpty && !validManualQuery(term) {
                warning("Use up to 300 characters for a manual search.")
                action("Clear search", primary: false, m.clearManualSearch)
            } else if m.deniedSearch.contains(m.libraryRequest) {
                warning("Reconnect and retry to check access to these references.")
            } else if field("q").isEmpty && field("kind").isEmpty {
                savedManuals
            } else {
                if !document.isEmpty || m.results.isEmpty {
                    LocalResults(
                        screen: self, index: catalog, model: modelID, query: field("q"), kind: field("kind"),
                        document: document)
                } else {
                    let list = m.results.rows("fault_codes") + m.results.rows("parts") + m.results.rows("hits")
                    kicker("Search results")
                    if list.isEmpty {
                        copy("No matching references. Try another code or keyword.")
                        manualHelp
                    } else {
                        referenceRows(list)
                    }
                }
                action("Clear search", primary: false, m.clearManualSearch)
            }
        }
    }

    private func libraryMenu(
        _ label: String, _ choices: [(String, String)], _ selection: String,
        _ select: @escaping (String) -> Void
    ) -> some View {
        let current = choices.first { $0.0 == selection }?.1 ?? label
        return Menu {
            Picker(label, selection: Binding(get: { selection }, set: { if $0 != selection { select($0) } })) {
                ForEach(choices, id: \.0) { key, name in Text(name).tag(key) }
            }
        } label: {
            HStack(spacing: 8) {
                copy(current, .onSecondary, 16, true)
                Image(systemName: "chevron.down").foregroundStyle(Color.onSecondary).accessibilityHidden(true)
            }.padding(.horizontal, 15).padding(.vertical, 8).frame(minHeight: 48)
                .background(Color.sky, in: RoundedRectangle(cornerRadius: 16))
        }.accessibilityLabel(label).accessibilityValue(current)
    }

    private func searchLibrary() {
        if !validManualQuery(field("q")) || !field("document").isEmpty {
            m.results = [:]
        } else {
            m.search(m.libraryRequest)
        }
    }

    @ViewBuilder private var manualPage: some View {
        let saved = shelf.state.available.contains(route.id)
        let page = "Page " + String(data.int("number"))
        kicker([page, manualPageType(data.str("kind")), shelf.state.pageStatus(route.id)].joinedNonEmpty())
        heading(data.str("document_title"))
        ForEach(Array(data.strings("warnings").enumerated()), id: \.offset) { _, text in warning(text) }
        if data.flag("temporary") {
            copy("Showing recently opened text. Reconnect to check for updates and diagrams.")
        }
        if data.flag("saved") { copy("Showing the last saved copy. Reconnect to check for updates.") }
        if saved || !data.str("image_url").isEmpty {
            MediaImage(workspace: workspace, id: route.id, address: data.str("image_url"), manual: true)
        } else if data.flag("scan") {
            copy("This scan needs a connection.")
        }
        copy(data.str("text"), .ink, 17).textSelection(.enabled)
        let previous = catalog.neighbour(route.id, -1, modelID: route.context)
        let next = catalog.neighbour(route.id, 1, modelID: route.context)
        if previous != nil || next != nil {
            let controls =
                textSize >= .xLarge
                ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
            controls {
                if let previous { action("Previous page", primary: false) { m.turnPage(previous.id) } }
                if let next { action("Next page", primary: false) { m.turnPage(next.id) } }
            }
        }
    }

    @ViewBuilder private var downloadStatus: some View {
        let ids = catalog.model(modelID).strings("ids")
        let coverage = shelf.state.coverage(ids.compactMap { catalog.byID[$0] })
        let active = shelf.isDownloading(modelID)
        let stale = shelf.stale.contains(modelID)
        if stale && !active { warning("Couldn’t refresh these manuals. Saved copies may be out of date.") }
        if !ids.isEmpty { copy(coverage.summary) }
        let unit =
            route.id.isEmpty ? shelf.assigned.first(where: { $0.model == modelID }) : workspace.linkedManual(route)
        if active {
            copy("Updating unit references…", .cobalt, 15, true)
        } else if let unit {
            action(stale || coverage.needsDownload ? "Retry download" : "Update references", primary: false) {
                m.saveManuals(unit)
            }
        }
    }

    private func selectModel(_ id: String, _ name: String) {
        set("filter", id)
        set("filterName", name)
        set("document", "")
        set("jump", "")
        set("selectModel", "")
        set("modelQuery", "")
    }

    private var availableModels: [(String, String)] {
        let results = m.modelOptions.map {
            ($0.id, [$0.str("manufacturer"), $0.str("family")].joinedNonEmpty(" "))
        }
        let models = shelf.assigned.map { ($0.model, $0.name) } + catalog.models.map { ($0.id, $0.str("title")) }
        var seen = Set<String>()
        return (results + models).filter { item in
            seen.insert(item.0).inserted
                && (field("modelQuery").isEmpty || item.1.localizedCaseInsensitiveContains(field("modelQuery")))
        }
    }
    @ViewBuilder private var modelPicker: some View {
        let open = field("selectModel") == "yes"
        link(
            modelTitle.fallback("All models"), "wrench.and.screwdriver",
            open ? "Hide filters" : "Filter by equipment"
        ) {
            set("selectModel", open ? "" : "yes")
        }
        if open {
            if !modelID.isEmpty { link("All models") { selectModel("", "") } }
            input("modelQuery", "Make or model", "Manufacturer and family", done: m.otherModels)
            action("Find model", primary: false, enabled: !field("modelQuery").isEmpty, m.otherModels)
            ForEach(availableModels, id: \.0) { id, name in
                link(name) { selectModel(id, name) }
            }
        }
    }

    @ViewBuilder private var savedManuals: some View {
        let model = modelID
        let pages = catalog.pages(model)
        let documents = books(pages)
        let selected = field("document")
        if !model.isEmpty && pages.count < catalog.byID.count {
            action("View saved pages", primary: false) {
                if route.id.isEmpty { selectModel("", "") } else { m.go(.library) }
            }
        }
        if let book = documents.first(where: { selected.isEmpty || $0.str("document_id") == selected }) {
            let document = book.str("document_id")
            let rows = pages.filter { $0.str("document_id") == document }
            let summary = shelf.state.coverage(rows).summary
            Button {
                openSavedPage(model, document, book.int("number"), expected: book.id)
            } label: {
                panel(.navy) {
                    heading(book.str("document_title"), 22, .white)
                    copy(summary, .sky, 15)
                    HStack {
                        copy("Open manual", .accentMint, 16, true)
                        Image(systemName: "chevron.right").foregroundStyle(Color.accentMint).accessibilityHidden(
                            true)
                    }
                }
            }.buttonStyle(.plain).accessibilityLabel("Open manual")
                .accessibilityValue([book.str("document_title"), summary].joinedNonEmpty())
            if documents.count > 1 {
                let choices =
                    [("", "All saved manuals")]
                    + documents.map { ($0.str("document_id"), $0.str("document_title")) }
                libraryMenu("Manual", choices, selected) {
                    set("document", $0)
                    set("jump", "")
                    set("pageCount", "")
                }
            }
            if rows.count > 6 {
                let jump = { openSavedPage(model, document, Int(field("jump"))) }
                input("jump", "Go to page", "Page number", done: jump)
                if !field("jump").isEmpty { action("Open page", primary: false, jump) }
            }
            referenceRows(rows, inBook: true)
        } else if selected.isEmpty {
            kicker("Saved on this phone")
            if !model.isEmpty {
                if !shelf.isDownloading(model) {
                    copy("No pages saved for this model. Connect to update its references.")
                    manualHelp
                }
            } else if !shelf.downloads.isEmpty {
                copy("Downloading unit references…")
            } else if workspace.offline {
                copy("No pages saved on this phone. Connect to download references from a linked unit.")
            } else if m.companyManuals == .processing {
                copy("A manual is processing. Check again when it’s ready.")
            } else if !m.busy {
                copy(
                    m.companyManuals == .empty
                        ? "Your company hasn’t added manuals yet."
                        : "No pages saved on this phone. Search online or open a unit to save its manual.")
                manualHelp
            }
        }
    }

    private func books(_ pages: [Record]) -> [Record] {
        var seen = Set<String>()
        return pages.filter { seen.insert($0.str("document_id")).inserted }
    }
    private func openSavedPage(_ model: String, _ document: String, _ number: Int?, expected: String? = nil) {
        guard route.page == .library, model == modelID, !m.deniedSearch.contains(m.libraryRequest) else { return }
        if let number, let page = catalog.exact(model, document, number), expected == nil || expected == page.id {
            m.go(.document, page.id, model)
        } else {
            m.error = "That page is not saved in this manual."
        }
    }

    @ViewBuilder func referenceRows(_ matches: [Record], inBook: Bool = false) -> some View {
        let count = max(1, min(Int(field("pageCount")) ?? 12, matches.count))
        let shown = Array(matches.prefix(count))
        let selected = field("manualResult")
        let target = manualResultIndex(shown, selected).map {
            ManualRowTarget(index: $0, key: selected, awaitingVisit: m.awaitingDayVisit)
        }
        LazyVStack(alignment: .leading, spacing: 12) {
            ForEach(Array(shown.enumerated()), id: \.offset) { index, item in
                reference(item, inBook: inBook).id(index)
            }
        }.preference(key: ManualRowTarget.self, value: m.busy ? nil : target)
        if matches.count > count { action("Show more", primary: false) { set("pageCount", String(count + 12)) } }
    }
    private func reference(_ item: Record, inBook: Bool) -> some View {
        let id = item.str("page_id").fallback(item.id)
        let label = ManualReference(item, inBook: inBook, status: shelf.state.pageStatus(id))
        let detail = [
            item.str("meaning"), item.str("description"), item.str("snippet"),
            String(item.str("text").prefix(140)),
        ].joinedNonEmpty()
        let causes = item.strings("probable_causes")
        let spoken = [label.title, label.locator, item.str("document_title"), detail] + causes
        return Button {
            set("manualResult", manualResultKey(item))
            m.go(.document, id, modelID)
        } label: {
            panel {
                heading(label.title, 18)
                if !label.locator.isEmpty { kicker(label.locator) }
                if !label.source.isEmpty { copy(label.source, .ink, 16, true) }
                if !detail.isEmpty { copy(detail) }
                ForEach(Array(causes.enumerated()), id: \.offset) { _, text in copy(text) }
            }
        }.buttonStyle(.plain).accessibilityLabel(spoken.joinedNonEmpty(". ")).accessibilityIdentifier(
            "reference-" + id)
    }
}

private struct LocalResults: View {
    let screen: FieldScreen
    let index: ManualIndex
    let model: String
    let query: String
    let kind: String
    let document: String
    @State private var matches: [Record]?
    @State private var displayed = [String]()
    private var identity: [String] {
        [model, query, kind, document, String(screen.workspace.manuals.state.revision)]
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            kicker("Saved on this phone")
            if let matches, displayed == identity {
                if matches.isEmpty {
                    copy(
                        document.isEmpty
                            ? "No saved matches. Search online or try another keyword."
                            : "No matching pages in this manual.")
                } else {
                    screen.referenceRows(matches)
                }
            } else {
                copy("Checking saved pages…")
            }
        }.task(id: identity) {
            let target = identity
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(220)) }
            guard !Task.isCancelled else { return }
            let found = await Task.detached { [index, model, query, kind, document] in
                index.matches(model, query, kind, document)
            }.value
            if !Task.isCancelled {
                matches = found
                displayed = target
            }
        }
    }
}
