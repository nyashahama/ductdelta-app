import SwiftUI

extension FieldScreen {
    @ViewBuilder var jobMatches: some View {
        let key = m.lookup
        let rows = m.lookupMatches
        let dates = visitDates(rows, m.zone)
        let saved = m.results.flag("saved")
        let history = key.history
        let more = !m.results.str("next_cursor").isEmpty
        if m.lead {
            options([("me", SearchStrings.mine), ("anyone", SearchStrings.allJobs)], key.scope) {
                set("assigned", $0)
            }
        }
        if !history && key.term.isEmpty {
            copy(SearchStrings.hint)
        } else if !key.valid {
            warning(SearchStrings.limit)
        } else if !m.lookupFailure.isEmpty {
            warning(m.lookupFailure, danger: true)
            action(CommonStrings.tryAgain, primary: false) { m.retryLookup() }
        } else {
            let matches = SearchStrings.matches(rows.count, more: more)
            let visits = SearchStrings.visits(rows.count, more: more)
            let savedTitle = history ? SearchStrings.savedVisits : SearchStrings.savedJobs
            let checking = history ? SearchStrings.checkingVisits : SearchStrings.checkingJobs
            if m.checkingJobs {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small).accessibilityHidden(true)
                    copy(rows.isEmpty ? checking : SearchStrings.checking(savedTitle), .cobalt, 15, true)
                }
            } else if rows.isEmpty {
                if history {
                    copy(saved ? SearchStrings.noSavedVisits : SearchStrings.noHistory)
                } else {
                    copy(
                        saved
                            ? SearchStrings.offlineEmpty
                            : SearchStrings.noResults)
                }
            } else {
                copy(saved ? savedTitle : history ? visits : matches, .cobalt, 15, true)
            }
            LazyVStack(spacing: 10) {
                if history {
                    let days = Dictionary(grouping: rows) {
                        m.format($0.str("closed_at").fallback($0.str("opened_at")), "yyyy-MM-dd")
                    }
                    ForEach(days.keys.sorted(by: >), id: \.self) { day in
                        let jobs = days[day] ?? []
                        let opened = workLabels(jobs, m.zone)
                        ForEach(jobs, id: \.id) { job in
                            jobMatch(job, dates[job.id] ?? "", opened[job.id]?.detail ?? "")
                        }
                    }
                } else {
                    ForEach(rows, id: \.id) { job in
                        jobMatch(job, dates[job.id] ?? "", term: key.term)
                    }
                }
            }
            if more && !m.checkingJobs {
                action(CommonStrings.showMore, primary: false) { m.moreJobs() }
            }
            if saved && !m.checkingJobs {
                action(SearchStrings.checkUpdates, primary: false) { m.retryLookup() }
            }
        }
    }

    private func jobMatch(_ job: Record, _ date: String, _ opened: String = "", term: String = "") -> some View {
        let unit = job.obj("asset")
        let identity = visitUnit(unit)
        let history = route.page == .history
        let status = jobStatus(job, offline: workspace.offline)
        let simple = history && !date.isEmpty && date.hasPrefix(status + " ")
        let order = [job.str("external_ref"), simple ? "" : status, assignedToLabel(job, m.user.id)]
            .joinedNonEmpty()
        let correction = workspace.corrections(for: job.id).first
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                dismissKeyboard()
                let target =
                    history ? workspace.historyTarget(job, saved: m.results.flag("saved")) : Route(.job, job.id)
                m.go(target.page, target.id, target.context)
            } label: {
                VStack(alignment: .leading, spacing: 5) {
                    if !date.isEmpty { copy(date, .onSecondary, 14, true) }
                    HStack {
                        heading(identity.title, 21)
                        Image(systemName: "chevron.right").foregroundStyle(Color.ink).accessibilityHidden(true)
                    }
                    if !identity.serial.isEmpty {
                        copy(UnitStrings.shortSerial(identity.serial), .ink, 16, true).accessibilityLabel(
                            UnitStrings.serialLabel(identity.serial))
                    }
                    if !history { copy(order, .ink, 15, true) }
                    if !unit.str("site_address").isEmpty { copy(unit.str("site_address"), .muted, 15) }
                    if !identity.equipment.isEmpty && identity.equipment != identity.title {
                        copy(identity.equipment, .muted, 15)
                    }
                    if history {
                        if !opened.isEmpty && date != opened { copy(opened, .muted, 15) }
                        copy(order, .ink, 15, true)
                    }
                    copy(searchPreview(job.str("reported_fault"), matching: term), .ink, 16)
                }.padding([.top, .horizontal], 14).padding(.bottom, correction == nil ? 14 : 0)
                    .contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("match-" + job.id)
            if let item = correction {
                action(ReportStrings.openUnsent) { m.go(.correct, item.id, item.job) }
                    .padding([.horizontal, .bottom], 14)
            }
        }.frame(maxWidth: .infinity, alignment: .leading).background(
            Color.mist, in: RoundedRectangle(cornerRadius: 18))
    }
}
