import SwiftUI

extension FieldScreen {
    @ViewBuilder var jobMatches: some View {
        let key = m.lookup
        let rows = m.lookupMatches
        let dates = visitDates(rows, m.zone)
        let saved = m.results.flag("saved")
        let more = !m.results.str("next_cursor").isEmpty
        if m.lead {
            options([("me", "My work"), ("anyone", "All jobs")], key.scope) { set("assigned", $0) }
        }
        if key.term.isEmpty {
            copy("Search by site, address, work order, issue, make, model or serial.")
        } else if !key.valid {
            warning("Use 201 characters or fewer.")
        } else if !m.lookupFailure.isEmpty {
            warning(m.lookupFailure, danger: true)
            action("Try again", primary: false) { m.retryLookup() }
        } else {
            let count = rows.count == 1 && !more ? "1 match" : "\(rows.count)" + (more ? "+ matches" : " matches")
            if m.checkingJobs {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small).accessibilityHidden(true)
                    copy(rows.isEmpty ? "Checking jobs…" : "Saved jobs · Checking…", .cobalt, 15, true)
                }
            } else if rows.isEmpty {
                copy(
                    saved
                        ? "No saved matches. Reconnect to search all jobs."
                        : "No matching jobs. Try a shorter search.")
            } else {
                copy(saved ? "Saved jobs" : count, .cobalt, 15, true)
            }
            LazyVStack(spacing: 10) {
                ForEach(rows, id: \.id) { job in
                    jobMatch(job, dates[job.id] ?? "")
                }
            }
            if more && !m.checkingJobs {
                action("Show more", primary: false) { m.search("", append: true) }
            }
            if saved && !m.checkingJobs {
                action("Check for updates", primary: false) { m.retryLookup() }
            }
        }
    }

    private func jobMatch(_ job: Record, _ date: String) -> some View {
        let unit = job.obj("asset")
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                m.go(.job, job.id)
            } label: {
                VStack(alignment: .leading, spacing: 5) {
                    if !date.isEmpty { copy(date, .onSecondary, 14, true) }
                    HStack {
                        heading(unit.site, 21)
                        Image(systemName: "chevron.right").foregroundStyle(Color.ink).accessibilityHidden(true)
                    }
                    copy(
                        [
                            job.str("external_ref"), jobStatus(job, offline: workspace.offline),
                            assignedToLabel(job, m.user.id),
                        ].joinedNonEmpty(), .ink, 15, true)
                    if !unit.str("site_address").isEmpty { copy(unit.str("site_address"), .muted, 15) }
                    if !unit.equipment.isEmpty { copy(unit.equipment, .muted, 15) }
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
