import SwiftUI

/// One observer follows the selected work order, even as the user switches tabs.
struct DayDock: View {
    let model: FieldModel
    let hidden: Bool
    @Environment(\.scenePhase) private var phase

    var body: some View {
        let key = String(model.dayGeneration) + (phase == .active ? "/open" : "/paused")
        VStack(spacing: 0) {
            if !hidden, let resume = model.dayAction {
                let next = resume.action
                let draft = model.dayDetails(next, resume.visit)
                if model.route.page == .day {
                    action(next.title, symbol: "arrow.right", danger: resume.stopped) {
                        model.perform { try await model.open(next.route) }
                    }
                    .accessibilityValue([resume.title, resume.preview, draft].joinedNonEmpty())
                    .padding(.vertical, 6)
                } else {
                    Button {
                        model.perform { try await model.open(next.route) }
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(resume.title).font(.custom("Geist-SemiBold", size: 16)).lineLimit(2)
                                Text(next.title).font(.custom("Geist-Medium", size: 15))
                            }.frame(maxWidth: .infinity, alignment: .leading)
                            Image(systemName: "arrow.right").accessibilityHidden(true)
                        }.padding(.horizontal, 14).padding(.vertical, 10).frame(minHeight: 56)
                            .foregroundStyle(resume.stopped ? Color.danger : .onSecondary)
                            .background(
                                resume.stopped ? Color.dangerSurface : .sky, in: RoundedRectangle(cornerRadius: 16))
                    }.buttonStyle(.plain).accessibilityValue([resume.preview, draft].joinedNonEmpty()).padding(
                        .vertical, 5)
                }
            } else if !hidden, let receipt = model.dayReceipt {
                link(receipt.title, "checkmark.circle", "Today’s report") {
                    model.go(.report, receipt.link.id, receipt.link.job)
                }.padding(.vertical, 5)
            }
        }.padding(.horizontal, 16).frame(maxWidth: 680)
            .task(id: key) {
                guard phase == .active else { return }
                do { try await model.watchDay() } catch { if !Task.isCancelled { model.streamFailed(error) } }
            }
    }
}

extension FieldScreen {
    @ViewBuilder func activeDay(_ job: Record) -> some View {
        let unit = job.obj("asset")
        let identity = visitUnit(unit)
        let overview = m.dayAction
        panel(.navy) {
            Button {
                m.go(.job, job.id)
            } label: {
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        kicker([job.str("external_ref"), "In progress"].joinedNonEmpty(), .accentMint)
                        Image(systemName: "chevron.right").foregroundStyle(.white)
                    }
                    Text(identity.title).font(.custom("Geist-SemiBold", size: identity.title.count > 32 ? 21 : 26))
                        .tracking(-0.8).foregroundStyle(.white).lineLimit(2)
                    if !identity.caption.isEmpty {
                        copy(identity.caption, .sky, 15, true).accessibilityLabel(identity.spoken)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("job-" + job.id)
                .accessibilityHint("Open assigned work order")
            if let overview {
                if overview.stopped { warning("Safety stop. Consult your lead.", danger: true) }
                ForEach(Array(overview.warnings.enumerated()), id: \.offset) { _, message in warning(message) }
                if !overview.preview.isEmpty && !overview.stopped {
                    Button {
                        m.go(.visit, overview.visit.id, job.id)
                    } label: {
                        copy(overview.preview, .accentMint, 17, true).frame(minHeight: 48).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityHint("Open the diagnosis")
                }
                let draft = m.dayDetails(overview.action, overview.visit)
                if !draft.isEmpty { copy(draft, .white, 16, true) }
                if overview.action.route.page == .repair { copy("Repair draft", .white, 16, true) }
                let last = workspace.daySavedTime(overview)
                if !last.isEmpty { copy("Saved " + last, .sky, 14) }
            } else if m.dayFailed {
                copy("Visit details unavailable.", .white, 15)
                action("Retry visit", primary: false) { m.dayGeneration += 1 }
            }
            copy(String(job.str("reported_fault").prefix(140)), .white, 16)
            if !unit.str("site_address").isEmpty { copy(unit.str("site_address"), .sky, 15) }
            if let status = workspace.manuals.state.summary(unit) { copy("Manual · " + status, .sky, 14) }
        }
    }
}
