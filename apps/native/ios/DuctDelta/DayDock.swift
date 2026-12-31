import SwiftUI

struct DayDock: View {
    let model: FieldModel
    var inList = false

    var body: some View {
        VStack(spacing: 0) {
            if let resume = model.dayAction {
                let next = resume.action
                let draft = model.dayDetails(next, resume.visit)
                if model.route.page == .day {
                    action(
                        next.title, symbol: "arrow.right", danger: resume.stopped, reference: resume.orderReference
                    ) {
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
            } else if let receipt = model.dayReceipt {
                link(receipt.title, "checkmark.circle", DayStrings.todayReport) {
                    model.go(.report, receipt.link.id, receipt.link.job)
                }.padding(.vertical, 5)
            }
        }.padding(.horizontal, inList ? 0 : 16).frame(maxWidth: 680)
    }
}

extension FieldScreen {
    @ViewBuilder func activeDay(_ job: Record, _ label: WorkLabel?) -> some View {
        let unit = job.obj("asset")
        let identity = visitUnit(unit)
        let overview = m.dayAction
        // Scale the site as a heading so its first line can share a
        // compact screen with the complete work order and Continue.
        let siteFont: Font =
            textSize.isAccessibilitySize
            ? .custom("Geist-SemiBold", size: 21, relativeTo: .title2)
            : .custom("Geist-SemiBold", size: identity.title.count > 32 ? 21 : 26)
        panel(.navy) {
            Button {
                m.go(.job, job.id)
            } label: {
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        kicker([job.str("external_ref"), DayStrings.inProgress].joinedNonEmpty(), .accentMint)
                        Image(systemName: "chevron.right").foregroundStyle(.white)
                    }
                    Text(identity.title).font(siteFont).tracking(-0.8).foregroundStyle(.white)
                        .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                    let context = dayContext(job, label, includeAddress: false)
                    if !context.isEmpty {
                        copy(context, .sky, 15, true)
                            .accessibilityLabel(dayContext(job, label, includeAddress: false, spoken: true))
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("job-" + job.id)
                .accessibilityHint(DayStrings.openAssigned)
            if let overview {
                if overview.stopped { warning(DayStrings.safetyStop, danger: true) }
                ForEach(Array(overview.warnings.enumerated()), id: \.offset) { _, message in warning(message) }
                if !overview.preview.isEmpty && !overview.stopped {
                    Button {
                        m.go(.visit, overview.visit.id, job.id)
                    } label: {
                        copy(overview.preview, .accentMint, 17, true).frame(minHeight: 48).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityHint(DayStrings.openDiagnosis)
                }
                let draft = m.dayDetails(overview.action, overview.visit)
                if !draft.isEmpty { copy(draft, .white, 16, true) }
                if overview.action.route.page == .repair { copy(DraftStrings.repair, .white, 16, true) }
                let last = workspace.daySavedTime(overview)
                if !last.isEmpty { copy(CommonStrings.savedAt(last), .sky, 14) }
            } else if m.dayFailed {
                copy(DayStrings.visitUnavailable, .white, 15)
                action(DayStrings.retryVisit, primary: false) { m.dayGeneration += 1 }
            }
            let issue = singleLine(job.str("reported_fault"))
            let address = singleLine(unit.str("site_address"))
            let manual = workspace.manuals.state.summary(unit).map(DayStrings.manual)
            VStack(alignment: .leading, spacing: 5) {
                if !issue.isEmpty {
                    Text(issue).font(.custom("Geist-Regular", size: 16)).lineLimit(2)
                        .foregroundStyle(Color.white)
                }
                if !address.isEmpty, let manual {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 0) {
                            copy(address, .sky, 14).fixedSize()
                            Spacer(minLength: 14)
                            copy(manual, .sky, 14).fixedSize()
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            copy(address, .sky, 14)
                            copy(manual, .sky, 14)
                        }
                    }
                } else if let manual {
                    copy(manual, .sky, 14)
                } else if !address.isEmpty {
                    copy(address, .sky, 14)
                }
            }
        }
    }
}
