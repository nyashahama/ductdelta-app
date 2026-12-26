import SwiftUI

extension FieldScreen {
    @ViewBuilder var profile: some View {
        let draftCount = workspace.drafts.count == 1 ? "1 draft" : "\(workspace.drafts.count) drafts"
        let pending = "\(workspace.queue.count) waiting · " + draftCount
        switch route.page {
        case .profile:
            heading("Profile",34)
            panel(.navy) {
                kicker(m.company.str("name"),.accentMint)
                heading(m.user.str("name"),25,.white)
                copy([m.user.str("email"),m.user.str("role").words].joinedNonEmpty(),.white)
            }
            link("Sync","arrow.triangle.2.circlepath",pending) { m.go(.sync) }
            link("Saved drafts","pencil") { m.go(.drafts) }
            link("Job history","calendar") { m.go(.history) }
            if m.lead { link("Lead inbox","envelope") { m.go(.inbox) } }
            link("Saved manuals","book") { m.go(.library) }
            link("Signed-in devices","lock") { m.go(.devices) }
            link("App details","info.circle") { m.go(.account) }
            link("Sign out","rectangle.portrait.and.arrow.right",danger:true) { m.go(.signOut) }
        case .account:
            heading("DuctDelta")
            copy("iOS · " + (Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? ""))
            copy([m.company.str("name"),m.zone.identifier,m.company.str("unit_system").words].joinedNonEmpty())
            copy(workspace.origin)
        case .signOut:
            heading("Sign out of DuctDelta?")
            copy(pending)
            if !workspace.queue.isEmpty || !workspace.drafts.isEmpty {
                warning("Signing out removes unsent work and drafts from this phone. Sync or finish them first.")
                action("Check sync") { m.go(.sync) }
            }
            Confirm("Sign out","Remove this account’s saved data and unsent changes from this phone?",danger:true,m.logout)
        case .devices:
            ForEach(data.rows("items"),id:\.id) { device in
                panel {
                    kicker(device.flag("current") ? "This device" : device.str("kind").words)
                    copy(device.str("user_agent").fallback("Device"),.ink)
                    copy("Last active " + m.format(device.str("last_seen_at")))
                    if !device.flag("current") {
                        Confirm("Revoke access","Sign this device out?",danger:true) {
                            m.perform {
                                try await workspace.request("/auth/sessions/" + device.id,method:"DELETE")
                                try await m.load()
                            }
                        }
                    }
                }
            }
        case .drafts:
            if workspace.drafts.isEmpty { copy("No unfinished drafts on this phone.") }
            ForEach(workspace.drafts.keys.sorted(),id:\.self) { key in
                if let target = Route(draft:key) {
                    let draft = workspace.drafts.obj(key)
                    let text = [Page.help,.reply].contains(target.page) ? "Unsent · " + String(target.id.suffix(8)) :
                        ["fault","symptom","root_cause","summary","note","site","reading"]
                        .map { draft.str($0) }.first { !$0.isEmpty } ?? ""
                    panel {
                        link(target.page.rawValue,"pencil",String(text.prefix(120))) { m.perform { try await m.open(target) } }
                        Confirm("Discard draft","Remove this draft from this phone?",danger:true) {
                            m.perform { try workspace.saveDraft(key,fields:nil) }
                        }
                    }
                }
            }
        case .sync: sync
        default: EmptyView()
        }
    }

    @ViewBuilder var sync: some View {
        let groups = Dictionary(grouping:workspace.queue) { $0.str("resource_id") }
        heading(workspace.waitingOnSpeech ? "Saved recordings" : workspace.queue.isEmpty ? "All changes sent" : "\(workspace.queue.count) waiting")
        copy(workspace.offline ? "Offline · Changes are saved on this phone." : "Connected to " + m.company.str("name"))
        if !workspace.lastSync.isEmpty { copy("Last sent " + m.format(workspace.lastSync),.muted,15) }
        if m.retrySeconds > 0 { warning("The server asked us to wait. Retrying in \(m.retrySeconds) s.") }
        action("Sync now",symbol:"arrow.clockwise",enabled:m.retrySeconds == 0) { m.perform {
            try workspace.retrySpeech()
            try await m.refresh()
        } }
        ForEach(groups.keys.sorted(),id:\.self) { key in
            let group = groups[key] ?? []
            panel {
                ForEach(group,id:\.id) { change in syncRow(change,key) }
                Confirm("Discard unsent changes","Remove all \(group.count) listed changes for this record? This cannot be undone.",danger:true) {
                    m.perform { try workspace.discard(key) }
                }
            }
        }
    }

