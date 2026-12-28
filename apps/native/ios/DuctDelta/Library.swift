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
            text == 0
            ? ManualStrings.noText : text == count ? ManualStrings.textSaved : ManualStrings.textCount(text, count)
        let scanStatus: String
        switch scans.count {
        case 0: scanStatus = ""
        case 1: scanStatus = saved == 1 ? ManualStrings.scanSaved : ManualStrings.scanOnline
        default: scanStatus = ManualStrings.scanCount(saved, scans.count)
        }
        let summary = [ManualStrings.pages(count), textStatus, scanStatus].joinedNonEmpty()
        return (summary, saved < scans.count)
    }
    fileprivate func pageStatus(_ id: String) -> String {
        guard let page = index.byID[id] else { return "" }
        if available.contains(id) { return ManualStrings.scanSaved }
        if page.str("text").contains(where: { !$0.isWhitespace }) { return ManualStrings.textSaved }
        return page.flag("scan") ? ManualStrings.scanOnline : ""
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
            copy(ManualStrings.askLead)
        } else if let upload = workspace.manualUpload, let url = URL(string: upload) {
            link(ManualStrings.upload, "arrow.up.right.square", ManualStrings.signIn) {
                guard workspace.manualUpload == upload, !workspace.offline else { return }
                openURL(url) { accepted in
                    if !accepted { m.error = ManualStrings.cannotUpload }
                }
            }
        } else {
            action(ManualStrings.contact, primary: false) {
                m.perform { m.notice = try await workspace.manualAdvice() }
            }
        }
    }

    @ViewBuilder var library: some View {
        if let source = m.unitLibrary, !m.manualAccess {
            if shelf.state.revision == 0 && m.busy {
                copy(ManualStrings.checking)
            } else {
                warning(ManualStrings.matchChanged)
                action(ManualStrings.refresh) { m.go(.unit, source.id) }
            }
        } else if route.page == .document {
            if !route.id.isEmpty && data.id == route.id { manualPage }
        } else {
            if route.id.isEmpty {
                heading(Page.library.title, 34)
                unsentReports
            }
            if route.context.isEmpty {
                modelPicker
            } else {
                heading(modelTitle.fallback(ManualStrings.references), 24)
            }
            if !modelID.isEmpty { downloadStatus }
            let document = field("document")
            if !document.isEmpty {
                if let book = catalog.pages(modelID, document).first {
                    kicker(ManualStrings.searchingSaved)
                    copy(book.str("document_title"), .ink, 17, true)
                } else {
                    warning(ManualStrings.removed)
                }
                action(ManualStrings.searchAll, primary: false) {
                    set("document", "")
                    set("jump", "")
                    searchLibrary()
                }
            }
            input("q", ManualStrings.searchTitle, ManualStrings.hint, done: searchLibrary)
            libraryMenu(ManualStrings.pageType, manualPageTypes, field("kind")) { set("kind", $0) }
            let term = field("q")
            if validManualQuery(term) && document.isEmpty {
                action(ManualStrings.search, symbol: "magnifyingglass", searchLibrary)
            }
            if !term.isEmpty && !validManualQuery(term) {
                warning(ManualStrings.limit)
                action(CommonStrings.clearSearch, primary: false, m.clearManualSearch)
            } else if m.deniedSearch.contains(m.libraryRequest) {
                warning(ManualStrings.reconnect)
            } else if field("q").isEmpty && field("kind").isEmpty {
                savedManuals
            } else {
                if !document.isEmpty || m.results.isEmpty {
                    LocalResults(
                        screen: self, index: catalog, model: modelID, query: field("q"), kind: field("kind"),
                        document: document)
                } else {
                    let list = m.results.rows("fault_codes") + m.results.rows("parts") + m.results.rows("hits")
                    kicker(ManualStrings.results)
                    if list.isEmpty {
                        copy(ManualStrings.noResults)
                        manualHelp
                    } else {
                        referenceRows(list)
                    }
                }
                action(CommonStrings.clearSearch, primary: false, m.clearManualSearch)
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
        let page = ManualStrings.page(data.int("number"))
        kicker([page, manualPageType(data.str("kind")), shelf.state.pageStatus(route.id)].joinedNonEmpty())
        heading(data.str("document_title"))
        ForEach(Array(data.strings("warnings").enumerated()), id: \.offset) { _, text in warning(text) }
        if data.flag("temporary") {
            copy(ManualStrings.recentText)
        }
        if data.flag("saved") { copy(ManualStrings.savedText) }
        if saved || !data.str("image_url").isEmpty {
            MediaImage(workspace: workspace, id: route.id, address: data.str("image_url"), manual: true)
        } else if data.flag("scan") {
            copy(ManualStrings.scanUnavailable)
        }
        copy(data.str("text"), .ink, 17).textSelection(.enabled)
        let previous = catalog.neighbour(route.id, -1, modelID: route.context)
        let next = catalog.neighbour(route.id, 1, modelID: route.context)
        if previous != nil || next != nil {
            let controls =
                textSize >= .xLarge
                ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
            controls {
                if let previous { action(ManualStrings.previousPage, primary: false) { m.turnPage(previous.id) } }
                if let next { action(ManualStrings.nextPage, primary: false) { m.turnPage(next.id) } }
            }
        }
    }

    @ViewBuilder private var downloadStatus: some View {
        let ids = catalog.model(modelID).strings("ids")
        let coverage = shelf.state.coverage(ids.compactMap { catalog.byID[$0] })
        let active = shelf.isDownloading(modelID)
        let stale = shelf.stale.contains(modelID)
        if stale && !active { warning(ManualStrings.stale) }
        if !ids.isEmpty { copy(coverage.summary) }
        let unit =
            route.id.isEmpty ? shelf.assigned.first(where: { $0.model == modelID }) : workspace.linkedManual(route)
        if active {
            copy(ManualStrings.updating, .cobalt, 15, true)
        } else if let unit {
            action(
                stale || coverage.needsDownload ? ManualStrings.retryDownload : ManualStrings.update, primary: false
            ) {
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
            modelTitle.fallback(ManualStrings.allModels), "wrench.and.screwdriver",
            open ? ManualStrings.hideFilters : ManualStrings.filterByEquipment
        ) {
            set("selectModel", open ? "" : "yes")
        }
        if open {
            if !modelID.isEmpty { link(ManualStrings.allModels) { selectModel("", "") } }
            input("modelQuery", ManualStrings.modelHint, ManualStrings.family, done: m.otherModels)
            action(ManualStrings.findModel, primary: false, enabled: !field("modelQuery").isEmpty, m.otherModels)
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
            action(ManualStrings.savedPages, primary: false) {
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
                        copy(ManualStrings.open, .accentMint, 16, true)
                        Image(systemName: "chevron.right").foregroundStyle(Color.accentMint).accessibilityHidden(
                            true)
                    }
                }
            }.buttonStyle(.plain).accessibilityLabel(ManualStrings.open)
                .accessibilityValue([book.str("document_title"), summary].joinedNonEmpty())
            if documents.count > 1 {
                let choices =
                    [("", ManualStrings.allSaved)]
                    + documents.map { ($0.str("document_id"), $0.str("document_title")) }
                libraryMenu(ManualStrings.manual, choices, selected) {
                    set("document", $0)
                    set("jump", "")
                    set("pageCount", "")
                }
            }
            if rows.count > 6 {
                let jump = { openSavedPage(model, document, Int(field("jump"))) }
                input("jump", ManualStrings.goToPage, ManualStrings.pageNumber, done: jump)
                if !field("jump").isEmpty { action(ManualStrings.openPage, primary: false, jump) }
            }
            referenceRows(rows, inBook: true)
        } else if selected.isEmpty {
            kicker(ManualStrings.saved)
            if !model.isEmpty {
                if !shelf.isDownloading(model) {
                    copy(ManualStrings.emptyModel)
                    manualHelp
                }
            } else if !shelf.downloads.isEmpty {
                copy(ManualStrings.downloading)
            } else if workspace.offline {
                copy(ManualStrings.noReferences)
            } else if m.companyManuals == .processing {
                copy(ManualStrings.processing)
            } else if !m.busy {
                copy(
                    m.companyManuals == .empty
                        ? ManualStrings.noManuals
                        : ManualStrings.noPages)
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
            m.error = ManualStrings.pageMissing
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
        if matches.count > count {
            action(CommonStrings.showMore, primary: false) { set("pageCount", String(count + 12)) }
        }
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
            kicker(ManualStrings.saved)
            if let matches, displayed == identity {
                if matches.isEmpty {
                    copy(
                        document.isEmpty
                            ? ManualStrings.noSavedMatches
                            : ManualStrings.noMatch)
                } else {
                    screen.referenceRows(matches)
                }
            } else {
                copy(ManualStrings.checkingSaved)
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
