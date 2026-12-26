import SwiftUI

extension FieldScreen {
    private var shelf:ManualShelf { workspace.manuals }
    private var catalog:ManualIndex { shelf.state.index }
    private var modelID:String { m.libraryModel }
    private var modelTitle:String {
        let assigned = shelf.assigned.first { $0.model == modelID }?.name
        return field("filterName").fallback(assigned ?? catalog.model(modelID).str("title"))
    }

    @ViewBuilder var library:some View {
        if route.page == .document { manualPage }
        else {
            if route.id.isEmpty { heading("Library",34); unsentReports }
            else if modelID.isEmpty { warning("No model linked. Searching the company library.") }
            if route.context.isEmpty { modelPicker }
            else { heading(modelTitle.fallback("Unit references"),24) }
            if !modelID.isEmpty { downloadStatus }
            input("q","Search manuals","Fault code, part or keyword",done:searchLibrary)
            options([("","All"),("fault_table","Codes"),("wiring","Wiring"),("parts","Parts"),
                     ("procedure","Procedure"),("spec","Specs"),("other","Other")],field("kind")) {
                set("kind",$0)
            }
            if !field("q").isEmpty { action("Search",symbol:"magnifyingglass",searchLibrary) }
            if m.deniedSearch.contains(m.libraryRequest) {
                warning("Reconnect and retry to check access to these references.")
            } else if field("q").isEmpty && field("kind").isEmpty { savedManuals }
            else {
                if m.results.isEmpty {
                    LocalResults(screen:self,index:catalog,model:modelID,query:field("q"),kind:field("kind"))
                } else {
                    let list = m.results.rows("fault_codes") + m.results.rows("parts") + m.results.rows("hits")
                    kicker("Search results")
                    if list.isEmpty {
                        copy("No matching references. Try another code or keyword.")
                        action("Find the manual contact",primary:false) {
                            m.perform {
                                let contact = try await workspace.get("/library/contact",save:false)
                                m.notice = "Ask " + contact.str("name").fallback("your administrator") + " to add the manual."
                            }
                        }
                    } else { referenceRows(list) }
                }
                action("Clear search",primary:false) { set("q",""); set("kind","") }
            }
        }
    }

    private func searchLibrary() {
        if field("q").isEmpty { m.results = [:] }
        else { m.search(m.libraryRequest) }
    }

    @ViewBuilder private var manualPage:some View {
        let saved = shelf.state.available.contains(route.id)
        let page = "Page " + String(data.int("number"))
        kicker([page,data.str("kind").words,saved ? "Available offline" : ""].joinedNonEmpty())
        heading(data.str("document_title"))
        ForEach(Array(data.strings("warnings").enumerated()),id:\.offset) { _,text in warning(text) }
        if data.flag("saved") { copy("Showing the last saved copy. Reconnect to check for updates.") }
        if saved || !data.str("image_url").isEmpty {
            MediaImage(workspace:workspace,id:route.id,address:data.str("image_url"),manual:true)
        } else if data.flag("scan") { copy("This scan needs a connection.") }
        copy(data.str("text"),.ink,17).textSelection(.enabled)
        let previous = catalog.neighbour(route.id,-1,modelID:route.context)
        let next = catalog.neighbour(route.id,1,modelID:route.context)
        if previous != nil || next != nil {
            HStack(spacing:8) {
                if let previous { action("Previous page",primary:false) { m.turnPage(previous.id) } }
                if let next { action("Next page",primary:false) { m.turnPage(next.id) } }
            }
        }
    }

    @ViewBuilder private var downloadStatus:some View {
        let ids = catalog.model(modelID).strings("ids")
        let scans = ids.filter { shelf.state.available.contains($0) }.count
        let active = shelf.downloads[modelID] != nil
        let stale = shelf.stale.contains(modelID)
        if stale && !active { warning("Couldn’t refresh these manuals. Saved copies may be out of date.") }
        if !ids.isEmpty {
            copy(scans == ids.count ? "\(ids.count) pages available offline" : "\(scans) of \(ids.count) scans on this phone. Other diagrams need a connection.")
        }
        let unit = route.id.isEmpty ? shelf.assigned.first(where:{ $0.model == modelID }) :
            ManualUnit(id:route.id,model:modelID,name:modelTitle)
        if active { copy("Updating unit references…",.cobalt,15,true) }
        else if let unit {
            action(ids.isEmpty || stale || scans < ids.count ? "Retry download" : "Update references",primary:false) { m.saveManuals(unit) }
        }
    }

    private func selectModel(_ id:String,_ name:String) {
        set("filter",id)
        set("filterName",name)
        set("document","")
        set("selectModel","")
        set("modelQuery","")
    }

