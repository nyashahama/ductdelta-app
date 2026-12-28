import SwiftUI

struct RepairChart: View {
    let source: RepairEvidence
    let after: Double?

    var body: some View {
        let range = meterScale(source.card.obj("expected"), source.unit, after)
        let maximum = max(
            abs(source.before), abs(after ?? 0), abs(range?.target ?? 0) + (range?.tolerance ?? 0), 0.001)
        let signed = source.before < 0 || (after ?? 0) < 0
        let outside = range?.outside == true
        panel(.navy) {
            kicker("Step \(source.card.int("step")) · Repair check", .accentMint)
            heading(source.title, 21, .white)
            bar("Before", source.before, maximum, signed, Color(rgb: 0xFFBB61))
            if let after { bar("After", after, maximum, signed, outside ? Color(rgb: 0xFFBB61) : .accentMint) }
            if let range {
                copy("Expected " + range.expected(source.spec.label), .white, 15)
                if after != nil {
                    copy(
                        range.comparison(source.spec.label), outside ? Color(rgb: 0xFFBB61) : .accentMint, 16, true)
                }
            }
        }
    }

    func bar(_ label: String, _ value: Double, _ maxValue: Double, _ signed: Bool, _ color: Color) -> some View {
        VStack(spacing: 6) {
            copy(label + " · " + plainNumber(value) + " " + source.spec.label, .white, 17, true)
            GeometryReader { proxy in
                let origin = signed ? proxy.size.width / 2 : 0
                let length = abs(value / maxValue) * (proxy.size.width - origin)
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.white.opacity(0.17))
                    Capsule().fill(color).frame(width: length).offset(x: value < 0 ? origin - length : origin)
                    if signed { Rectangle().fill(.white).frame(width: 1).offset(x: origin) }
                }
            }.frame(height: 10).accessibilityHidden(true)
        }
    }
}

extension FieldScreen {
    @ViewBuilder func readingCheck(_ source: RepairEvidence) -> some View {
        let entered = field("after")
        let value = source.spec.parse(entered)
        RepairChart(source: source, after: value)
        input("after", "After repair (\(source.spec.label))", "Optional follow-up reading")
        if let value {
            if source.spec.unusual(value) && field("confirmAfter") != entered {
                if !m.reportWarnings.contains(where: { $0.field == "after" }) {
                    warning("This reading is unusual. Check the value and unit.")
                }
                action("Confirm unusual reading", primary: false) { set("confirmAfter", entered) }
            }
        } else if !entered.isEmpty, !m.reportWarnings.contains(where: { $0.field == "after" }) {
            warning("Enter a reading within the physical limits for this unit.")
        }
        if !entered.isEmpty {
            link("Remove reading", "minus.circle") {
                set("previousAfter", entered)
                set("after", "")
                set("confirmAfter", "")
            }
        } else if !field("previousAfter").isEmpty {
            link("Restore reading", "arrow.uturn.backward") {
                set("after", field("previousAfter"))
                set("previousAfter", "")
            }
        }
    }

    @ViewBuilder var reportActions: some View {
        let messages = ReportHandoff(data, m.evidence)
        heading("Office notes")
        if let office = messages.text(customer: false, offline: workspace.offline) {
            copy(office).textSelection(.enabled)
            action("Copy office notes", primary: false, symbol: "doc.on.doc") {
                m.copyReport(customer: false) { copyLocally($0) }
            }
            if let message = m.copyResult?.message(for: .office) { copy(message, .cobalt, 16, true) }
        } else {
            copy("The office summary is unavailable.")
        }
        heading("Customer update")
        if let update = messages.text(customer: true, offline: workspace.offline) {
            copy(update).textSelection(.enabled)
            action("Copy customer update", primary: false, symbol: "doc.on.doc") {
                m.copyReport(customer: true) { copyLocally($0) }
            }
            if let message = m.copyResult?.message(for: .customer) { copy(message, .cobalt, 16, true) }
        } else if messages.current == false {
            copy("This report is from an earlier visit.")
        } else if workspace.offline {
            copy("Reconnect to confirm the customer update.")
        } else {
            copy("Couldn’t confirm the current visit. Refresh the report before sharing.")
        }
    }
}
