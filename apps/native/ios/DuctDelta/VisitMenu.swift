import SwiftUI

/// Both entry points edit the same visit draft. Focus belongs only to this sheet.
private struct VisitNoteSheet: View {
    let m: FieldModel
    let target: VisitTools
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    var body: some View {
        let entry = VisitText(m.field("note"))
        let text = Binding(
            get: { m.fields["note"] ?? "" },
            set: { value in
                if m.visitTarget == target { m.set("note", value) }
            })
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    heading("Visit note")
                    if focused {
                        Button {
                            focused = false
                        } label: {
                            Image(systemName: "keyboard.chevron.compact.down").frame(width: 48, height: 48)
                        }.accessibilityLabel("Hide keyboard")
                    }
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark").frame(width: 48, height: 48)
                    }.accessibilityLabel("Close note")
                }
                TextField(
                    "Observation", text: text, prompt: Text("What did you notice?").foregroundColor(.muted),
                    axis: .vertical
                )
                .lineLimit(3...7)
                .focused($focused)
                .font(.custom("Geist-Regular", size: 17))
                .foregroundStyle(Color.ink)
                .padding(14)
                .overlay(
                    RoundedRectangle(cornerRadius: 14).stroke(focused ? Color.cobalt : .strongBorder, lineWidth: 2)
                )
                .accessibilityIdentifier("visit-note-input")
                if !entry.problem.isEmpty { warning(entry.problem, danger: true) }
                action("Save note", enabled: entry.enabled && !m.busy) {
                    guard m.visitTarget == target else {
                        dismiss()
                        return
                    }
                    focused = false
                    m.saveNote(target)
                    dismiss()
                }.accessibilityIdentifier("visit-note-save")
                copy("Closing keeps this draft on your phone. Saved notes appear in the visit log.", .muted, 15)
            }.padding(20)
        }.scrollDismissesKeyboard(.interactively)
            .task {
                await Task.yield()
                if !Task.isCancelled, m.visitTarget == target { focused = true }
            }
    }
}

struct VisitMenu: View {
    let m: FieldModel
    let target: VisitTools
    @State private var writing = false

    var body: some View {
        Button {
            m.go(.log, target.id, target.job)
        } label: {
            Image(systemName: "list.bullet").frame(width: 48, height: 48)
        }.accessibilityLabel("Visit log")
        Button {
            writing = true
        } label: {
            Image(systemName: "square.and.pencil").frame(width: 48, height: 48)
        }.accessibilityLabel("Note")
            .sheet(isPresented: $writing) {
                VisitNoteSheet(m: m, target: target).presentationDragIndicator(.visible)
            }
            .onChange(of: target) { _, _ in writing = false }
        Menu {
            Button("Add note", systemImage: "square.and.pencil") { writing = true }
            Button("Ask a lead", systemImage: "envelope") { m.go(.help, target.id) }
            Button("Plan a follow-up", systemImage: "calendar") { m.visitDestination(.plan, target) }
            Button("Record repair", systemImage: "wrench") { m.visitDestination(.repair, target) }
            Button("Refresh", systemImage: "arrow.clockwise") { m.perform { try await m.refresh() } }
        } label: {
            Label("More actions", systemImage: "ellipsis.circle").labelStyle(.iconOnly)
                .frame(width: 48, height: 48).contentShape(Rectangle())
        }
    }
}