    private var availableModels:[(String,String)] {
        let results = m.modelOptions.map { ($0.id,[$0.str("manufacturer"),$0.str("family")].joinedNonEmpty(" ")) }
        let models = shelf.assigned.map { ($0.model,$0.name) } + catalog.models.map { ($0.id,$0.str("title")) }
        var seen = Set<String>()
        return (results+models).filter { item in
            seen.insert(item.0).inserted && (field("modelQuery").isEmpty || item.1.localizedCaseInsensitiveContains(field("modelQuery")))
        }
    }
    @ViewBuilder private var modelPicker:some View {
        let open = field("selectModel") == "yes"
        link(modelTitle.fallback("All models"),"wrench.and.screwdriver",open ? "Hide filters" : "Filter by equipment") {
            set("selectModel",open ? "" : "yes")
        }
        if open {
            if !modelID.isEmpty { link("All models") { selectModel("","") } }
            input("modelQuery","Make or model","Manufacturer and family",done:m.otherModels)
            action("Find model",primary:false,enabled:!field("modelQuery").isEmpty,m.otherModels)
            let choices = availableModels
            ForEach(choices.indices,id:\.self) { index in
                link(choices[index].1) { selectModel(choices[index].0,choices[index].1) }
            }
        }
    }

    @ViewBuilder private var savedManuals:some View {
        let pages = catalog.pages(modelID)
        let documents = books(pages)
        kicker("Saved on this phone")
        if let book = documents.first(where:{ $0.str("document_id") == field("document") }) ?? documents.first {
            let document = book.str("document_id")
            let rows = pages.filter { $0.str("document_id") == document }
            if documents.count > 1 {
                options(documents.map { ($0.str("document_id"),$0.str("document_title")) },document) {
                    set("document",$0)
                    set("jump","")
                    set("pageCount","")
                }
            }
            panel(.navy) {
                heading(book.str("document_title"),22,.white)
                let scans = rows.filter { shelf.state.available.contains($0.id) }.count
                copy("\(rows.count) pages · \(scans) scans saved",.sky,15)
            }
            if rows.count > 6 {
                input("jump","Go to page","Page number",done:{ jump(document) })
                if !field("jump").isEmpty { action("Open page",primary:false) { jump(document) } }
            }
            referenceRows(rows)
        } else {
            copy(shelf.downloads.isEmpty ? "No saved manual yet. Open a unit with a linked model to download its references." : "Downloading unit references…")
        }
    }

    private func books(_ pages:[Record]) -> [Record] {
        var seen = Set<String>()
        return pages.filter { seen.insert($0.str("document_id")).inserted }
    }
    private func jump(_ document:String) {
        if let number = Int(field("jump")), let page = catalog.exact(modelID,document,number) {
            m.go(.document,page.id,modelID)
        } else { m.error = "That page is not saved in this manual." }
    }

    @ViewBuilder func referenceRows(_ matches:[Record]) -> some View {
        let count = max(1,min(Int(field("pageCount")) ?? 12,matches.count))
        LazyVStack(alignment:.leading,spacing:12) {
            ForEach(matches.indices.prefix(count),id:\.self) { index in
                reference(matches[index])
            }
        }
        if matches.count > count { action("Show more",primary:false) { set("pageCount",String(count+12)) } }
    }
    private func reference(_ item:Record) -> some View {
        let id = item.str("page_id").fallback(item.id)
        let page = max(item.int("number"),item.int("page_number"))
        let saved = shelf.state.available.contains(id)
        return Button { m.go(.document,id,modelID) } label: {
            panel {
                kicker(["Page \(page)",item.str("kind").words,saved ? "Offline" : ""].joinedNonEmpty())
                heading([item.str("code"),item.str("part_number"),item.str("document_title")].joinedNonEmpty(),18)
                copy([item.str("meaning"),item.str("description"),item.str("snippet"),String(item.str("text").prefix(140))].joinedNonEmpty())
                ForEach(item.strings("probable_causes"),id:\.self) { copy($0) }
            }
        }.buttonStyle(.plain).accessibilityIdentifier("reference-"+id)
    }
}

private struct LocalResults:View {
    let screen:FieldScreen
    let index:ManualIndex
    let model:String
    let query:String
    let kind:String
    @State private var matches:[Record]?
    @State private var displayed = [String]()
    private var identity:[String] { [model,query,kind,String(screen.workspace.manuals.state.revision)] }
    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            kicker("Saved on this phone")
            if let matches,displayed == identity {
                if matches.isEmpty { copy("No saved matches. Search online or try another keyword.") }
                else { screen.referenceRows(matches) }
            } else { copy("Checking saved pages…") }
        }.task(id:identity) {
            let target = identity
            if !query.isEmpty { try? await Task.sleep(for:.milliseconds(220)) }
            guard !Task.isCancelled else { return }
            let found = await Task.detached { [index,model,query,kind] in index.matches(model,query,kind) }.value
            if !Task.isCancelled { matches = found; displayed = target }
        }
    }
}
