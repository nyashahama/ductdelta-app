import SwiftUI

struct MatchingUnit: View {
    let m: FieldModel
    let review: UnitReplacement
    @State private var expanded = false
    @State private var photo = false

    private func details(_ label: String, _ unit: Record) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            kicker(label)
            copy(unit.str("site_name").fallback(UnitStrings.missingSite), .ink, 18, true)
            copy(unit.str("site_address"))
            copy([unit.str("manufacturer_text"), unit.str("model_text")].joinedNonEmpty(" "), .ink, 17, true)
            copy(UnitStrings.serialLabel(unit.str("serial")), .ink)
            copy([unit.str("refrigerant"), unit.str("voltage")].joinedNonEmpty())
        }.textSelection(.enabled)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            link(
                JobStrings.reviewMatch, "arrow.left.arrow.right",
                expanded ? "" : UnitStrings.serialLabel(review.existing.str("serial")), expanded: expanded
            ) {
                expanded.toggle()
                photo = false
            }
            if expanded {
                copy(
                    UnitStrings.compareExisting
                )
                details(UnitStrings.yourEntry, review.entered)
                Divider()
                details(UnitStrings.existing, review.existing)
                if review.siteChanged { warning(UnitStrings.differentSite) }
                if review.modelChanged { warning(UnitStrings.differentModel) }
                if review.hasPhoto {
                    action(
                        photo ? UnitStrings.hidePhoto : UnitStrings.reviewPhoto, primary: false, symbol: "photo"
                    ) {
                        photo.toggle()
                    }
                    if photo {
                        MediaImage(
                            workspace: m.workspace, id: review.creation.id, address: "", plate: review.approval)
                    }
                }
                if let fields = review.fields {
                    kicker(UnitStrings.reviewRepair)
                    copy(
                        review.earlierCopy
                            ? UnitStrings.copyEarlier
                            : UnitStrings.keepDraft, .ink, 16,
                        true)
                    copy(editSummary(fields, earlier: true), .ink).textSelection(.enabled)
                }
                if m.workspace.offline || m.retrySeconds > 0 {
                    copy(
                        m.workspace.offline
                            ? UnitStrings.reconnect : UnitStrings.wait)
                } else {
                    Confirm(UnitStrings.useExisting, confirmation) {
                        m.perform {
                            let patch = try await m.workspace.replaceUnit(review.approval)
                            try await m.finishSave([patch], Route(.job, review.target.id))
                        }
                    }
                }
                Divider()
            }
        }.onAppear { if m.route.id == review.creation.id { expanded = true } }
    }

    private var confirmation: String {
        [
            review.destination,
            UnitStrings.replaceLocal,
            review.hasPhoto ? UnitStrings.removeLocalPhoto : "",
            review.fields == nil ? "" : UnitStrings.keepReport,
        ].joinedNonEmpty("\n\n")
    }
}
