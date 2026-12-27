import SwiftUI

extension FieldScreen {
    @ViewBuilder var newJobForm: some View {
        if field("siteMode") == "find" { jobSiteSearch } else { jobDetails }
    }
    @ViewBuilder private var jobDetails: some View {
        let saved = workspace.savedNewWork
        let saving = newWorkFields(m.fields) != saved
        heading("What’s the issue?", 30)
        input("fault", "Reported issue", "What did the customer notice?", lines: 3)
        if m.draftWriteFailed {
            copy("Draft not saved. Keep this form open until it saves.", .danger, 15, true)
            link("Leave without saving", danger: true) { m.reviewDraftExit() }
        } else {
            copy(
                saving
                    ? "Saving draft…" : saved.isEmpty ? "Drafts stay on this phone" : "Draft saved on this phone",
                .muted, 15)
        }
        if workspace.offline { copy("Offline. Your job will send when you reconnect.", .cobalt, 15, true) }
        kicker("Common reports")
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 135), spacing: 8)], spacing: 8) {
            ForEach(commonReports, id: \.self) { label in
                let checked = (m.fields["fault"] ?? "").components(separatedBy: "\n").contains(label)
                Button {
                    m.toggleNewReport(label)
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: checked ? "checkmark" : "plus").accessibilityHidden(true)
                        copy(label, checked ? .white : .ink, 15, true)
                    }.padding(.horizontal, 10).padding(.vertical, 8).frame(maxWidth: .infinity, minHeight: 48)
                        .foregroundStyle(checked ? Color.white : .cobalt)
                        .background(checked ? Color.cobalt : .mist, in: RoundedRectangle(cornerRadius: 20))
                }.buttonStyle(.plain).accessibilityAddTraits(checked ? .isSelected : [])
            }
        }
        VStack(alignment: .leading, spacing: 8) {
            kicker("Site · optional")
            jobSiteChoice
        }.id("section-selected-site")
        if !saved.isEmpty { RestartNewJob(model: m) }
    }

    @ViewBuilder var newJobFooter: some View {
        let choice = newWorkAction(
            offline: workspace.offline, choosing: field("siteMode") == "find", saveFailed: m.draftWriteFailed)
        Divider()
        HStack(spacing: 8) {
            switch choice {
            case .retry: action("Retry saving draft") { m.flush() }
            case .search: action("Search sites", symbol: "magnifyingglass") { m.findJobSites() }
            case .create, .offline:
                action(choice == .offline ? "Create job offline" : "Create job") { m.createNewWork() }
            }
            formKeyboardButton
        }.padding(.horizontal, 12).padding(.vertical, 6)
    }

    @ViewBuilder private var jobSiteChoice: some View {
        if !field("siteId").isEmpty || !field("site").isEmpty || !field("address").isEmpty
            || field("siteMode") == "new"
        {
            panel {
                if field("siteId").isEmpty {
                    input("site", "New site name", next: "address")
                    input("address", "Address", "Optional")
                } else {
                    heading(field("site"), 20)
                    copy(field("address"))
                }
                copy("Saved on this phone with the job until you link equipment.", .muted, 15)
                link("Change site", "mappin") { m.findJobSites() }
                link("Clear site", "minus.circle") { m.pickJobSite() }
            }
        } else {
            action("Choose a site", primary: false, symbol: "mappin") { m.findJobSites() }
        }
    }

    @ViewBuilder private var jobSiteSearch: some View {
        input("siteQuery", "Find a site", "Site name or address", done: { m.findJobSites() })
        if focus != "siteQuery" { jobSiteActions }
        if m.results["items"] != nil && m.results.str("term") == field("siteQuery") {
            let sites = m.results.rows("items")
            if m.results.flag("saved") {
                copy("Showing only sites saved on this phone.", .cobalt, 15, true)
                action("Retry full list", primary: false) { m.findJobSites(retry: true) }
            }
            if sites.isEmpty {
                copy(
                    m.results.flag("saved")
                        ? "No saved matches. Reconnect to search all sites." : "No matching sites.")
            }
            ForEach(sites, id: \.id) { site in
                link(site.str("name"), "mappin", site.str("address")) {
                    focus = nil
                    m.pickJobSite(site)
                }
            }
            if !m.results.str("next_cursor").isEmpty {
                action("More sites", primary: false) { m.findJobSites(more: true) }
            }
        }
        if focus == "siteQuery" { jobSiteActions }
    }

    @ViewBuilder private var jobSiteActions: some View {
        link("New site", "plus") {
            focus = nil
            m.pickJobSite(new: true)
        }
        link("Cancel search") {
            focus = nil
            m.cancelJobSiteSearch()
        }
    }
}

private struct RestartNewJob: View {
    let model: FieldModel
    @State private var request: Request?
    private struct Request {
        let fields: [String: String]
        let epoch: Int
        let key: String
    }
    var body: some View {
        link("Start over", "trash", danger: true) {
            guard model.flush() else { return }
            request = Request(
                fields: newWorkFields(model.fields), epoch: model.workspace.epoch, key: model.workspace.newWorkID)
        }.alert(
            "Discard this draft?", isPresented: Binding(get: { request != nil }, set: { if !$0 { request = nil } }),
            presenting: request
        ) { snapshot in
            Button("Discard draft", role: .destructive) {
                model.perform {
                    guard model.route.page == .new, newWorkFields(model.fields) == snapshot.fields else { return }
                    let changed = try model.workspace.restartNewWork(
                        snapshot.fields, epoch: snapshot.epoch, key: snapshot.key)
                    model.clearForm()
                    if let changed {
                        model.fields = changed
                        model.error = "The draft changed. Review the latest details before starting over."
                    }
                }
            }
            Button("Keep draft", role: .cancel) {}
        } message: { _ in
            Text("This removes the site choice and reported issue from this phone.")
        }
    }
}
