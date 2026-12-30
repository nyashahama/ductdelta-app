import SwiftUI

/// Both entry points edit the same visit draft. Focus belongs only to this sheet.
private struct VisitNoteSheet: View {
    let m: FieldModel
    @State private var editor: VisitNoteEditor
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    init(m: FieldModel, target: VisitTools) {
        self.m = m
        _editor = State(initialValue: VisitNoteEditor(target))
    }

    var body: some View {
        let input = editor
        let keepDraft = {
            _ = input.finish(.close, current: m.visitTarget, writeDraft: m.flush)
        }
        let entry = VisitText(m.field("note"))
        let text = Binding(
            get: { m.fields["note"] ?? "" },
            set: { value in
                if input.accepts(m.visitTarget) { m.set("note", value) }
            })
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    heading(VisitStrings.note)
                    if focused {
                        Button {
                            focused = false
                        } label: {
                            toolbarIcon("keyboard.chevron.compact.down")
                        }.accessibilityLabel(CommonStrings.hideKeyboard)
                    }
                    Button {
                        keepDraft()
                        dismiss()
                    } label: {
                        toolbarIcon("xmark")
                    }.accessibilityLabel(VisitStrings.closeNote)
                }
                TextField(
                    VisitStrings.observation, text: text,
                    prompt: Text(VisitStrings.observationHint).foregroundColor(.muted),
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
                if m.draftWriteFailed {
                    warning(DraftStrings.noSpace, danger: true)
                    action(CommonStrings.retryDraft, enabled: !m.busy) {
                        if input.accepts(m.visitTarget) { m.flush() }
                    }
                } else {
                    action(VisitStrings.saveNote, enabled: entry.enabled && !m.busy) {
                        guard input.finish(.save, current: m.visitTarget, writeDraft: m.flush) else { return }
                        focused = false
                        m.saveNote(input.target)
                        dismiss()
                    }.accessibilityIdentifier("visit-note-save")
                    copy(VisitStrings.noteInfo, .muted, 15)
                }
            }.padding(20)
        }.scrollDismissesKeyboard(.interactively)
            .task {
                await Task.yield()
                if !Task.isCancelled, input.accepts(m.visitTarget) { focused = true }
            }
            .onDisappear(perform: keepDraft)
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
            toolbarIcon("list.bullet")
        }.accessibilityLabel(Page.log.title)
        Button {
            presented = .note
        } label: {
            toolbarIcon("square.and.pencil")
        }.accessibilityLabel(VisitStrings.noteTitle)
        Button {
            presented = .actions
        } label: {
            toolbarIcon("ellipsis.circle")
        }.accessibilityLabel(VisitStrings.more)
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
                        heading(VisitStrings.actions)
                        Button {
                            dismiss()
                        } label: {
                            toolbarIcon("xmark")
                        }.accessibilityLabel(VisitStrings.closeActions)
                    }
                    link(VisitStrings.addNote, "square.and.pencil") { writing = true }
                    link(Page.help.title, "envelope") { open { m.go(.help, target.id) } }
                    link(ReportStrings.followUp, "calendar") { open { m.visitDestination(.plan, target) } }
                    let repairs = m.workspace.repairLinks(m.currentWork)
                    link(repairs.title, "wrench") { open { m.visitDestination(.repair, target) } }
                    ForEach(repairs.earlier, id: \.self) { source in
                        link(JobStrings.earlierRepair, "doc.text") {
                            open { m.go(.repair, source.id, source.context, source.version) }
                        }
                    }
                    link(CommonStrings.refresh, "arrow.clockwise") { open { m.perform { try await m.refresh() } } }
                }.padding(20)
            }.presentationDetents([.height(430), .large])
        }
    }
}
