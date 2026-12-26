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
            options([("me", "My work"), ("anyone", "All jobs")], key.scope) { set("assigned", $0) }
        }
        if !history && key.term.isEmpty {
            copy("Search by site, address, work order, issue, make, model or serial.")
        } else if !key.valid {
            warning("Use 201 characters or fewer.")
        } else if !m.lookupFailure.isEmpty {
            warning(m.lookupFailure, danger: true)
            action("Try again", primary: false) { m.retryLookup() }
        } else {
            let matches = rows.count == 1 && !more ? "1 match" : "\(rows.count)" + (more ? "+ matches" : " matches")
            let visits = rows.count == 1 && !more ? "1 visit" : String(rows.count) + (more ? "+ visits" : " visits")
            let savedTitle = history ? "Saved visits only" : "Saved jobs"
            let checking = history ? "Checking visits…" : "Checking jobs…"
            if m.checkingJobs {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small).accessibilityHidden(true)
                    copy(rows.isEmpty ? checking : savedTitle + " · Checking…", .cobalt, 15, true)
                }
            } else if rows.isEmpty {
                if history {
                    copy(saved ? "No saved visits. Reconnect to check History." : "No completed or cancelled jobs.")
                } else {
                    copy(
                        saved
                            ? "No saved matches. Reconnect to search all jobs."
                            : "No matching jobs. Try a shorter search.")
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
                        jobMatch(job, dates[job.id] ?? "")
                    }
                }
            }
            if more && !m.checkingJobs {
                action("Show more", primary: false) { m.moreJobs() }
            }
            if saved && !m.checkingJobs {
                action("Check for updates", primary: false) { m.retryLookup() }
            }
        }
    }

    private func jobMatch(_ job: Record, _ date: String, _ opened: String = "") -> some View {
        let unit = job.obj("asset")
        let history = route.page == .history
        let status = jobStatus(job, offline: workspace.offline)
        let simple = history && !date.isEmpty && date.hasPrefix(status + " ")
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                let target =
                    history ? workspace.historyTarget(job, saved: m.results.flag("saved")) : Route(.job, job.id)
                m.go(target.page, target.id, target.context)
            } label: {
                VStack(alignment: .leading, spacing: 5) {
                    if !date.isEmpty { copy(date, .onSecondary, 14, true) }
                    HStack {
                        heading(unit.site, 21)
                        Image(systemName: "chevron.right").foregroundStyle(Color.ink).accessibilityHidden(true)
                    }
                    if history {
                        let identity = visitUnit(unit)
                        if !identity.serial.isEmpty {
                            copy("S/N " + identity.serial, .ink, 16, true).accessibilityLabel(
                                "Serial number " + identity.serial)
                        }
                        copy(unit.str("site_address"), .muted, 15)
                        if identity.equipment != unit.site { copy(identity.equipment, .muted, 15) }
                        if !opened.isEmpty && date != opened { copy(opened, .muted, 15) }
                    }
                    copy(
                        [job.str("external_ref"), simple ? "" : status, assignedToLabel(job, m.user.id)]
                            .joinedNonEmpty(), .ink, 15, true)
                    if !history {
                        if !unit.str("site_address").isEmpty { copy(unit.str("site_address"), .muted, 15) }
                        if !unit.equipment.isEmpty { copy(unit.equipment, .muted, 15) }
                    }
                    copy(String(job.str("reported_fault").prefix(140)), .ink, 16)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("match-" + job.id)
            if let item = workspace.corrections(for: job.id).first {
                action("Open unsent report") { m.go(.correct, item.id, item.job) }
            }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(14).background(
            Color.mist, in: RoundedRectangle(cornerRadius: 18))
    }
}
