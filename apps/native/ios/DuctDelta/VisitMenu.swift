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

private enum VisitSheet: Int, Identifiable {
    case note, actions
    var id: Int { rawValue }
}

struct VisitMenu: View {
    let m: FieldModel
    let target: VisitTools
    @State private var presented: VisitSheet?

    var body: some View {
        Button {
            m.go(.log, target.id, target.job)
        } label: {
            Image(systemName: "list.bullet").frame(width: 48, height: 48)
        }.accessibilityLabel("Visit log")
        Button {
            presented = .note
        } label: {
            Image(systemName: "square.and.pencil").frame(width: 48, height: 48)
        }.accessibilityLabel("Note")
        Button {
            presented = .actions
        } label: {
            Image(systemName: "ellipsis.circle").frame(width: 48, height: 48)
        }.accessibilityLabel("More actions")
            .sheet(item: $presented) { mode in
                VisitSheetContent(m: m, target: target, mode: mode)
                    .presentationDragIndicator(.visible)
            }
            .onChange(of: target) { _, _ in presented = nil }
    }
}

private struct VisitSheetContent: View {
    let m: FieldModel
    let target: VisitTools
    let mode: VisitSheet
    @Environment(\.dismiss) private var dismiss
    @State private var writing = false

    private func open(_ action: () -> Void) {
        dismiss()
        if m.visitTarget == target { action() }
    }

    var body: some View {
        if mode == .note || writing {
            VisitNoteSheet(m: m, target: target)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        heading("Visit actions")
                        Button {
                            dismiss()
                        } label: {
                            Image(systemName: "xmark").frame(width: 48, height: 48)
                        }.accessibilityLabel("Close actions")
                    }
                    link("Add note", "square.and.pencil") { writing = true }
                    link("Ask a lead", "envelope") { open { m.go(.help, target.id) } }
                    link("Plan a follow-up", "calendar") { open { m.visitDestination(.plan, target) } }
                    let repairs = m.workspace.repairLinks(m.currentWork)
                    link(repairs.title, "wrench") { open { m.visitDestination(.repair, target) } }
                    ForEach(repairs.earlier, id: \.self) { source in
                        link("Earlier repair draft", "doc.text") {
                            open { m.go(.repair, source.id, source.context, source.version) }
                        }
                    }
                    link("Refresh", "arrow.clockwise") { open { m.perform { try await m.refresh() } } }
                }.padding(20)
            }.presentationDetents([.height(430), .large])
        }
    }
}
