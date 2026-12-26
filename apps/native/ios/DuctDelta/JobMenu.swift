import SwiftUI

/// Capture the exact job shown when the menu opens. The journal validates
/// this snapshot again at confirmation in case the assignment has changed.
struct JobMenu: View {
    let m: FieldModel
    @State private var review: JobActions?

    var body: some View {
        Button {
            review = m.workspace.jobActions(m.record)
        } label: {
            Image(systemName: "ellipsis.circle").frame(width: 48, height: 48)
        }.accessibilityLabel("Manage job").disabled(m.busy)
            .sheet(item: $review) { item in
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        heading("Manage job", 25)
                        panel {
                            kicker(item.status)
                            copy(item.context, .ink, 17, true)
                        }
                        action("Keep working", primary: false) { review = nil }
                        if item.canCancel {
                            Confirm(
                                "Cancel job", item.context + "\n\nRemove this job from active work?", danger: true
                            ) {
                                review = nil
                                m.cancelJob(item)
                            }
                        } else if !item.refusalID.isEmpty {
                            link(item.reviewLabel, "exclamationmark.circle") {
                                review = nil
                                m.go(.sync, item.refusalID)
                            }
                        } else if m.record.flag("pending") {
                            link("Check sync", "arrow.triangle.2.circlepath") {
                                review = nil
                                m.go(.sync)
                            }
                        }
                    }.padding(20)
                }.presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
            }
            .onChange(of: m.workspace.epoch) { _, _ in review = nil }
            .onChange(of: m.record.id) { _, _ in review = nil }
    }
}
