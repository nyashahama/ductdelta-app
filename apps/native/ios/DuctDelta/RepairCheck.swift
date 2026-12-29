import SwiftUI

struct RepairChart: View {
    let source: RepairEvidence
    let after: Double?

    var body: some View {
        let range = meterScale(source.card.obj("expected"), source.unit, after)
        let axis = RepairAxis(source.before, after, range)
        let tint = range?.verdict.tint ?? .meterBlue
        panel(.navy) {
            kicker(ReadingStrings.repairCheck(source.card.int("step")), .accentMint)
            heading(source.title, 21, .white)
            if let range, axis.reference != nil {
                copy(ReadingStrings.expected(range.expected(source.spec.label)), .white, 15)
            }
            bar(ReadingStrings.before, source.before, axis, .meterBlue)
            if let after {
                bar(ReadingStrings.after, after, axis, tint)
                if let range, axis.reference != nil {
                    copy(
                        range.tolerance == nil ? ReadingStrings.reference : range.comparison(source.spec.label),
                        tint, 16, true)
                }
            }
        }
    }

    private func bar(_ label: String, _ value: Double, _ axis: RepairAxis, _ color: Color) -> some View {
        VStack(spacing: 4) {
            copy(label + " · " + plainNumber(value) + " " + source.spec.label, .white, 17, true)
            GeometryReader { proxy in
                let width = proxy.size.width
                let origin = width * CGFloat(axis.origin)
                let end = width * CGFloat(axis.position(value))
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.white.opacity(0.17))
                    Capsule().fill(color).frame(width: abs(end - origin)).offset(x: min(origin, end))
                    if origin > 0 { Rectangle().fill(.white).frame(width: 1).offset(x: origin) }
                }.frame(height: 10).offset(y: 8)
                if let reference = axis.reference {
                    let left = max(1, min(width - 1, width * CGFloat(reference.lowerBound)))
                    let right = max(1, min(width - 1, width * CGFloat(reference.upperBound)))
                    Path { path in
                        path.move(to: CGPoint(x: left, y: 6))
                        path.addLine(to: CGPoint(x: left, y: 2))
                        path.addLine(to: CGPoint(x: right, y: 2))
                        path.addLine(to: CGPoint(x: right, y: 6))
                    }.stroke(.white, lineWidth: 2)
                }
            }.frame(height: 18).accessibilityHidden(true)
        }
    }
}

extension FieldScreen {
    @ViewBuilder func readingCheck(_ source: RepairEvidence) -> some View {
        let entered = field("after")
        let value = source.spec.parse(entered)
        RepairChart(source: source, after: value)
        input("after", ReadingStrings.afterRepair(source.spec.label), ReadingStrings.optional)
        if let value {
            if source.spec.unusual(value) && field("confirmAfter") != entered {
                if !m.reportWarnings.contains(where: { $0.field == "after" }) {
                    warning(ReadingStrings.unusualFollowUp)
                }
                action(ReadingStrings.unusualTitle, primary: false) { set("confirmAfter", entered) }
            }
        } else if !entered.isEmpty, !m.reportWarnings.contains(where: { $0.field == "after" }) {
            warning(source.spec.invalidEntry(entered).explanation)
        }
        if !entered.isEmpty {
            link(ReadingStrings.remove, "minus.circle") {
                set("previousAfter", entered)
                set("after", "")
                set("confirmAfter", "")
            }
        } else if !field("previousAfter").isEmpty {
            link(ReadingStrings.restore, "arrow.uturn.backward") {
                set("after", field("previousAfter"))
                set("previousAfter", "")
            }
        }
    }

    @ViewBuilder var reportActions: some View {
        let messages = ReportHandoff(data, m.evidence)
        if let update = messages.text(customer: true, offline: workspace.offline) {
            panel(.mist) {
                heading(PlanStrings.customerUpdate, 21)
                handoffText(update, .customer, m.copyResult)
                copy(PlanStrings.reviewSharing, .muted, 15)
                action(PlanStrings.copy, symbol: "doc.on.doc") {
                    m.copyReport(customer: true) { copyLocally($0) }
                }
                if let message = m.copyResult?.message(for: .customer) {
                    copy(message, .onSecondary, 16, true)
                }
            }
        } else {
            heading(PlanStrings.customerUpdate, 21)
            if messages.current == false {
                copy(OfficeStrings.earlier)
            } else if workspace.offline {
                copy(OfficeStrings.reconnect)
            } else {
                copy(OfficeStrings.unverifiedVisit)
            }
        }
        if let office = messages.text(customer: false, offline: workspace.offline) {
            OfficeNotes(text: office, model: m).id([data.id, String(data.int("version"))])
        } else {
            copy(OfficeStrings.unavailable)
        }
    }
}

// Keep private details out of the customer preview, including at large type.
private struct OfficeNotes: View {
    let text: String
    let model: FieldModel
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            link(OfficeStrings.notesTitle, "doc.text", expanded: expanded) {
                expanded.toggle()
                if !expanded { model.copyResult = nil }
            }
            if expanded {
                handoffText(text, .office, model.copyResult)
                action(ReportStrings.copyOffice, primary: false, symbol: "doc.on.doc") {
                    model.copyReport(customer: false) { copyLocally($0) }
                }
                if let feedback = model.copyResult?.message(for: .office) {
                    copy(feedback, .onSecondary, 16, true)
                }
            }
        }
    }
}
