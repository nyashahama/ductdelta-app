import SwiftUI

struct MatchingUnit: View {
    let m: FieldModel
    let review: UnitReplacement
    @State private var expanded = false
    @State private var photo = false

    private func details(_ label: String, _ unit: Record) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            kicker(label)
            copy(unit.str("site_name").fallback("Site name unavailable"), .ink, 18, true)
            copy(unit.str("site_address"))
            copy([unit.str("manufacturer_text"), unit.str("model_text")].joinedNonEmpty(" "), .ink, 17, true)
            copy("Serial number " + unit.str("serial"), .ink)
            copy([unit.str("refrigerant"), unit.str("voltage")].joinedNonEmpty())
        }.textSelection(.enabled)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            link(
                "Review matching unit", "arrow.left.arrow.right",
                expanded ? "" : "Serial number " + review.existing.str("serial"), expanded: expanded
            ) {
                expanded.toggle()
                photo = false
            }
            if expanded {
                copy(
                    "This serial number is already on file. Check the equipment and location before linking the job."
                )
                details("Your entry", review.entered)
                Divider()
                details("Unit on file", review.existing)
                if review.siteChanged { warning("Different site. Linking uses the address on file.") }
                if review.modelChanged { warning("Different model. Check the nameplate before continuing.") }
                if review.hasPhoto {
                    action(
                        photo ? "Hide nameplate photo" : "Review nameplate photo", primary: false, symbol: "photo"
                    ) {
                        photo.toggle()
                    }
                    if photo {
                        MediaImage(
                            workspace: m.workspace, id: review.creation.id, address: "", plate: review.approval)
                    }
                }
                if let fields = review.fields {
                    kicker("Repair to review")
                    copy(
                        review.earlierCopy
                            ? "Copy this earlier repair into a draft for the matched unit. The original stays in Saved drafts. Check the copy before sending."
                            : "This report will stay on this phone as a draft. Check it before sending.", .ink, 16,
                        true)
                    copy(editSummary(fields, earlier: true), .ink).textSelection(.enabled)
                }
                if m.workspace.offline || m.retrySeconds > 0 {
                    copy(
                        m.workspace.offline
                            ? "Connect to verify and link this unit." : "Wait for sync before linking this unit.")
                } else {
                    Confirm("Use existing unit", confirmation) {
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
            "Link this job to " + review.existing.str("site_name")
                + " and replace the unsent unit and its selection?",
            review.hasPhoto ? "The local nameplate photo will be removed." : "",
            review.fields == nil ? "" : "The report will stay in Drafts for review.",
        ].joinedNonEmpty("\n\n")
    }
}
