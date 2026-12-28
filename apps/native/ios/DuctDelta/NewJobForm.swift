import SwiftUI

extension FieldScreen {
    @ViewBuilder var newJobForm: some View {
        if field("siteMode") == "find" { jobSiteSearch } else { jobDetails }
    }
    @ViewBuilder private var jobDetails: some View {
        let saved = workspace.savedNewWork
        let saving = newWorkFields(m.fields) != saved
        heading(NewJobStrings.issue, 30)
        input("fault", JobStrings.issue, NewJobStrings.symptomHint, lines: 3)
        if m.draftWriteFailed {
            copy(NewJobStrings.draftFailed, .danger, 15, true)
            link(DraftStrings.leaveWithoutSaving, danger: true) { m.reviewDraftExit() }
        } else {
            copy(
                saving
                    ? NewJobStrings.saving : saved.isEmpty ? NewJobStrings.draftsLocal : NewJobStrings.saved,
                .muted, 15)
        }
        if workspace.offline { copy(NewJobStrings.offline, .cobalt, 15, true) }
        kicker(NewJobStrings.commonReports)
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
            kicker(NewJobStrings.site)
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
            case .retry: action(CommonStrings.retryDraft) { m.flush() }
            case .search: action(NewJobStrings.searchSites, symbol: "magnifyingglass") { m.findJobSites() }
            case .create, .offline:
                action(choice == .offline ? NewJobStrings.createOffline : NewJobStrings.create) {
                    m.createNewWork()
                }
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
                    input("site", NewJobStrings.name, next: "address")
                    input("address", NewJobStrings.address, NewJobStrings.optional)
                } else {
                    heading(field("site"), 20)
                    copy(field("address"))
                }
                copy(NewJobStrings.savedUntilLinked, .muted, 15)
                link(NewJobStrings.change, "mappin") { m.findJobSites() }
                link(NewJobStrings.clear, "minus.circle") { m.pickJobSite() }
            }
        } else {
            action(NewJobStrings.choose, primary: false, symbol: "mappin") { m.findJobSites() }
        }
    }

    @ViewBuilder private var jobSiteSearch: some View {
        input("siteQuery", NewJobStrings.find, NewJobStrings.siteHint, done: { m.findJobSites() })
        if focus != "siteQuery" { jobSiteActions }
        if m.results["items"] != nil && m.results.str("term") == field("siteQuery") {
            let sites = m.results.rows("items")
            if m.results.flag("saved") {
                copy(UnitStrings.offlineSites, .cobalt, 15, true)
                action(UnitStrings.retryList, primary: false) { m.findJobSites(retry: true) }
            }
            if sites.isEmpty {
                copy(
                    m.results.flag("saved")
                        ? NewJobStrings.noSavedMatches : NewJobStrings.noMatches)
            }
            ForEach(sites, id: \.id) { site in
                link(site.str("name"), "mappin", site.str("address")) {
                    focus = nil
                    m.pickJobSite(site)
                }
            }
            if !m.results.str("next_cursor").isEmpty {
                action(NewJobStrings.moreSites, primary: false) { m.findJobSites(more: true) }
            }
        }
        if focus == "siteQuery" { jobSiteActions }
    }

    @ViewBuilder private var jobSiteActions: some View {
        link(NewJobStrings.newSite, "plus") {
            focus = nil
            m.pickJobSite(new: true)
        }
        link(NewJobStrings.cancelSearch) {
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
        link(NewJobStrings.startOver, "trash", danger: true) {
            guard model.flush() else { return }
            request = Request(
                fields: newWorkFields(model.fields), epoch: model.workspace.epoch, key: model.workspace.newWorkID)
        }.alert(
            NewJobStrings.discard, isPresented: Binding(get: { request != nil }, set: { if !$0 { request = nil } }),
            presenting: request
        ) { snapshot in
            Button(DraftStrings.discard, role: .destructive) {
                model.perform {
                    guard model.route.page == .new, newWorkFields(model.fields) == snapshot.fields else { return }
                    let changed = try model.workspace.restartNewWork(
                        snapshot.fields, epoch: snapshot.epoch, key: snapshot.key)
                    model.clearForm()
                    if let changed {
                        model.fields = changed
                        model.error = NewJobStrings.changed
                    }
                }
            }
            Button(NewJobStrings.keep, role: .cancel) {}
        } message: { _ in
            Text(NewJobStrings.removal)
        }
    }
}