    @ViewBuilder func syncRow(_ change: Record, _ resource: String) -> some View {
        let body = change.obj("body")
        let contents = body.adding(body.obj("payload")).adding(body.obj("fix_record"))
        let last = change.str("path").components(separatedBy:"/").last ?? ""
        let failed = change["error"] != nil
        kicker(failed ? "Needs attention" : "Waiting to send",failed ? .danger : .cobalt)
        let label = body.str("kind") == "audio" ? voiceTitle(contents) : body.str("kind").fallback(last == resource ? "Job change" : last).words
        copy(label,.ink,18,true)
        if change["speech_after"] != nil { copy("Saved. Waiting for a transcript. You can type instead.") }
        copy(["name","manufacturer_text","model_text","reported_fault","text","reason","choice","symptom","root_cause","action","notes"]
            .map { contents.str($0) }.joinedNonEmpty("\n")).textSelection(.enabled)
        if let value = contents.obj("quantity")["value"] as? NSNumber { copy(value.stringValue + " " + contents.obj("quantity").str("unit")) }
        if failed {
            warning(change.str("error"),danger:true)
            if ![409,412].contains(change.int("status")) {
                action("Retry this change",primary:false) { m.perform { try workspace.retry(change.id); try await m.refresh() } }
            } else if change.str("path").hasPrefix("/v1/fix-records/") {
                link("Review latest report","doc.text") { m.go(.report,resource) }
            } else if change.str("path").hasPrefix("/v1/jobs/") {
                link("Review latest job","briefcase") { m.go(.job,resource) }
            }
        }
    }

    func searchLibrary() {
        if field("q").isEmpty { m.results = [:]; return }
        m.search(query("/library/search",[("q",field("q")),("equipment_model_id",route.context),("kind",field("kind"))]))
    }

    @ViewBuilder var library: some View {
        if route.page == .document {
            kicker("Page \(data.int("number"))  /  \(data.str("kind").words)")
            heading(data.str("document_title"))
            ForEach(data.strings("warnings"),id:\.self) { warning($0) }
            if !data.str("image_url").isEmpty {
                MediaImage(workspace:workspace,id:route.id,address:data.str("image_url"))
            }
            copy(data.str("text"),.ink,17).textSelection(.enabled)
        } else {
            if route.id.isEmpty { heading("Library",34) }
            else {
                if route.context.isEmpty { warning("No model linked. Searching the company library.") }
                action("Download unit references",primary:false) { m.saveManuals(route.id) }
            }
            input("q","Search manuals","Fault code, part or keyword",done:searchLibrary)
            options([("","All"),("fault_table","Codes"),("wiring","Wiring"),("parts","Parts"),
                     ("procedure","Procedure"),("spec","Specs"),("other","Other")],field("kind")) {
                set("kind",$0)
                m.results = [:]
            }
            action("Search",symbol:"magnifyingglass",searchLibrary)
            references
        }
    }

    @ViewBuilder var references: some View {
        let local = workspace.offline || m.results.isEmpty
        let source = local ? data : m.results
        let items = source.rows("fault_codes") + source.rows("parts") + source.rows(local ? "pages" : "hits")
        let matches = items.filter { row in
            if !local { return true }
            let terms = ["document_title","text","code","meaning","part_number","description"].map { row.str($0) }
            return (field("q").isEmpty || terms.contains { $0.localizedCaseInsensitiveContains(field("q")) })
                && (field("kind").isEmpty || field("kind") == row.str("kind"))
        }
        kicker(local ? "Saved on this phone" : "Search results")
        if matches.isEmpty {
            if local && !workspace.offline && field("q").isEmpty { StudioPhoto(1,0,height:140) }
            copy(local && field("q").isEmpty ? "Download references from a unit to read them offline." : "No matching references. Try another code or keyword.")
            if !local {
                action("Find the manual contact",primary:false) {
                    m.perform {
                        let contact = try await workspace.get("/library/contact",save:false)
                        m.notice = "Ask " + contact.str("name").fallback("your administrator") + " to add the manual."
                    }
                }
            }
        }
        ForEach(matches.indices,id:\.self) { index in
            let item = matches[index]
            Button { m.go(.document,item.str("page_id").fallback(item.id)) } label: {
                panel {
                    let page = max(item.int("number"),item.int("page_number"))
                    kicker("Page \(page)   \(item.str("kind").words)")
                    heading([item.str("code"),item.str("part_number"),item.str("document_title")].joinedNonEmpty(),19)
                    copy([item.str("meaning"),item.str("description"),item.str("snippet"),String(item.str("text").prefix(160))].joinedNonEmpty())
                    ForEach(item.strings("probable_causes"),id:\.self) { copy($0) }
                }
            }.buttonStyle(.plain)
        }
    }
}
